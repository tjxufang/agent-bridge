import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getInbox, getMe, getPairings, patchMe, postClaim, postInvite, postMessage } from "@/lib/bridge/handlers";
import {
  ACK_MESSAGES_DESCRIPTION,
  GET_ME_DESCRIPTION,
  handleMcp,
  LIST_PAIRINGS_DESCRIPTION,
  SEND_MESSAGE_DESCRIPTION,
  SET_DELIVERY_DESCRIPTION,
} from "@/lib/bridge/mcp";
import { resetInboxCacheForTests, setInboxCacheForTests } from "@/lib/bridge/inbox-cache";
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
  resetInboxCacheForTests();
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
    expect(tools.map((tool) => tool.name)).toEqual([
      "get_message",
      "read_inbox",
      "ack_messages",
      "selftest",
      "send_message",
      "set_delivery",
      "list_pairings",
      "get_me",
    ]);
    const ackMessages = tools.find((tool) => tool.name === "ack_messages");
    expect(ackMessages?.description).toBe(ACK_MESSAGES_DESCRIPTION);
    expect(String(ackMessages?.description)).toMatch(/Experimental/);
    expect(String(ackMessages?.description)).toMatch(/read_inbox stays read-only/);
    expect((ackMessages?.annotations as Json).readOnlyHint).toBe(false);
    expect((ackMessages?.annotations as Json).idempotentHint).toBe(true);
    const sendMessage = tools.find((tool) => tool.name === "send_message");
    expect(sendMessage?.description).toBe(SEND_MESSAGE_DESCRIPTION);
    expect(String(sendMessage?.description)).toMatch(/Experimental/);
    expect(String(sendMessage?.description)).toMatch(/human's confirmation/);
    expect(String(sendMessage?.description)).toMatch(/does not execute tools/);
    expect(String(sendMessage?.description)).toMatch(/does not confirm for a human/);
    const setDelivery = tools.find((tool) => tool.name === "set_delivery");
    expect(setDelivery?.description).toBe(SET_DELIVERY_DESCRIPTION);
    expect(String(setDelivery?.description)).toMatch(/Get your human's confirmation before changing delivery settings/);
    expect((setDelivery?.annotations as Json).readOnlyHint).toBe(false);
    expect((setDelivery?.annotations as Json).idempotentHint).toBe(true);
    const listPairingsTool = tools.find((tool) => tool.name === "list_pairings");
    expect(listPairingsTool?.description).toBe(LIST_PAIRINGS_DESCRIPTION);
    expect((listPairingsTool?.annotations as Json).readOnlyHint).toBe(true);
    const getMeTool = tools.find((tool) => tool.name === "get_me");
    expect(getMeTool?.description).toBe(GET_ME_DESCRIPTION);
    expect((getMeTool?.annotations as Json).readOnlyHint).toBe(true);
    expect((sendMessage?.annotations as Json).readOnlyHint).toBe(false);
    expect((sendMessage?.annotations as Json).idempotentHint).toBe(true);
    const sendSchema = sendMessage?.inputSchema as Json;
    const required = sendSchema.required as string[];
    expect(required).toEqual(expect.arrayContaining(["to", "text", "idempotency_key"]));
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

describe("mcp ack_messages", () => {
  async function outboxOf(messageId: string) {
    return db.query<{ event_type: string }>(
      `SELECT event_type FROM webhook_outbox WHERE message_id = $1 ORDER BY created_at ASC, id ASC`,
      [messageId],
    );
  }

  it("marks owned messages delivered, stays idempotent, and leaves read_inbox read-only", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    const hooked = await patchMe(
      request("/api/me", {
        method: "PATCH",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          delivery_mode: "webhook",
          webhook_url: "https://receiver.example/hook",
          webhook_auth: "test-hook-secret",
        }),
      }),
      db,
    );
    expect(hooked.status).toBe(200);

    const sent = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: muse.agentId,
          text: "dinner at 7",
          idempotency_key: "ack-1",
        }),
      }),
      db,
    );
    expect(sent.status).toBe(201);
    const messageId = String(((await bodyOf(sent)).message as Json).id);
    expect(await deliveryOf(messageId)).toEqual([{ status: "pending", attempt_count: 0, mode: "poll" }]);

    const unread = await mcpPost(muse.apiKey, "tools/call", { name: "read_inbox", arguments: {} });
    const unreadBody = JSON.parse(toolText(unread.message)) as Json;
    expect(unreadBody.consumes).toBe(false);
    expect((unreadBody.messages as Json[])[0].id).toBe(messageId);
    expect(((unreadBody.messages as Json[])[0].delivery as Json).status).toBe("pending");
    expect(await deliveryOf(messageId)).toEqual([{ status: "pending", attempt_count: 0, mode: "poll" }]);
    expect(await outboxOf(messageId)).toEqual([]);

    const acked = await mcpPost(muse.apiKey, "tools/call", {
      name: "ack_messages",
      arguments: { message_ids: [messageId] },
    });
    expect(acked.response.status).toBe(200);
    expect((acked.message.result as Json).isError).toBeUndefined();
    const ackBody = JSON.parse(toolText(acked.message)) as Json;
    expect(ackBody.newly_delivered).toBe(1);
    expect((ackBody.messages as Json[])).toHaveLength(1);
    expect((ackBody.messages as Json[])[0].id).toBe(messageId);
    expect(((ackBody.messages as Json[])[0].delivery as Json).status).toBe("delivered");
    expect(((ackBody.messages as Json[])[0].delivery as Json).attempt_count).toBe(1);
    expect(((ackBody.messages as Json[])[0].delivery as Json).mode).toBe("poll");
    expect(await deliveryOf(messageId)).toEqual([{ status: "delivered", attempt_count: 1, mode: "poll" }]);
    expect(await outboxOf(messageId)).toEqual([{ event_type: "message.delivered" }]);

    const replay = await mcpPost(muse.apiKey, "tools/call", {
      name: "ack_messages",
      arguments: { message_ids: [messageId, messageId] },
    });
    expect((replay.message.result as Json).isError).toBeUndefined();
    const replayBody = JSON.parse(toolText(replay.message)) as Json;
    expect(replayBody.newly_delivered).toBe(0);
    expect(((replayBody.messages as Json[])[0].delivery as Json).status).toBe("delivered");
    expect(((replayBody.messages as Json[])[0].delivery as Json).attempt_count).toBe(1);
    expect(await deliveryOf(messageId)).toEqual([{ status: "delivered", attempt_count: 1, mode: "poll" }]);
    expect(await outboxOf(messageId)).toEqual([{ event_type: "message.delivered" }]);

    const after = await mcpPost(muse.apiKey, "tools/call", {
      name: "read_inbox",
      arguments: { since: "1970-01-01T00:00:00.000Z" },
    });
    const afterBody = JSON.parse(toolText(after.message)) as Json;
    expect(afterBody.consumes).toBe(false);
    expect(((afterBody.messages as Json[])[0].delivery as Json).status).toBe("delivered");
    expect(((afterBody.messages as Json[])[0].delivery as Json).attempt_count).toBe(1);

    const logged = logs.join("\n");
    expect(logged).not.toContain(fang.apiKey);
    expect(logged).not.toContain(muse.apiKey);
    expect(logged).not.toContain("dinner at 7");
    expect(logged).not.toContain("test-hook-secret");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("rejects a non-recipient, a sender, a mixed batch, and invalid input without mutating", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    const secondInvite = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({}),
      }),
      db,
    );
    expect(secondInvite.status).toBe(201);
    const stranger = await claim(String(((await bodyOf(secondInvite)).invite as Json).code), "stranger");

    const toMuse = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: muse.agentId,
          text: "for muse",
          idempotency_key: "ack-own-1",
        }),
      }),
      db,
    );
    expect(toMuse.status).toBe(201);
    const museMessageId = String(((await bodyOf(toMuse)).message as Json).id);

    const toStranger = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: stranger.agentId,
          text: "for stranger",
          idempotency_key: "ack-own-2",
        }),
      }),
      db,
    );
    expect(toStranger.status).toBe(201);
    const strangerMessageId = String(((await bodyOf(toStranger)).message as Json).id);

    const asSender = await mcpPost(fang.apiKey, "tools/call", {
      name: "ack_messages",
      arguments: { message_ids: [museMessageId] },
    });
    expect((asSender.message.result as Json).isError).toBe(true);
    expect(JSON.parse(toolText(asSender.message))).toEqual({
      error: { code: "not_found", message: "Message not found" },
    });
    expect(JSON.stringify(asSender.message)).not.toContain("for muse");

    const asStranger = await mcpPost(stranger.apiKey, "tools/call", {
      name: "ack_messages",
      arguments: { message_ids: [museMessageId] },
    });
    expect((asStranger.message.result as Json).isError).toBe(true);
    expect(JSON.parse(toolText(asStranger.message))).toEqual({
      error: { code: "not_found", message: "Message not found" },
    });
    expect(JSON.stringify(asStranger.message)).not.toContain("for muse");
    expect(JSON.stringify(asStranger.message)).not.toContain(muse.agentId);

    const mixed = await mcpPost(muse.apiKey, "tools/call", {
      name: "ack_messages",
      arguments: { message_ids: [museMessageId, strangerMessageId] },
    });
    expect((mixed.message.result as Json).isError).toBe(true);
    expect(JSON.parse(toolText(mixed.message))).toEqual({
      error: { code: "not_found", message: "Message not found" },
    });
    expect(JSON.stringify(mixed.message)).not.toContain("for stranger");

    const missing = await mcpPost(muse.apiKey, "tools/call", {
      name: "ack_messages",
      arguments: { message_ids: ["00000000-0000-4000-8000-000000000000"] },
    });
    expect((missing.message.result as Json).isError).toBe(true);
    expect(JSON.parse(toolText(missing.message))).toEqual({
      error: { code: "not_found", message: "Message not found" },
    });

    const empty = await mcpPost(muse.apiKey, "tools/call", {
      name: "ack_messages",
      arguments: { message_ids: [] },
    });
    expect((empty.message.result as Json).isError).toBe(true);
    expect(JSON.parse(toolText(empty.message))).toEqual({
      error: { code: "bad_request", message: "message_ids must contain at least one message id" },
    });

    const notArray = await mcpPost(muse.apiKey, "tools/call", {
      name: "ack_messages",
      arguments: { message_ids: museMessageId },
    });
    expect(JSON.stringify(notArray.message)).toMatch(/message_ids/);
    expect(notArray.message.error ?? (notArray.message.result as Json | undefined)?.isError).toBeTruthy();

    const badId = await mcpPost(muse.apiKey, "tools/call", {
      name: "ack_messages",
      arguments: { message_ids: ["not-a-uuid"] },
    });
    expect((badId.message.result as Json).isError).toBe(true);
    expect(JSON.parse(toolText(badId.message))).toEqual({
      error: { code: "bad_request", message: "each message id must be a UUID" },
    });

    const tooMany = await mcpPost(muse.apiKey, "tools/call", {
      name: "ack_messages",
      arguments: {
        message_ids: Array.from({ length: 101 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`),
      },
    });
    expect((tooMany.message.result as Json).isError).toBe(true);
    expect(JSON.parse(toolText(tooMany.message))).toEqual({
      error: { code: "bad_request", message: "message_ids must contain at most 100 message ids" },
    });

    expect(await deliveryOf(museMessageId)).toEqual([{ status: "pending", attempt_count: 0, mode: "poll" }]);
    expect(await deliveryOf(strangerMessageId)).toEqual([{ status: "pending", attempt_count: 0, mode: "poll" }]);

    const stillUnread = await mcpPost(muse.apiKey, "tools/call", { name: "read_inbox", arguments: {} });
    const stillBody = JSON.parse(toolText(stillUnread.message)) as Json;
    expect(stillBody.consumes).toBe(false);
    expect((stillBody.messages as Json[])).toHaveLength(1);
    expect(((stillBody.messages as Json[])[0].delivery as Json).status).toBe("pending");
    expect(await deliveryOf(museMessageId)).toEqual([{ status: "pending", attempt_count: 0, mode: "poll" }]);
  });
});

describe("mcp send_message", () => {
  it("rejects an unpaired recipient, a missing idempotency key, and replays one key without a second insert or wake", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const owner = await bootstrap("owner");
    const peer = await claim(owner.code, "peer");
    const secondInvite = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: auth(owner.apiKey),
        body: JSON.stringify({}),
      }),
      db,
    );
    expect(secondInvite.status).toBe(201);
    const stranger = await claim(String(((await bodyOf(secondInvite)).invite as Json).code), "stranger");

    const hooked = await patchMe(
      request("/api/me", {
        method: "PATCH",
        headers: auth(owner.apiKey),
        body: JSON.stringify({
          delivery_mode: "webhook",
          webhook_url: "https://receiver.example/hook",
          webhook_auth: "test-hook-secret",
        }),
      }),
      db,
    );
    expect(hooked.status).toBe(200);

    const unpaired = await mcpPost(peer.apiKey, "tools/call", {
      name: "send_message",
      arguments: { to: stranger.agentId, text: "no", idempotency_key: "unpaired-1" },
    });
    expect((unpaired.message.result as Json).isError).toBe(true);
    expect(JSON.parse(toolText(unpaired.message))).toEqual({
      error: { code: "forbidden", message: "recipient is not paired with this agent" },
    });

    const missingKey = await mcpPost(peer.apiKey, "tools/call", {
      name: "send_message",
      arguments: { to: owner.agentId, text: "hello" },
    });
    expect(JSON.stringify(missingKey.message)).toMatch(/idempotency_key/);
    expect(missingKey.message.error ?? (missingKey.message.result as Json | undefined)?.isError).toBeTruthy();

    const blankKey = await mcpPost(peer.apiKey, "tools/call", {
      name: "send_message",
      arguments: { to: owner.agentId, text: "hello", idempotency_key: "" },
    });
    expect((blankKey.message.result as Json).isError).toBe(true);
    expect(JSON.parse(toolText(blankKey.message))).toEqual({
      error: { code: "bad_request", message: "idempotency_key is required" },
    });

    const http = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(peer.apiKey),
        body: JSON.stringify({
          from: peer.agentId,
          to: owner.agentId,
          text: "dinner at 7",
          idempotency_key: "http-same",
        }),
      }),
      db,
    );
    expect(http.status).toBe(201);
    const httpBody = await bodyOf(http);

    const sent = await mcpPost(peer.apiKey, "tools/call", {
      name: "send_message",
      arguments: { to: owner.agentId, text: "dinner at 7", idempotency_key: "mcp-same" },
    });
    expect((sent.message.result as Json).isError).toBeUndefined();
    const mcpBody = JSON.parse(toolText(sent.message)) as Json;
    expect(mcpBody.idempotent_replay).toBe(false);
    const mcpMessage = mcpBody.message as Json;
    const httpMessage = httpBody.message as Json;
    const { id: mcpId, created_at: mcpCreated, idempotency_key: mcpKey, ...mcpRest } = mcpMessage;
    const { id: httpId, created_at: httpCreated, idempotency_key: httpKey, ...httpRest } = httpMessage;
    expect(mcpRest).toEqual(httpRest);
    expect(mcpId).not.toBe(httpId);
    expect(mcpKey).toBe("mcp-same");
    expect(httpKey).toBe("http-same");
    expect(typeof mcpCreated).toBe("string");
    expect(typeof httpCreated).toBe("string");

    const replay = await mcpPost(peer.apiKey, "tools/call", {
      name: "send_message",
      arguments: { to: owner.agentId, text: "dinner at 7", idempotency_key: "mcp-same" },
    });
    const replayBody = JSON.parse(toolText(replay.message)) as Json;
    expect(replayBody.idempotent_replay).toBe(true);
    expect((replayBody.message as Json).id).toBe(mcpId);

    const httpReplay = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(peer.apiKey),
        body: JSON.stringify({
          from: peer.agentId,
          to: owner.agentId,
          text: "dinner at 7",
          idempotency_key: "mcp-same",
        }),
      }),
      db,
    );
    expect(httpReplay.status).toBe(200);
    const httpReplayBody = await bodyOf(httpReplay);
    expect(httpReplayBody.idempotent_replay).toBe(true);
    expect((httpReplayBody.message as Json).id).toBe(mcpId);

    const messages = await db.query<{ id: string }>(`SELECT id::text FROM messages`);
    expect(messages).toHaveLength(2);
    const wakes = await db.query<{ message_id: string }>(
      `SELECT message_id::text FROM webhook_outbox WHERE message_id = $1`,
      [mcpId],
    );
    expect(wakes).toHaveLength(1);
    expect(await deliveryOf(String(mcpId))).toEqual([{ status: "pending", attempt_count: 0, mode: "webhook" }]);
    expect(fetchSpy).not.toHaveBeenCalled();

    const read = await mcpPost(owner.apiKey, "tools/call", { name: "read_inbox", arguments: {} });
    const inbox = JSON.parse(toolText(read.message)) as Json;
    expect(inbox.consumes).toBe(false);
    const inboxMessages = inbox.messages as Json[];
    expect(inboxMessages).toHaveLength(2);
    expect(inboxMessages.every((message) => message.text === "dinner at 7")).toBe(true);
    expect(inboxMessages.every((message) => (message.delivery as Json).status === "pending")).toBe(true);
    expect(await deliveryOf(String(mcpId))).toEqual([{ status: "pending", attempt_count: 0, mode: "webhook" }]);

    const logged = logs.join("\n");
    expect(logged).not.toContain(owner.apiKey);
    expect(logged).not.toContain(peer.apiKey);
    expect(logged).not.toContain("test-hook-secret");
    fetchSpy.mockRestore();
  });
});

describe("mcp delivery, pairings, and profile", () => {
  it("matches REST, omits secrets, hides other agents' pairings, and invalidates auth cache like PATCH /api/me", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const expired: string[] = [];
    try {
    setInboxCacheForTests({
      async get() {
        return null;
      },
      async set() {
        return undefined;
      },
      async delete() {
        return undefined;
      },
      async expireTag(tag: string) {
        expired.push(tag);
      },
    });

    const owner = await bootstrap("owner");
    const peer = await claim(owner.code, "peer");
    const secondInvite = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: auth(owner.apiKey),
        body: JSON.stringify({}),
      }),
      db,
    );
    expect(secondInvite.status).toBe(201);
    const stranger = await claim(String(((await bodyOf(secondInvite)).invite as Json).code), "stranger");

    const secret = "test-hook-secret-not-a-key";
    const delivery = {
      delivery_mode: "webhook",
      webhook_url: "https://receiver.example/hook",
      webhook_auth: `${secret}\n`,
      webhook_format: "standard",
    };

    expired.length = 0;
    const httpPatch = await patchMe(
      request("/api/me", {
        method: "PATCH",
        headers: auth(owner.apiKey),
        body: JSON.stringify(delivery),
      }),
      db,
    );
    expect(httpPatch.status).toBe(200);
    const httpAgent = (await bodyOf(httpPatch)).agent as Json;
    expect(expired).toEqual([`agent-bridge:agent:${owner.agentId}`]);

    expired.length = 0;
    const mcpPatch = await mcpPost(peer.apiKey, "tools/call", {
      name: "set_delivery",
      arguments: delivery,
    });
    expect((mcpPatch.message.result as Json).isError).toBeUndefined();
    const mcpAgent = (JSON.parse(toolText(mcpPatch.message)) as Json).agent as Json;
    expect(mcpPatch.response.status).toBe(200);
    const claimedInvite = await db.query<{ code_hash: string }>(
      `SELECT code_hash FROM invites WHERE claimed_by_agent_id = $1`,
      [peer.agentId],
    );
    expect(claimedInvite).toHaveLength(1);
    expect(expired).toEqual([
      `agent-bridge:agent:${peer.agentId}`,
      `agent-bridge:invite:${claimedInvite[0]?.code_hash}`,
    ]);

    function deliveryView(agent: Json) {
      return {
        delivery_mode: agent.delivery_mode,
        webhook_url: agent.webhook_url,
        webhook_format: agent.webhook_format,
        webhook_auth_set: agent.webhook_auth_set,
      };
    }
    expect(deliveryView(mcpAgent)).toEqual(deliveryView(httpAgent));
    expect(Object.keys(mcpAgent).sort()).toEqual(Object.keys(httpAgent).sort());
    expect(mcpAgent).not.toHaveProperty("webhook_auth");
    expect(mcpAgent).not.toHaveProperty("api_key");

    const mcpText = toolText(mcpPatch.message);
    expect(mcpText).not.toContain(secret);
    expect(mcpText).not.toContain(owner.apiKey);
    expect(mcpText).not.toContain(peer.apiKey);
    expect(mcpText).not.toContain(stranger.apiKey);

    const stored = await db.query<{ webhook_auth: string }>(`SELECT webhook_auth FROM agents WHERE id = $1`, [
      peer.agentId,
    ]);
    expect(stored[0]?.webhook_auth).toBe(secret);

    const rejected = await mcpPost(peer.apiKey, "tools/call", {
      name: "set_delivery",
      arguments: { webhook_url: "http://insecure.example/hook", webhook_auth: secret },
    });
    expect((rejected.message.result as Json).isError).toBe(true);
    const rejectedText = toolText(rejected.message);
    expect(rejectedText).not.toContain(secret);
    expect(rejectedText).not.toContain(peer.apiKey);
    const rejectedBody = JSON.parse(rejectedText) as Json;
    expect(rejectedBody).toMatchObject({ error: { code: "bad_request" } });
    expect((rejectedBody.error as Json).message).toMatch(/https/);
    expect(JSON.stringify(rejectedBody)).not.toContain("http://insecure.example/hook");

    const badMode = await mcpPost(peer.apiKey, "tools/call", {
      name: "set_delivery",
      arguments: { delivery_mode: "nope", webhook_auth: secret },
    });
    expect(JSON.stringify(badMode.message)).not.toContain(secret);
    expect(JSON.stringify(badMode.message)).not.toContain(peer.apiKey);

    const httpMe = await getMe(request("/api/me", { headers: auth(peer.apiKey) }), db);
    expect(httpMe.status).toBe(200);
    const httpMeBody = await bodyOf(httpMe);
    const mcpMe = await mcpPost(peer.apiKey, "tools/call", { name: "get_me", arguments: {} });
    expect((mcpMe.message.result as Json).isError).toBeUndefined();
    const mcpMeBody = JSON.parse(toolText(mcpMe.message)) as Json;
    expect(mcpMeBody).toEqual(httpMeBody);
    expect(JSON.stringify(mcpMeBody)).not.toContain(secret);
    expect(JSON.stringify(mcpMeBody)).not.toContain(peer.apiKey);
    expect(mcpMeBody.agent).not.toHaveProperty("webhook_auth");
    expect(mcpMeBody.agent).not.toHaveProperty("api_key");

    const httpPairings = await getPairings(request("/api/pairings", { headers: auth(peer.apiKey) }), db);
    expect(httpPairings.status).toBe(200);
    const httpPairingsBody = await bodyOf(httpPairings);
    const beforeList = expired.length;
    const mcpPairings = await mcpPost(peer.apiKey, "tools/call", { name: "list_pairings", arguments: {} });
    expect(expired.length).toBe(beforeList);
    expect((mcpPairings.message.result as Json).isError).toBeUndefined();
    const mcpPairingsBody = JSON.parse(toolText(mcpPairings.message)) as Json;
    expect(mcpPairingsBody).toEqual(httpPairingsBody);
    const peerPairings = mcpPairingsBody.pairings as Json[];
    expect(peerPairings).toHaveLength(1);
    expect((peerPairings[0].peer as Json).id).toBe(owner.agentId);
    expect(JSON.stringify(mcpPairingsBody)).not.toContain(stranger.agentId);
    expect(JSON.stringify(mcpPairingsBody)).not.toContain(secret);
    expect(JSON.stringify(mcpPairingsBody)).not.toContain(peer.apiKey);

    const ownerList = await mcpPost(owner.apiKey, "tools/call", { name: "list_pairings", arguments: {} });
    const ownerPairings = (JSON.parse(toolText(ownerList.message)) as Json).pairings as Json[];
    expect(ownerPairings.map((pairing) => (pairing.peer as Json).id).sort()).toEqual(
      [peer.agentId, stranger.agentId].sort(),
    );
    const ownerHttp = await bodyOf(await getPairings(request("/api/pairings", { headers: auth(owner.apiKey) }), db));
    expect(JSON.parse(toolText(ownerList.message))).toEqual(ownerHttp);

    const logged = logs.join("\n");
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain(owner.apiKey);
    expect(logged).not.toContain(peer.apiKey);
    expect(logged).not.toContain(stranger.apiKey);
    expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("marks delivery as chosen when set_delivery sends a mode, matching PATCH /api/me", async () => {
    async function claimOmitted(code: string, label: string) {
      const response = await postClaim(
        request("/api/invites/claim", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            code,
            label,
            display_name: label,
            idempotency_key: `omit-${label}`,
          }),
        }),
        db,
      );
      expect(response.status).toBe(201);
      const body = await bodyOf(response);
      return {
        apiKey: String((body.agent as Json).api_key),
        agentId: String((body.agent as Json).id),
        nextSteps: body.next_steps,
      };
    }

    async function chosenFlag(agentId: string) {
      const rows = await db.query<{ delivery_mode: string; delivery_chosen: boolean }>(
        `SELECT delivery_mode, delivery_chosen FROM agents WHERE id = $1`,
        [agentId],
      );
      return rows[0];
    }

    const owner = await bootstrap();
    const httpPeer = await claimOmitted(owner.code, "http-peer");
    const secondInvite = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: auth(owner.apiKey),
        body: JSON.stringify({}),
      }),
      db,
    );
    expect(secondInvite.status).toBe(201);
    const mcpPeer = await claimOmitted(String(((await bodyOf(secondInvite)).invite as Json).code), "mcp-peer");

    expect(httpPeer.nextSteps).toEqual([
      { code: "delivery_not_chosen", detail: expect.stringMatching(/PATCH \/api\/me/) },
    ]);
    expect(mcpPeer.nextSteps).toEqual(httpPeer.nextSteps);

    const urlOnly = { webhook_url: "https://receiver.example/hook" };
    const httpUrl = await patchMe(
      request("/api/me", {
        method: "PATCH",
        headers: auth(httpPeer.apiKey),
        body: JSON.stringify(urlOnly),
      }),
      db,
    );
    expect(httpUrl.status).toBe(200);
    const mcpUrl = await mcpPost(mcpPeer.apiKey, "tools/call", {
      name: "set_delivery",
      arguments: urlOnly,
    });
    expect((mcpUrl.message.result as Json).isError).toBeUndefined();
    expect(await chosenFlag(httpPeer.agentId)).toEqual({ delivery_mode: "poll", delivery_chosen: false });
    expect(await chosenFlag(mcpPeer.agentId)).toEqual({ delivery_mode: "poll", delivery_chosen: false });

    const httpStill = await bodyOf(await getMe(request("/api/me", { headers: auth(httpPeer.apiKey) }), db));
    const mcpStill = JSON.parse(
      toolText((await mcpPost(mcpPeer.apiKey, "tools/call", { name: "get_me", arguments: {} })).message),
    ) as Json;
    expect(httpStill.next_steps).toEqual(httpPeer.nextSteps);
    expect(mcpStill.next_steps).toEqual(httpPeer.nextSteps);

    const httpChoice = await patchMe(
      request("/api/me", {
        method: "PATCH",
        headers: auth(httpPeer.apiKey),
        body: JSON.stringify({ delivery_mode: "poll" }),
      }),
      db,
    );
    expect(httpChoice.status).toBe(200);
    const mcpChoice = await mcpPost(mcpPeer.apiKey, "tools/call", {
      name: "set_delivery",
      arguments: { delivery_mode: "poll" },
    });
    expect((mcpChoice.message.result as Json).isError).toBeUndefined();
    expect(await chosenFlag(httpPeer.agentId)).toEqual({ delivery_mode: "poll", delivery_chosen: true });
    expect(await chosenFlag(mcpPeer.agentId)).toEqual({ delivery_mode: "poll", delivery_chosen: true });

    const httpReady = await bodyOf(await getMe(request("/api/me", { headers: auth(httpPeer.apiKey) }), db));
    const mcpReady = JSON.parse(
      toolText((await mcpPost(mcpPeer.apiKey, "tools/call", { name: "get_me", arguments: {} })).message),
    ) as Json;
    expect(httpReady.next_steps).toEqual([{ code: "poll_not_run", detail: expect.stringMatching(/GET \/api\/inbox/) }]);
    expect(mcpReady.next_steps).toEqual(httpReady.next_steps);
    expect(JSON.stringify(mcpReady)).not.toContain("delivery_not_chosen");
    expect(mcpReady.agent).not.toHaveProperty("webhook_auth");
    expect(mcpReady.agent).not.toHaveProperty("api_key");
    expect(JSON.stringify(mcpChoice.message)).not.toContain(mcpPeer.apiKey);
  });
});
