import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getHealth, getInbox, getMe, getOneMessage, getWebhookSweep, patchMe, postAck, postClaim, postInvite, postMessage } from "@/lib/bridge/handlers";
import { debugCounts } from "@/lib/bridge/store";
import { scheduleWebhookSweep } from "@/lib/bridge/webhook";
import type { Db } from "@/lib/db";
import { createTestDb } from "./db";

const TOKEN = "test-setup-token";
const SECRET = "whsec_DoNotEchoThisKey";
const TEXT = "pairing confirmation body";

type Json = Record<string, unknown>;
type Hit = { url: string; headers: Headers; body: string };

let db: Db;
let close: () => Promise<void>;
const logs: string[] = [];
let originalLog: typeof console.log;
let originalFetch: typeof fetch;
let hits: Hit[];

beforeEach(async () => {
  process.env.BRIDGE_SETUP_TOKEN = TOKEN;
  process.env.BRIDGE_PUBLIC_URL = "https://bridge.example";
  delete process.env.CRON_SECRET;
  const created = await createTestDb();
  db = created.db;
  close = created.close;
  logs.length = 0;
  originalLog = console.log;
  console.log = (line?: unknown) => {
    logs.push(String(line));
  };
  originalFetch = globalThis.fetch;
  hits = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    hits.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: String(init?.body ?? ""),
    });
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
});

afterEach(async () => {
  console.log = originalLog;
  globalThis.fetch = originalFetch;
  delete process.env.BRIDGE_SETUP_TOKEN;
  delete process.env.BRIDGE_PUBLIC_URL;
  delete process.env.CRON_SECRET;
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
        vendor: "muse",
        delivery_mode: "poll",
        idempotency_key: `claim-${label}-${Math.random().toString(36).slice(2)}`,
      }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  const body = await bodyOf(response);
  const agent = body.agent as Json;
  const pairing = body.pairing as Json;
  return { apiKey: String(agent.api_key), agentId: String(agent.id), pairingId: String(pairing.id) };
}

async function patchDelivery(apiKey: string, body: Json) {
  return patchMe(
    request("/api/me", { method: "PATCH", headers: auth(apiKey), body: JSON.stringify(body) }),
    db,
  );
}

async function enableWebhook(apiKey: string, url: string, key = SECRET) {
  const response = await patchDelivery(apiKey, {
    delivery_mode: "webhook",
    webhook_url: url,
    webhook_auth: key,
  });
  expect(response.status).toBe(200);
  return response;
}

async function send(apiKey: string, from: string, to: string, idempotencyKey: string, text = TEXT) {
  return postMessage(
    request("/api/messages", {
      method: "POST",
      headers: auth(apiKey),
      body: JSON.stringify({ from, to, text, idempotency_key: idempotencyKey }),
    }),
    db,
  );
}

async function outbox() {
  return db.query<{
    id: string;
    event_type: string;
    status: string;
    attempt_count: number;
    last_error: string | null;
    message_id: string;
    agent_id: string;
    later: boolean;
  }>(
    `SELECT id::text, event_type, status, attempt_count, last_error, message_id::text, agent_id::text,
            next_attempt_at > now() AS later
     FROM webhook_outbox
     ORDER BY created_at ASC, event_type ASC`,
  );
}

function assertPayload(hit: Hit, type: string, forbidden: string[]) {
  const parsed = JSON.parse(hit.body) as Record<string, unknown>;
  expect(Object.keys(parsed).sort()).toEqual(["event_id", "message_id", "occurred_at", "pairing_id", "type"]);
  expect(parsed.type).toBe(type);
  expect(hit.headers.get("content-type")).toBe("application/json");
  expect(hit.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
  expect(hit.headers.get("authorization")).not.toMatch(/\s$/);
  const raw = `${hit.body}\n${hit.url}`;
  for (const secret of forbidden) expect(raw).not.toContain(secret);
  expect(hit.body).not.toContain(SECRET);
}

describe("delivery settings", () => {
  it("sets and reads webhook mode without echoing the key", async () => {
    const fang = await bootstrap();
    const missing = await patchDelivery(fang.apiKey, {
      delivery_mode: "webhook",
      webhook_url: "http://insecure.example/hook",
      webhook_auth: `${SECRET}\n`,
    });
    expect(missing.status).toBe(400);
    expect(JSON.stringify(await bodyOf(missing))).not.toContain(SECRET);

    const saved = await enableWebhook(fang.apiKey, "https://fang.example/hook", `${SECRET}\n`);
    const savedBody = await bodyOf(saved);
    const agent = savedBody.agent as Json;
    expect(agent.delivery_mode).toBe("webhook");
    expect(agent.webhook_url).toBe("https://fang.example/hook");
    expect(agent.webhook_auth_set).toBe(true);
    expect(agent).not.toHaveProperty("webhook_auth");
    expect(JSON.stringify(savedBody)).not.toContain(SECRET);

    const stored = await db.query<{ webhook_auth: string }>(`SELECT webhook_auth FROM agents WHERE id = $1`, [fang.agentId]);
    expect(stored[0]?.webhook_auth).toBe(SECRET);

    const me = await bodyOf(await getMe(request("/api/me", { headers: auth(fang.apiKey) }), db));
    expect((me.agent as Json).webhook_auth_set).toBe(true);
    expect(me.agent).not.toHaveProperty("webhook_auth");
    expect(JSON.stringify(me)).not.toContain(SECRET);
    expect(logs.join("\n")).not.toContain(SECRET);

    const back = await patchDelivery(fang.apiKey, { delivery_mode: "poll" });
    expect(back.status).toBe(200);
    const polled = await bodyOf(back);
    expect((polled.agent as Json).delivery_mode).toBe("poll");
    expect((polled.agent as Json).webhook_auth_set).toBe(true);
    expect(JSON.stringify(polled)).not.toContain(SECRET);

    const restored = await patchDelivery(fang.apiKey, { delivery_mode: "webhook" });
    expect(restored.status).toBe(200);
    const restoredBody = await bodyOf(restored);
    expect((restoredBody.agent as Json).delivery_mode).toBe("webhook");
    expect(restoredBody.agent).not.toHaveProperty("webhook_auth");
    expect(JSON.stringify(restoredBody)).not.toContain(SECRET);
    const off = await patchDelivery(fang.apiKey, { delivery_mode: "poll" });
    expect(off.status).toBe(200);

    const muse = await claim(fang.code, "muse");
    const sent = await send(muse.apiKey, muse.agentId, fang.agentId, "confirm-while-poll");
    expect(sent.status).toBe(201);
    expect(await outbox()).toEqual([]);
    const inbox = await bodyOf(await getInbox(request("/api/inbox", { headers: auth(fang.apiKey) }), db));
    expect((inbox.messages as Json[])[0]?.text).toBe(TEXT);
  });
});

describe("webhook wakes", () => {
  it("fires message.received once for a new inbox message, including a pairing confirmation", async () => {
    const fang = await bootstrap();
    await enableWebhook(fang.apiKey, "https://fang.example/hook");
    const muse = await claim(fang.code, "muse");
    const sent = await send(muse.apiKey, muse.agentId, fang.agentId, "muse-connect");
    expect(sent.status).toBe(201);
    const messageId = String(((await bodyOf(sent)).message as Json).id);

    let rows = await outbox();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ event_type: "message.received", agent_id: fang.agentId, message_id: messageId, status: "pending" });

    const pending = await db.query<{ status: string }>(
      `SELECT status FROM delivery_attempts WHERE message_id = $1`,
      [messageId],
    );
    expect(pending[0]?.status).toBe("pending");

    await import("@/lib/bridge/webhook").then(({ sweepWebhookOutbox }) =>
      sweepWebhookOutbox(db, { limit: 10, maxHttpCalls: 10, backoffMs: [0, 0] }),
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.url).toBe("https://fang.example/hook");
    assertPayload(hits[0]!, "message.received", [TEXT, fang.apiKey, muse.apiKey]);
    expect(JSON.parse(hits[0]!.body).message_id).toBe(messageId);

    rows = await outbox();
    expect(rows[0]?.status).toBe("delivered");
    const stillPending = await db.query<{ status: string }>(
      `SELECT status FROM delivery_attempts WHERE message_id = $1`,
      [messageId],
    );
    expect(stillPending[0]?.status).toBe("pending");

    await import("@/lib/bridge/webhook").then(({ sweepWebhookOutbox }) =>
      sweepWebhookOutbox(db, { limit: 10, maxHttpCalls: 10, backoffMs: [0, 0] }),
    );
    expect(hits).toHaveLength(1);

    const inbox = await bodyOf(await getInbox(request("/api/inbox", { headers: auth(fang.apiKey) }), db));
    expect((inbox.messages as Json[])[0]?.text).toBe(TEXT);
    expect(logs.join("\n")).not.toContain(SECRET);
    expect(logs.join("\n")).not.toContain(TEXT);
  });

  it("fires message.delivered once when the peer fetches, and not for the sender's own send", async () => {
    const fang = await bootstrap();
    await enableWebhook(fang.apiKey, "https://fang.example/hook");
    const muse = await claim(fang.code, "muse");
    await enableWebhook(muse.apiKey, "https://muse.example/hook");

    const sent = await send(fang.apiKey, fang.agentId, muse.agentId, "fang-to-muse");
    expect(sent.status).toBe(201);
    const replay = await send(fang.apiKey, fang.agentId, muse.agentId, "fang-to-muse");
    expect(replay.status).toBe(200);
    const messageId = String(((await bodyOf(sent)).message as Json).id);

    let rows = await outbox();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ event_type: "message.received", agent_id: muse.agentId });

    const { sweepWebhookOutbox } = await import("@/lib/bridge/webhook");
    await sweepWebhookOutbox(db, { limit: 10, maxHttpCalls: 10, backoffMs: [0, 0] });
    expect(hits.map((hit) => hit.url)).toEqual(["https://muse.example/hook"]);
    assertPayload(hits[0]!, "message.received", [TEXT, fang.apiKey, muse.apiKey]);

    await sweepWebhookOutbox(db, { limit: 10, maxHttpCalls: 10, backoffMs: [0, 0] });
    expect(hits).toHaveLength(1);

    const inbox = await getInbox(request("/api/inbox", { headers: auth(muse.apiKey) }), db);
    expect(inbox.status).toBe(200);
    await sweepWebhookOutbox(db, { limit: 10, maxHttpCalls: 10, backoffMs: [0, 0] });
    expect(hits.map((hit) => hit.url)).toEqual(["https://muse.example/hook", "https://fang.example/hook"]);
    assertPayload(hits[1]!, "message.delivered", [TEXT, fang.apiKey, muse.apiKey]);
    expect(JSON.parse(hits[1]!.body).message_id).toBe(messageId);
    expect(JSON.parse(hits[0]!.body).event_id).not.toBe(JSON.parse(hits[1]!.body).event_id);

    await sweepWebhookOutbox(db, { limit: 10, maxHttpCalls: 10, backoffMs: [0, 0] });
    expect(hits).toHaveLength(2);
    rows = await outbox();
    expect(rows.map((row) => row.event_type).sort()).toEqual(["message.delivered", "message.received"]);
    expect(rows.every((row) => row.status === "delivered")).toBe(true);
  });

  it("does not wake on invite, claim, ack, health, or the sender's own send", async () => {
    const fang = await bootstrap();
    await enableWebhook(fang.apiKey, "https://fang.example/hook");
    const extra = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({ expires_in_hours: 24 }),
      }),
      db,
    );
    expect(extra.status).toBe(201);
    const muse = await claim(fang.code, "muse");
    const ackFang = await postAck(request(`/api/pairings/${muse.pairingId}/ack`, { method: "POST", headers: auth(fang.apiKey) }), db, muse.pairingId);
    const ackMuse = await postAck(request(`/api/pairings/${muse.pairingId}/ack`, { method: "POST", headers: auth(muse.apiKey) }), db, muse.pairingId);
    expect(ackFang.status).toBe(200);
    expect(ackMuse.status).toBe(200);
    const health = await getHealth(db);
    expect(health.status).toBe(200);

    const sent = await send(fang.apiKey, fang.agentId, muse.agentId, "own-send");
    expect(sent.status).toBe(201);
    expect(await outbox()).toEqual([]);

    const { sweepWebhookOutbox } = await import("@/lib/bridge/webhook");
    await sweepWebhookOutbox(db, { limit: 10, maxHttpCalls: 10, backoffMs: [0, 0] });
    expect(hits).toEqual([]);
    expect(scheduleWebhookSweep(db)).toBeUndefined();
  });

  it("keeps the message in the inbox and schedules a retry when the wake fails", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    await enableWebhook(muse.apiKey, "https://muse.example/hook");
    const sent = await send(fang.apiKey, fang.agentId, muse.agentId, "needs-retry", TEXT);
    const messageId = String(((await bodyOf(sent)).message as Json).id);

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      hits.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: String(init?.body ?? ""),
      });
      return new Response(SECRET, { status: 500 });
    }) as typeof fetch;

    const { sweepWebhookOutbox } = await import("@/lib/bridge/webhook");
    const first = await sweepWebhookOutbox(db, { limit: 10, maxHttpCalls: 10, backoffMs: [0, 0] });
    expect(first.retrying).toBe(1);
    expect(hits).toHaveLength(3);
    const eventId = JSON.parse(hits[0]!.body).event_id;
    for (const hit of hits) {
      assertPayload(hit, "message.received", [TEXT, fang.apiKey, muse.apiKey]);
      expect(JSON.parse(hit.body).event_id).toBe(eventId);
    }

    const rows = await outbox();
    expect(rows[0]).toMatchObject({ status: "pending", attempt_count: 3, last_error: "HTTP 500", later: true });
    expect(rows[0]?.last_error).not.toContain(SECRET);

    const delivery = await db.query<{ status: string; body: string }>(
      `SELECT d.status, m.body FROM messages m JOIN delivery_attempts d ON d.message_id = m.id WHERE m.id = $1`,
      [messageId],
    );
    expect(delivery[0]).toMatchObject({ status: "pending", body: TEXT });

    const before = hits.length;
    await sweepWebhookOutbox(db, { limit: 10, maxHttpCalls: 10, backoffMs: [0, 0] });
    expect(hits).toHaveLength(before);

    await db.query(`UPDATE webhook_outbox SET next_attempt_at = now() - interval '1 second' WHERE message_id = $1`, [messageId]);
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      hits.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: String(init?.body ?? ""),
      });
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    const second = await sweepWebhookOutbox(db, { limit: 10, maxHttpCalls: 10, backoffMs: [0, 0] });
    expect(second.delivered).toBe(1);
    expect(hits).toHaveLength(before + 1);
    expect(JSON.parse(hits.at(-1)!.body).event_id).toBe(eventId);

    const afterRetry = await db.query<{ status: string }>(
      `SELECT status FROM delivery_attempts WHERE message_id = $1`,
      [messageId],
    );
    expect(afterRetry[0]?.status).toBe("pending");
    const read = await getOneMessage(request(`/api/messages/${messageId}`, { headers: auth(muse.apiKey) }), db, messageId);
    const readBody = await bodyOf(read);
    expect((readBody.message as Json).text).toBe(TEXT);
    expect((readBody.message as Json).delivery).toMatchObject({ status: "pending" });

    const inbox = await bodyOf(await getInbox(request("/api/inbox", { headers: auth(muse.apiKey) }), db));
    expect((inbox.messages as Json[])[0]?.text).toBe(TEXT);
    expect(logs.join("\n")).not.toContain(SECRET);
    expect(logs.join("\n")).not.toContain(TEXT);

    const counts = await debugCounts(db);
    expect(counts.outbox.delivered).toBe(1);
    expect(JSON.stringify(counts)).not.toContain("https://");
    expect(JSON.stringify(counts)).not.toContain(SECRET);
  });

  it("strips a trailing newline from the stored bearer key before sending", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    await enableWebhook(muse.apiKey, "https://muse.example/hook");
    await db.query(`UPDATE agents SET webhook_auth = $2 WHERE id = $1`, [muse.agentId, `${SECRET}\n`]);
    await send(fang.apiKey, fang.agentId, muse.agentId, "newline-key");
    const { sweepWebhookOutbox } = await import("@/lib/bridge/webhook");
    await sweepWebhookOutbox(db, { limit: 5, maxHttpCalls: 5, backoffMs: [0, 0] });
    expect(hits[0]?.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
  });
});

describe("webhook give-up", () => {
  it("marks the wake failed after the attempt cap and still leaves the inbox", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    await enableWebhook(muse.apiKey, "https://muse.example/hook");
    const sent = await send(fang.apiKey, fang.agentId, muse.agentId, "cap");
    const messageId = String(((await bodyOf(sent)).message as Json).id);
    await db.query(
      `UPDATE webhook_outbox SET attempt_count = 7, next_attempt_at = now() - interval '1 second' WHERE message_id = $1`,
      [messageId],
    );
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      hits.push({ url: String(input), headers: new Headers(init?.headers), body: String(init?.body ?? "") });
      return new Response("no", { status: 500 });
    }) as typeof fetch;
    const { sweepWebhookOutbox } = await import("@/lib/bridge/webhook");
    const result = await sweepWebhookOutbox(db, { limit: 5, maxHttpCalls: 5, backoffMs: [0, 0] });
    expect(result.failed).toBe(1);
    expect(hits).toHaveLength(1);
    const rows = await outbox();
    expect(rows[0]).toMatchObject({ status: "failed", attempt_count: 8, last_error: "HTTP 500" });
    const inbox = await bodyOf(await getInbox(request("/api/inbox", { headers: auth(muse.apiKey) }), db));
    expect((inbox.messages as Json[])[0]?.text).toBe(TEXT);
  });
});

describe("cron sweep", () => {
  it("rejects a missing secret and sweeps when the secret matches", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    await enableWebhook(muse.apiKey, "https://muse.example/hook");
    await send(fang.apiKey, fang.agentId, muse.agentId, "cron-1");

    const denied = await getWebhookSweep(request("/api/cron/webhook-sweep"), db);
    expect(denied.status).toBe(401);
    expect(hits).toEqual([]);

    process.env.CRON_SECRET = "cron-secret\n";
    const wrong = await getWebhookSweep(
      request("/api/cron/webhook-sweep", { headers: { authorization: "Bearer other" } }),
      db,
    );
    expect(wrong.status).toBe(401);
    expect(hits).toEqual([]);

    const ok = await getWebhookSweep(
      request("/api/cron/webhook-sweep", { headers: { authorization: "Bearer cron-secret\n" } }),
      db,
    );
    expect(ok.status).toBe(200);
    const body = await bodyOf(ok);
    expect(body.ok).toBe(true);
    expect(body.delivered).toBe(1);
    expect(JSON.stringify(body)).not.toContain("https://");
    expect(JSON.stringify(body)).not.toContain(SECRET);
    expect(JSON.stringify(body)).not.toContain("cron-secret");
    expect(hits).toHaveLength(1);
    expect(logs.join("\n")).not.toContain("cron-secret");
    expect(logs.join("\n")).not.toContain(SECRET);
  });
});
