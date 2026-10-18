import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getInbox, postClaim, postInvite, postMessage } from "@/lib/bridge/handlers";
import { handleMcp } from "@/lib/bridge/mcp";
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

async function bootstrap(label = "fang") {
  const response = await postInvite(
    request("/api/invites", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bridge-setup-token": TOKEN,
      },
      body: JSON.stringify({
        label,
        display_name: "Fang",
        vendor: "cursor",
        delivery_mode: "poll",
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
  };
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
  return { apiKey: String(agent.api_key), agentId: String(agent.id) };
}

function auth(apiKey: string): HeadersInit {
  return { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
}

function mcpHeaders(apiKey?: string): HeadersInit {
  return {
    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
}

function rpc(method: string, params: unknown, id: number) {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params });
}

async function mcpPost(apiKey: string | undefined, method: string, params: unknown, id = 1) {
  const response = await handleMcp(
    request("/api/mcp", {
      method: "POST",
      headers: mcpHeaders(apiKey),
      body: rpc(method, params, id),
    }),
    db,
  );
  const text = await response.text();
  return { response, text, message: parseRpc(response.headers.get("content-type"), text) };
}

function parseRpc(contentType: string | null, text: string): Json {
  if (contentType?.includes("text/event-stream")) {
    const data = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter((line) => line && line !== "[DONE]");
    const last = data.at(-1);
    if (!last) throw new Error(`no SSE data in ${text}`);
    return JSON.parse(last) as Json;
  }
  return JSON.parse(text) as Json;
}

function toolText(message: Json): string {
  const result = message.result as Json;
  const content = result.content as Array<{ text: string }>;
  return content[0].text;
}

async function deliveryOf(messageId: string) {
  const rows = await db.query<{ status: string; attempt_count: number | string; mode: string }>(
    `SELECT status, attempt_count, mode FROM delivery_attempts WHERE message_id = $1`,
    [messageId],
  );
  return rows.map((row) => ({
    status: row.status,
    attempt_count: Number(row.attempt_count),
    mode: row.mode,
  }));
}

describe("mcp auth", () => {
  it("rejects a missing or invalid bearer key with 401 and does not echo it", async () => {
    const fang = await bootstrap();
    const missing = await mcpPost(undefined, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "curl", version: "0" },
    });
    expect(missing.response.status).toBe(401);
    expect(missing.response.headers.get("www-authenticate")).toBeNull();
    expect(missing.message).toEqual({
      error: { code: "unauthorized", message: "Missing bearer API key" },
    });

    const missingGet = await handleMcp(request("/api/mcp", { method: "GET" }), db);
    expect(missingGet.status).toBe(401);

    const bogus = "brg_not-a-real-key";
    const invalid = await mcpPost(bogus, "tools/list", {});
    expect(invalid.response.status).toBe(401);
    const invalidBody = JSON.stringify(invalid.message);
    expect(invalidBody).toContain("Invalid API key");
    expect(invalidBody).not.toContain(bogus);
    expect(invalidBody).not.toContain(fang.apiKey);

    const logged = logs.join("\n");
    expect(logged).not.toContain(bogus);
    expect(logged).not.toContain(fang.apiKey);
  });
});

describe("mcp read tools", () => {
  it("lists only the two read tools and does not consume the inbox", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    const sent = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: muse.agentId,
          text: "dinner at 7",
          idempotency_key: "mcp-1",
        }),
      }),
      db,
    );
    expect(sent.status).toBe(201);
    const messageId = String(((await bodyOf(sent)).message as Json).id);
    const before = await deliveryOf(messageId);
    expect(before).toEqual([{ status: "pending", attempt_count: 0, mode: "poll" }]);

    const init = await mcpPost(muse.apiKey, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "curl", version: "0" },
    });
    expect(init.response.status).toBe(200);
    expect(init.response.headers.get("content-type")).toContain("text/event-stream");
    expect(init.text).toContain("data:");
    expect(init.response.headers.get("mcp-session-id")).toBeNull();
    expect(JSON.stringify(init.message)).not.toContain(muse.apiKey);
    const initResult = init.message.result as Json;
    expect(initResult.serverInfo).toMatchObject({ name: "agent-bridge" });

    const listed = await mcpPost(muse.apiKey, "tools/list", {});
    expect(listed.response.status).toBe(200);
    const tools = (listed.message.result as Json).tools as Json[];
    expect(tools.map((tool) => tool.name)).toEqual(["get_message", "read_inbox", "selftest"]);
    const selftest = tools.find((tool) => tool.name === "selftest");
    expect(String(selftest?.description)).toContain("own webhook");
    expect(String(selftest?.description)).toContain("writes no messages");
    expect((selftest?.annotations as Json).readOnlyHint).toBe(false);
    const readInbox = tools.find((tool) => tool.name === "read_inbox");
    expect(String(readInbox?.description)).toContain("does not mark anything delivered");
    expect((readInbox?.annotations as Json).readOnlyHint).toBe(true);

    const read = await mcpPost(muse.apiKey, "tools/call", {
      name: "read_inbox",
      arguments: {},
    });
    expect(read.response.status).toBe(200);
    expect((read.message.result as Json).isError).toBeUndefined();
    const readBody = JSON.parse(toolText(read.message)) as Json;
    expect(readBody.consumes).toBe(false);
    const readMessages = readBody.messages as Json[];
    expect(readMessages).toHaveLength(1);
    expect(readMessages[0].text).toBe("dinner at 7");
    expect((readMessages[0].delivery as Json).status).toBe("pending");
    expect((readMessages[0].delivery as Json).attempt_count).toBe(0);

    const again = await mcpPost(muse.apiKey, "tools/call", {
      name: "read_inbox",
      arguments: { since: "1970-01-01T00:00:00.000Z", limit: 10 },
    });
    const againBody = JSON.parse(toolText(again.message)) as Json;
    expect(againBody.consumes).toBe(false);
    expect(againBody.messages as Json[]).toHaveLength(1);

    const one = await mcpPost(fang.apiKey, "tools/call", {
      name: "get_message",
      arguments: { id: messageId },
    });
    const oneBody = JSON.parse(toolText(one.message)) as Json;
    expect((oneBody.message as Json).id).toBe(messageId);
    expect(((oneBody.delivery as Json).attempts as Json[])[0]).toMatchObject({
      status: "pending",
      attempt_count: 0,
    });

    expect(await deliveryOf(messageId)).toEqual(before);

    const inbox = await getInbox(request("/api/inbox", { headers: auth(muse.apiKey) }), db);
    const polled = ((await bodyOf(inbox)).messages as Json[])[0];
    expect((polled.delivery as Json).status).toBe("delivered");
    expect((polled.delivery as Json).attempt_count).toBe(1);

    const replay = await mcpPost(muse.apiKey, "tools/call", {
      name: "read_inbox",
      arguments: { since: "1970-01-01T00:00:00.000Z" },
    });
    const replayBody = JSON.parse(toolText(replay.message)) as Json;
    expect(((replayBody.messages as Json[])[0].delivery as Json).attempt_count).toBe(1);
    expect(await deliveryOf(messageId)).toEqual([{ status: "delivered", attempt_count: 1, mode: "poll" }]);

    const logged = logs.join("\n");
    expect(logged).not.toContain(fang.apiKey);
    expect(logged).not.toContain(muse.apiKey);
    expect(logged).not.toContain("dinner at 7");

    const openStream = await handleMcp(
      request("/api/mcp", { method: "GET", headers: mcpHeaders(muse.apiKey) }),
      db,
    );
    expect(openStream.status).toBe(405);
  });

  it("returns kind, data, and in_reply_to without consuming the inbox", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    const sent = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: muse.agentId,
          text: "Dinner Wednesday at 7pm Toronto.",
          kind: "time_proposal.v1",
          data: {
            topic: "dinner",
            duration_minutes: 90,
            tz: "America/Toronto",
            slots: [{ start: "2026-10-14T19:00-04:00", end: "2026-10-14T20:30-04:00" }],
          },
          idempotency_key: "mcp-kind-1",
        }),
      }),
      db,
    );
    expect(sent.status).toBe(201);
    const messageId = String(((await bodyOf(sent)).message as Json).id);

    const read = await mcpPost(muse.apiKey, "tools/call", { name: "read_inbox", arguments: {} });
    const inbox = JSON.parse(toolText(read.message)) as Json;
    expect((inbox.messages as Json[])[0]).toMatchObject({
      id: messageId,
      kind: "time_proposal.v1",
      text: "Dinner Wednesday at 7pm Toronto.",
      data: { topic: "dinner", tz: "America/Toronto" },
      in_reply_to: null,
    });

    const one = await mcpPost(fang.apiKey, "tools/call", { name: "get_message", arguments: { id: messageId } });
    const got = JSON.parse(toolText(one.message)) as Json;
    expect(got.message).toMatchObject({ id: messageId, kind: "time_proposal.v1", in_reply_to: null });
    expect(await deliveryOf(messageId)).toEqual([{ status: "pending", attempt_count: 0, mode: "poll" }]);
  });
});
