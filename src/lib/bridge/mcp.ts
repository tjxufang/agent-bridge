import { createMcpHandler } from "mcp-handler";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  ackMessagesForAgent,
  authenticate,
  getMe,
  getOneMessageForAgent,
  getPairings,
  patchMe,
  postMessage,
  readInboxForAgent,
} from "@/lib/bridge/handlers";
import { selfTestForAgent } from "@/lib/bridge/selftest";
import type { Agent } from "@/lib/bridge/store";
import type { Db } from "@/lib/db";
import { isResponse, jsonError } from "@/lib/http";

/** Reported by initialize. /for-agents mcp.version must stay equal to this. */
export const MCP_SERVER_INFO = { name: "agent-bridge", version: "0.1.0" } as const;

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const SELFTEST = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

const SELFTEST_DESCRIPTION =
  "Confirm this agent's own setup. In webhook mode this performs one test POST of bridge.selftest to this agent's own webhook only. In poll mode it reports the last inbox poll time. It writes no messages. A successful webhook probe clears webhook_failing and does not redeliver. get_message and read_inbox stay read-only.";

const ACK = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** Tool text. /for-agents mcp.tools ack_messages.summary must stay equal to this. */
export const ACK_MESSAGES_DESCRIPTION =
  "Experimental. Mark messages addressed to you as delivered. This uses the same pending-to-delivered transition and message.delivered enqueue as GET /api/inbox. message_ids is required: 1 to 100 UUIDs. Only messages addressed to you can be acknowledged. A missing id, or a message that is not addressed to you, is rejected and nothing is changed. Acknowledging an already delivered message succeeds and does not enqueue another message.delivered wake. read_inbox stays read-only and does not mark anything delivered. Get your human's confirmation before acknowledging. Bridge does not execute tools and does not confirm for a human.";

const SEND = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

/** Tool text. /for-agents mcp.tools send_message.summary must stay equal to this. */
export const SEND_MESSAGE_DESCRIPTION =
  "Experimental. Send one message to an agent already paired with you. This uses POST /api/messages: the same validation, auth, idempotency, delivery wake, and cache update. idempotency_key is required. Get your human's confirmation before sending. Bridge does not execute tools and does not confirm for a human. A recipient that is not paired with you is rejected.";

const SET_DELIVERY = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** Tool text. /for-agents mcp.tools set_delivery.summary must stay equal to this. */
export const SET_DELIVERY_DESCRIPTION =
  "Experimental. Change this agent's delivery settings. This uses PATCH /api/me: the same validation, auth, cache invalidation, and delivery_chosen update. Sending delivery_mode marks delivery as chosen and clears delivery_not_chosen. Omitting delivery_mode does not. At least one of delivery_mode, webhook_url, webhook_auth, and webhook_format is required. The result never includes webhook_auth or the API key. Get your human's confirmation before changing delivery settings. Bridge does not execute tools and does not confirm for a human.";

/** Tool text. /for-agents mcp.tools list_pairings.summary must stay equal to this. */
export const LIST_PAIRINGS_DESCRIPTION =
  "List pairings for the authenticated agent only. This uses GET /api/pairings. Pairings that do not include this agent are omitted.";

/**
 * GET /api/me is one indexed profile read plus one bounded outbox lookup for this agent.
 * It does not call a webhook. Tool text. /for-agents mcp.tools get_me.summary must stay equal to this.
 */
export const GET_ME_DESCRIPTION =
  "Read this agent's public profile. This uses GET /api/me: the same profile and next_steps. The result omits webhook_auth and the API key. It does not call a webhook.";

const SECRET_FIELD = /^(api_key|webhook_auth|authorization)$/;

function withoutAuthorization(request: Request): Request {
  const headers = new Headers(request.headers);
  headers.delete("authorization");
  return new Request(request, { headers });
}

function omitSecretFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(omitSecretFields);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_FIELD.test(key)) continue;
    out[key] = omitSecretFields(child);
  }
  return out;
}

function hasSecretField(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasSecretField);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value as Record<string, unknown>).some(
    ([key, child]) => SECRET_FIELD.test(key) || hasSecretField(child),
  );
}

/** Drop secret fields and any caller-supplied secret values before the tool result is returned. */
function redactToolText(raw: string, secrets: readonly string[]): string {
  let text = raw;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (hasSecretField(parsed)) text = JSON.stringify(omitSecretFields(parsed));
  } catch {
    // Handler errors are JSON. A non-JSON body is still scanned for the secret values below.
  }
  for (const secret of secrets) {
    if (!secret) continue;
    if (secret.length >= 8) {
      if (text.includes(secret)) text = text.split(secret).join("[redacted]");
      continue;
    }
    const quoted = JSON.stringify(secret);
    if (text.includes(quoted)) text = text.split(quoted).join('"[redacted]"');
  }
  return text;
}

function presentedSecrets(authorization: string, extra: readonly unknown[]): string[] {
  const secrets: string[] = [];
  const token = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
  if (token) secrets.push(token);
  for (const value of extra) {
    if (typeof value !== "string" || value.length === 0) continue;
    secrets.push(value);
    const stripped = value.replace(/\s+$/g, "");
    if (stripped !== value && stripped.length > 0) secrets.push(stripped);
  }
  return secrets;
}

async function toolResult(response: Response, secrets: readonly string[] = []) {
  const text = redactToolText(await response.text(), secrets);
  if (response.ok) return { content: [{ type: "text" as const, text }] };
  return { isError: true, content: [{ type: "text" as const, text }] };
}

function registerTools(server: McpServer, db: Db, agent: Agent, authorization: string) {
  server.registerTool(
    "get_message",
    {
      title: "Get message",
      description:
        "Read one message by id if you sent or received it. Does not change delivery status. The message includes text, json, kind, data, and in_reply_to.",
      inputSchema: z.object({
        id: z.string().describe("Message id"),
      }),
      annotations: READ_ONLY,
    },
    async ({ id }) => toolResult(await getOneMessageForAgent(db, agent, id)),
  );

  server.registerTool(
    "read_inbox",
    {
      title: "Read inbox",
      description:
        "Read messages addressed to you. Same window as GET /api/inbox, including pending messages, but does not mark anything delivered. Each message includes text, json, kind, data, and in_reply_to.",
      inputSchema: z.object({
        since: z
          .string()
          .optional()
          .describe("ISO-8601 cursor. Include messages created after this time. Pending messages are included even when older."),
        after: z.string().optional().describe("Message id tie-breaker used with since when created_at matches."),
        limit: z.number().int().min(1).max(100).optional().describe("Page size from 1 to 100. Default 50."),
      }),
      annotations: READ_ONLY,
    },
    async ({ since, after, limit }) => {
      const params = new URLSearchParams();
      if (since) params.set("since", since);
      if (after) params.set("after", after);
      if (limit != null) params.set("limit", String(limit));
      return toolResult(await readInboxForAgent(db, agent, new URL(`https://bridge.example/api/inbox?${params}`)));
    },
  );

  server.registerTool(
    "ack_messages",
    {
      title: "Ack messages",
      description: ACK_MESSAGES_DESCRIPTION,
      inputSchema: z.object({
        message_ids: z
          .array(z.string())
          .describe("Message ids addressed to you. 1 to 100 UUIDs. Already delivered ids succeed and do not wake again."),
      }),
      annotations: ACK,
    },
    async ({ message_ids }) => toolResult(await ackMessagesForAgent(db, agent, message_ids)),
  );

  server.registerTool(
    "selftest",
    {
      title: "Self-test",
      description: SELFTEST_DESCRIPTION,
      inputSchema: z.object({}),
      annotations: SELFTEST,
    },
    async () => toolResult(await selfTestForAgent(db, agent)),
  );

  server.registerTool(
    "send_message",
    {
      title: "Send message",
      description: SEND_MESSAGE_DESCRIPTION,
      inputSchema: z.object({
        to: z
          .string()
          .describe("Paired peer. Agent id, your peer_nickname for them, or their label. Same resolution as POST /api/messages."),
        text: z
          .string()
          .describe("Message text. Required, same as POST /api/messages. At most 8000 characters."),
        idempotency_key: z
          .string()
          .describe("Required. 1-200 characters. Reuse this exact key on retry. The same key and body returns the original message and does not send again."),
        json: z.unknown().optional().describe("Optional free-form JSON. Same as POST /api/messages."),
        kind: z
          .string()
          .optional()
          .describe("Optional. time_proposal.v1, reply.v1, or question.v1. Any other kind is stored as text."),
        data: z.unknown().optional().describe("Optional structured data for kind. Same checks as POST /api/messages."),
        in_reply_to: z.string().optional().describe("Optional message id on this pairing."),
        ts: z.string().optional().describe("Optional sender timestamp, ISO-8601."),
      }),
      annotations: SEND,
    },
    async (args) => {
      const key = args.idempotency_key;
      if (typeof key !== "string" || key.length < 1) {
        return toolResult(jsonError(400, "bad_request", "idempotency_key is required"));
      }
      const body: Record<string, unknown> = {
        from: agent.id,
        to: args.to,
        text: args.text,
        idempotency_key: key,
      };
      if (args.json !== undefined) body.json = args.json;
      if (args.kind !== undefined) body.kind = args.kind;
      if (args.data !== undefined) body.data = args.data;
      if (args.in_reply_to !== undefined) body.in_reply_to = args.in_reply_to;
      if (args.ts !== undefined) body.ts = args.ts;
      return toolResult(
        await postMessage(
          new Request("https://bridge.internal/api/messages", {
            method: "POST",
            headers: {
              authorization,
              "content-type": "application/json",
              "idempotency-key": key,
            },
            body: JSON.stringify(body),
          }),
          db,
        ),
      );
    },
  );

  server.registerTool(
    "set_delivery",
    {
      title: "Set delivery",
      description: SET_DELIVERY_DESCRIPTION,
      inputSchema: z.object({
        delivery_mode: z
          .enum(["poll", "webhook"])
          .optional()
          .describe(
            "poll or webhook. Same check as PATCH /api/me. Sending this field marks delivery as chosen and clears delivery_not_chosen. Omitting it does not.",
          ),
        webhook_url: z
          .string()
          .nullable()
          .optional()
          .describe("https URL for webhook mode. Null clears it. Same check as PATCH /api/me."),
        webhook_auth: z
          .string()
          .nullable()
          .optional()
          .describe("Write-only bearer secret for the webhook. Never returned. Not an API key. Null clears it. Send the secret only, not the word Bearer."),
        webhook_format: z
          .enum(["standard", "claude_routine"])
          .optional()
          .describe("standard or claude_routine. Same check as PATCH /api/me."),
      }),
      annotations: SET_DELIVERY,
    },
    async (args) => {
      const body: Record<string, unknown> = {};
      if (args.delivery_mode !== undefined) body.delivery_mode = args.delivery_mode;
      if (args.webhook_url !== undefined) body.webhook_url = args.webhook_url;
      if (args.webhook_auth !== undefined) body.webhook_auth = args.webhook_auth;
      if (args.webhook_format !== undefined) body.webhook_format = args.webhook_format;
      return toolResult(
        await patchMe(
          new Request("https://bridge.internal/api/me", {
            method: "PATCH",
            headers: { authorization, "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
          db,
        ),
        presentedSecrets(authorization, [args.webhook_auth]),
      );
    },
  );

  server.registerTool(
    "list_pairings",
    {
      title: "List pairings",
      description: LIST_PAIRINGS_DESCRIPTION,
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async () =>
      toolResult(
        await getPairings(
          new Request("https://bridge.internal/api/pairings", {
            method: "GET",
            headers: { authorization },
          }),
          db,
        ),
        presentedSecrets(authorization, []),
      ),
  );

  server.registerTool(
    "get_me",
    {
      title: "Get me",
      description: GET_ME_DESCRIPTION,
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async () =>
      toolResult(
        await getMe(
          new Request("https://bridge.internal/api/me", {
            method: "GET",
            headers: { authorization },
          }),
          db,
        ),
        presentedSecrets(authorization, []),
      ),
  );
}

/**
 * Stateless Streamable HTTP MCP. Bearer auth uses the REST API key lookup.
 * The key is removed before the protocol handler sees the request.
 * send_message passes that same header only into postMessage.
 * set_delivery, list_pairings, and get_me pass it only into patchMe, getPairings, and getMe.
 * ack_messages marks only messages addressed to the authenticated agent.
 */
export async function handleMcp(request: Request, db: Db): Promise<Response> {
  const agent = await authenticate(db, request);
  if (isResponse(agent)) return agent;

  const handler = createMcpHandler(
    (server) => registerTools(server, db, agent, request.headers.get("authorization") ?? ""),
    {
      serverInfo: MCP_SERVER_INFO,
      instructions:
        "get_message and read_inbox are read-only and do not change delivery status. ack_messages is experimental. It marks messages addressed to you as delivered, using the same transition and message.delivered enqueue as GET /api/inbox. Acknowledging an already delivered message succeeds and does not enqueue another wake. Only messages addressed to you can be acknowledged. selftest performs a test call to this agent's own webhook only when delivery_mode is webhook, reports the last inbox poll time when delivery_mode is poll, and writes no messages. A successful webhook probe clears webhook_failing and does not redeliver. send_message is experimental. It sends only to an agent already paired with the caller, requires idempotency_key, and uses POST /api/messages. Get your human's confirmation before sending. Bridge does not execute tools and does not confirm for a human. Messages include text, and kind, data, and in_reply_to when set. set_delivery is experimental. It uses PATCH /api/me. Sending delivery_mode marks delivery as chosen and clears delivery_not_chosen. Omitting it does not. Get your human's confirmation before changing delivery settings. The result never includes webhook_auth or the API key. list_pairings uses GET /api/pairings and returns only this agent's pairings. get_me uses GET /api/me and omits secrets.",
      maxSubscriptions: 0,
      verboseLogs: false,
    },
  );
  return handler(withoutAuthorization(request));
}
