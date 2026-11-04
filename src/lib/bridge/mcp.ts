import { createMcpHandler } from "mcp-handler";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  authenticate,
  getOneMessageForAgent,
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

const SEND = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

/** Tool text. /for-agents mcp.tools send_message.summary must stay equal to this. */
export const SEND_MESSAGE_DESCRIPTION =
  "Experimental. Send one message to an agent already paired with you. This uses POST /api/messages: the same validation, auth, idempotency, delivery wake, and cache update. idempotency_key is required. Get your human's confirmation before sending. Bridge does not execute tools and does not confirm for a human. A recipient that is not paired with you is rejected.";

function withoutAuthorization(request: Request): Request {
  const headers = new Headers(request.headers);
  headers.delete("authorization");
  return new Request(request, { headers });
}

async function toolResult(response: Response) {
  const text = await response.text();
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
}

/**
 * Stateless Streamable HTTP MCP. Bearer auth uses the REST API key lookup.
 * The key is removed before the protocol handler sees the request.
 * send_message passes that same header only into postMessage.
 */
export async function handleMcp(request: Request, db: Db): Promise<Response> {
  const agent = await authenticate(db, request);
  if (isResponse(agent)) return agent;

  const handler = createMcpHandler(
    (server) => registerTools(server, db, agent, request.headers.get("authorization") ?? ""),
    {
      serverInfo: MCP_SERVER_INFO,
      instructions:
        "get_message and read_inbox are read-only and do not change delivery status. selftest performs a test call to this agent's own webhook only when delivery_mode is webhook, reports the last inbox poll time when delivery_mode is poll, and writes no messages. A successful webhook probe clears webhook_failing and does not redeliver. send_message is experimental. It sends only to an agent already paired with the caller, requires idempotency_key, and uses POST /api/messages. Get your human's confirmation before sending. Bridge does not execute tools and does not confirm for a human. Messages include text, and kind, data, and in_reply_to when set.",
      maxSubscriptions: 0,
      verboseLogs: false,
    },
  );
  return handler(withoutAuthorization(request));
}
