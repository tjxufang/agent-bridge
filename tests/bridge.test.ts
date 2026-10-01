import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sha256 } from "@/lib/secrets";
import {
  getInbox,
  getMe,
  getOneMessage,
  postAck,
  postClaim,
  postInvite,
  postMessage,
} from "@/lib/bridge/handlers";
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

async function bootstrap(label = "fang", extra: Json = {}) {
  const response = await postInvite(
    request("/api/invites", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bridge-setup-token": TOKEN,
      },
      body: JSON.stringify({
        label,
        display_name: label === "fang" ? "Fang" : label,
        vendor: "cursor",
        delivery_mode: "poll",
        ...extra,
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
    url: String(invite.url),
  };
}

async function claim(code: string, label: string, extra: Json = {}) {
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
        ...extra,
      }),
    }),
    db,
  );
  const body = await bodyOf(response);
  return { response, body };
}

function auth(apiKey: string): HeadersInit {
  return { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };
}

describe("pairing", () => {
  it("bootstraps an invite, claims it, and acks both sides", async () => {
    const fang = await bootstrap();
    expect(fang.url).toBe(`https://bridge.example/invite/${encodeURIComponent(fang.code)}`);
    expect(fang.apiKey.startsWith("brg_")).toBe(true);
    const storedKeys = await db.query<{ api_key_hash: string }>(`SELECT api_key_hash FROM agents`);
    expect(JSON.stringify(storedKeys)).not.toContain(fang.apiKey);
    expect(storedKeys.some((row) => row.api_key_hash === sha256(fang.apiKey))).toBe(true);

    const claimed = await claim(fang.code, "muse");
    expect(claimed.response.status).toBe(201);
    const museAgent = claimed.body.agent as Json;
    const pairing = claimed.body.pairing as Json;
    expect(pairing.status).toBe("pending_ack");
    expect(museAgent.api_key).not.toBe(fang.apiKey);

    const again = await claim(fang.code, "other");
    expect(again.response.status).toBe(409);

    const fangAck = await postAck(request(`/api/pairings/${pairing.id}/ack`, { method: "POST", headers: auth(fang.apiKey) }), db, String(pairing.id));
    expect((await bodyOf(fangAck)).pairing).toMatchObject({ status: "pending_ack", you_acked: true, peer_acked: false });

    const museAck = await postAck(
      request(`/api/pairings/${pairing.id}/complete`, { method: "POST", headers: auth(String(museAgent.api_key)) }),
      db,
      String(pairing.id),
    );
    expect((await bodyOf(museAck)).pairing).toMatchObject({ status: "paired", you_acked: true, peer_acked: true });
  });

  it("rejects a bad setup token and an expired invite", async () => {
    const denied = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: { "content-type": "application/json", "x-bridge-setup-token": "nope" },
        body: JSON.stringify({ label: "fang", display_name: "Fang" }),
      }),
      db,
    );
    expect(denied.status).toBe(401);

    const fang = await bootstrap();
    await db.query(`UPDATE invites SET expires_at = now() - interval '1 minute' WHERE code_hash = $1`, [sha256(fang.code)]);
    const expired = await claim(fang.code, "muse");
    expect(expired.response.status).toBe(410);
  });

  it("allows one open bootstrap when no setup token is configured", async () => {
    delete process.env.BRIDGE_SETUP_TOKEN;
    const first = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "fang", display_name: "Fang" }),
      }),
      db,
    );
    expect(first.status).toBe(201);
    const second = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "other", display_name: "Other" }),
      }),
      db,
    );
    expect(second.status).toBe(401);
  });
});

describe("messages and inbox", () => {
  it("sends, dedupes idempotency keys, and marks a poll delivered once", async () => {
    const fang = await bootstrap();
    const claimed = await claim(fang.code, "muse");
    const museKey = String((claimed.body.agent as Json).api_key);
    const museId = String((claimed.body.agent as Json).id);

    const sent = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: museId,
          text: "dinner at 7",
          json: { kind: "plan", when: "7" },
          idempotency_key: "msg-1",
          ts: "2026-10-01T12:00:00.000Z",
        }),
      }),
      db,
    );
    expect(sent.status).toBe(201);
    const sentBody = await bodyOf(sent);
    const message = sentBody.message as Json;
    expect(sentBody.idempotent_replay).toBe(false);
    expect((message.delivery as Json).status).toBe("pending");
    expect((message.delivery as Json).attempt_count).toBe(0);

    const replay = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: "fang",
          to: "muse",
          text: "dinner at 7",
          json: { when: "7", kind: "plan" },
          idempotency_key: "msg-1",
        }),
      }),
      db,
    );
    expect(replay.status).toBe(200);
    const replayBody = await bodyOf(replay);
    expect(replayBody.idempotent_replay).toBe(true);
    expect((replayBody.message as Json).id).toBe(message.id);

    const conflict = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: museId,
          text: "different",
          idempotency_key: "msg-1",
        }),
      }),
      db,
    );
    expect(conflict.status).toBe(409);

    const inbox = await getInbox(request("/api/inbox", { headers: auth(museKey) }), db);
    expect(inbox.status).toBe(200);
    const inboxBody = await bodyOf(inbox);
    const messages = inboxBody.messages as Json[];
    expect(messages).toHaveLength(1);
    expect(messages[0].text).toBe("dinner at 7");
    expect((messages[0].delivery as Json).status).toBe("delivered");
    expect((messages[0].delivery as Json).attempt_count).toBe(1);
    expect((messages[0].delivery as Json).mode).toBe("poll");

    const second = await getInbox(request("/api/inbox", { headers: auth(museKey) }), db);
    expect((await bodyOf(second)).messages).toEqual([]);

    const replayInbox = await getInbox(
      request(`/api/inbox?since=${encodeURIComponent("1970-01-01T00:00:00.000Z")}`, { headers: auth(museKey) }),
      db,
    );
    const replayed = (await bodyOf(replayInbox)).messages as Json[];
    expect(replayed).toHaveLength(1);
    expect((replayed[0].delivery as Json).attempt_count).toBe(1);

    const inspect = await getOneMessage(
      request(`/api/messages/${message.id}`, { headers: auth(fang.apiKey) }),
      db,
      String(message.id),
    );
    const inspectBody = await bodyOf(inspect);
    const attempts = (inspectBody.delivery as Json).attempts as Json[];
    expect(attempts).toHaveLength(1);
    expect(attempts[0].attempt_count).toBe(1);
    expect(attempts[0].status).toBe("delivered");
  });

  it("keeps a third friend from reading or receiving the other thread", async () => {
    const fang = await bootstrap();
    const muse = await claim(fang.code, "muse");
    const museKey = String((muse.body.agent as Json).api_key);

    const secondInvite = await postInvite(
      request("/api/invites", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({ expires_in_hours: 24 }),
      }),
      db,
    );
    const secondCode = String(((await bodyOf(secondInvite)).invite as Json).code);
    const cam = await claim(secondCode, "cam");
    const camKey = String((cam.body.agent as Json).api_key);
    const camId = String((cam.body.agent as Json).id);

    const toMuse = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: "muse",
          text: "only for muse",
          idempotency_key: "private-1",
        }),
      }),
      db,
    );
    expect(toMuse.status).toBe(201);
    const privateId = String(((await bodyOf(toMuse)).message as Json).id);

    const toCam = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(fang.apiKey),
        body: JSON.stringify({
          from: fang.agentId,
          to: camId,
          text: "only for cam",
          idempotency_key: "private-2",
        }),
      }),
      db,
    );
    expect(toCam.status).toBe(201);

    const camInbox = await bodyOf(await getInbox(request("/api/inbox", { headers: auth(camKey) }), db));
    expect(JSON.stringify(camInbox)).not.toContain("only for muse");
    expect((camInbox.messages as Json[])[0].text).toBe("only for cam");

    const museInbox = await bodyOf(await getInbox(request("/api/inbox", { headers: auth(museKey) }), db));
    expect(JSON.stringify(museInbox)).not.toContain("only for cam");

    const stolen = await getOneMessage(request(`/api/messages/${privateId}`, { headers: auth(camKey) }), db, privateId);
    expect(stolen.status).toBe(404);
    expect(JSON.stringify(await bodyOf(stolen))).not.toContain("only for muse");

    const stranger = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(camKey),
        body: JSON.stringify({
          from: camId,
          to: "muse",
          text: "cam cannot reach muse",
          idempotency_key: "nope",
        }),
      }),
      db,
    );
    expect(stranger.status).toBe(403);

    const me = await bodyOf(await getMe(request("/api/me", { headers: auth(museKey) }), db));
    expect(JSON.stringify(me)).not.toContain(museKey);
    expect(JSON.stringify(me)).not.toContain(sha256(museKey));
  });

  it("does not call a webhook url and does not log secrets", async () => {
    const fang = await bootstrap();
    const claimed = await claim(fang.code, "muse", {
      delivery_mode: "webhook",
      webhook_url: "https://muse.example/hook",
    });
    expect(claimed.response.status).toBe(201);
    const museId = String((claimed.body.agent as Json).id);
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      throw new Error("network disabled");
    }) as typeof fetch;
    try {
      const sent = await postMessage(
        request("/api/messages", {
          method: "POST",
          headers: auth(fang.apiKey),
          body: JSON.stringify({
            from: fang.agentId,
            to: museId,
            text: "ping",
            idempotency_key: "hook-1",
          }),
        }),
        db,
      );
      expect(sent.status).toBe(201);
      expect(((await bodyOf(sent)).message as Json).delivery).toMatchObject({
        status: "pending",
        mode: "webhook",
        attempt_count: 0,
      });
    } finally {
      globalThis.fetch = original;
    }
    expect(calls).toEqual([]);

    const logged = logs.join("\n");
    expect(logged).not.toContain(fang.apiKey);
    expect(logged).not.toContain(fang.code);
    expect(logged).not.toContain("https://muse.example/hook");
    expect(logged).not.toContain("ping");
  });
});
