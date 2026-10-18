import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getInbox, patchMe, postClaim, postInvite, postMessage, postSelfTest } from "@/lib/bridge/handlers";
import { handleMcp } from "@/lib/bridge/mcp";
import { SELFTEST_LIMIT_PER_HOUR, SELFTEST_TIMEOUT_MS, SELFTEST_WINDOW } from "@/lib/bridge/selftest";
import type { Db } from "@/lib/db";
import { createTestDb } from "./db";

const TOKEN = "test-setup-token";
const SECRET = "whsec_DoNotEchoThisKey";
const HTTP_URL = "http://secrets.example/hook?token=s3cret-path";
const REDIRECT_LOCATION = "https://evil.example/land?token=redirect-secret";

type Json = Record<string, unknown>;
type Hit = { url: string; headers: Headers; body: string; redirect?: RequestRedirect };

let db: Db;
let close: () => Promise<void>;
const logs: string[] = [];
let originalLog: typeof console.log;
let originalFetch: typeof fetch;
let hits: Hit[];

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
  originalFetch = globalThis.fetch;
  hits = [];
  installFetch(async () => new Response(null, { status: 204 }));
});

afterEach(async () => {
  console.log = originalLog;
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  delete process.env.BRIDGE_SETUP_TOKEN;
  delete process.env.BRIDGE_PUBLIC_URL;
  await close();
});

function installFetch(handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    hits.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: String(init?.body ?? ""),
      redirect: init?.redirect,
    });
    return handler(input, init);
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

async function enableWebhook(apiKey: string, url = "https://fang.example/hook") {
  const response = await patchMe(
    request("/api/me", {
      method: "PATCH",
      headers: auth(apiKey),
      body: JSON.stringify({ delivery_mode: "webhook", webhook_url: url, webhook_auth: SECRET }),
    }),
    db,
  );
  expect(response.status).toBe(200);
}

async function selftest(apiKey?: string) {
  const headers: HeadersInit = {};
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const response = await postSelfTest(request("/api/selftest", { method: "POST", headers }), db);
  const text = await response.text();
  return { response, text, body: JSON.parse(text) as Json };
}

async function residue() {
  const [messages, attempts, outbox] = await Promise.all([
    db.query<{ body: string; kind: string | null }>(`SELECT body, kind::text FROM messages ORDER BY created_at ASC, id ASC`),
    db.query<{ status: string; attempt_count: number | string }>(
      `SELECT status, attempt_count FROM delivery_attempts ORDER BY created_at ASC, id ASC`,
    ),
    db.query<{ event_type: string; status: string; attempt_count: number | string }>(
      `SELECT event_type, status, attempt_count FROM webhook_outbox ORDER BY created_at ASC, id ASC`,
    ),
  ]);
  return {
    messages,
    attempts: attempts.map((row) => ({ status: row.status, attempt_count: Number(row.attempt_count) })),
    outbox: outbox.map((row) => ({
      event_type: row.event_type,
      status: row.status,
      attempt_count: Number(row.attempt_count),
    })),
  };
}

function assertNoSecrets(text: string, extra: string[] = []) {
  const banned = [SECRET, HTTP_URL, "s3cret-path", REDIRECT_LOCATION, "redirect-secret", "whsec_"];
  for (const secret of [...banned, ...extra]) {
    expect(text).not.toContain(secret);
  }
}

function mcpHeaders(apiKey: string): HeadersInit {
  return {
    authorization: `Bearer ${apiKey}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
}

async function mcpSelfTest(apiKey: string) {
  const response = await handleMcp(
    request("/api/mcp", {
      method: "POST",
      headers: mcpHeaders(apiKey),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "selftest", arguments: {} },
      }),
    }),
    db,
  );
  const text = await response.text();
  const data = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter((line) => line && line !== "[DONE]");
  const message = JSON.parse(data.at(-1) ?? text) as Json;
  const result = message.result as Json;
  const content = result.content as Array<{ text: string }>;
  return { response, message, report: JSON.parse(content[0].text) as Json, isError: result.isError === true };
}

describe("webhook self-test", () => {
  it("posts bridge.selftest once and leaves inbox, digest, and outbox unchanged", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    await enableWebhook(fang.apiKey);
    const sent = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(muse.apiKey),
        body: JSON.stringify({
          from: muse.agentId,
          to: fang.agentId,
          text: "real mail",
          idempotency_key: "mail-1",
        }),
      }),
      db,
    );
    expect(sent.status).toBe(201);
    const before = await residue();
    expect(before.outbox).toEqual([{ event_type: "message.received", status: "pending", attempt_count: 0 }]);

    hits.length = 0;
    const result = await selftest(fang.apiKey);
    expect(result.response.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      mode: "webhook",
      event: "bridge.selftest",
      agent_id: fang.agentId,
      status: 204,
      error: null,
    });
    expect(result.body.event_id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(result.body.latency_ms).toEqual(expect.any(Number));
    expect(hits).toHaveLength(1);
    expect(hits[0].redirect).toBe("manual");
    expect(hits[0].url).toBe("https://fang.example/hook");
    expect(hits[0].headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    expect(hits[0].headers.get("content-type")).toBe("application/json");
    const posted = JSON.parse(hits[0].body) as Json;
    expect(Object.keys(posted).sort()).toEqual(["agent_id", "event_id", "occurred_at", "type"]);
    expect(posted).toMatchObject({
      type: "bridge.selftest",
      event_id: result.body.event_id,
      agent_id: fang.agentId,
    });
    expect(posted).not.toHaveProperty("message_id");
    expect(posted).not.toHaveProperty("pairing_id");

    expect(await residue()).toEqual(before);
    const inbox = await getInbox(request("/api/inbox", { headers: auth(fang.apiKey) }), db);
    const digest = await inbox.text();
    expect(digest).toContain("real mail");
    expect(digest).not.toContain("bridge.selftest");
    assertNoSecrets(`${result.text}\n${logs.join("\n")}`, [fang.apiKey, muse.apiKey]);
  });

  it("reports a non-2xx status without retrying", async () => {
    const fang = await bootstrap();
    await enableWebhook(fang.apiKey);
    installFetch(async () => new Response("no", { status: 500, statusText: SECRET }));
    const before = await residue();
    const result = await selftest(fang.apiKey);
    expect(result.response.status).toBe(200);
    expect(result.body).toMatchObject({ ok: false, mode: "webhook", status: 500, error: "HTTP 500" });
    expect(hits).toHaveLength(1);
    expect(await residue()).toEqual(before);
    assertNoSecrets(result.text);
  });

  it("reports a timeout from the single attempt", async () => {
    const fang = await bootstrap();
    await enableWebhook(fang.apiKey);
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    let requested = 0;
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      requested = ms;
      return realTimeout(30);
    });
    installFetch(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          const fail = () => {
            const err = new Error(`timed out calling ${HTTP_URL} bearer ${SECRET}`);
            err.name = "TimeoutError";
            reject(err);
          };
          if (init?.signal?.aborted) fail();
          init?.signal?.addEventListener("abort", fail);
        }),
    );
    const result = await selftest(fang.apiKey);
    expect(requested).toBe(SELFTEST_TIMEOUT_MS);
    expect(result.body).toMatchObject({ ok: false, mode: "webhook", status: null, error: "timeout" });
    expect(result.body.event_id).toEqual(expect.any(String));
    expect(result.body.latency_ms).toEqual(expect.any(Number));
    expect(hits).toHaveLength(1);
    expect(await residue()).toEqual({ messages: [], attempts: [], outbox: [] });
    assertNoSecrets(`${result.text}\n${logs.join("\n")}`);
  });

  it("reports a redirect and does not follow it", async () => {
    const fang = await bootstrap();
    await enableWebhook(fang.apiKey);
    installFetch(async () => new Response("go", { status: 302, headers: { location: REDIRECT_LOCATION } }));
    const result = await selftest(fang.apiKey);
    expect(result.body).toMatchObject({ ok: false, mode: "webhook", status: 302, error: "redirect" });
    expect(hits).toHaveLength(1);
    expect(hits[0].redirect).toBe("manual");
    expect(hits[0].url).not.toBe(REDIRECT_LOCATION);
    expect(await residue()).toEqual({ messages: [], attempts: [], outbox: [] });
    assertNoSecrets(`${result.text}\n${logs.join("\n")}`);
  });

  it("rejects an http URL without calling it", async () => {
    const fang = await bootstrap();
    await enableWebhook(fang.apiKey);
    await db.query(`UPDATE agents SET webhook_url = $2 WHERE id = $1`, [fang.agentId, HTTP_URL]);
    installFetch(async () => {
      throw new Error(`refusing ${HTTP_URL}`);
    });
    const result = await selftest(fang.apiKey);
    expect(result.body).toMatchObject({
      ok: false,
      mode: "webhook",
      event_id: null,
      status: null,
      latency_ms: null,
      error: "webhook_url must be https",
    });
    expect(hits).toHaveLength(0);
    expect(await residue()).toEqual({ messages: [], attempts: [], outbox: [] });
    assertNoSecrets(`${result.text}\n${logs.join("\n")}`, [fang.apiKey]);
  });

  it("does not echo a network error or a URL that contains a secret", async () => {
    const fang = await bootstrap();
    await enableWebhook(fang.apiKey);
    await db.query(`UPDATE agents SET webhook_url = $2 WHERE id = $1`, [
      fang.agentId,
      "https://user:s3cret-path@fang.example/hook",
    ]);
    const blocked = await selftest(fang.apiKey);
    expect(blocked.body.error).toBe("webhook not configured");
    expect(hits).toHaveLength(0);

    await db.query(`UPDATE agents SET webhook_url = $2, webhook_auth = $3 WHERE id = $1`, [
      fang.agentId,
      "https://fang.example/hook",
      SECRET,
    ]);
    installFetch(async () => {
      throw new Error(`connect ECONNREFUSED https://fang.example/hook ${SECRET}`);
    });
    const result = await selftest(fang.apiKey);
    expect(result.body).toMatchObject({ ok: false, status: null, error: "network error" });
    expect(hits).toHaveLength(1);
    assertNoSecrets(`${blocked.text}\n${result.text}\n${logs.join("\n")}`);
  });
});

describe("poll self-test", () => {
  it("reports the last inbox poll and does not create a message", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    await enableWebhook(muse.apiKey, "https://muse.example/hook");
    await patchMe(
      request("/api/me", {
        method: "PATCH",
        headers: auth(muse.apiKey),
        body: JSON.stringify({ delivery_mode: "poll" }),
      }),
      db,
    );

    const sent = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: muse.agentId,
          text: "real mail",
          idempotency_key: "mail-2",
        }),
      }),
      db,
    );
    expect(sent.status).toBe(201);
    const before = await residue();

    const unread = await mcpSelfTest(muse.apiKey);
    expect(unread.isError).toBe(false);
    expect(unread.report).toEqual({ ok: true, mode: "poll", last_inbox_poll_at: null, error: null });
    expect(hits).toHaveLength(0);
    expect(await residue()).toEqual(before);

    const first = await selftest(muse.apiKey);
    expect(first.body).toEqual({ ok: true, mode: "poll", last_inbox_poll_at: null, error: null });
    expect(hits).toHaveLength(0);
    expect(await residue()).toEqual(before);

    const inbox = await getInbox(request("/api/inbox", { headers: auth(muse.apiKey) }), db);
    const digest = await bodyOf(inbox);
    expect(digest.messages).toHaveLength(1);
    expect(JSON.stringify(digest)).not.toContain("bridge.selftest");
    expect((digest.messages as Json[])[0]).toMatchObject({ text: "real mail" });

    const second = await selftest(muse.apiKey);
    expect(second.body.mode).toBe("poll");
    expect(second.body.ok).toBe(true);
    expect(second.body.error).toBeNull();
    const polledAt = String(second.body.last_inbox_poll_at);
    expect(Number.isNaN(Date.parse(polledAt))).toBe(false);
    expect(Math.abs(Date.parse(polledAt) - Date.now())).toBeLessThan(60_000);

    const stored = await db.query<{ last_inbox_poll_at: Date | string }>(
      `SELECT last_inbox_poll_at FROM agents WHERE id = $1`,
      [muse.agentId],
    );
    expect(new Date(stored[0].last_inbox_poll_at).toISOString()).toBe(new Date(polledAt).toISOString());

    const after = await residue();
    expect(after.messages).toEqual(before.messages);
    expect(after.outbox.map((row) => row.event_type)).not.toContain("bridge.selftest");
    expect(after.attempts).toEqual([{ status: "delivered", attempt_count: 1 }]);
    expect(hits).toHaveLength(0);
    assertNoSecrets(`${first.text}\n${second.text}\n${unread.report && JSON.stringify(unread.report)}\n${logs.join("\n")}`, [
      fang.apiKey,
      muse.apiKey,
    ]);
  });

  it("records an empty inbox poll and ignores MCP read_inbox", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    const read = await handleMcp(
      request("/api/mcp", {
        method: "POST",
        headers: mcpHeaders(muse.apiKey),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "read_inbox", arguments: {} },
        }),
      }),
      db,
    );
    expect(read.status).toBe(200);
    const still = await selftest(muse.apiKey);
    expect(still.body.last_inbox_poll_at).toBeNull();

    const empty = await getInbox(request("/api/inbox", { headers: auth(fang.apiKey) }), db);
    expect(empty.status).toBe(200);
    expect((await bodyOf(empty)).messages).toEqual([]);
    const fangReport = await selftest(fang.apiKey);
    expect(fangReport.body.last_inbox_poll_at).toEqual(expect.any(String));
    const museStill = await db.query<{ last_inbox_poll_at: Date | string | null }>(
      `SELECT last_inbox_poll_at FROM agents WHERE id = $1`,
      [muse.agentId],
    );
    expect(museStill[0].last_inbox_poll_at).toBeNull();
    expect(await residue()).toEqual({ messages: [], attempts: [], outbox: [] });
  });
});

describe("self-test rate limit", () => {
  it("allows five calls per hour and then returns 429 with retry-after", async () => {
    const migration = readFileSync("db/migrations/006_inbox_poll_and_selftest.sql", "utf8");
    expect(migration).toContain("interval '1 hour'");
    expect(migration).toContain("v_count >= 5");
    expect(SELFTEST_LIMIT_PER_HOUR).toBe(5);
    expect(SELFTEST_WINDOW).toBe("1 hour");

    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    await enableWebhook(fang.apiKey);
    const before = await residue();

    for (let n = 0; n < 5; n += 1) {
      const result = n === 4 ? await mcpSelfTest(fang.apiKey) : await selftest(fang.apiKey);
      if ("body" in result && result.body.mode) {
        expect(result.response.status).toBe(200);
        expect(result.body.ok).toBe(true);
      } else if ("report" in result) {
        expect(result.report.ok).toBe(true);
      }
    }
    expect(hits).toHaveLength(5);

    const blocked = await selftest(fang.apiKey);
    expect(blocked.response.status).toBe(429);
    expect(blocked.response.headers.get("retry-after")).toBe(String(blocked.body.retry_after));
    expect(blocked.body.error).toMatchObject({
      code: "rate_limited",
      message: "Self-test is limited to 5 requests per hour",
    });
    expect(Number(blocked.body.retry_after)).toBeGreaterThan(0);
    expect(hits).toHaveLength(5);
    expect(await residue()).toEqual(before);

    await db.query(`UPDATE selftest_attempts SET created_at = now() - interval '50 minutes' WHERE agent_id = $1`, [
      fang.agentId,
    ]);
    const waiting = await selftest(fang.apiKey);
    expect(waiting.response.status).toBe(429);
    const retryAfter = Number(waiting.body.retry_after);
    expect(retryAfter).toBeGreaterThan(500);
    expect(retryAfter).toBeLessThan(700);
    expect(hits).toHaveLength(5);

    await db.query(`UPDATE selftest_attempts SET created_at = now() - interval '2 hours' WHERE agent_id = $1`, [
      fang.agentId,
    ]);
    const again = await selftest(fang.apiKey);
    expect(again.response.status).toBe(200);
    expect(again.body.ok).toBe(true);
    expect(hits).toHaveLength(6);

    const other = await selftest(muse.apiKey);
    expect(other.response.status).toBe(200);
    expect(other.body).toMatchObject({ ok: true, mode: "poll", last_inbox_poll_at: null });
    expect(hits).toHaveLength(6);
    assertNoSecrets(`${blocked.text}\n${waiting.text}\n${logs.join("\n")}`, [fang.apiKey, muse.apiKey]);
  });

  it("does not count an unauthenticated call", async () => {
    const missing = await selftest();
    expect(missing.response.status).toBe(401);
    const rows = await db.query(`SELECT count(*)::int AS count FROM selftest_attempts`);
    expect(Number(rows[0].count)).toBe(0);
    expect(hits).toHaveLength(0);
  });
});
