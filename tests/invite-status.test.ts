import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InviteOutcome, inviteOutcomeCopy } from "@/components/invite-outcome";
import {
  getInbox,
  getInvite,
  getPairings,
  patchMe,
  postAck,
  postClaim,
  postInvite,
  postMessage,
  postSelfTest,
} from "@/lib/bridge/handlers";
import {
  RUNTIME_CACHE_TTL_SECONDS,
  resetInboxCacheForTests,
  responseSkippedDatabase,
  setInboxCacheForTests,
} from "@/lib/bridge/inbox-cache";
import { invitePreviewFromFacts, type InviteFacts, type InvitePeerFacts } from "@/lib/bridge/store";
import { inviteStatusCopy } from "@/lib/invite-status-copy";
import { sweepWebhookOutbox } from "@/lib/bridge/webhook";
import type { Db } from "@/lib/db";
import { sha256 } from "@/lib/secrets";
import { createTestDb } from "./db";

const TOKEN = "test-setup-token";
const WEBHOOK = "https://receiver.example/wake";
const SECRET = "whsec-invite-status-not-for-pages";
const MESSAGE = "invite-status-secret-body";
const PEER_LABEL = "peersecret";
const PEER_NAME = "Peer Secret Name";

type Json = Record<string, unknown>;
type CacheSet = { key: string; value: unknown; ttl?: number; name?: string };

const PUBLIC_KEYS = ["expires_at", "inviter", "status"];
const PUBLIC_KEYS_WITH_PEER = ["expires_at", "inviter", "peer_delivery", "status"];
const INVITER_KEYS = ["display_name", "label"];
const BANNED_KEYS = [
  "api_key",
  "api_key_hash",
  "api_key_prefix",
  "webhook_url",
  "webhook_auth",
  "webhook_auth_set",
  "webhook_format",
  "last_error",
  "failure_reason",
  "failureReason",
  "next_steps",
  "text",
  "payload",
  "body",
  "pairing_id",
  "agent_id",
  "user_id",
  "idempotency_key",
  "delivery_mode",
  "claimed_by",
  "messages",
  "code_hash",
  "last_inbox_poll_at",
  "failed_at",
];

let db: Db;
let close: () => Promise<void>;
let queries = 0;
let originalFetch: typeof fetch;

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
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const host = new URL(String(input)).host;
    throw new Error(`refusing host ${host}`);
  }) as typeof fetch;
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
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

function assertNoSecretValues(payload: string, extra: string[] = []) {
  expect(payload).not.toContain(TOKEN);
  expect(payload).not.toContain(SECRET);
  expect(payload).not.toContain(WEBHOOK);
  expect(payload).not.toContain(MESSAGE);
  expect(payload).not.toContain(PEER_LABEL);
  expect(payload).not.toContain(PEER_NAME);
  expect(payload).not.toContain("brg_");
  expect(payload).not.toContain("inv_");
  for (const secret of extra) expect(payload).not.toContain(secret);
  for (const key of BANNED_KEYS) expect(payload).not.toContain(`"${key}"`);
}

function assertInvite(body: Json, status: string, peer?: string) {
  expect(Object.keys(body).sort()).toEqual(["invite"]);
  const invite = body.invite as Json;
  expect(Object.keys(invite).sort()).toEqual(peer ? PUBLIC_KEYS_WITH_PEER : PUBLIC_KEYS);
  expect(Object.keys(invite.inviter as Json).sort()).toEqual(INVITER_KEYS);
  expect(invite.status).toBe(status);
  if (peer) expect(invite.peer_delivery).toBe(peer);
  else expect(invite).not.toHaveProperty("peer_delivery");
  assertNoSecretValues(JSON.stringify(body));
}

async function bootstrap(label = "owner", displayName = "Owner") {
  const response = await postInvite(
    request("/api/invites", {
      method: "POST",
      headers: { "content-type": "application/json", "x-bridge-setup-token": TOKEN },
      body: JSON.stringify({ label, display_name: displayName, delivery_mode: "poll" }),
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

async function claim(code: string) {
  const response = await postClaim(
    request("/api/invites/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        label: PEER_LABEL,
        display_name: PEER_NAME,
        delivery_mode: "poll",
        idempotency_key: `claim-${sha256(code).slice(0, 20)}`,
      }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  const body = await bodyOf(response);
  const agent = body.agent as Json;
  const pairing = body.pairing as Json;
  return {
    apiKey: String(agent.api_key),
    agentId: String(agent.id),
    pairingId: String(pairing.id),
  };
}

async function readInvite(code: string) {
  const response = await getInvite(db, code);
  const raw = JSON.stringify(await response.clone().json());
  assertNoSecretValues(raw, [code]);
  return response;
}

async function pairingPeerDelivery(apiKey: string, pairingId: string): Promise<unknown> {
  const listed = await bodyOf(await getPairings(request("/api/pairings", { headers: auth(apiKey) }), db));
  const row = (listed.pairings as Json[]).find((item) => item.id === pairingId);
  expect(row).toBeTruthy();
  return row?.peer_delivery;
}

function peerFacts(overrides: Partial<InvitePeerFacts> = {}): InvitePeerFacts {
  return {
    deliveryMode: "poll",
    webhookConfigured: false,
    lastInboxPollAt: null,
    failedAt: null,
    deliveredAt: null,
    selftestOkAt: null,
    ...overrides,
  };
}

function baseFacts(overrides: Partial<InviteFacts> = {}): InviteFacts {
  return {
    expiresAt: "2099-01-01T00:00:00.000Z",
    claimed: false,
    pairingStatus: null,
    inviter: { label: "owner", displayName: "Owner" },
    peer: null,
    ...overrides,
  };
}

describe("invite preview states", () => {
  it("reports unclaimed, claimed delivery, and keeps pairing peer_delivery omitted until paired", async () => {
    const owner = await bootstrap();
    const open = await readInvite(owner.code);
    expect(open.status).toBe(200);
    assertInvite(await bodyOf(open), "open");

    const peer = await claim(owner.code);
    const claimed = await bodyOf(await readInvite(owner.code));
    assertInvite(claimed, "claimed", "not_ready");
    expect(await pairingPeerDelivery(owner.apiKey, peer.pairingId)).toBeUndefined();

    const ownerAck = await postAck(
      request(`/api/pairings/${peer.pairingId}/ack`, { method: "POST", headers: auth(owner.apiKey) }),
      db,
      peer.pairingId,
    );
    expect(ownerAck.status).toBe(200);
    const peerAck = await postAck(
      request(`/api/pairings/${peer.pairingId}/ack`, { method: "POST", headers: auth(peer.apiKey) }),
      db,
      peer.pairingId,
    );
    expect(peerAck.status).toBe(200);

    const notReady = await bodyOf(await readInvite(owner.code));
    assertInvite(notReady, "claimed", "not_ready");
    expect(await pairingPeerDelivery(owner.apiKey, peer.pairingId)).toBe("not_ready");

    const inbox = await getInbox(request("/api/inbox", { headers: auth(peer.apiKey) }), db);
    expect(inbox.status).toBe(200);
    const ready = await bodyOf(await readInvite(owner.code));
    assertInvite(ready, "claimed", "ready");
    expect(await pairingPeerDelivery(owner.apiKey, peer.pairingId)).toBe("ready");

    const patched = await patchMe(
      request("/api/me", {
        method: "PATCH",
        headers: auth(peer.apiKey),
        body: JSON.stringify({ delivery_mode: "webhook", webhook_url: WEBHOOK, webhook_auth: SECRET }),
      }),
      db,
    );
    expect(patched.status).toBe(200);
    expect(JSON.stringify(await bodyOf(patched))).not.toContain(SECRET);
    const stillReady = await bodyOf(await readInvite(owner.code));
    assertInvite(stillReady, "claimed", "ready");

    const sent = await postMessage(
      request("/api/messages", {
        method: "POST",
        headers: auth(owner.apiKey),
        body: JSON.stringify({
          from: owner.agentId,
          to: peer.agentId,
          text: MESSAGE,
          idempotency_key: "invite-status-1",
        }),
      }),
      db,
    );
    expect(sent.status).toBe(201);

    await db.query(
      `UPDATE webhook_outbox
       SET attempt_count = 7, status = 'pending', next_attempt_at = now() - interval '1 minute'
       WHERE agent_id = $1`,
      [peer.agentId],
    );
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const host = new URL(String(input)).host;
      if (host !== "receiver.example") throw new Error(`refusing host ${host}`);
      return new Response(null, { status: 500 });
    }) as typeof fetch;
    const swept = await sweepWebhookOutbox(db, { limit: 1, maxHttpCalls: 1, backoffMs: [0] });
    expect(swept.failed).toBe(1);

    const failing = await bodyOf(await readInvite(owner.code));
    assertInvite(failing, "claimed", "failing");
    expect(await pairingPeerDelivery(owner.apiKey, peer.pairingId)).toBe("failing");
    expect(JSON.stringify(failing)).not.toContain("HTTP 500");

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const host = new URL(String(input)).host;
      if (host !== "receiver.example") throw new Error(`refusing host ${host}`);
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const probe = await postSelfTest(request("/api/selftest", { method: "POST", headers: auth(peer.apiKey) }), db);
    expect(probe.status).toBe(200);
    const cleared = await bodyOf(await readInvite(owner.code));
    assertInvite(cleared, "claimed", "ready");
    expect(await pairingPeerDelivery(owner.apiKey, peer.pairingId)).toBe("ready");
  });

  it("handles expired, revoked, and unknown invites", async () => {
    const expiredOwner = await bootstrap("owner-expired", "Expired Owner");
    await db.query(`UPDATE invites SET expires_at = now() - interval '1 minute' WHERE code_hash = $1`, [
      sha256(expiredOwner.code),
    ]);
    const expired = await bodyOf(await readInvite(expiredOwner.code));
    assertInvite(expired, "expired");

    const claimedOwner = await bootstrap("owner-claimed", "Claimed Owner");
    await claim(claimedOwner.code);
    await db.query(`UPDATE invites SET expires_at = now() - interval '1 minute' WHERE code_hash = $1`, [
      sha256(claimedOwner.code),
    ]);
    const stillClaimed = await bodyOf(await readInvite(claimedOwner.code));
    assertInvite(stillClaimed, "claimed", "not_ready");

    const revokedOwner = await bootstrap("owner-revoked", "Revoked Owner");
    const revokedPeer = await claim(revokedOwner.code);
    await db.query(`UPDATE pairings SET status = 'revoked' WHERE id = $1`, [revokedPeer.pairingId]);
    const revoked = await bodyOf(await readInvite(revokedOwner.code));
    assertInvite(revoked, "revoked");

    queries = 0;
    const unknown = await getInvite(db, "inv_not_a_real_code");
    expect(unknown.status).toBe(404);
    expect(queries).toBe(1);
    const unknownBody = await bodyOf(unknown);
    expect(Object.keys(unknownBody).sort()).toEqual(["error"]);
    const error = unknownBody.error as Json;
    expect(Object.keys(error).sort()).toEqual(["code", "message"]);
    expect(error).toEqual({ code: "not_found", message: "Invite not found" });
    assertNoSecretValues(JSON.stringify(unknownBody));
    expect(responseSkippedDatabase(unknown)).toBe(false);

    queries = 0;
    const unknownAgain = await getInvite(db, "inv_not_a_real_code");
    expect(unknownAgain.status).toBe(404);
    expect(queries).toBe(0);
    expect(responseSkippedDatabase(unknownAgain)).toBe(true);
    expect(await bodyOf(unknownAgain)).toEqual(unknownBody);

    queries = 0;
    const short = await getInvite(db, "inv_x");
    expect(short.status).toBe(404);
    expect(queries).toBe(0);
    expect(responseSkippedDatabase(short)).toBe(false);
  });

  it("serves a repeat read from cache and drops it when claim or delivery changes", async () => {
    const owner = await bootstrap();
    queries = 0;
    const first = await readInvite(owner.code);
    expect(first.status).toBe(200);
    expect(queries).toBe(1);
    expect(responseSkippedDatabase(first)).toBe(false);
    const firstBody = await bodyOf(first);

    queries = 0;
    const second = await readInvite(owner.code);
    expect(queries).toBe(0);
    expect(responseSkippedDatabase(second)).toBe(true);
    expect(await bodyOf(second)).toEqual(firstBody);

    const peer = await claim(owner.code);
    queries = 0;
    const claimed = await readInvite(owner.code);
    expect(queries).toBe(1);
    expect(responseSkippedDatabase(claimed)).toBe(false);
    assertInvite(await bodyOf(claimed), "claimed", "not_ready");

    queries = 0;
    const claimedAgain = await readInvite(owner.code);
    expect(queries).toBe(0);
    expect(responseSkippedDatabase(claimedAgain)).toBe(true);

    const inbox = await getInbox(request("/api/inbox", { headers: auth(peer.apiKey) }), db);
    expect(inbox.status).toBe(200);
    queries = 0;
    const ready = await readInvite(owner.code);
    expect(queries).toBe(1);
    assertInvite(await bodyOf(ready), "claimed", "ready");
  });

  it("caps the preview cache at one hour and does not store secret fields", async () => {
    const stored: CacheSet[] = [];
    setInboxCacheForTests({
      async get() {
        return null;
      },
      async set(key: string, value: unknown, options?: { ttl?: number; name?: string }) {
        stored.push({ key, value, ttl: options?.ttl, name: options?.name });
      },
      async delete() {
        return undefined;
      },
      async expireTag() {
        return undefined;
      },
    });

    const owner = await bootstrap();
    const peer = await claim(owner.code);
    await patchMe(
      request("/api/me", {
        method: "PATCH",
        headers: auth(peer.apiKey),
        body: JSON.stringify({ delivery_mode: "webhook", webhook_url: WEBHOOK, webhook_auth: SECRET }),
      }),
      db,
    );
    stored.length = 0;
    const response = await readInvite(owner.code);
    expect(response.status).toBe(200);
    assertInvite(await bodyOf(response), "claimed", "ready");

    const preview = stored.find((entry) => entry.name === "invite-preview");
    expect(preview?.ttl).toBe(RUNTIME_CACHE_TTL_SECONDS);
    expect(RUNTIME_CACHE_TTL_SECONDS).toBe(60 * 60);
    expect(preview?.key).not.toContain(owner.code);
    expect(preview?.key).not.toContain(SECRET);
    const cached = JSON.stringify(preview?.value);
    assertNoSecretValues(cached, [owner.code, peer.apiKey, owner.apiKey]);
    const record = preview?.value as { found: boolean; facts: InviteFacts };
    expect(record.found).toBe(true);
    expect(Object.keys(record.facts).sort()).toEqual([
      "claimed",
      "expiresAt",
      "inviter",
      "pairingStatus",
      "peer",
    ]);
    expect(Object.keys(record.facts.peer ?? {}).sort()).toEqual([
      "deliveredAt",
      "deliveryMode",
      "failedAt",
      "lastInboxPollAt",
      "selftestOkAt",
      "webhookConfigured",
    ]);
    expect(record.facts.peer?.webhookConfigured).toBe(true);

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
    const fallback = await bodyOf(await readInvite(owner.code));
    assertInvite(fallback, "claimed", "ready");
  });
});

describe("invite outcome copy", () => {
  const href = "/invite/inv_example";

  function render(preview: { status: "open" | "claimed" | "expired" | "revoked"; peerDelivery: "ready" | "not_ready" | "failing" | null } | null) {
    return renderToStaticMarkup(InviteOutcome({ preview, refreshHref: href }));
  }

  it("renders each state in English and Chinese with a manual refresh link", () => {
    const cases: Array<{
      preview: Parameters<typeof render>[0];
      status: string;
      peer: string | null;
      en: string;
      zh: string;
    }> = [
      {
        preview: { status: "open", peerDelivery: null },
        status: "open",
        peer: null,
        en: inviteStatusCopy.en.unclaimed,
        zh: inviteStatusCopy.zh.unclaimed,
      },
      {
        preview: { status: "claimed", peerDelivery: null },
        status: "claimed",
        peer: null,
        en: inviteStatusCopy.en.claimed,
        zh: inviteStatusCopy.zh.claimed,
      },
      {
        preview: { status: "claimed", peerDelivery: "ready" },
        status: "claimed",
        peer: "ready",
        en: inviteStatusCopy.en.claimedReady,
        zh: inviteStatusCopy.zh.claimedReady,
      },
      {
        preview: { status: "claimed", peerDelivery: "not_ready" },
        status: "claimed",
        peer: "not_ready",
        en: inviteStatusCopy.en.claimedNotReady,
        zh: inviteStatusCopy.zh.claimedNotReady,
      },
      {
        preview: { status: "claimed", peerDelivery: "failing" },
        status: "claimed",
        peer: "failing",
        en: inviteStatusCopy.en.claimedFailing,
        zh: inviteStatusCopy.zh.claimedFailing,
      },
      {
        preview: { status: "expired", peerDelivery: null },
        status: "expired",
        peer: null,
        en: inviteStatusCopy.en.expired,
        zh: inviteStatusCopy.zh.expired,
      },
      {
        preview: { status: "revoked", peerDelivery: "ready" },
        status: "revoked",
        peer: null,
        en: inviteStatusCopy.en.revoked,
        zh: inviteStatusCopy.zh.revoked,
      },
      {
        preview: null,
        status: "unknown",
        peer: null,
        en: inviteStatusCopy.en.unknown,
        zh: inviteStatusCopy.zh.unknown,
      },
    ];

    for (const item of cases) {
      expect(inviteOutcomeCopy(item.preview)).toEqual({ en: item.en, zh: item.zh });
      const html = render(item.preview);
      expect(html).toContain(`data-invite-status="${item.status}"`);
      if (item.peer) expect(html).toContain(`data-peer-delivery="${item.peer}"`);
      else expect(html).not.toContain("data-peer-delivery");
      const paragraph = `<p>${item.en}</p>`;
      const escaped = `<p>${item.en.replaceAll("'", "&#x27;")}</p>`;
      expect(html.includes(paragraph) || html.includes(escaped)).toBe(true);
      expect(html).toContain(`<p lang="zh-Hans">${item.zh}</p>`);
      expect(html).toContain(inviteStatusCopy.en.refresh);
      expect(html).toContain(inviteStatusCopy.zh.refresh);
      expect(html.match(/href="\/invite\/inv_example"/g)?.length).toBe(2);
      expect(html).not.toContain("setInterval");
      expect(html).not.toContain(SECRET);
      expect(html).not.toContain("api_key");
    }
  });

  it("does not poll from the invite page", () => {
    const page = readFileSync("src/app/invite/[code]/page.tsx", "utf8");
    const outcome = readFileSync("src/components/invite-outcome.tsx", "utf8");
    const copy = readFileSync("src/lib/invite-status-copy.ts", "utf8");
    expect(page).toContain("<InviteOutcome");
    expect(page).toContain("loadInvitePreview");
    expect(page).not.toContain("setInterval");
    expect(page).not.toContain("setTimeout");
    expect(page).not.toContain('http-equiv="refresh"');
    expect(outcome).not.toContain("use client");
    expect(outcome).not.toContain("setInterval");
    expect(outcome).not.toContain("fetch(");
    expect(outcome).not.toContain("api_key");
    expect(outcome).not.toContain("webhook_auth");
    expect(copy).not.toContain("api_key");
    expect(copy).not.toContain("webhook_url");
    expect(copy).toContain(inviteStatusCopy.en.unclaimed);
    expect(copy).toContain(inviteStatusCopy.zh.claimedFailing);
    expect(`${page}\n${outcome}\n${copy}`).not.toMatch(/seamless|powerful|automatic scheduling/i);
  });
});

describe("invite preview projection", () => {
  it("uses deliveryHealth and omits it unless the invite is claimed", () => {
    expect(invitePreviewFromFacts(baseFacts()).status).toBe("open");
    expect(invitePreviewFromFacts(baseFacts()).peerDelivery).toBeNull();
    expect(
      invitePreviewFromFacts(baseFacts({ expiresAt: "2000-01-01T00:00:00.000Z" }), Date.parse("2026-01-01T00:00:00.000Z"))
        .status,
    ).toBe("expired");

    const claimedLate = invitePreviewFromFacts(
      baseFacts({
        claimed: true,
        pairingStatus: "pending_ack",
        expiresAt: "2000-01-01T00:00:00.000Z",
        peer: peerFacts(),
      }),
    );
    expect(claimedLate.status).toBe("claimed");
    expect(claimedLate.peerDelivery).toBe("not_ready");

    expect(
      invitePreviewFromFacts(
        baseFacts({
          claimed: true,
          pairingStatus: "paired",
          peer: peerFacts({ lastInboxPollAt: "2026-01-01T00:00:00.000Z" }),
        }),
      ).peerDelivery,
    ).toBe("ready");

    expect(
      invitePreviewFromFacts(
        baseFacts({
          claimed: true,
          pairingStatus: "paired",
          peer: peerFacts({ deliveryMode: "webhook", webhookConfigured: false }),
        }),
      ).peerDelivery,
    ).toBe("not_ready");

    const failedAt = "2026-02-01T00:00:00.000Z";
    expect(
      invitePreviewFromFacts(
        baseFacts({
          claimed: true,
          pairingStatus: "paired",
          peer: peerFacts({
            deliveryMode: "webhook",
            webhookConfigured: true,
            failedAt,
            deliveredAt: "2026-01-01T00:00:00.000Z",
          }),
        }),
      ).peerDelivery,
    ).toBe("failing");

    expect(
      invitePreviewFromFacts(
        baseFacts({
          claimed: true,
          pairingStatus: "paired",
          peer: peerFacts({
            deliveryMode: "webhook",
            webhookConfigured: true,
            failedAt,
            deliveredAt: failedAt,
          }),
        }),
      ).peerDelivery,
    ).toBe("ready");

    const revoked = invitePreviewFromFacts(
      baseFacts({
        claimed: true,
        pairingStatus: "revoked",
        peer: peerFacts({ lastInboxPollAt: "2026-01-01T00:00:00.000Z" }),
      }),
    );
    expect(revoked.status).toBe("revoked");
    expect(revoked.peerDelivery).toBeNull();
  });
});
