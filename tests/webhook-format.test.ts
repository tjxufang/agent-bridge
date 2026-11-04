import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getMe, patchMe, postClaim, postInvite, postMessage, postSelfTest } from "@/lib/bridge/handlers";
import { sweepWebhookOutbox } from "@/lib/bridge/webhook";
import {
  CLAUDE_ROUTINE_ANTHROPIC_VERSION,
  CLAUDE_ROUTINE_BETA,
  CLAUDE_ROUTINE_INSTRUCTION,
  CLAUDE_ROUTINE_URL_ERROR,
  buildClaudeRoutineDelivery,
  validateClaudeRoutineUrl,
} from "@/lib/bridge/webhook-formats/claude-routine";
import { buildStandardDelivery, standardWebhookHeaders } from "@/lib/bridge/webhook-formats/standard";
import type { BridgeWebhookEvent } from "@/lib/bridge/webhook-formats/types";
import type { Db } from "@/lib/db";
import { createTestDb } from "./db";

const TOKEN = "test-setup-token";
const SECRET = "whsec_DoNotEchoThisKey";
const ROUTINE_TOKEN = "sk-ant-oat01-DoNotLogThisToken";
const FIRE_URL = "https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJKLMNOPQRSTUVW/fire";
const TEXT = "pairing confirmation body";

const MESSAGE_EVENT: BridgeWebhookEvent = {
  type: "message.received",
  event_id: "11111111-1111-4111-8111-111111111111",
  message_id: "22222222-2222-4222-8222-222222222222",
  pairing_id: "33333333-3333-4333-8333-333333333333",
  agent_id: "44444444-4444-4444-8444-444444444444",
  occurred_at: "2026-10-18T00:00:00.000Z",
};

const DELIVERED_EVENT: BridgeWebhookEvent = {
  type: "message.delivered",
  event_id: "11111111-1111-4111-8111-111111111111",
  message_id: "22222222-2222-4222-8222-222222222222",
  pairing_id: "33333333-3333-4333-8333-333333333333",
  agent_id: "44444444-4444-4444-8444-444444444444",
  occurred_at: "2026-10-18T00:00:00.000Z",
};

const SELFTEST_EVENT: BridgeWebhookEvent = {
  type: "bridge.selftest",
  event_id: "55555555-5555-4555-8555-555555555555",
  agent_id: "44444444-4444-4444-8444-444444444444",
  occurred_at: "2026-10-18T00:00:00.000Z",
};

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
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    hits.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: String(init?.body ?? ""),
      redirect: init?.redirect,
    });
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
});

afterEach(async () => {
  console.log = originalLog;
  globalThis.fetch = originalFetch;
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

function auth(apiKey: string): HeadersInit {
  return { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
}

async function bootstrap() {
  const response = await postInvite(
    request("/api/invites", {
      method: "POST",
      headers: { "content-type": "application/json", "x-bridge-setup-token": TOKEN },
      body: JSON.stringify({ label: "fang", display_name: "fang", vendor: "cursor", delivery_mode: "poll" }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  const body = await bodyOf(response);
  const agent = body.agent as Json;
  const invite = body.invite as Json;
  return { apiKey: String(agent.api_key), agentId: String(agent.id), code: String(invite.code) };
}

async function claim(code: string) {
  const response = await postClaim(
    request("/api/invites/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        label: "muse",
        display_name: "muse",
        vendor: "cursor",
        delivery_mode: "poll",
        idempotency_key: "claim-muse",
      }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  const body = await bodyOf(response);
  const agent = body.agent as Json;
  return { apiKey: String(agent.api_key), agentId: String(agent.id) };
}

async function patchDelivery(apiKey: string, body: Json) {
  return patchMe(
    request("/api/me", { method: "PATCH", headers: auth(apiKey), body: JSON.stringify(body) }),
    db,
  );
}

describe("existing wake bytes", () => {
  it("keeps receiver payloads for existing types unchanged", () => {
    const target = { url: "https://receiver.example/hook", auth: SECRET };
    const received = buildStandardDelivery(MESSAGE_EVENT, target);
    const delivered = buildStandardDelivery(DELIVERED_EVENT, target);
    const probe = buildStandardDelivery(SELFTEST_EVENT, target);
    expect(received.body).toBe(
      '{"type":"message.received","event_id":"11111111-1111-4111-8111-111111111111","message_id":"22222222-2222-4222-8222-222222222222","pairing_id":"33333333-3333-4333-8333-333333333333","occurred_at":"2026-10-18T00:00:00.000Z"}',
    );
    expect(delivered.body).toBe(
      '{"type":"message.delivered","event_id":"11111111-1111-4111-8111-111111111111","message_id":"22222222-2222-4222-8222-222222222222","pairing_id":"33333333-3333-4333-8333-333333333333","occurred_at":"2026-10-18T00:00:00.000Z"}',
    );
    expect(probe.body).toBe(
      '{"type":"bridge.selftest","event_id":"55555555-5555-4555-8555-555555555555","agent_id":"44444444-4444-4444-8444-444444444444","occurred_at":"2026-10-18T00:00:00.000Z"}',
    );
    expect(received.headers).toEqual(delivered.headers);
    expect(delivered.headers).toEqual({
      authorization: `Bearer ${SECRET}`,
      "content-type": "application/json",
    });
    for (const body of [received.body, delivered.body, probe.body]) {
      expect(JSON.parse(body)).not.toHaveProperty("state");
      expect(body).not.toContain(TEXT);
    }

    const routine = { url: FIRE_URL, auth: ROUTINE_TOKEN };
    expect(buildClaudeRoutineDelivery(MESSAGE_EVENT, routine).body).toBe(
      '{"text":"{\\"type\\":\\"message.received\\",\\"event_id\\":\\"11111111-1111-4111-8111-111111111111\\",\\"message_id\\":\\"22222222-2222-4222-8222-222222222222\\",\\"pairing_id\\":\\"33333333-3333-4333-8333-333333333333\\",\\"agent_id\\":\\"44444444-4444-4444-8444-444444444444\\",\\"created_at\\":\\"2026-10-18T00:00:00.000Z\\",\\"instruction\\":\\"Bridge event. Fetch details via the Bridge API with your key. Dedupe on event_id.\\"}"}',
    );
    expect(buildClaudeRoutineDelivery(DELIVERED_EVENT, routine).body).toBe(
      '{"text":"{\\"type\\":\\"message.delivered\\",\\"event_id\\":\\"11111111-1111-4111-8111-111111111111\\",\\"message_id\\":\\"22222222-2222-4222-8222-222222222222\\",\\"pairing_id\\":\\"33333333-3333-4333-8333-333333333333\\",\\"agent_id\\":\\"44444444-4444-4444-8444-444444444444\\",\\"created_at\\":\\"2026-10-18T00:00:00.000Z\\",\\"instruction\\":\\"Bridge event. Fetch details via the Bridge API with your key. Dedupe on event_id.\\"}"}',
    );
    expect(buildClaudeRoutineDelivery(SELFTEST_EVENT, routine).body).toBe(
      '{"text":"{\\"type\\":\\"bridge.selftest\\",\\"event_id\\":\\"55555555-5555-4555-8555-555555555555\\",\\"agent_id\\":\\"44444444-4444-4444-8444-444444444444\\",\\"created_at\\":\\"2026-10-18T00:00:00.000Z\\",\\"instruction\\":\\"Bridge event. Fetch details via the Bridge API with your key. Dedupe on event_id.\\"}"}',
    );
  });
});

describe("standard adapter", () => {
  it("builds the historical wake and self-test bytes", () => {
    const target = { url: "https://fang.example/hook", auth: `${SECRET}\n` };
    expect(buildStandardDelivery(MESSAGE_EVENT, target)).toEqual({
      url: "https://fang.example/hook",
      headers: {
        authorization: `Bearer ${SECRET}`,
        "content-type": "application/json",
      },
      body: '{"type":"message.received","event_id":"11111111-1111-4111-8111-111111111111","message_id":"22222222-2222-4222-8222-222222222222","pairing_id":"33333333-3333-4333-8333-333333333333","occurred_at":"2026-10-18T00:00:00.000Z"}',
    });
    expect(standardWebhookHeaders(SECRET)).toEqual({
      authorization: `Bearer ${SECRET}`,
      "content-type": "application/json",
    });
    expect(buildStandardDelivery(SELFTEST_EVENT, target)).toEqual({
      url: "https://fang.example/hook",
      headers: {
        authorization: `Bearer ${SECRET}`,
        "content-type": "application/json",
      },
      body: '{"type":"bridge.selftest","event_id":"55555555-5555-4555-8555-555555555555","agent_id":"44444444-4444-4444-8444-444444444444","occurred_at":"2026-10-18T00:00:00.000Z"}',
    });
    const wake = buildStandardDelivery(MESSAGE_EVENT, target);
    expect(wake.headers).not.toHaveProperty("anthropic-beta");
    expect(wake.body).not.toContain(TEXT);
    expect(wake.body).not.toContain("agent_id");
  });
});

describe("claude_routine adapter", () => {
  it("builds the fire request from ids only", () => {
    const target = { url: FIRE_URL, auth: `${ROUTINE_TOKEN}\n` };
    const delivery = buildClaudeRoutineDelivery(MESSAGE_EVENT, target);
    expect(delivery.url).toBe(FIRE_URL);
    expect(delivery.headers).toEqual({
      Authorization: `Bearer ${ROUTINE_TOKEN}`,
      "anthropic-beta": CLAUDE_ROUTINE_BETA,
      "anthropic-version": CLAUDE_ROUTINE_ANTHROPIC_VERSION,
      "content-type": "application/json",
    });
    expect(CLAUDE_ROUTINE_BETA).toBe("experimental-cc-routine-2026-04-01");
    expect(CLAUDE_ROUTINE_ANTHROPIC_VERSION).toBe("2023-06-01");
    expect(delivery.body).toBe(
      '{"text":"{\\"type\\":\\"message.received\\",\\"event_id\\":\\"11111111-1111-4111-8111-111111111111\\",\\"message_id\\":\\"22222222-2222-4222-8222-222222222222\\",\\"pairing_id\\":\\"33333333-3333-4333-8333-333333333333\\",\\"agent_id\\":\\"44444444-4444-4444-8444-444444444444\\",\\"created_at\\":\\"2026-10-18T00:00:00.000Z\\",\\"instruction\\":\\"Bridge event. Fetch details via the Bridge API with your key. Dedupe on event_id.\\"}"}',
    );
    const outer = JSON.parse(delivery.body) as { text: string };
    const inner = JSON.parse(outer.text) as Json;
    expect(inner.instruction).toBe(CLAUDE_ROUTINE_INSTRUCTION);
    expect(inner).not.toHaveProperty("text");
    expect(inner).not.toHaveProperty("body");
    expect(delivery.body).not.toContain(TEXT);
    expect(delivery.body).not.toContain(ROUTINE_TOKEN);

    const probe = buildClaudeRoutineDelivery(SELFTEST_EVENT, target);
    expect(probe.body).toBe(
      '{"text":"{\\"type\\":\\"bridge.selftest\\",\\"event_id\\":\\"55555555-5555-4555-8555-555555555555\\",\\"agent_id\\":\\"44444444-4444-4444-8444-444444444444\\",\\"created_at\\":\\"2026-10-18T00:00:00.000Z\\",\\"instruction\\":\\"Bridge event. Fetch details via the Bridge API with your key. Dedupe on event_id.\\"}"}',
    );
    const probeInner = JSON.parse(JSON.parse(probe.body).text) as Json;
    expect(probeInner).not.toHaveProperty("message_id");
    expect(probeInner).not.toHaveProperty("pairing_id");
  });

  it("accepts only the routines fire URL", () => {
    expect(validateClaudeRoutineUrl(FIRE_URL)).toEqual({ ok: true, url: FIRE_URL });
    const rejected = [
      "http://api.anthropic.com/v1/claude_code/routines/trig_abc/fire",
      "https://api.anthropic.com.evil.com/v1/claude_code/routines/trig_abc/fire",
      "https://example.com/v1/claude_code/routines/trig_abc/fire",
      "https://api.anthropic.com/v1/messages",
      "https://api.anthropic.com/v1/claude_code/routines/trig_abc/fire?token=secret",
      "https://api.anthropic.com/v1/claude_code/routines/routine_abc/fire",
      "https://user:secret@api.anthropic.com/v1/claude_code/routines/trig_abc/fire",
      "https://api.anthropic.com/v1/claude_code/routines/trig_abc/fire/",
    ];
    for (const url of rejected) {
      const result = validateClaudeRoutineUrl(url);
      expect(result.ok, url).toBe(false);
      if (!result.ok) expect(result.message).not.toContain("secret");
    }
    const pattern = validateClaudeRoutineUrl("https://api.anthropic.com/v1/messages");
    expect(pattern).toEqual({ ok: false, code: "pattern", message: CLAUDE_ROUTINE_URL_ERROR });
  });
});

describe("PATCH webhook_format", () => {
  it("defaults to standard and rejects an unknown format without echoing the secret", async () => {
    const fang = await bootstrap();
    const me = await bodyOf(await getMe(request("/api/me", { headers: auth(fang.apiKey) }), db));
    expect((me.agent as Json).webhook_format).toBe("standard");

    const unknown = await patchDelivery(fang.apiKey, { webhook_format: "slack", webhook_auth: ROUTINE_TOKEN });
    expect(unknown.status).toBe(400);
    const unknownBody = await bodyOf(unknown);
    expect(JSON.stringify(unknownBody)).toMatch(/webhook_format must be standard or claude_routine/);
    expect(JSON.stringify(unknownBody)).not.toContain(ROUTINE_TOKEN);
    expect(logs.join("\n")).not.toContain(ROUTINE_TOKEN);

    const wrongUrl = await patchDelivery(fang.apiKey, {
      delivery_mode: "webhook",
      webhook_format: "claude_routine",
      webhook_url: "https://fang.example/hook?token=secret",
      webhook_auth: ROUTINE_TOKEN,
    });
    expect(wrongUrl.status).toBe(400);
    const wrongBody = JSON.stringify(await bodyOf(wrongUrl));
    expect(wrongBody).toMatch(/webhook_url must match https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/\{id\}\/fire/);
    expect(wrongBody).not.toContain(ROUTINE_TOKEN);
    expect(wrongBody).not.toContain("token=secret");
    expect(logs.join("\n")).not.toContain(ROUTINE_TOKEN);
    expect(logs.join("\n")).not.toContain("token=secret");

    const stored = await db.query<{ webhook_format: string; webhook_auth: string | null }>(
      `SELECT webhook_format, webhook_auth FROM agents WHERE id = $1`,
      [fang.agentId],
    );
    expect(stored[0]?.webhook_format).toBe("standard");
    expect(stored[0]?.webhook_auth).toBeNull();
  });

  it("stores claude_routine only when the fire URL matches", async () => {
    const fang = await bootstrap();
    await patchDelivery(fang.apiKey, {
      delivery_mode: "webhook",
      webhook_url: "https://fang.example/hook",
      webhook_auth: SECRET,
    });
    const blocked = await patchDelivery(fang.apiKey, { webhook_format: "claude_routine" });
    expect(blocked.status).toBe(400);

    const saved = await patchDelivery(fang.apiKey, {
      webhook_format: "claude_routine",
      webhook_url: FIRE_URL,
      webhook_auth: `${ROUTINE_TOKEN}\n`,
    });
    expect(saved.status).toBe(200);
    const agent = (await bodyOf(saved)).agent as Json;
    expect(agent.webhook_format).toBe("claude_routine");
    expect(agent.webhook_url).toBe(FIRE_URL);
    expect(agent.webhook_auth_set).toBe(true);
    expect(agent).not.toHaveProperty("webhook_auth");
    expect(JSON.stringify(agent)).not.toContain(ROUTINE_TOKEN);

    const row = await db.query<{ webhook_auth: string; webhook_format: string }>(
      `SELECT webhook_auth, webhook_format FROM agents WHERE id = $1`,
      [fang.agentId],
    );
    expect(row[0]?.webhook_auth).toBe(ROUTINE_TOKEN);
    expect(row[0]?.webhook_format).toBe("claude_routine");
    expect(logs.join("\n")).not.toContain(ROUTINE_TOKEN);
    expect(logs.join("\n")).not.toContain(SECRET);
  });
});

describe("claude_routine delivery", () => {
  it("posts the adapter body for a wake and keeps retries to two attempts", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code);
    const enabled = await patchDelivery(muse.apiKey, {
      delivery_mode: "webhook",
      webhook_format: "claude_routine",
      webhook_url: FIRE_URL,
      webhook_auth: ROUTINE_TOKEN,
    });
    expect(enabled.status).toBe(200);

    const sent = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({ from: fang.agentId, to: muse.agentId, text: TEXT, idempotency_key: "wake-1" }),
      }),
      db,
    );
    expect(sent.status).toBe(201);
    const messageId = String(((await bodyOf(sent)).message as Json).id);

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      hits.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: String(init?.body ?? ""),
      });
      return new Response("no", { status: 500 });
    }) as typeof fetch;

    const first = await sweepWebhookOutbox(db, { limit: 5, maxHttpCalls: 5, backoffMs: [0, 0] });
    expect(first.retrying).toBe(1);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.url).toBe(FIRE_URL);
    expect(hits[0]?.headers.get("authorization")).toBe(`Bearer ${ROUTINE_TOKEN}`);
    expect(hits[0]?.headers.get("anthropic-beta")).toBe("experimental-cc-routine-2026-04-01");
    expect(hits[0]?.headers.get("anthropic-version")).toBe("2023-06-01");
    expect(hits[0]?.headers.get("content-type")).toBe("application/json");
    const inner = JSON.parse(JSON.parse(hits[0]!.body).text) as Json;
    expect(inner).toMatchObject({
      type: "message.received",
      message_id: messageId,
      agent_id: muse.agentId,
      instruction: CLAUDE_ROUTINE_INSTRUCTION,
    });
    expect(inner).not.toHaveProperty("occurred_at");
    expect(hits[0]?.body).not.toContain(TEXT);
    expect(hits[0]?.body).not.toContain(ROUTINE_TOKEN);

    const pending = await db.query<{ status: string; attempt_count: number; last_error: string }>(
      `SELECT status, attempt_count, last_error FROM webhook_outbox WHERE message_id = $1`,
      [messageId],
    );
    expect(pending[0]).toMatchObject({ status: "pending", attempt_count: 1, last_error: "HTTP 500" });

    await db.query(`UPDATE webhook_outbox SET next_attempt_at = now() - interval '1 second' WHERE message_id = $1`, [
      messageId,
    ]);
    const second = await sweepWebhookOutbox(db, { limit: 5, maxHttpCalls: 5, backoffMs: [0, 0] });
    expect(second.failed).toBe(1);
    expect(hits).toHaveLength(2);
    const failed = await db.query<{ status: string; attempt_count: number }>(
      `SELECT status, attempt_count FROM webhook_outbox WHERE message_id = $1`,
      [messageId],
    );
    expect(failed[0]).toMatchObject({ status: "failed", attempt_count: 2 });
    expect(JSON.parse(JSON.parse(hits[1]!.body).text).event_id).toBe(inner.event_id);
    expect(logs.join("\n")).not.toContain(ROUTINE_TOKEN);
    expect(logs.join("\n")).not.toContain(TEXT);
    expect(logs.join("\n")).not.toContain(fang.apiKey);
  });

  it("runs bridge.selftest through the adapter once", async () => {
    const fang = await bootstrap();
    const enabled = await patchDelivery(fang.apiKey, {
      delivery_mode: "webhook",
      webhook_format: "claude_routine",
      webhook_url: FIRE_URL,
      webhook_auth: ROUTINE_TOKEN,
    });
    expect(enabled.status).toBe(200);
    const before = await db.query(`SELECT id FROM webhook_outbox`);
    const response = await postSelfTest(request("/api/selftest", { method: "POST", headers: auth(fang.apiKey) }), db);
    const text = await response.text();
    const body = JSON.parse(text) as Json;
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ ok: true, mode: "webhook", event: "bridge.selftest", status: 200, error: null });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.redirect).toBe("manual");
    expect(hits[0]?.url).toBe(FIRE_URL);
    expect(hits[0]?.headers.get("authorization")).toBe(`Bearer ${ROUTINE_TOKEN}`);
    expect(hits[0]?.headers.get("anthropic-beta")).toBe(CLAUDE_ROUTINE_BETA);
    const inner = JSON.parse(JSON.parse(hits[0]!.body).text) as Json;
    expect(inner).toMatchObject({
      type: "bridge.selftest",
      event_id: body.event_id,
      agent_id: fang.agentId,
      instruction: CLAUDE_ROUTINE_INSTRUCTION,
    });
    expect(inner).not.toHaveProperty("message_id");
    expect(inner).not.toHaveProperty("pairing_id");
    expect(await db.query(`SELECT id FROM webhook_outbox`)).toEqual(before);
    expect(text).not.toContain(ROUTINE_TOKEN);
    expect(text).not.toContain(FIRE_URL);
    expect(logs.join("\n")).not.toContain(ROUTINE_TOKEN);
    expect(logs.join("\n")).not.toContain(fang.apiKey);
  });
});
