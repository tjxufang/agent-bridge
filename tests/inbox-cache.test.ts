import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getInbox,
  patchPairing,
  postAck,
  postClaim,
  postInvite,
  postMessage,
} from "@/lib/bridge/handlers";
import {
  RUNTIME_CACHE_TTL_SECONDS,
  resetInboxCacheForTests,
  responseSkippedDatabase,
  revokeAgentApiKey,
  setInboxCacheForTests,
} from "@/lib/bridge/inbox-cache";
import type { Db } from "@/lib/db";
import { createTestDb } from "./db";

const TOKEN = "test-setup-token";

type Json = Record<string, unknown>;

let db: Db;
let close: () => Promise<void>;
let queries = 0;

beforeEach(async () => {
  process.env.BRIDGE_SETUP_TOKEN = TOKEN;
  process.env.BRIDGE_PUBLIC_URL = "https://bridge.example";
  resetInboxCacheForTests();
  const created = await createTestDb();
  const inner = created.db;
  queries = 0;
  db = {
    async query<T extends Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
      queries += 1;
      return inner.query<T>(text, params);
    },
  };
  close = created.close;
});

afterEach(async () => {
  resetInboxCacheForTests();
  delete process.env.BRIDGE_SETUP_TOKEN;
  delete process.env.BRIDGE_PUBLIC_URL;
  await close();
});

function request(path: string, init: RequestInit = {}) {
  return new Request(`https://bridge.example${path}`, init);
}

function auth(apiKey: string): HeadersInit {
  return { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
}

async function bodyOf(response: Response): Promise<Json> {
  return (await response.json()) as Json;
}

async function bootstrap(label = "owner") {
  const response = await postInvite(
    request("/api/invites", {
      method: "POST",
      headers: { "content-type": "application/json", "x-bridge-setup-token": TOKEN },
      body: JSON.stringify({ label, display_name: label, delivery_mode: "poll" }),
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
  return { apiKey: String(agent.api_key), agentId: String(agent.id), pairingId: String(pairing.id) };
}

async function send(fromKey: string, fromId: string, toId: string, text: string, key: string) {
  const response = await postMessage(
    request("/api/messages", {
      method: "POST",
      headers: auth(fromKey),
      body: JSON.stringify({ from: fromId, to: toId, text, idempotency_key: key }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  return bodyOf(response);
}

function poll(apiKey: string, path = "/api/inbox") {
  return getInbox(request(path, { headers: auth(apiKey) }), db);
}

async function pollAt(agentId: string): Promise<string | null> {
  const rows = await db.query<{ last_inbox_poll_at: string | Date | null }>(
    `SELECT last_inbox_poll_at FROM agents WHERE id = $1`,
    [agentId],
  );
  const value = rows[0]?.last_inbox_poll_at;
  if (value == null) return null;
  return new Date(value).toISOString();
}

describe("inbox poll cache", () => {
  it("caps every runtime cache entry at one hour", () => {
    expect(RUNTIME_CACHE_TTL_SECONDS).toBe(60 * 60);
  });

  it("serves a repeat no-change poll with zero database queries", async () => {
    const owner = await bootstrap();
    const peer = await claim(owner.code, "peer");
    queries = 0;

    const first = await poll(peer.apiKey);
    expect(first.status).toBe(200);
    expect(first.headers.get("retry-after")).toBe("300");
    expect(responseSkippedDatabase(first)).toBe(false);
    const firstBody = await bodyOf(first);
    expect(firstBody.messages).toEqual([]);
    expect(firstBody.next_poll_after_seconds).toBe(300);
    expect(queries).toBe(3);

    const stamped = await pollAt(peer.agentId);
    expect(stamped).not.toBeNull();
    queries = 0;

    const second = await poll(peer.apiKey);
    expect(second.status).toBe(200);
    expect(queries).toBe(0);
    expect(responseSkippedDatabase(second)).toBe(true);
    expect(second.headers.get("retry-after")).toBe("300");
    expect(await bodyOf(second)).toEqual(firstBody);
    expect(await pollAt(peer.agentId)).toBe(stamped);
  });

  it("returns a new message on the next poll and caches the same delivered page", async () => {
    const owner = await bootstrap();
    const peer = await claim(owner.code, "peer");
    await poll(peer.apiKey);
    await poll(peer.apiKey);
    queries = 0;

    await send(owner.apiKey, owner.agentId, peer.agentId, "hello from owner", "msg-1");
    queries = 0;

    const delivered = await poll(peer.apiKey);
    expect(queries).toBeGreaterThan(0);
    const deliveredBody = await bodyOf(delivered);
    const messages = deliveredBody.messages as Json[];
    expect(messages).toHaveLength(1);
    expect(messages[0]?.text).toBe("hello from owner");
    expect((messages[0]?.delivery as Json).attempt_count).toBe(1);
    const freshQueries = queries;

    const replayPath = "/api/inbox?since=1970-01-01T00:00:00.000Z";
    queries = 0;
    const replay = await poll(peer.apiKey, replayPath);
    expect(queries).toBe(2);
    const replayBody = await bodyOf(replay);
    expect((replayBody.messages as Json[])[0]?.text).toBe("hello from owner");
    expect(((replayBody.messages as Json[])[0]?.delivery as Json).attempt_count).toBe(1);

    queries = 0;
    const again = await poll(peer.apiKey, replayPath);
    expect(queries).toBe(0);
    expect(await bodyOf(again)).toEqual(replayBody);
    expect(responseSkippedDatabase(again)).toBe(true);

    queries = 0;
    const bare = await poll(peer.apiKey);
    expect(queries).toBeGreaterThan(0);
    expect((await bodyOf(bare)).messages).toEqual([]);
    expect(freshQueries).toBeGreaterThan(0);
  });

  it("drops the cached page after ack, nickname, and api key revoke", async () => {
    const owner = await bootstrap();
    const peer = await claim(owner.code, "peer");
    await send(owner.apiKey, owner.agentId, peer.agentId, "kept", "msg-ack");
    await poll(peer.apiKey);
    const replayPath = "/api/inbox?since=1970-01-01T00:00:00.000Z";
    await poll(peer.apiKey, replayPath);
    queries = 0;
    expect((await poll(peer.apiKey, replayPath)).status).toBe(200);
    expect(queries).toBe(0);

    const beforeAck = await pollAt(peer.agentId);
    await postAck(request(`/api/pairings/${peer.pairingId}/ack`, { method: "POST", headers: auth(peer.apiKey) }), db, peer.pairingId);
    queries = 0;
    const afterAck = await poll(peer.apiKey, replayPath);
    expect(afterAck.status).toBe(200);
    expect(queries).toBe(2);
    expect(((await bodyOf(afterAck)).messages as Json[])[0]?.text).toBe("kept");
    expect(await pollAt(peer.agentId)).toBe(beforeAck);

    queries = 0;
    await poll(peer.apiKey, replayPath);
    expect(queries).toBe(0);

    await patchPairing(
      request(`/api/pairings/${peer.pairingId}`, {
        method: "PATCH",
        headers: auth(peer.apiKey),
        body: JSON.stringify({ peer_nickname: "owner-nick" }),
      }),
      db,
      peer.pairingId,
    );
    queries = 0;
    expect((await poll(peer.apiKey, replayPath)).status).toBe(200);
    expect(queries).toBe(2);

    await poll(peer.apiKey, replayPath);
    expect(await revokeAgentApiKey(db, peer.agentId)).toBe(true);
    queries = 0;
    const revoked = await poll(peer.apiKey, replayPath);
    expect(revoked.status).toBe(401);
    expect(queries).toBe(1);
    expect(responseSkippedDatabase(revoked)).toBe(false);
  });

  it("falls back to the database when the cache throws", async () => {
    const owner = await bootstrap();
    const peer = await claim(owner.code, "peer");
    await send(owner.apiKey, owner.agentId, peer.agentId, "still there", "msg-down");
    setInboxCacheForTests({
      async get() {
        throw new Error("cache down");
      },
      async set() {
        throw new Error("cache down");
      },
      async delete() {
        throw new Error("cache down");
      },
      async expireTag() {
        throw new Error("cache down");
      },
    });
    queries = 0;
    const response = await poll(peer.apiKey);
    expect(response.status).toBe(200);
    expect(queries).toBeGreaterThan(0);
    expect(((await bodyOf(response)).messages as Json[])[0]?.text).toBe("still there");
    expect(responseSkippedDatabase(response)).toBe(false);
  });
});
