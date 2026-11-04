import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getInbox, getOneMessage, postClaim, postInvite, postMessage } from "@/lib/bridge/handlers";
import {
  RUNTIME_CACHE_TTL_SECONDS,
  resetInboxCacheForTests,
  responseSkippedDatabase,
  setInboxCacheForTests,
} from "@/lib/bridge/inbox-cache";
import type { Db } from "@/lib/db";
import { createTestDb } from "./db";

const TOKEN = "test-setup-token";
const TEXT = "status cache body";

type Json = Record<string, unknown>;
type CacheSet = { name?: string; ttl?: number };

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

async function bootstrap(label: string) {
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
  return { apiKey: String(agent.api_key), agentId: String(agent.id) };
}

async function send(fromKey: string, fromId: string, toId: string) {
  const response = await postMessage(
    request("/api/messages", {
      method: "POST",
      headers: auth(fromKey),
      body: JSON.stringify({
        from: fromId,
        to: toId,
        text: TEXT,
        idempotency_key: "status-1",
      }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  return String(((await bodyOf(response)).message as Json).id);
}

function readStatus(apiKey: string, messageId: string) {
  return getOneMessage(request(`/api/messages/${messageId}`, { headers: auth(apiKey) }), db, messageId);
}

describe("message status cache", () => {
  it("serves an unchanged status read with zero database queries", async () => {
    const owner = await bootstrap("owner");
    const peer = await claim(owner.code, "peer");
    const messageId = await send(owner.apiKey, owner.agentId, peer.agentId);
    queries = 0;

    const first = await readStatus(owner.apiKey, messageId);
    expect(first.status).toBe(200);
    expect(first.headers.get("retry-after")).toBe("300");
    expect(responseSkippedDatabase(first)).toBe(false);
    const firstBody = await bodyOf(first);
    expect(firstBody.next_poll_after_seconds).toBe(300);
    expect((firstBody.message as Json).text).toBe(TEXT);
    expect((firstBody.delivery as Json).status).toBe("pending");
    expect(queries).toBe(3);

    queries = 0;
    const second = await readStatus(owner.apiKey, messageId.toUpperCase());
    expect(second.status).toBe(200);
    expect(queries).toBe(0);
    expect(responseSkippedDatabase(second)).toBe(true);
    expect(second.headers.get("retry-after")).toBe("300");
    expect(await bodyOf(second)).toEqual(firstBody);
  });

  it("drops the cached status when the recipient's inbox poll marks it delivered", async () => {
    const owner = await bootstrap("owner");
    const peer = await claim(owner.code, "peer");
    const messageId = await send(owner.apiKey, owner.agentId, peer.agentId);
    await readStatus(owner.apiKey, messageId);
    queries = 0;
    expect((await readStatus(owner.apiKey, messageId)).status).toBe(200);
    expect(queries).toBe(0);

    const inbox = await getInbox(request("/api/inbox", { headers: auth(peer.apiKey) }), db);
    expect(inbox.status).toBe(200);
    queries = 0;

    const after = await readStatus(owner.apiKey, messageId);
    expect(queries).toBeGreaterThan(0);
    expect(responseSkippedDatabase(after)).toBe(false);
    const afterBody = await bodyOf(after);
    expect((afterBody.delivery as Json).status).toBe("delivered");
    expect((afterBody.message as Json).delivery).toMatchObject({ status: "delivered", mode: "poll" });
    expect(afterBody.next_poll_after_seconds).toBe(300);

    queries = 0;
    const again = await readStatus(owner.apiKey, messageId);
    expect(queries).toBe(0);
    expect(responseSkippedDatabase(again)).toBe(true);
    expect(await bodyOf(again)).toEqual(afterBody);
  });

  it("does not serve a cached status body to a non-participant", async () => {
    const owner = await bootstrap("owner");
    const peer = await claim(owner.code, "peer");
    const messageId = await send(owner.apiKey, owner.agentId, peer.agentId);
    await readStatus(owner.apiKey, messageId);

    const extra = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: auth(owner.apiKey),
        body: JSON.stringify({ expires_in_hours: 24 }),
      }),
      db,
    );
    expect(extra.status).toBe(201);
    const code = String(((await bodyOf(extra)).invite as Json).code);
    const other = await claim(code, "other");

    const stolen = await readStatus(other.apiKey, messageId);
    expect(stolen.status).toBe(404);
    expect(JSON.stringify(await bodyOf(stolen))).not.toContain(TEXT);
    expect(responseSkippedDatabase(stolen)).toBe(false);
  });

  it("caps status cache entries at one hour and falls back when the cache throws", async () => {
    const sets: CacheSet[] = [];
    setInboxCacheForTests({
      async get() {
        return null;
      },
      async set(_key: string, _value: unknown, options?: CacheSet) {
        sets.push({ ttl: options?.ttl, name: options?.name });
      },
      async delete() {
        return undefined;
      },
      async expireTag() {
        return undefined;
      },
    });
    const owner = await bootstrap("owner");
    const peer = await claim(owner.code, "peer");
    const messageId = await send(owner.apiKey, owner.agentId, peer.agentId);
    sets.length = 0;
    const read = await readStatus(owner.apiKey, messageId);
    expect(read.status).toBe(200);
    expect(sets).toEqual(
      expect.arrayContaining([
        { ttl: RUNTIME_CACHE_TTL_SECONDS, name: "agent-auth" },
        { ttl: RUNTIME_CACHE_TTL_SECONDS, name: "message-status" },
      ]),
    );
    expect(RUNTIME_CACHE_TTL_SECONDS).toBe(60 * 60);

    await getInbox(request("/api/inbox", { headers: auth(peer.apiKey) }), db);
    expect(sets).toEqual(
      expect.arrayContaining([{ ttl: RUNTIME_CACHE_TTL_SECONDS, name: "message-status-watermark" }]),
    );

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
    const fallback = await readStatus(owner.apiKey, messageId);
    expect(fallback.status).toBe(200);
    expect(((await bodyOf(fallback)).message as Json).text).toBe(TEXT);
    expect(responseSkippedDatabase(fallback)).toBe(false);
  });
});
