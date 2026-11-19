import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLAIM_REPLAY_WINDOW_MINUTES, openClaimReplay } from "@/lib/claim-replay";
import { sha256 } from "@/lib/secrets";
import {
  getInbox,
  getMe,
  getOneMessage,
  getOnePairing,
  getPairings,
  patchMe,
  postAck,
  postClaim,
  postInvite,
  postMessage,
} from "@/lib/bridge/handlers";
import type { Db } from "@/lib/db";
import { createTestDb } from "./db";

const TOKEN = "test-setup-token";

type Json = Record<string, unknown>;

let db: Db;
let close: () => Promise<void>;
const logs: string[] = [];
let originalLog: typeof console.log;

beforeEach(async () => {
  process.env.BRIDGE_SETUP_TOKEN = TOKEN;
  process.env.BRIDGE_PUBLIC_URL = "https://bridge.example";
  const created = await createTestDb();
  db = created.db;
  close = created.close;
  logs.length = 0;
  originalLog = console.log;
  console.log = (line?: unknown) => {
    logs.push(String(line));
  };
});

afterEach(async () => {
  console.log = originalLog;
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

async function bootstrap(label = "fang", extra: Json = {}) {
  const response = await postInvite(
    request("/api/invites", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bridge-setup-token": TOKEN,
      },
      body: JSON.stringify({
        label,
        display_name: label === "fang" ? "Fang" : label,
        vendor: "cursor",
        delivery_mode: "poll",
        ...extra,
      }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  const body = await bodyOf(response);
  const agent = body.agent as Json;
  const invite = body.invite as Json;
  return {
    apiKey: String(agent.api_key),
    agentId: String(agent.id),
    code: String(invite.code),
    url: String(invite.url),
    body,
  };
}

async function claim(code: string, label: string, extra: Json = {}) {
  const response = await postClaim(
    request("/api/invites/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        label,
        display_name: label,
        vendor: "muse",
        delivery_mode: "poll",
        idempotency_key: `claim-${label}-${Math.random().toString(36).slice(2)}`,
        ...extra,
      }),
    }),
    db,
  );
  const body = await bodyOf(response);
  return { response, body };
}

function auth(apiKey: string): HeadersInit {
  return { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
}

describe("pairing", () => {
  it("bootstraps an invite, claims it, and acks both sides", async () => {
    const fang = await bootstrap();
    expect(fang.url).toBe(`https://bridge.example/invite/${encodeURIComponent(fang.code)}`);
    expect(fang.apiKey.startsWith("brg_")).toBe(true);
    const storedKeys = await db.query<{ api_key_hash: string }>(`SELECT api_key_hash FROM agents`);
    expect(JSON.stringify(storedKeys)).not.toContain(fang.apiKey);
    expect(storedKeys.some((row) => row.api_key_hash === sha256(fang.apiKey))).toBe(true);

    const claimed = await claim(fang.code, "muse");
    expect(claimed.response.status).toBe(201);
    const museAgent = claimed.body.agent as Json;
    const pairing = claimed.body.pairing as Json;
    expect(pairing.status).toBe("pending_ack");
    expect(museAgent.api_key).not.toBe(fang.apiKey);

    const again = await claim(fang.code, "other");
    expect(again.response.status).toBe(409);

    const fangAck = await postAck(request(`/api/pairings/${pairing.id}/ack`, { method: "POST", headers: auth(fang.apiKey) }), db, String(pairing.id));
    expect((await bodyOf(fangAck)).pairing).toMatchObject({ status: "pending_ack", you_acked: true, peer_acked: false });

    const museAck = await postAck(
      request(`/api/pairings/${pairing.id}/complete`, { method: "POST", headers: auth(String(museAgent.api_key)) }),
      db,
      String(pairing.id),
    );
    expect((await bodyOf(museAck)).pairing).toMatchObject({ status: "paired", you_acked: true, peer_acked: true });
  });

  it("rejects a bad setup token and an expired invite", async () => {
    const denied = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: { "content-type": "application/json", "x-bridge-setup-token": "nope" },
        body: JSON.stringify({ label: "fang", display_name: "Fang" }),
      }),
      db,
    );
    expect(denied.status).toBe(401);

    const fang = await bootstrap();
    await db.query(`UPDATE invites SET expires_at = now() - interval '1 minute' WHERE code_hash = $1`, [sha256(fang.code)]);
    const expired = await claim(fang.code, "muse");
    expect(expired.response.status).toBe(410);
  });

  it("allows one open bootstrap when no setup token is configured", async () => {
    delete process.env.BRIDGE_SETUP_TOKEN;
    const first = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "fang", display_name: "Fang" }),
      }),
      db,
    );
    expect(first.status).toBe(201);
    const second = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "other", display_name: "Other" }),
      }),
      db,
    );
    expect(second.status).toBe(401);
  });
});

describe("messages and inbox", () => {
  it("sends, dedupes idempotency keys, and marks a poll delivered once", async () => {
    const fang = await bootstrap();
    const claimed = await claim(fang.code, "muse");
    const museKey = String((claimed.body.agent as Json).api_key);
    const museId = String((claimed.body.agent as Json).id);

    const sent = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: museId,
          text: "dinner at 7",
          json: { kind: "plan", when: "7" },
          idempotency_key: "msg-1",
          ts: "2026-10-01T12:00:00.000Z",
        }),
      }),
      db,
    );
    expect(sent.status).toBe(201);
    const sentBody = await bodyOf(sent);
    const message = sentBody.message as Json;
    expect(sentBody.idempotent_replay).toBe(false);
    expect((message.delivery as Json).status).toBe("pending");
    expect((message.delivery as Json).attempt_count).toBe(0);

    const replay = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: "fang",
          to: "muse",
          text: "dinner at 7",
          json: { when: "7", kind: "plan" },
          idempotency_key: "msg-1",
        }),
      }),
      db,
    );
    expect(replay.status).toBe(200);
    const replayBody = await bodyOf(replay);
    expect(replayBody.idempotent_replay).toBe(true);
    expect((replayBody.message as Json).id).toBe(message.id);

    const conflict = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: museId,
          text: "different",
          idempotency_key: "msg-1",
        }),
      }),
      db,
    );
    expect(conflict.status).toBe(409);

    const inbox = await getInbox(request("/api/inbox", { headers: auth(museKey) }), db);
    expect(inbox.status).toBe(200);
    const inboxBody = await bodyOf(inbox);
    const messages = inboxBody.messages as Json[];
    expect(messages).toHaveLength(1);
    expect(messages[0].text).toBe("dinner at 7");
    expect((messages[0].delivery as Json).status).toBe("delivered");
    expect((messages[0].delivery as Json).attempt_count).toBe(1);
    expect((messages[0].delivery as Json).mode).toBe("poll");

    const second = await getInbox(request("/api/inbox", { headers: auth(museKey) }), db);
    expect((await bodyOf(second)).messages).toEqual([]);

    const replayInbox = await getInbox(
      request(`/api/inbox?since=${encodeURIComponent("1970-01-01T00:00:00.000Z")}`, { headers: auth(museKey) }),
      db,
    );
    const replayed = (await bodyOf(replayInbox)).messages as Json[];
    expect(replayed).toHaveLength(1);
    expect((replayed[0].delivery as Json).attempt_count).toBe(1);

    const inspect = await getOneMessage(
      request(`/api/messages/${message.id}`, { headers: auth(fang.apiKey) }),
      db,
      String(message.id),
    );
    const inspectBody = await bodyOf(inspect);
    const attempts = (inspectBody.delivery as Json).attempts as Json[];
    expect(attempts).toHaveLength(1);
    expect(attempts[0].attempt_count).toBe(1);
    expect(attempts[0].status).toBe("delivered");
  });

  it("keeps a third friend from reading or receiving the other thread", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    const museKey = String((muse.body.agent as Json).api_key);

    const secondInvite = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({ expires_in_hours: 24 }),
      }),
      db,
    );
    const secondCode = String(((await bodyOf(secondInvite)).invite as Json).code);
    const cam = await claim(secondCode, "cam");
    const camKey = String((cam.body.agent as Json).api_key);
    const camId = String((cam.body.agent as Json).id);

    const toMuse = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: "muse",
          text: "only for muse",
          idempotency_key: "private-1",
        }),
      }),
      db,
    );
    expect(toMuse.status).toBe(201);
    const privateId = String(((await bodyOf(toMuse)).message as Json).id);

    const toCam = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: camId,
          text: "only for cam",
          idempotency_key: "private-2",
        }),
      }),
      db,
    );
    expect(toCam.status).toBe(201);

    const camInbox = await bodyOf(await getInbox(request("/api/inbox", { headers: auth(camKey) }), db));
    expect(JSON.stringify(camInbox)).not.toContain("only for muse");
    expect((camInbox.messages as Json[])[0].text).toBe("only for cam");

    const museInbox = await bodyOf(await getInbox(request("/api/inbox", { headers: auth(museKey) }), db));
    expect(JSON.stringify(museInbox)).not.toContain("only for cam");

    const stolen = await getOneMessage(request(`/api/messages/${privateId}`, { headers: auth(camKey) }), db, privateId);
    expect(stolen.status).toBe(404);
    expect(JSON.stringify(await bodyOf(stolen))).not.toContain("only for muse");

    const stranger = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(camKey),
        body: JSON.stringify({
          from: camId,
          to: "muse",
          text: "cam cannot reach muse",
          idempotency_key: "nope",
        }),
      }),
      db,
    );
    expect(stranger.status).toBe(403);

    const me = await bodyOf(await getMe(request("/api/me", { headers: auth(museKey) }), db));
    expect(JSON.stringify(me)).not.toContain(museKey);
    expect(JSON.stringify(me)).not.toContain(sha256(museKey));
  });

  it("does not call a webhook url and does not log secrets", async () => {
    const fang = await bootstrap();
    const claimed = await claim(fang.code, "muse", {
      delivery_mode: "webhook",
      webhook_url: "https://muse.example/hook",
    });
    expect(claimed.response.status).toBe(201);
    const museId = String((claimed.body.agent as Json).id);
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      throw new Error("network disabled");
    }) as typeof fetch;
    try {
      const sent = await postMessage(
        request("/api/messages", {
          method: "POST",
          headers: auth(fang.apiKey),
          body: JSON.stringify({
            from: fang.agentId,
            to: museId,
            text: "ping",
            idempotency_key: "hook-1",
          }),
        }),
        db,
      );
      expect(sent.status).toBe(201);
      expect(((await bodyOf(sent)).message as Json).delivery).toMatchObject({
        status: "pending",
        mode: "webhook",
        attempt_count: 0,
      });
    } finally {
      globalThis.fetch = original;
    }
    expect(calls).toEqual([]);

    const logged = logs.join("\n");
    expect(logged).not.toContain(fang.apiKey);
    expect(logged).not.toContain(fang.code);
    expect(logged).not.toContain("https://muse.example/hook");
    expect(logged).not.toContain("ping");
  });

  it("accepts Idempotency-Key as an alias for idempotency_key", async () => {
    const fang = await bootstrap();
    const claimed = await claim(fang.code, "muse");
    const museId = String((claimed.body.agent as Json).id);

    const headers = auth(fang.apiKey) as Record<string, string>;
    const sent = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: { ...headers, "Idempotency-Key": "hdr-1" },
        body: JSON.stringify({ from: fang.agentId, to: museId, text: "hello from header" }),
      }),
      db,
    );
    expect(sent.status).toBe(201);
    const sentBody = await bodyOf(sent);
    expect(sentBody.idempotent_replay).toBe(false);

    const both = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: { ...headers, "Idempotency-Key": "hdr-1" },
        body: JSON.stringify({
          from: fang.agentId,
          to: museId,
          text: "hello from header",
          idempotency_key: "hdr-1",
        }),
      }),
      db,
    );
    expect(both.status).toBe(200);
    const bothBody = await bodyOf(both);
    expect(bothBody.idempotent_replay).toBe(true);
    expect((bothBody.message as Json).id).toBe((sentBody.message as Json).id);

    const mismatch = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: { ...headers, "Idempotency-Key": "hdr-1" },
        body: JSON.stringify({
          from: fang.agentId,
          to: museId,
          text: "hello from header",
          idempotency_key: "other-key",
        }),
      }),
      db,
    );
    expect(mismatch.status).toBe(400);
    expect((await bodyOf(mismatch)).error).toMatchObject({
      code: "bad_request",
      message: "Idempotency-Key header does not match idempotency_key",
    });

    const rows = await db.query<{ count: number | string }>(`SELECT count(*)::int AS count FROM messages`);
    expect(Number(rows[0]?.count)).toBe(1);
  });
});

describe("claim idempotency", () => {
  const KEY = "claim.timeout/1";

  async function claimText(
    code: string,
    label: string,
    options: { key?: string; header?: string; omitKey?: boolean } = {},
  ) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (options.header) headers["Idempotency-Key"] = options.header;
    const payload: Json = {
      code,
      label,
      display_name: label,
      vendor: "muse",
      delivery_mode: "poll",
    };
    if (!options.omitKey && options.key !== undefined) payload.idempotency_key = options.key;
    const response = await postClaim(
      request("/api/invites/claim", { method: "POST", headers, body: JSON.stringify(payload) }),
      db,
    );
    const text = await response.text();
    return { response, text, body: JSON.parse(text) as Json };
  }

  async function secondCode(apiKey: string) {
    const response = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: auth(apiKey),
        body: JSON.stringify({ expires_in_hours: 24 }),
      }),
      db,
    );
    expect(response.status).toBe(201);
    return String(((await bodyOf(response)).invite as Json).code);
  }

  it("replays a timed-out claim inside the window, then rejects a late or mismatched retry", async () => {
    const migration = readFileSync("db/migrations/005_claim_replay.sql", "utf8");
    expect(migration).toContain(`interval '${CLAIM_REPLAY_WINDOW_MINUTES} minutes'`);

    const fang = await bootstrap();
    const otherCode = await secondCode(fang.apiKey);

    const missingKey = await claimText(otherCode, "cam", { omitKey: true });
    expect(missingKey.response.status).toBe(400);

    const headerMismatch = await claimText(otherCode, "cam", { key: "one", header: "two" });
    expect(headerMismatch.response.status).toBe(400);
    expect(headerMismatch.body.error).toMatchObject({
      code: "bad_request",
      message: "Idempotency-Key header does not match idempotency_key",
    });

    const first = await claimText(fang.code, "muse", { key: KEY });
    expect(first.response.status).toBe(201);
    const firstAgent = first.body.agent as Json;
    const apiKey = String(firstAgent.api_key);
    expect(apiKey.startsWith("brg_")).toBe(true);

    const retry = await postClaim(
      request(`/api/invites/${encodeURIComponent(fang.code)}/claim`, {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": KEY },
        body: JSON.stringify({
          label: "someone-else",
          display_name: "Someone Else",
          vendor: "muse",
          delivery_mode: "webhook",
          webhook_url: "https://example.test/hook",
        }),
      }),
      db,
      fang.code,
    );
    const retryText = await retry.text();
    expect(retry.status).toBe(201);
    expect(retryText).toBe(first.text);
    expect(retry.headers.get("content-type")).toBe(first.response.headers.get("content-type"));
    const retryBody = JSON.parse(retryText) as Json;
    expect((retryBody.agent as Json).id).toBe(firstAgent.id);
    expect((retryBody.agent as Json).api_key).toBe(apiKey);
    const me = await getMe(request("/api/me", { headers: auth(apiKey) }), db);
    expect(me.status).toBe(200);
    expect(((await bodyOf(me)).agent as Json).id).toBe(firstAgent.id);

    const agents = await db.query<{ count: number | string }>(`SELECT count(*)::int AS count FROM agents`);
    expect(Number(agents[0]?.count)).toBe(2);

    const stored = await db.query<{
      idempotency_key_hash: string;
      ciphertext: string;
      nonce: string;
      code_hash: string;
    }>(`SELECT idempotency_key_hash, ciphertext, nonce, code_hash FROM claim_replays`);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.idempotency_key_hash).toBe(sha256(KEY));
    expect(stored[0]?.code_hash).toBe(sha256(fang.code));
    expect(JSON.stringify(stored)).not.toContain(KEY);
    expect(JSON.stringify(stored)).not.toContain(apiKey);
    expect(openClaimReplay(String(stored[0]?.nonce), String(stored[0]?.ciphertext), KEY, sha256(fang.code))).toBe(
      first.text,
    );
    expect(logs.join("\n")).not.toContain(KEY);
    expect(logs.join("\n")).not.toContain(apiKey);

    const otherKey = await claimText(fang.code, "muse", { key: "different-key" });
    expect(otherKey.response.status).toBe(409);
    expect(otherKey.text).not.toContain(apiKey);

    const mismatched = await claimText(otherCode, "cam", { key: KEY });
    expect(mismatched.response.status).toBe(409);
    expect(mismatched.body.error).toMatchObject({
      code: "conflict",
      message: "idempotency_key was already used for a different invite code",
    });
    expect(mismatched.text).not.toContain(apiKey);
    const otherInvite = await db.query<{ claimed_at: string | null }>(
      `SELECT claimed_at FROM invites WHERE code_hash = $1`,
      [sha256(otherCode)],
    );
    expect(otherInvite[0]?.claimed_at ?? null).toBeNull();

    await db.query(`UPDATE claim_replays SET expires_at = now() - interval '1 minute'`);
    const late = await claimText(fang.code, "muse", { key: KEY });
    expect(late.response.status).toBe(409);
    expect(late.body.error).toMatchObject({ code: "conflict", message: "Invite has already been claimed" });
    expect(late.text).not.toContain(apiKey);
    const left = await db.query(`SELECT idempotency_key_hash FROM claim_replays`);
    expect(left).toHaveLength(0);

    const reused = await claimText(otherCode, "cam", { key: KEY });
    expect(reused.response.status).toBe(201);
    expect((reused.body.agent as Json).id).not.toBe(firstAgent.id);
    expect((reused.body.agent as Json).api_key).not.toBe(apiKey);
    expect(logs.join("\n")).not.toContain(KEY);
  });
});

function stamp(value: unknown): string | null {
  if (value == null) return null;
  return new Date(String(value)).toISOString();
}

describe("auto-ack on send", () => {
  it("acks the sender on a new message and leaves an idempotent replay unchanged", async () => {
    const fang = await bootstrap();
    const claimed = await claim(fang.code, "muse");
    const museKey = String((claimed.body.agent as Json).api_key);
    const museId = String((claimed.body.agent as Json).id);
    const pairingId = String((claimed.body.pairing as Json).id);

    const sent = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: museId,
          text: "connected",
          idempotency_key: "ack-send-1",
        }),
      }),
      db,
    );
    expect(sent.status).toBe(201);
    const fangView = await bodyOf(
      await getOnePairing(request(`/api/pairings/${pairingId}`, { headers: auth(fang.apiKey) }), db, pairingId),
    );
    expect(fangView.pairing).toMatchObject({ status: "pending_ack", you_acked: true, peer_acked: false });

    const before = await db.query<{ a_acked_at: Date | string | null; b_acked_at: Date | string | null; status: string; paired_at: Date | string | null }>(
      `SELECT status, a_acked_at, b_acked_at, paired_at FROM pairings WHERE id = $1`,
      [pairingId],
    );

    const replay = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: museId,
          text: "connected",
          idempotency_key: "ack-send-1",
        }),
      }),
      db,
    );
    expect(replay.status).toBe(200);
    expect((await bodyOf(replay)).idempotent_replay).toBe(true);
    const afterReplay = await db.query<{ a_acked_at: Date | string | null; b_acked_at: Date | string | null; status: string; paired_at: Date | string | null }>(
      `SELECT status, a_acked_at, b_acked_at, paired_at FROM pairings WHERE id = $1`,
      [pairingId],
    );
    expect(afterReplay[0]?.status).toBe(before[0]?.status);
    expect(stamp(afterReplay[0]?.a_acked_at)).toBe(stamp(before[0]?.a_acked_at));
    expect(stamp(afterReplay[0]?.b_acked_at)).toBe(stamp(before[0]?.b_acked_at));
    expect(stamp(afterReplay[0]?.paired_at)).toBe(stamp(before[0]?.paired_at));

    const peerSent = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(museKey),
        body: JSON.stringify({
          from: museId,
          to: fang.agentId,
          text: "ack from the other side",
          idempotency_key: "ack-send-2",
        }),
      }),
      db,
    );
    expect(peerSent.status).toBe(201);
    const museView = await bodyOf(
      await getOnePairing(request(`/api/pairings/${pairingId}`, { headers: auth(museKey) }), db, pairingId),
    );
    expect(museView.pairing).toMatchObject({ status: "paired", you_acked: true, peer_acked: true });

    const paired = await db.query<{ paired_at: Date | string | null; a_acked_at: Date | string | null; b_acked_at: Date | string | null }>(
      `SELECT a_acked_at, b_acked_at, paired_at FROM pairings WHERE id = $1`,
      [pairingId],
    );
    const replayPeer = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(museKey),
        body: JSON.stringify({
          from: museId,
          to: fang.agentId,
          text: "ack from the other side",
          idempotency_key: "ack-send-2",
        }),
      }),
      db,
    );
    expect(replayPeer.status).toBe(200);
    const pairedAgain = await db.query<{ paired_at: Date | string | null; a_acked_at: Date | string | null; b_acked_at: Date | string | null }>(
      `SELECT a_acked_at, b_acked_at, paired_at FROM pairings WHERE id = $1`,
      [pairingId],
    );
    expect(stamp(pairedAgain[0]?.paired_at)).toBe(stamp(paired[0]?.paired_at));
    expect(stamp(pairedAgain[0]?.a_acked_at)).toBe(stamp(paired[0]?.a_acked_at));
    expect(stamp(pairedAgain[0]?.b_acked_at)).toBe(stamp(paired[0]?.b_acked_at));

    const explicit = await postAck(
      request(`/api/pairings/${pairingId}/ack`, { method: "POST", headers: auth(fang.apiKey) }),
      db,
      pairingId,
    );
    expect(explicit.status).toBe(200);
    expect((await bodyOf(explicit)).pairing).toMatchObject({ status: "paired", you_acked: true, peer_acked: true });
    const afterExplicit = await db.query<{ a_acked_at: Date | string | null; b_acked_at: Date | string | null }>(
      `SELECT a_acked_at, b_acked_at FROM pairings WHERE id = $1`,
      [pairingId],
    );
    expect(stamp(afterExplicit[0]?.a_acked_at)).toBe(stamp(paired[0]?.a_acked_at));
    expect(stamp(afterExplicit[0]?.b_acked_at)).toBe(stamp(paired[0]?.b_acked_at));
  });
});

describe("delivery next_steps", () => {
  it("tells a poll agent to schedule a poll until GET /api/inbox has run", async () => {
    const fang = await bootstrap();
    expect(fang.body.next_steps).toEqual([
      {
        code: "poll_not_run",
        detail: expect.stringMatching(/cursored GET \/api\/inbox/),
      },
    ]);
    expect(JSON.stringify(fang.body.next_steps)).toMatch(/selftest/i);
    expect(JSON.stringify(fang.body.next_steps)).toMatch(/background poller/);

    const before = await bodyOf(await getMe(request("/api/me", { headers: auth(fang.apiKey) }), db));
    expect(before.next_steps).toEqual(fang.body.next_steps);

    const claimed = await claim(fang.code, "muse");
    expect(claimed.response.status).toBe(201);
    expect(claimed.body.next_steps).toEqual(fang.body.next_steps);

    const polled = await getInbox(request("/api/inbox", { headers: auth(fang.apiKey) }), db);
    expect(polled.status).toBe(200);
    const ready = await bodyOf(await getMe(request("/api/me", { headers: auth(fang.apiKey) }), db));
    expect(ready).not.toHaveProperty("next_steps");

    const later = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({ expires_in_hours: 24 }),
      }),
      db,
    );
    expect(later.status).toBe(201);
    const laterBody = await bodyOf(later);
    expect(laterBody).not.toHaveProperty("next_steps");
    const webhookClaim = await claim(String((laterBody.invite as Json).code), "hook", {
      delivery_mode: "webhook",
      webhook_url: "https://hook.example/wake",
    });
    expect(webhookClaim.response.status).toBe(201);
    expect(webhookClaim.body.next_steps).toEqual([
      { code: "webhook_incomplete", detail: expect.stringMatching(/webhook_url and webhook_auth/) },
    ]);

    const chosen = await db.query<{ delivery_chosen: boolean }>(
      `SELECT delivery_chosen FROM agents WHERE id = $1`,
      [fang.agentId],
    );
    expect(chosen[0]?.delivery_chosen).toBe(true);
  });

  it("keeps an omitted delivery_mode on poll and asks the agent to choose", async () => {
    const fang = await bootstrap();
    const claimed = await claim(fang.code, "peer", { delivery_mode: undefined, vendor: "grok-bot" });
    expect(claimed.response.status).toBe(201);
    expect((claimed.body.agent as Json).delivery_mode).toBe("poll");
    expect((claimed.body.agent as Json).vendor).toBe("grok-bot");
    expect(claimed.body.next_steps).toEqual([
      { code: "delivery_not_chosen", detail: expect.stringMatching(/PATCH \/api\/me/) },
    ]);
    expect(JSON.stringify(claimed.body.next_steps)).toMatch(/stays poll/);
    expect(JSON.stringify(claimed.body.next_steps)).toMatch(/no webhook is called/);

    const stored = await db.query<{ delivery_mode: string; delivery_chosen: boolean; vendor: string }>(
      `SELECT delivery_mode, delivery_chosen, vendor FROM agents WHERE label = 'peer'`,
    );
    expect(stored).toEqual([{ delivery_mode: "poll", delivery_chosen: false, vendor: "grok-bot" }]);

    const peerKey = String((claimed.body.agent as Json).api_key);
    const me = await bodyOf(await getMe(request("/api/me", { headers: auth(peerKey) }), db));
    expect(me.next_steps).toEqual(claimed.body.next_steps);
    expect((me.agent as Json).delivery_mode).toBe("poll");

    const sent = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: String((claimed.body.agent as Json).id),
          text: "hello",
          idempotency_key: "omit-mode-1",
        }),
      }),
      db,
    );
    expect(sent.status).toBe(201);
    const outbox = await db.query(`SELECT id FROM webhook_outbox`);
    expect(outbox).toEqual([]);

    const inbox = await getInbox(request("/api/inbox", { headers: auth(peerKey) }), db);
    expect(inbox.status).toBe(200);
    const inboxBody = await bodyOf(inbox);
    expect(inboxBody.messages).toHaveLength(1);

    const afterPoll = await bodyOf(await getMe(request("/api/me", { headers: auth(peerKey) }), db));
    expect(afterPoll.next_steps).toEqual(claimed.body.next_steps);

    const urlOnly = await patchMe(
      request("/api/me", {
        method: "PATCH",
        headers: auth(peerKey),
        body: JSON.stringify({ webhook_url: "https://hook.example/wake" }),
      }),
      db,
    );
    expect(urlOnly.status).toBe(200);
    const still = await bodyOf(await getMe(request("/api/me", { headers: auth(peerKey) }), db));
    expect(still.next_steps).toEqual(claimed.body.next_steps);
    expect((still.agent as Json).delivery_mode).toBe("poll");

    const asPoll = await patchMe(
      request("/api/me", {
        method: "PATCH",
        headers: auth(peerKey),
        body: JSON.stringify({ delivery_mode: "poll" }),
      }),
      db,
    );
    expect(asPoll.status).toBe(200);
    const polledChoice = await bodyOf(await getMe(request("/api/me", { headers: auth(peerKey) }), db));
    expect(polledChoice).not.toHaveProperty("next_steps");

    const fangPairings = await bodyOf(await getPairings(request("/api/pairings", { headers: auth(fang.apiKey) }), db));
    const pairings = fangPairings.pairings as Json[];
    expect((pairings[0]?.peer as Json).vendor).toBe("grok-bot");
  });

  it("replays an omitted delivery_mode claim without applying a later mode", async () => {
    const fang = await bootstrap();
    const key = "claim-omit-replay";
    const first = await claim(fang.code, "peer", { delivery_mode: undefined, idempotency_key: key });
    expect(first.response.status).toBe(201);
    const again = await claim(fang.code, "peer", {
      delivery_mode: "webhook",
      webhook_url: "https://hook.example/wake",
      idempotency_key: key,
    });
    expect(again.response.status).toBe(201);
    expect(again.body.agent).toMatchObject({ api_key: (first.body.agent as Json).api_key, delivery_mode: "poll" });
    expect(again.body.next_steps).toEqual(first.body.next_steps);
    const row = await db.query<{ delivery_mode: string; delivery_chosen: boolean }>(
      `SELECT delivery_mode, delivery_chosen FROM agents WHERE label = 'peer'`,
    );
    expect(row).toEqual([{ delivery_mode: "poll", delivery_chosen: false }]);
  });

  it("turns delivery_not_chosen into a configured webhook", async () => {
    const fang = await bootstrap();
    const claimed = await claim(fang.code, "peer", { delivery_mode: undefined, vendor: undefined });
    expect((claimed.body.agent as Json).vendor).toBeNull();
    const peerKey = String((claimed.body.agent as Json).api_key);
    const saved = await patchMe(
      request("/api/me", {
        method: "PATCH",
        headers: auth(peerKey),
        body: JSON.stringify({
          delivery_mode: "webhook",
          webhook_url: "https://hook.example/wake",
          webhook_auth: "receiver-secret",
        }),
      }),
      db,
    );
    expect(saved.status).toBe(200);
    expect(JSON.stringify(await bodyOf(saved))).not.toContain("receiver-secret");
    const ready = await bodyOf(await getMe(request("/api/me", { headers: auth(peerKey) }), db));
    expect(ready).not.toHaveProperty("next_steps");
    expect((ready.agent as Json).delivery_mode).toBe("webhook");
    const row = await db.query<{ delivery_chosen: boolean }>(
      `SELECT delivery_chosen FROM agents WHERE label = 'peer'`,
    );
    expect(row[0]?.delivery_chosen).toBe(true);

    const fangPairings = await bodyOf(await getPairings(request("/api/pairings", { headers: auth(fang.apiKey) }), db));
    const pairings = fangPairings.pairings as Json[];
    expect((pairings[0]?.peer as Json).vendor).toBeNull();
  });

  it("marks a first agent that omits delivery_mode as not chosen", async () => {
    const response = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: { "content-type": "application/json", "x-bridge-setup-token": TOKEN },
        body: JSON.stringify({ label: "fang", display_name: "Fang" }),
      }),
      db,
    );
    expect(response.status).toBe(201);
    const body = await bodyOf(response);
    expect((body.agent as Json).delivery_mode).toBe("poll");
    expect(body.next_steps).toEqual([
      { code: "delivery_not_chosen", detail: expect.stringMatching(/PATCH \/api\/me/) },
    ]);
  });

  it("tells a webhook agent to finish the URL and secret, then omits the hint", async () => {
    const fang = await bootstrap("owner", {
      delivery_mode: "webhook",
      webhook_url: "https://owner.example/hook",
    });
    const steps = fang.body.next_steps as Json[];
    expect(steps).toEqual([
      { code: "webhook_incomplete", detail: expect.stringMatching(/webhook_url and webhook_auth/) },
    ]);
    expect(String(steps[0]?.detail)).toMatch(/selftest/i);

    const me = await bodyOf(await getMe(request("/api/me", { headers: auth(fang.apiKey) }), db));
    expect(me.next_steps).toEqual(steps);
    expect(me.agent).not.toHaveProperty("webhook_auth");

    const saved = await patchMe(
      request("/api/me", {
        method: "PATCH",
        headers: auth(fang.apiKey),
        body: JSON.stringify({ webhook_auth: "receiver-secret" }),
      }),
      db,
    );
    expect(saved.status).toBe(200);
    expect(JSON.stringify(await bodyOf(saved))).not.toContain("receiver-secret");
    const ready = await bodyOf(await getMe(request("/api/me", { headers: auth(fang.apiKey) }), db));
    expect(ready).not.toHaveProperty("next_steps");
    expect((ready.agent as Json).webhook_auth_set).toBe(true);
  });
});
