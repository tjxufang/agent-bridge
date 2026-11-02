import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getInbox,
  getMe,
  getOnePairing,
  getPairings,
  patchMe,
  postAck,
  postClaim,
  postInvite,
  postMessage,
  postSelfTest,
} from "@/lib/bridge/handlers";
import type { Db } from "@/lib/db";
import { createTestDb } from "./db";

const TOKEN = "test-setup-token";
const WEBHOOK = "https://receiver.example/wake";
const SECRET = "receiver-secret";

type Json = Record<string, unknown>;

let db: Db;
let close: () => Promise<void>;
let originalFetch: typeof fetch;
const hits: { url: string; body: string }[] = [];

beforeEach(async () => {
  process.env.BRIDGE_SETUP_TOKEN = TOKEN;
  process.env.BRIDGE_PUBLIC_URL = "https://bridge.example";
  const created = await createTestDb();
  db = created.db;
  close = created.close;
  hits.length = 0;
  originalFetch = globalThis.fetch;
  installFetch(204);
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  delete process.env.BRIDGE_SETUP_TOKEN;
  delete process.env.BRIDGE_PUBLIC_URL;
  await close();
});

function installFetch(status: number) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    hits.push({ url: String(input), body: String(init?.body ?? "") });
    return new Response(null, { status });
  }) as typeof fetch;
}

function request(path: string, init: RequestInit = {}) {
  return new Request(`https://bridge.example${path}`, init);
}

async function bodyOf(response: Response): Promise<Json> {
  return (await response.json()) as Json;
}

function auth(apiKey: string): HeadersInit {
  return { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
}

async function bootstrap(label: string, extra: Json = {}) {
  const response = await postInvite(
    request("/api/invites", {
      method: "POST",
      headers: { "content-type": "application/json", "x-bridge-setup-token": TOKEN },
      body: JSON.stringify({ label, display_name: label, vendor: "test", delivery_mode: "poll", ...extra }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  const body = await bodyOf(response);
  const agent = body.agent as Json;
  const invite = body.invite as Json;
  return { apiKey: String(agent.api_key), agentId: String(agent.id), code: String(invite.code), body };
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
        vendor: "test",
        delivery_mode: "poll",
        idempotency_key: `claim-${label}`,
      }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  const body = await bodyOf(response);
  const agent = body.agent as Json;
  const pairing = body.pairing as Json;
  expect(body).not.toHaveProperty("peer_delivery");
  expect(JSON.stringify(body.next_steps ?? [])).not.toContain("webhook_failing");
  return { apiKey: String(agent.api_key), agentId: String(agent.id), pairingId: String(pairing.id), body };
}

async function enableWebhook(apiKey: string) {
  const response = await patchMe(
    request("/api/me", {
      method: "PATCH",
      headers: auth(apiKey),
      body: JSON.stringify({ delivery_mode: "webhook", webhook_url: WEBHOOK, webhook_auth: SECRET }),
    }),
    db,
  );
  expect(response.status).toBe(200);
  expect(JSON.stringify(await bodyOf(response))).not.toContain(SECRET);
}

async function send(apiKey: string, from: string, to: string, text: string) {
  const response = await postMessage(
    request("/api/messages", {
      method: "POST",
      headers: auth(apiKey),
      body: JSON.stringify({ from, to, text, idempotency_key: `send-${text}` }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  const body = await bodyOf(response);
  return String((body.message as Json).id);
}

function pairingOf(body: Json): Json {
  return (body.pairing ?? (body.pairings as Json[])[0]) as Json;
}

async function view(apiKey: string, pairingId: string) {
  const listed = await bodyOf(await getPairings(request("/api/pairings", { headers: auth(apiKey) }), db));
  const one = await bodyOf(
    await getOnePairing(request(`/api/pairings/${pairingId}`, { headers: auth(apiKey) }), db, pairingId),
  );
  const fromList = (listed.pairings as Json[]).find((row) => row.id === pairingId);
  expect(fromList).toBeTruthy();
  expect((one.pairing as Json).peer_delivery).toEqual((fromList as Json).peer_delivery);
  return one.pairing as Json;
}

async function me(apiKey: string) {
  return bodyOf(await getMe(request("/api/me", { headers: auth(apiKey) }), db));
}

describe("peer_delivery", () => {
  it("omits peer_delivery until the pairing is fully paired, including after revoke", async () => {
    const owner = await bootstrap("owner", { delivery_mode: "webhook", webhook_url: WEBHOOK });
    await enableWebhook(owner.apiKey);
    const peer = await claim(owner.code, "peer");

    const pending = await view(owner.apiKey, peer.pairingId);
    expect(pending.status).toBe("pending_ack");
    expect(pending).not.toHaveProperty("peer_delivery");

    await send(peer.apiKey, peer.agentId, owner.agentId, "hello");
    const senderAcked = await view(peer.apiKey, peer.pairingId);
    expect(senderAcked.status).toBe("pending_ack");
    expect(senderAcked).not.toHaveProperty("peer_delivery");

    const acked = await postAck(
      request(`/api/pairings/${peer.pairingId}/ack`, { method: "POST", headers: auth(owner.apiKey) }),
      db,
      peer.pairingId,
    );
    expect(acked.status).toBe(200);
    const paired = pairingOf(await bodyOf(acked));
    expect(paired.status).toBe("paired");
    expect(paired.peer_delivery).toBe("not_ready");

    await db.query(`UPDATE pairings SET status = 'revoked' WHERE id = $1`, [peer.pairingId]);
    const revoked = await view(owner.apiKey, peer.pairingId);
    expect(revoked.status).toBe("revoked");
    expect(revoked).not.toHaveProperty("peer_delivery");
  });

  it("reports ready, not_ready, and failing, and clears failing after a later successful delivery", async () => {
    const owner = await bootstrap("owner");
    await enableWebhook(owner.apiKey);
    const peer = await claim(owner.code, "peer");
    const first = await send(peer.apiKey, peer.agentId, owner.agentId, "first");
    const acked = await postAck(
      request(`/api/pairings/${peer.pairingId}/ack`, { method: "POST", headers: auth(owner.apiKey) }),
      db,
      peer.pairingId,
    );
    expect((await bodyOf(acked)).pairing).toMatchObject({ status: "paired" });

    expect((await me(owner.apiKey))).not.toHaveProperty("next_steps");
    expect((await view(owner.apiKey, peer.pairingId)).peer_delivery).toBe("not_ready");
    const peerSeesOwner = await view(peer.apiKey, peer.pairingId);
    expect(peerSeesOwner.peer_delivery).toBe("ready");
    expect(JSON.stringify(peerSeesOwner)).not.toContain(WEBHOOK);
    expect(JSON.stringify(peerSeesOwner)).not.toContain(SECRET);

    await getInbox(request("/api/inbox", { headers: auth(peer.apiKey) }), db);
    expect((await view(owner.apiKey, peer.pairingId)).peer_delivery).toBe("ready");

    await db.query(
      `UPDATE webhook_outbox
       SET status = 'failed', attempt_count = 8, last_error = 'HTTP 500',
           last_attempt_at = now() - interval '2 minutes'
       WHERE message_id = $1`,
      [first],
    );
    const failingMe = await me(owner.apiKey);
    expect(failingMe.next_steps).toEqual([
      {
        code: "webhook_failing",
        detail: "Recent webhook deliveries failed (HTTP 500). POST /api/selftest and check webhook_url and webhook_auth.",
      },
    ]);
    expect(failingMe.agent).not.toHaveProperty("last_selftest_ok_at");
    expect(JSON.stringify(failingMe)).not.toContain(SECRET);
    expect((await view(peer.apiKey, peer.pairingId)).peer_delivery).toBe("failing");
    expect(JSON.stringify(await view(peer.apiKey, peer.pairingId))).not.toContain("HTTP 500");

    const second = await send(peer.apiKey, peer.agentId, owner.agentId, "second");
    await db.query(
      `UPDATE webhook_outbox
       SET status = 'delivered', last_error = NULL, last_attempt_at = now(), delivered_at = now()
       WHERE message_id = $1`,
      [second],
    );
    expect(await me(owner.apiKey)).not.toHaveProperty("next_steps");
    expect((await view(peer.apiKey, peer.pairingId)).peer_delivery).toBe("ready");
    const stillFailed = await db.query<{ status: string }>(
      `SELECT status FROM webhook_outbox WHERE message_id = $1`,
      [first],
    );
    expect(stillFailed[0]?.status).toBe("failed");
    const pending = await db.query<{ status: string }>(
      `SELECT status FROM delivery_attempts WHERE message_id = $1`,
      [first],
    );
    expect(pending[0]?.status).toBe("pending");

    await db.query(
      `UPDATE webhook_outbox
       SET last_attempt_at = NULL, created_at = now() - interval '1 hour'
       WHERE message_id = $1`,
      [first],
    );
    expect(await me(owner.apiKey)).not.toHaveProperty("next_steps");

    await db.query(
      `UPDATE webhook_outbox SET created_at = now() + interval '1 minute' WHERE message_id = $1`,
      [first],
    );
    expect((await me(owner.apiKey)).next_steps).toEqual([
      expect.objectContaining({ code: "webhook_failing" }),
    ]);
  });

  it("uses webhook_incomplete, not webhook_failing, when the webhook is no longer configured", async () => {
    const owner = await bootstrap("owner");
    await enableWebhook(owner.apiKey);
    const peer = await claim(owner.code, "peer");
    const messageId = await send(peer.apiKey, peer.agentId, owner.agentId, "stuck");
    await db.query(
      `UPDATE webhook_outbox
       SET status = 'failed', attempt_count = 8, last_error = 'HTTP 500', last_attempt_at = now()
       WHERE message_id = $1`,
      [messageId],
    );
    await db.query(`UPDATE agents SET webhook_auth = NULL WHERE id = $1`, [owner.agentId]);
    const body = await me(owner.apiKey);
    expect(body.next_steps).toEqual([
      { code: "webhook_incomplete", detail: expect.stringMatching(/webhook_url and webhook_auth/) },
    ]);
  });

  it("does not report webhook_failing after the agent switches to poll", async () => {
    const owner = await bootstrap("owner");
    await enableWebhook(owner.apiKey);
    const peer = await claim(owner.code, "peer");
    const messageId = await send(peer.apiKey, peer.agentId, owner.agentId, "before-poll");
    await postAck(
      request(`/api/pairings/${peer.pairingId}/ack`, { method: "POST", headers: auth(owner.apiKey) }),
      db,
      peer.pairingId,
    );
    await db.query(
      `UPDATE webhook_outbox
       SET status = 'failed', attempt_count = 8, last_error = 'HTTP 500', last_attempt_at = now()
       WHERE message_id = $1`,
      [messageId],
    );
    const switched = await patchMe(
      request("/api/me", {
        method: "PATCH",
        headers: auth(owner.apiKey),
        body: JSON.stringify({ delivery_mode: "poll" }),
      }),
      db,
    );
    expect(switched.status).toBe(200);
    const beforePoll = await me(owner.apiKey);
    expect(beforePoll.next_steps).toEqual([
      { code: "poll_not_run", detail: expect.stringMatching(/cursored GET \/api\/inbox/) },
    ]);
    await getInbox(request("/api/inbox", { headers: auth(owner.apiKey) }), db);
    expect(await me(owner.apiKey)).not.toHaveProperty("next_steps");
    expect((await view(peer.apiKey, peer.pairingId)).peer_delivery).toBe("ready");
  });
});

describe("webhook_failing", () => {
  it("appears for an exhausted failure, stays after a failed selftest, and clears after HTTP 2xx without redelivery", async () => {
    const owner = await bootstrap("owner");
    await enableWebhook(owner.apiKey);
    const peer = await claim(owner.code, "peer");
    const messageId = await send(peer.apiKey, peer.agentId, owner.agentId, "wake");
    await db.query(
      `UPDATE webhook_outbox
       SET status = 'failed', attempt_count = 8, last_error = 'HTTP 500',
           last_attempt_at = now() - interval '1 minute'
       WHERE message_id = $1`,
      [messageId],
    );
    expect((await me(owner.apiKey)).next_steps?.[0]).toMatchObject({ code: "webhook_failing" });

    installFetch(500);
    const failedProbe = await postSelfTest(request("/api/selftest", { method: "POST", headers: auth(owner.apiKey) }), db);
    expect(failedProbe.status).toBe(200);
    expect(await bodyOf(failedProbe)).toMatchObject({ ok: false, mode: "webhook" });
    expect((await me(owner.apiKey)).next_steps).toEqual([
      expect.objectContaining({ code: "webhook_failing" }),
    ]);
    const notRecorded = await db.query<{ last_selftest_ok_at: unknown }>(
      `SELECT last_selftest_ok_at FROM agents WHERE id = $1`,
      [owner.agentId],
    );
    expect(notRecorded[0]?.last_selftest_ok_at).toBeNull();

    installFetch(204);
    const okProbe = await postSelfTest(request("/api/selftest", { method: "POST", headers: auth(owner.apiKey) }), db);
    expect(okProbe.status).toBe(200);
    expect(await bodyOf(okProbe)).toMatchObject({ ok: true, mode: "webhook", error: null });
    expect(await me(owner.apiKey)).not.toHaveProperty("next_steps");

    const outbox = await db.query<{ status: string; event_type: string }>(
      `SELECT status, event_type FROM webhook_outbox WHERE agent_id = $1`,
      [owner.agentId],
    );
    expect(outbox).toEqual([{ status: "failed", event_type: "message.received" }]);
    const delivery = await db.query<{ status: string }>(
      `SELECT status FROM delivery_attempts WHERE message_id = $1`,
      [messageId],
    );
    expect(delivery[0]?.status).toBe("pending");
    expect(hits.map((hit) => hit.body)).toEqual([
      expect.stringContaining("bridge.selftest"),
      expect.stringContaining("bridge.selftest"),
    ]);
    expect(hits.every((hit) => hit.url === WEBHOOK)).toBe(true);
    expect(JSON.stringify(hits)).not.toContain("message.received");

    await db.query(
      `UPDATE webhook_outbox SET last_attempt_at = now() + interval '1 minute', last_error = $2 WHERE message_id = $1`,
      [messageId, "Bearer secret-from-outbox"],
    );
    const again = await me(owner.apiKey);
    expect(again.next_steps).toEqual([
      {
        code: "webhook_failing",
        detail: "Recent webhook deliveries failed. POST /api/selftest and check webhook_url and webhook_auth.",
      },
    ]);
    expect(JSON.stringify(again)).not.toContain("secret-from-outbox");
  });
});
