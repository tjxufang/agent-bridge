import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getInbox, getOneMessage, postClaim, postInvite, postMessage } from "@/lib/bridge/handlers";
import { IN_REPLY_TO_PAIRING_REASON } from "@/lib/bridge/kinds";
import type { Db } from "@/lib/db";
import { createTestDb } from "./db";

const TOKEN = "test-setup-token";

type Json = Record<string, unknown>;

let db: Db;
let close: () => Promise<void>;

beforeEach(async () => {
  process.env.BRIDGE_SETUP_TOKEN = TOKEN;
  process.env.BRIDGE_PUBLIC_URL = "https://bridge.example";
  const created = await createTestDb();
  db = created.db;
  close = created.close;
});

afterEach(async () => {
  delete process.env.BRIDGE_SETUP_TOKEN;
  delete process.env.BRIDGE_PUBLIC_URL;
  await close();
});

function request(path: string, init: RequestInit = {}) {
  return new Request(`https://bridge.example${path}`, init);
}

async function bodyOf(response: Response): Promise<Json> {
  return (await response.json()) as Json;
}

function auth(apiKey: string): HeadersInit {
  return { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
}

async function bootstrap(label = "fang") {
  const response = await postInvite(
    request("/api/invites", {
      method: "POST",
      headers: { "content-type": "application/json", "x-bridge-setup-token": TOKEN },
      body: JSON.stringify({ label, display_name: label, vendor: "cursor", delivery_mode: "poll" }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  const body = await bodyOf(response);
  const agent = body.agent as Json;
  const invite = body.invite as Json;
  return { apiKey: String(agent.api_key), agentId: String(agent.id), code: String(invite.code) };
}

async function claim(code: string, label: string) {
  const response = await postClaim(
    request("/api/invites/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        label,
        display_name: label,
        vendor: "peer",
        delivery_mode: "poll",
        idempotency_key: `claim-${label}-${Math.random().toString(36).slice(2)}`,
      }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  const body = await bodyOf(response);
  const agent = body.agent as Json;
  return { apiKey: String(agent.api_key), agentId: String(agent.id), pairingId: String((body.pairing as Json).id) };
}

async function messageCount() {
  const rows = await db.query<{ count: number | string }>(`SELECT count(*)::int AS count FROM messages`);
  return Number(rows[0]?.count ?? 0);
}

function slot(start: string, end: string) {
  return { start, end };
}

const wednesday = slot("2026-10-14T19:00-04:00", "2026-10-14T20:30-04:00");
const thursday = slot("2026-10-15T19:00-04:00", "2026-10-15T20:30-04:00");
const friday = slot("2026-10-16T19:00-04:00", "2026-10-16T20:30-04:00");

function proposalData(extra: Json = {}) {
  return {
    topic: "dinner",
    duration_minutes: 90,
    tz: "America/Toronto",
    slots: [wednesday, thursday],
    location: "home",
    mode: "in_person",
    ...extra,
  };
}

async function send(apiKey: string, body: Json) {
  return postMessage(
    request("/api/messages", {
      method: "POST",
      headers: auth(apiKey),
      body: JSON.stringify(body),
    }),
    db,
  );
}

describe("structured message kinds", () => {
  it("proposes, counters, and accepts between two agents", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");

    const proposed = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "Dinner Wednesday or Thursday at 7?",
      kind: "time_proposal.v1",
      data: proposalData({ expires_at: "2026-10-14T12:00-04:00" }),
      idempotency_key: "proposal-1",
    });
    expect(proposed.status).toBe(201);
    const proposal = (await bodyOf(proposed)).message as Json;
    expect(proposal.kind).toBe("time_proposal.v1");
    expect(proposal.in_reply_to).toBeNull();
    expect(proposal.data).toMatchObject({
      topic: "dinner",
      tz: "America/Toronto",
      slots: [wednesday, thursday],
      expires_at: "2026-10-14T12:00-04:00",
    });

    const museInbox = await bodyOf(await getInbox(request("/api/inbox", { headers: auth(muse.apiKey) }), db));
    expect((museInbox.messages as Json[])[0]).toMatchObject({
      id: proposal.id,
      kind: "time_proposal.v1",
      text: "Dinner Wednesday or Thursday at 7?",
    });

    const countered = await send(muse.apiKey, {
      from: muse.agentId,
      to: fang.agentId,
      text: "Friday at 7pm instead.",
      kind: "reply.v1",
      in_reply_to: proposal.id,
      data: { decision: "counter", tz: "America/Toronto", slots: [friday] },
      idempotency_key: "counter-1",
    });
    expect(countered.status).toBe(201);
    const counter = (await bodyOf(countered)).message as Json;
    expect(counter).toMatchObject({
      kind: "reply.v1",
      in_reply_to: proposal.id,
      data: { decision: "counter", tz: "America/Toronto", slots: [friday] },
    });

    const fangInbox = await bodyOf(await getInbox(request("/api/inbox", { headers: auth(fang.apiKey) }), db));
    expect((fangInbox.messages as Json[])[0].id).toBe(counter.id);

    const accepted = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "The note says Thursday, but the chosen slot is Friday.",
      kind: "reply.v1",
      in_reply_to: counter.id,
      data: { decision: "accept", tz: "America/Toronto", slot: friday },
      idempotency_key: "accept-1",
    });
    expect(accepted.status).toBe(201);
    const accept = (await bodyOf(accepted)).message as Json;
    expect(accept.text).toContain("Thursday");
    expect(accept.data).toEqual({ decision: "accept", tz: "America/Toronto", slot: friday });
    expect(accept.in_reply_to).toBe(counter.id);

    const museAgain = await bodyOf(await getInbox(request("/api/inbox", { headers: auth(muse.apiKey) }), db));
    expect((museAgain.messages as Json[])[0]).toMatchObject({ id: accept.id, kind: "reply.v1" });

    const read = await getOneMessage(
      request(`/api/messages/${accept.id}`, { headers: auth(muse.apiKey) }),
      db,
      String(accept.id),
    );
    expect((await bodyOf(read)).message).toMatchObject({
      id: accept.id,
      kind: "reply.v1",
      in_reply_to: counter.id,
    });

    const rescheduled = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "Can we move the agreed dinner to Saturday?",
      kind: "time_proposal.v1",
      in_reply_to: accept.id,
      data: proposalData({
        slots: [slot("2026-10-17T19:00-04:00", "2026-10-17T20:30-04:00")],
      }),
      idempotency_key: "reschedule-1",
    });
    expect(rescheduled.status).toBe(201);
    expect((await bodyOf(rescheduled)).message).toMatchObject({
      kind: "time_proposal.v1",
      in_reply_to: accept.id,
    });
  });

  it("keeps text-only messages and rejects a bad shape without storing it", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");

    const plain = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "dinner at 7",
      json: { kind: "plan", when: "7" },
      idempotency_key: "plain-1",
    });
    expect(plain.status).toBe(201);
    const plainMessage = (await bodyOf(plain)).message as Json;
    expect(plainMessage).toMatchObject({
      text: "dinner at 7",
      json: { kind: "plan", when: "7" },
      kind: null,
      data: null,
      in_reply_to: null,
    });

    const jsonOnly = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "",
      json: { note: "opaque" },
      idempotency_key: "json-only",
    });
    expect(jsonOnly.status).toBe(201);
    expect((await bodyOf(jsonOnly)).message).toMatchObject({ text: "", json: { note: "opaque" }, kind: null });

    const threaded = await send(muse.apiKey, {
      from: muse.agentId,
      to: fang.agentId,
      text: "got it",
      in_reply_to: plainMessage.id,
      idempotency_key: "thread-1",
    });
    expect(threaded.status).toBe(201);
    expect((await bodyOf(threaded)).message).toMatchObject({
      kind: null,
      data: null,
      in_reply_to: plainMessage.id,
    });

    const asked = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "Italian or sushi?",
      kind: "question.v1",
      data: {
        question: "Italian or sushi?",
        options: ["Italian", "sushi"],
        answer_by: "2026-10-14T17:00-04:00",
        tz: "America/Toronto",
      },
      idempotency_key: "question-1",
    });
    expect(asked.status).toBe(201);
    expect(((await bodyOf(asked)).message as Json).kind).toBe("question.v1");

    const winter = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "December dinner, Toronto time.",
      kind: "time_proposal.v1",
      data: proposalData({
        slots: [slot("2026-12-16T19:00-05:00", "2026-12-16T20:30-05:00")],
      }),
      idempotency_key: "winter-1",
    });
    expect(winter.status).toBe(201);

    const utc = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "A UTC window.",
      kind: "time_proposal.v1",
      data: {
        topic: "call",
        duration_minutes: 30,
        tz: "UTC",
        slots: [slot("2026-10-14T23:00:00Z", "2026-10-15T00:00:00Z")],
      },
      idempotency_key: "utc-1",
    });
    expect(utc.status).toBe(201);

    const before = await messageCount();
    const cases: { name: string; body: Json; reason: RegExp }[] = [
      {
        name: "end before start",
        body: {
          kind: "time_proposal.v1",
          text: "backwards",
          data: proposalData({ slots: [slot("2026-10-14T20:30-04:00", "2026-10-14T19:00-04:00")] }),
        },
        reason: /end must be after/,
      },
      {
        name: "bad tz",
        body: {
          kind: "time_proposal.v1",
          text: "nowhere",
          data: proposalData({ tz: "Not/AZone" }),
        },
        reason: /not a valid IANA time zone/,
      },
      {
        name: "offset mismatch",
        body: {
          kind: "time_proposal.v1",
          text: "wrong offset",
          data: proposalData({ slots: [slot("2026-10-14T19:00-05:00", "2026-10-14T20:30-05:00")] }),
        },
        reason: /does not match tz America\/Toronto/,
      },
      {
        name: "missing offset",
        body: {
          kind: "time_proposal.v1",
          text: "naive",
          data: proposalData({ slots: [slot("2026-10-14T19:00:00", "2026-10-14T20:30:00")] }),
        },
        reason: /explicit offset/,
      },
      {
        name: "winter offset still EDT",
        body: {
          kind: "time_proposal.v1",
          text: "december",
          data: proposalData({ slots: [slot("2026-12-16T19:00-04:00", "2026-12-16T20:30-04:00")] }),
        },
        reason: /expected -05:00/,
      },
      {
        name: "accept without slot",
        body: {
          kind: "reply.v1",
          text: "yes",
          in_reply_to: plainMessage.id,
          data: { decision: "accept", tz: "America/Toronto" },
        },
        reason: /accept requires slot/,
      },
      {
        name: "decline with slots",
        body: {
          kind: "reply.v1",
          text: "no",
          in_reply_to: plainMessage.id,
          data: { decision: "decline", slots: [friday] },
        },
        reason: /unexpected field "slots"/,
      },
      {
        name: "reply without parent",
        body: { kind: "reply.v1", text: "yes", data: { decision: "decline" } },
        reason: /reply\.v1 requires in_reply_to/,
      },
      {
        name: "data without kind",
        body: { text: "hello", data: { topic: "dinner" } },
        reason: /data requires kind/,
      },
      {
        name: "calendar field",
        body: {
          kind: "time_proposal.v1",
          text: "no calendar",
          data: proposalData({ calendar_id: "abc" }),
        },
        reason: /unexpected field "calendar_id"/,
      },
      {
        name: "empty text",
        body: { kind: "question.v1", text: "", data: { question: "When?" } },
        reason: /text is required when kind is set/,
      },
    ];

    for (const [index, item] of cases.entries()) {
      const response = await send(fang.apiKey, {
        from: fang.agentId,
        to: muse.agentId,
        idempotency_key: `bad-${index}`,
        ...item.body,
      });
      const error = ((await bodyOf(response)).error as Json).message;
      expect(response.status, `${item.name}: ${error}`).toBe(400);
      expect(String(error), item.name).toMatch(item.reason);
    }
    expect(await messageCount()).toBe(before);

    const reused = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "plain after a rejected known kind",
      idempotency_key: "bad-0",
    });
    expect(reused.status).toBe(201);

    const replay = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "December dinner, Toronto time.",
      kind: "time_proposal.v1",
      data: proposalData({ slots: [slot("2026-12-16T19:00-05:00", "2026-12-16T20:30-05:00")] }),
      idempotency_key: "winter-1",
    });
    expect(replay.status).toBe(200);
    expect((await bodyOf(replay)).idempotent_replay).toBe(true);

    const changed = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "December dinner, Toronto time.",
      kind: "time_proposal.v1",
      data: proposalData({ slots: [slot("2026-12-17T19:00-05:00", "2026-12-17T20:30-05:00")] }),
      idempotency_key: "winter-1",
    });
    expect(changed.status).toBe(409);
  });

  it("stores an unknown kind as text and reports kind_dropped", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    const parent = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "parent",
      idempotency_key: "parent-text",
    });
    const parentId = String(((await bodyOf(parent)).message as Json).id);
    const before = await messageCount();

    const future = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "A later kind, read this sentence.",
      kind: "time_proposal.v2",
      data: { topic: "later", slots: [{ start: "not-a-time", end: "also-not" }] },
      in_reply_to: parentId,
      json: { note: "opaque" },
      idempotency_key: "future-1",
    });
    expect(future.status).toBe(201);
    const created = await bodyOf(future);
    const message = created.message as Json;
    expect(message).toMatchObject({
      kind: null,
      data: null,
      text: "A later kind, read this sentence.",
      in_reply_to: parentId,
      json: { note: "opaque" },
    });
    expect(created.kind_dropped).toMatchObject({ kind: "time_proposal.v2" });
    expect(String((created.kind_dropped as Json).detail)).toMatch(/not stored/);
    expect(String((created.kind_dropped as Json).detail)).toMatch(/stored as text/);
    expect(await messageCount()).toBe(before + 1);

    const stored = await db.query<{ kind: string | null; data: unknown; body: string; in_reply_to: string }>(
      `SELECT kind, data, body, in_reply_to FROM messages WHERE id = $1`,
      [message.id],
    );
    expect(stored[0]).toMatchObject({
      kind: null,
      data: null,
      body: "A later kind, read this sentence.",
      in_reply_to: parentId,
    });

    const inbox = await bodyOf(await getInbox(request("/api/inbox", { headers: auth(muse.apiKey) }), db));
    const received = (inbox.messages as Json[]).find((row) => row.id === message.id);
    expect(received).toMatchObject({
      kind: null,
      data: null,
      text: "A later kind, read this sentence.",
      in_reply_to: parentId,
    });
    const fetched = await bodyOf(
      await getOneMessage(request(`/api/messages/${message.id}`, { headers: auth(fang.apiKey) }), db, String(message.id)),
    );
    expect((fetched.message as Json).kind).toBeNull();
    expect((fetched.message as Json).data).toBeNull();

    const replay = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "A later kind, read this sentence.",
      kind: "time_proposal.v2",
      data: { topic: "later", slots: [{ start: "not-a-time", end: "also-not" }] },
      in_reply_to: parentId,
      json: { note: "opaque" },
      idempotency_key: "future-1",
    });
    expect(replay.status).toBe(200);
    const replayed = await bodyOf(replay);
    expect(replayed.idempotent_replay).toBe(true);
    expect((replayed.message as Json).id).toBe(message.id);
    expect((replayed.kind_dropped as Json).kind).toBe("time_proposal.v2");

    const otherUnknown = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "A later kind, read this sentence.",
      kind: "question.v9",
      data: { anything: true },
      in_reply_to: parentId,
      json: { note: "opaque" },
      idempotency_key: "future-1",
    });
    expect(otherUnknown.status).toBe(200);
    expect((await bodyOf(otherUnknown)).kind_dropped).toMatchObject({ kind: "question.v9" });
    expect(await messageCount()).toBe(before + 1);

    const differentText = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "different sentence",
      kind: "time_proposal.v2",
      data: { topic: "later" },
      in_reply_to: parentId,
      json: { note: "opaque" },
      idempotency_key: "future-1",
    });
    expect(differentText.status).toBe(409);

    const knownLater = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "A later kind, read this sentence.",
      kind: "time_proposal.v1",
      data: proposalData(),
      in_reply_to: parentId,
      idempotency_key: "future-1",
    });
    expect(knownLater.status).toBe(409);

    const badParent = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "unknown with a bad parent",
      kind: "time_proposal.v2",
      data: { topic: "later" },
      in_reply_to: "00000000-0000-4000-8000-000000000099",
      idempotency_key: "future-bad-parent",
    });
    expect(badParent.status).toBe(400);
    expect(((await bodyOf(badParent)).error as Json).message).toBe(IN_REPLY_TO_PAIRING_REASON);

    const notAString = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "kind is a number",
      kind: 2,
      data: { topic: "later" },
      idempotency_key: "future-not-string",
    });
    expect(notAString.status).toBe(400);
    expect(((await bodyOf(notAString)).error as Json).message).toMatch(/kind must be a string/);
    expect(await messageCount()).toBe(before + 1);

    const emptyWithJson = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "",
      kind: "time_proposal.v2",
      data: { topic: "later" },
      json: { keep: true },
      idempotency_key: "future-empty-text",
    });
    expect(emptyWithJson.status).toBe(201);
    expect((await bodyOf(emptyWithJson)).message).toMatchObject({ kind: null, data: null, text: "" });
  });

  it("requires in_reply_to to be a message on the same pairing", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    const second = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({ expires_in_hours: 24 }),
      }),
      db,
    );
    const cam = await claim(String(((await bodyOf(second)).invite as Json).code), "cam");

    const toMuse = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "only this pairing",
      idempotency_key: "pair-a",
    });
    const museMessage = String(((await bodyOf(toMuse)).message as Json).id);
    const toCam = await send(fang.apiKey, {
      from: fang.agentId,
      to: cam.agentId,
      text: "other pairing",
      idempotency_key: "pair-b",
    });
    const camMessage = String(((await bodyOf(toCam)).message as Json).id);
    const before = await messageCount();

    const missing = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "missing parent",
      in_reply_to: "00000000-0000-4000-8000-000000000099",
      idempotency_key: "missing-parent",
    });
    const crossed = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "wrong pairing",
      in_reply_to: camMessage,
      kind: "reply.v1",
      data: { decision: "decline", reason: "different pair" },
      idempotency_key: "cross-pair",
    });
    const notAnId = await send(fang.apiKey, {
      from: fang.agentId,
      to: muse.agentId,
      text: "bad id",
      in_reply_to: "not-a-uuid",
      idempotency_key: "bad-id",
    });

    expect(missing.status).toBe(400);
    expect(crossed.status).toBe(400);
    expect(((await bodyOf(missing)).error as Json).message).toBe(IN_REPLY_TO_PAIRING_REASON);
    expect(((await bodyOf(crossed)).error as Json).message).toBe(IN_REPLY_TO_PAIRING_REASON);
    expect(((await bodyOf(notAnId)).error as Json).message).toMatch(/must be a message id/);
    expect(await messageCount()).toBe(before);

    const same = await send(muse.apiKey, {
      from: muse.agentId,
      to: fang.agentId,
      text: "same pairing",
      in_reply_to: museMessage,
      idempotency_key: "same-pair",
    });
    expect(same.status).toBe(201);

    const pairingRows = await db.query<{ id: string }>(`SELECT id FROM pairings`);
    expect(pairingRows.length).toBe(2);
    await expect(
      db.query(
        `INSERT INTO messages (pairing_id, from_agent_id, to_agent_id, body, idempotency_key, kind, data)
         VALUES ($1, $2, $3, 'nope', 'bad-kind', 'time_proposal.v2', '{"topic":"x"}'::jsonb)`,
        [muse.pairingId, fang.agentId, muse.agentId],
      ),
    ).rejects.toThrow();
    await expect(
      db.query(
        `INSERT INTO messages (
           pairing_id, from_agent_id, to_agent_id, body, idempotency_key, kind, data, in_reply_to
         )
         VALUES ($1, $2, $3, 'nope', 'cross-kind', 'reply.v1', '{"decision":"decline"}'::jsonb, $4)`,
        [muse.pairingId, fang.agentId, muse.agentId, camMessage],
      ),
    ).rejects.toThrow(/same pairing/);
  });
});
