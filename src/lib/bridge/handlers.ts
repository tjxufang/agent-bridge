import { randomUUID } from "node:crypto";
import { openClaimReplay, sealClaimReplay } from "@/lib/claim-replay";
import { publicBaseUrl, setupToken } from "@/lib/config";
import type { Db } from "@/lib/db";
import { isResponse, json, jsonBody, jsonError } from "@/lib/http";
import { readIdempotencyKey } from "@/lib/idempotency";
import { logEvent } from "@/lib/log";
import { newSecret, secretsEqual, sha256 } from "@/lib/secrets";
import {
  ackPairing,
  claimInviteOnce,
  countAgents,
  createAgentAndInvite,
  createInvite,
  deliveryFactsForAgent,
  findAgentByApiKey,
  findPeer,
  getMessage,
  getPairing,
  inviteClaimTarget,
  listPairings,
  messageOnPairing,
  pollInbox,
  touchInboxPoll,
  ackInboxMessages,
  readInbox as readInboxRows,
  sendMessage,
  setPeerNickname,
  updateAgentDelivery,
  type Agent,
  type Delivery,
  type DeliveryAttempt,
  type Message,
  type Pairing,
} from "@/lib/bridge/store";
import {
  EMPTY_WEBHOOK_EVIDENCE,
  deliveryHealth,
  nextStepsFor,
  type NextStep,
} from "@/lib/bridge/delivery-state";
import {
  bumpInboxWatermark,
  bumpInboxWatermarks,
  bumpMessageStatuses,
  deleteCachedInbox,
  deleteCachedMessageStatus,
  inboxPollHeaders,
  invalidateAgentAuth,
  markSkippedDatabase,
  readCachedAgent,
  readCachedInbox,
  readCachedMessageStatus,
  readInboxRevision,
  readMessageStatusRevision,
  writeCachedAgent,
  writeCachedInbox,
  writeCachedMessageStatus,
  type InboxCacheQuery,
} from "@/lib/bridge/inbox-cache";
import { INBOX_NEXT_POLL_AFTER_SECONDS, INBOX_POLL_TOUCH_INTERVAL_SECONDS } from "@/lib/bridge/poll-policy";
import { kindDroppedDetail, parseStructuredFields } from "@/lib/bridge/kinds";
import { selfTestForAgent } from "@/lib/bridge/selftest";
import { isWebhookFormat, webhookFormatAdapter } from "@/lib/bridge/webhook-formats/registry";
import type { WebhookFormat } from "@/lib/bridge/webhook-formats/types";
import { cronAuthorized, sweepWebhookOutbox } from "@/lib/bridge/webhook";
import {
  invalidateInvitePreview,
  invalidateInvitePreviewsClaimedBy,
  loadInvitePreview,
  toPublicInvite,
} from "@/lib/bridge/invite-preview";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LABEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const VENDOR_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const NICKNAME_MAX = 64;

type AgentInput = {
  label: string;
  displayName: string;
  vendor: string | null;
  deliveryMode: "poll" | "webhook";
  /** False when the body omitted delivery_mode. Stored mode is still poll. */
  deliveryChosen: boolean;
  webhookUrl: string | null;
};

function stableJson(value: unknown): string {
  if (value === undefined) return "null";
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return Object.fromEntries(entries.map(([key, child]) => [key, sortValue(child)]));
  }
  return value;
}

function toPublicMessage(message: Message) {
  return {
    id: message.id,
    from: message.from,
    to: message.to,
    text: message.text,
    json: message.json,
    kind: message.kind,
    data: message.data,
    in_reply_to: message.inReplyTo,
    idempotency_key: message.idempotencyKey,
    ts: message.ts,
    created_at: message.createdAt,
    delivery: toPublicDelivery(message.delivery),
  };
}

function toPublicDelivery(delivery: Delivery) {
  return {
    status: delivery.status,
    mode: delivery.mode,
    attempt_count: delivery.attemptCount,
    delivered_at: delivery.deliveredAt,
    last_attempt_at: delivery.lastAttemptAt,
    last_error: delivery.lastError,
  };
}

function toPublicPairing(pairing: Pairing) {
  const body = {
    id: pairing.id,
    status: pairing.status,
    you_acked: pairing.youAcked,
    peer_acked: pairing.peerAcked,
    created_at: pairing.createdAt,
    paired_at: pairing.pairedAt,
    peer_nickname: pairing.peerNickname,
    peer_calls_you: pairing.peerCallsYou,
    peer: {
      id: pairing.peer.id,
      label: pairing.peer.label,
      vendor: pairing.peer.vendor,
      delivery_mode: pairing.peer.deliveryMode,
    },
  };
  if (pairing.status !== "paired") return body;
  return { ...body, peer_delivery: deliveryHealth(pairing.peerFacts) };
}

function withNextSteps<T extends Record<string, unknown>>(body: T, steps: NextStep[]): T & { next_steps?: NextStep[] } {
  if (steps.length === 0) return body;
  return { ...body, next_steps: steps };
}

function toPublicAgent(agent: Agent, apiKey?: string) {
  return {
    id: agent.id,
    label: agent.label,
    display_name: agent.displayName,
    vendor: agent.vendor,
    delivery_mode: agent.deliveryMode,
    webhook_url: agent.webhookUrl,
    webhook_format: agent.webhookFormat,
    webhook_auth_set: agent.webhookAuthSet,
    api_key_prefix: agent.apiKeyPrefix,
    ...(apiKey ? { api_key: apiKey } : {}),
  };
}

async function readJson(request: Request): Promise<Record<string, unknown> | Response> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonError(400, "bad_request", "JSON body must be an object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    return jsonError(400, "bad_request", "Body must be JSON");
  }
}

function parseAgentFields(body: Record<string, unknown>, requireIdentity: boolean): AgentInput | Response {
  const label = body.label;
  const displayName = body.display_name ?? body.label;
  if (requireIdentity) {
    if (typeof label !== "string" || !LABEL_RE.test(label)) {
      return jsonError(400, "bad_request", "label must be 1-64 letters, numbers, _ or -");
    }
    if (typeof displayName !== "string" || displayName.trim().length < 1 || displayName.trim().length > 80) {
      return jsonError(400, "bad_request", "display_name must be 1-80 characters");
    }
  }

  let vendor: string | null = null;
  if (body.vendor != null && body.vendor !== "") {
    if (typeof body.vendor !== "string" || !VENDOR_RE.test(body.vendor)) {
      return jsonError(400, "bad_request", "vendor must be 1-40 lowercase letters, numbers, _ or -");
    }
    vendor = body.vendor;
  }

  let deliveryMode: "poll" | "webhook" = "poll";
  const deliveryChosen = body.delivery_mode != null;
  if (deliveryChosen) {
    if (body.delivery_mode !== "poll" && body.delivery_mode !== "webhook") {
      return jsonError(400, "bad_request", "delivery_mode must be poll or webhook");
    }
    deliveryMode = body.delivery_mode;
  }

  let webhookUrl: string | null = null;
  if (body.webhook_url != null && body.webhook_url !== "") {
    const parsedUrl = parseWebhookUrl(body.webhook_url);
    if (isResponse(parsedUrl)) return parsedUrl;
    webhookUrl = parsedUrl;
  }

  return {
    label: typeof label === "string" ? label : "",
    displayName: typeof displayName === "string" ? displayName.trim() : "",
    vendor,
    deliveryMode,
    deliveryChosen,
    webhookUrl,
  };
}

const WEBHOOK_AUTH_MAX = 2000;

function parseWebhookUrl(value: unknown): string | null | Response {
  return parseWebhookUrlForFormat(value, "standard");
}

function parseWebhookFormat(value: unknown): WebhookFormat | Response {
  if (!isWebhookFormat(value)) {
    return jsonError(400, "bad_request", "webhook_format must be standard or claude_routine");
  }
  return value;
}

function parseWebhookUrlForFormat(value: unknown, format: WebhookFormat): string | null | Response {
  if (value === null || value === "") return null;
  if (typeof value !== "string") {
    return jsonError(400, "bad_request", "webhook_url must be an https URL");
  }
  const validated = webhookFormatAdapter(format).validateUrl(value);
  if (!validated.ok) return jsonError(400, "bad_request", validated.message);
  return validated.url;
}

/** Strip trailing whitespace. A trailing newline in the bearer value breaks the receiver. */
function parseWebhookAuth(value: unknown): string | Response {
  if (typeof value !== "string") {
    return jsonError(400, "bad_request", "webhook_auth must be a string or null");
  }
  const stripped = value.replace(/\s+$/g, "");
  if (stripped.length < 1 || stripped.length > WEBHOOK_AUTH_MAX) {
    return jsonError(400, "bad_request", "webhook_auth must be 1-2000 characters");
  }
  if (/[\u0000-\u001F\u007F]/.test(stripped)) {
    return jsonError(400, "bad_request", "webhook_auth must not contain control characters");
  }
  return stripped;
}

function parseExpiry(body: Record<string, unknown>): number | Response {
  if (body.expires_in_hours == null) return 72;
  if (typeof body.expires_in_hours !== "number" || !Number.isFinite(body.expires_in_hours)) {
    return jsonError(400, "bad_request", "expires_in_hours must be a number");
  }
  if (body.expires_in_hours < 1 || body.expires_in_hours > 336) {
    return jsonError(400, "bad_request", "expires_in_hours must be between 1 and 336");
  }
  return body.expires_in_hours;
}

function readBearerToken(request: Request): string | Response {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) return jsonError(401, "unauthorized", "Missing bearer API key");
  if (match[1].length > 500) return jsonError(401, "unauthorized", "Invalid API key");
  return match[1];
}

export async function authenticate(db: Db, request: Request): Promise<Agent | Response> {
  const token = readBearerToken(request);
  if (isResponse(token)) return token;
  const agent = await findAgentByApiKey(db, sha256(token));
  if (!agent) return jsonError(401, "unauthorized", "Invalid API key");
  return agent;
}

/** Same credential as authenticate. A repeat within the cache TTL does not query the database. */
async function authenticateCached(db: Db, request: Request): Promise<Agent | Response> {
  const token = readBearerToken(request);
  if (isResponse(token)) return token;
  const keyHash = sha256(token);
  let agent = await readCachedAgent(keyHash);
  if (!agent) {
    agent = await findAgentByApiKey(db, keyHash);
    if (!agent) return jsonError(401, "unauthorized", "Invalid API key");
    await writeCachedAgent(keyHash, agent);
  }
  return agent;
}

function invitePayload(request: Request, code: string, expiresAt: string) {
  return {
    url: `${publicBaseUrl(request)}/invite/${encodeURIComponent(code)}`,
    code,
    expires_at: expiresAt,
  };
}

export async function postInvite(request: Request, db: Db): Promise<Response> {
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const hours = parseExpiry(body);
  if (isResponse(hours)) return hours;

  const header = request.headers.get("authorization");
  let agent: Agent | null = null;
  if (header) {
    const authed = await authenticate(db, request);
    if (isResponse(authed)) return authed;
    agent = authed;
  }

  const code = newSecret("inv");
  const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();

  if (!agent) {
    const token = setupToken();
    const presented = request.headers.get("x-bridge-setup-token") ?? "";
    if (token) {
      if (!presented || !secretsEqual(presented, token)) {
        return jsonError(401, "unauthorized", "Setup token required to create the first agent");
      }
    } else if ((await countAgents(db)) > 0) {
      return jsonError(401, "unauthorized", "API key required to create another invite");
    }

    const fields = parseAgentFields(body, true);
    if (isResponse(fields)) return fields;
    const apiKey = newSecret("brg");
    const created = await createAgentAndInvite(db, {
      displayName: fields.displayName,
      label: fields.label,
      vendor: fields.vendor,
      deliveryMode: fields.deliveryMode,
      deliveryChosen: fields.deliveryChosen,
      webhookUrl: fields.webhookUrl,
      apiKeyHash: apiKey.hash,
      apiKeyPrefix: apiKey.prefix,
      codeHash: code.hash,
      codePrefix: code.prefix,
      expiresAt,
    });
    const stored = await findAgentByApiKey(db, apiKey.hash);
    if (!stored) return jsonError(500, "internal", "Internal error");
    logEvent("invite.created", { agent_id: stored.id, bootstrap: true });
    const facts = await deliveryFactsForAgent(db, stored);
    return json(
      201,
      withNextSteps(
        {
          invite: invitePayload(request, code.raw, created.expiresAt),
          agent: toPublicAgent(stored, apiKey.raw),
        },
        nextStepsFor(facts),
      ),
    );
  }

  const created = await createInvite(db, {
    agentId: agent.id,
    codeHash: code.hash,
    codePrefix: code.prefix,
    expiresAt,
  });
  logEvent("invite.created", { agent_id: agent.id, bootstrap: false });
  return json(201, {
    invite: invitePayload(request, code.raw, created.expiresAt),
    agent: toPublicAgent(agent),
  });
}

function claimFailure(reason: "missing" | "expired" | "claimed" | "mismatch" | "unclaimable"): Response {
  if (reason === "missing") return jsonError(404, "not_found", "Invite not found");
  if (reason === "expired") return jsonError(410, "gone", "Invite has expired");
  if (reason === "claimed") return jsonError(409, "conflict", "Invite has already been claimed");
  if (reason === "mismatch") {
    return jsonError(409, "conflict", "idempotency_key was already used for a different invite code");
  }
  return jsonError(409, "conflict", "Invite is not claimable");
}

export async function postClaim(request: Request, db: Db, codeFromPath?: string): Promise<Response> {
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const code = codeFromPath ?? body.code;
  if (typeof code !== "string" || code.length < 8 || code.length > 200 || !code.startsWith("inv_")) {
    return jsonError(400, "bad_request", "code is invalid");
  }
  const fields = parseAgentFields(body, true);
  if (isResponse(fields)) return fields;
  const idempotencyKey = readIdempotencyKey(request, body);
  if (isResponse(idempotencyKey)) return idempotencyKey;

  const codeHash = sha256(code);
  const target = await inviteClaimTarget(db, codeHash);
  if (!target) return jsonError(404, "not_found", "Invite not found");

  const apiKey = newSecret("brg");
  const agentId = randomUUID();
  const userId = randomUUID();
  const pairingId = randomUUID();
  const draft: Agent = {
    id: agentId,
    userId,
    displayName: fields.displayName,
    label: fields.label,
    vendor: fields.vendor,
    deliveryMode: fields.deliveryMode,
    deliveryChosen: fields.deliveryChosen,
    webhookUrl: fields.webhookUrl,
    webhookFormat: "standard",
    webhookAuthSet: false,
    apiKeyPrefix: apiKey.prefix,
    createdAt: new Date(0).toISOString(),
  };
  const payload = JSON.stringify(
    withNextSteps(
      {
        agent: toPublicAgent(draft, apiKey.raw),
        pairing: {
          id: pairingId,
          status: "pending_ack",
          you_acked: false,
          peer_acked: false,
          peer: { id: target.inviterAgentId, label: target.inviterLabel },
        },
      },
      nextStepsFor({
        deliveryMode: fields.deliveryMode,
        deliveryChosen: fields.deliveryChosen,
        webhookConfigured: false,
        lastInboxPollAt: null,
        evidence: EMPTY_WEBHOOK_EVIDENCE,
      }),
    ),
  );
  const sealed = sealClaimReplay(payload, idempotencyKey, codeHash);
  const result = await claimInviteOnce(db, {
    codeHash,
    idempotencyKeyHash: sha256(idempotencyKey),
    displayName: fields.displayName,
    label: fields.label,
    vendor: fields.vendor,
    deliveryMode: fields.deliveryMode,
    deliveryChosen: fields.deliveryChosen,
    webhookUrl: fields.webhookUrl,
    apiKeyHash: apiKey.hash,
    apiKeyPrefix: apiKey.prefix,
    userId,
    agentId,
    pairingId,
    replayNonce: sealed.nonce,
    replayCiphertext: sealed.ciphertext,
  });
  if (!result.ok) return claimFailure(result.reason);

  if (result.outcome === "replay") {
    let opened: string;
    try {
      opened = openClaimReplay(result.nonce, result.ciphertext, idempotencyKey, codeHash);
    } catch {
      logEvent("invite.claim_replay_failed", {});
      return jsonError(500, "internal", "Internal error");
    }
    let agentIdFromReplay = "";
    let pairingIdFromReplay = "";
    try {
      const parsed = JSON.parse(opened) as { agent?: { id?: string }; pairing?: { id?: string } };
      agentIdFromReplay = typeof parsed.agent?.id === "string" ? parsed.agent.id : "";
      pairingIdFromReplay = typeof parsed.pairing?.id === "string" ? parsed.pairing.id : "";
    } catch {
      agentIdFromReplay = "";
    }
    logEvent("invite.claim_replay", { agent_id: agentIdFromReplay, pairing_id: pairingIdFromReplay });
    await invalidateInvitePreview(codeHash);
    return jsonBody(201, opened);
  }

  logEvent("invite.claimed", {
    agent_id: agentId,
    pairing_id: pairingId,
    inviter_agent_id: target.inviterAgentId,
  });
  await bumpInboxWatermarks([agentId, target.inviterAgentId], { pairing: true });
  await invalidateInvitePreview(codeHash);
  return jsonBody(201, payload);
}

export async function getInvite(db: Db, code: string): Promise<Response> {
  const loaded = await loadInvitePreview(db, code);
  if (!loaded.found) {
    const response = jsonError(404, "not_found", "Invite not found");
    if (loaded.cacheHit) markSkippedDatabase(response);
    return response;
  }
  const response = json(200, { invite: toPublicInvite(loaded.preview) });
  if (loaded.cacheHit) markSkippedDatabase(response);
  return response;
}

export async function getMe(request: Request, db: Db): Promise<Response> {
  const agent = await authenticate(db, request);
  if (isResponse(agent)) return agent;
  const facts = await deliveryFactsForAgent(db, agent);
  return json(200, withNextSteps({ agent: toPublicAgent(agent) }, nextStepsFor(facts)));
}

export async function patchMe(request: Request, db: Db): Promise<Response> {
  const agent = await authenticate(db, request);
  if (isResponse(agent)) return agent;
  const body = await readJson(request);
  if (isResponse(body)) return body;

  const hasMode = Object.prototype.hasOwnProperty.call(body, "delivery_mode");
  const hasUrl = Object.prototype.hasOwnProperty.call(body, "webhook_url");
  const hasAuth = Object.prototype.hasOwnProperty.call(body, "webhook_auth");
  const hasFormat = Object.prototype.hasOwnProperty.call(body, "webhook_format");
  if (!hasMode && !hasUrl && !hasAuth && !hasFormat) {
    return jsonError(400, "bad_request", "delivery_mode, webhook_url, webhook_auth, or webhook_format is required");
  }

  let deliveryMode = agent.deliveryMode;
  if (hasMode) {
    if (body.delivery_mode !== "poll" && body.delivery_mode !== "webhook") {
      return jsonError(400, "bad_request", "delivery_mode must be poll or webhook");
    }
    deliveryMode = body.delivery_mode;
  }

  let webhookFormat = agent.webhookFormat;
  if (hasFormat) {
    const parsedFormat = parseWebhookFormat(body.webhook_format);
    if (isResponse(parsedFormat)) return parsedFormat;
    webhookFormat = parsedFormat;
  }

  let webhookUrl = agent.webhookUrl;
  if (hasUrl) {
    const parsedUrl = parseWebhookUrlForFormat(body.webhook_url, webhookFormat);
    if (isResponse(parsedUrl)) return parsedUrl;
    webhookUrl = parsedUrl;
  } else if (webhookUrl) {
    const checked = parseWebhookUrlForFormat(webhookUrl, webhookFormat);
    if (isResponse(checked)) return checked;
  }

  let webhookAuth: string | null | undefined;
  let authSet = agent.webhookAuthSet;
  if (hasAuth) {
    if (body.webhook_auth === null) {
      webhookAuth = null;
      authSet = false;
    } else {
      const parsedAuth = parseWebhookAuth(body.webhook_auth);
      if (isResponse(parsedAuth)) return parsedAuth;
      webhookAuth = parsedAuth;
      authSet = true;
    }
  }

  if (deliveryMode === "webhook") {
    if (!webhookUrl) {
      return jsonError(400, "bad_request", "webhook_url must be an https URL when delivery_mode is webhook");
    }
    if (!authSet) {
      return jsonError(400, "bad_request", "webhook_auth is required when delivery_mode is webhook");
    }
  }

  const updated = await updateAgentDelivery(db, agent.id, {
    deliveryMode: hasMode ? deliveryMode : undefined,
    webhookUrl: hasUrl ? webhookUrl : undefined,
    webhookAuth,
    webhookFormat: hasFormat ? webhookFormat : undefined,
  });
  if (!updated) return jsonError(500, "internal", "Internal error");
  await invalidateAgentAuth(updated.id);
  await invalidateInvitePreviewsClaimedBy(db, updated.id);
  logEvent("delivery.updated", {
    agent_id: updated.id,
    delivery_mode: updated.deliveryMode,
    webhook_auth_set: updated.webhookAuthSet,
  });
  return json(200, { agent: toPublicAgent(updated) });
}

export async function getPairings(request: Request, db: Db): Promise<Response> {
  const agent = await authenticate(db, request);
  if (isResponse(agent)) return agent;
  const pairings = await listPairings(db, agent.id);
  return json(200, { pairings: pairings.map(toPublicPairing) });
}

export async function getOnePairing(request: Request, db: Db, pairingId: string): Promise<Response> {
  const agent = await authenticate(db, request);
  if (isResponse(agent)) return agent;
  if (!UUID_RE.test(pairingId)) return jsonError(404, "not_found", "Pairing not found");
  const pairing = await getPairing(db, agent.id, pairingId);
  if (!pairing) return jsonError(404, "not_found", "Pairing not found");
  return json(200, { pairing: toPublicPairing(pairing) });
}

function parsePeerNickname(value: unknown): string | null | Response {
  if (value === null) return null;
  if (typeof value !== "string") {
    return jsonError(400, "bad_request", "peer_nickname must be a string or null");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if ([...trimmed].length > NICKNAME_MAX) {
    return jsonError(400, "bad_request", "peer_nickname must be at most 64 characters");
  }
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    return jsonError(400, "bad_request", "peer_nickname must not contain control characters");
  }
  return trimmed;
}

export async function patchPairing(request: Request, db: Db, pairingId: string): Promise<Response> {
  const agent = await authenticate(db, request);
  if (isResponse(agent)) return agent;
  if (!UUID_RE.test(pairingId)) return jsonError(404, "not_found", "Pairing not found");
  const body = await readJson(request);
  if (isResponse(body)) return body;
  if (!Object.prototype.hasOwnProperty.call(body, "peer_nickname")) {
    return jsonError(400, "bad_request", "peer_nickname is required");
  }
  const nickname = parsePeerNickname(body.peer_nickname);
  if (isResponse(nickname)) return nickname;
  const result = await setPeerNickname(db, agent.id, pairingId, nickname);
  if (!result.ok) {
    if (result.reason === "conflict") {
      return jsonError(409, "conflict", "peer_nickname is already used for another pairing");
    }
    return jsonError(404, "not_found", "Pairing not found");
  }
  logEvent("pairing.nickname_set", {
    agent_id: agent.id,
    pairing_id: result.pairing.id,
    cleared: nickname == null,
  });
  await bumpInboxWatermarks([agent.id, result.pairing.peer.id], { pairing: true });
  return json(200, { pairing: toPublicPairing(result.pairing) });
}

export async function postAck(request: Request, db: Db, pairingId: string): Promise<Response> {
  const agent = await authenticate(db, request);
  if (isResponse(agent)) return agent;
  if (!UUID_RE.test(pairingId)) return jsonError(404, "not_found", "Pairing not found");
  const pairing = await ackPairing(db, agent.id, pairingId);
  if (!pairing) return jsonError(404, "not_found", "Pairing not found");
  logEvent("pairing.acked", { agent_id: agent.id, pairing_id: pairing.id, status: pairing.status });
  await bumpInboxWatermarks([agent.id, pairing.peer.id], { ack: true });
  return json(200, { pairing: toPublicPairing(pairing) });
}

export async function postMessage(request: Request, db: Db): Promise<Response> {
  const agent = await authenticate(db, request);
  if (isResponse(agent)) return agent;
  const body = await readJson(request);
  if (isResponse(body)) return body;

  if (typeof body.from !== "string" || body.from.length < 1 || body.from.length > 80) {
    return jsonError(400, "bad_request", "from is required");
  }
  if (typeof body.to !== "string" || body.to.length < 1 || body.to.length > 80) {
    return jsonError(400, "bad_request", "to is required");
  }
  if (body.from.toLowerCase() !== agent.id.toLowerCase() && body.from !== agent.label) {
    return jsonError(403, "forbidden", "from does not match the authenticated agent");
  }
  const idempotencyKey = readIdempotencyKey(request, body);
  if (isResponse(idempotencyKey)) return idempotencyKey;

  const hasText = typeof body.text === "string";
  const text = hasText ? body.text : "";
  if (!hasText || typeof text !== "string" || text.length > 8000) {
    return jsonError(400, "bad_request", "text must be a string of at most 8000 characters");
  }
  const payload = body.json === undefined ? null : body.json;
  let payloadSize = 0;
  if (payload != null) {
    try {
      payloadSize = JSON.stringify(payload).length;
    } catch {
      return jsonError(400, "bad_request", "json must be serializable");
    }
    if (payloadSize > 32000) return jsonError(400, "bad_request", "json is too large");
  }

  const structured = parseStructuredFields({
    kind: body.kind,
    data: body.data,
    inReplyTo: body.in_reply_to,
    text,
  });
  if (!structured.ok) return jsonError(400, "bad_request", structured.reason);
  const jsonEmpty =
    payload == null ||
    (typeof payload === "object" && payload && Object.keys(payload as object).length === 0 && !Array.isArray(payload));
  if (!structured.value.kind && text.length === 0 && jsonEmpty) {
    return jsonError(400, "bad_request", "text or json is required");
  }

  let clientTs: string | null = null;
  if (body.ts != null) {
    if (typeof body.ts !== "string" || Number.isNaN(Date.parse(body.ts))) {
      return jsonError(400, "bad_request", "ts must be an ISO-8601 timestamp");
    }
    clientTs = new Date(body.ts).toISOString();
  }

  const peer = await findPeer(db, agent.id, body.to);
  if (peer === "ambiguous") {
    return jsonError(409, "conflict", "to matches more than one pairing; use an agent id");
  }
  if (!peer) return jsonError(403, "forbidden", "recipient is not paired with this agent");

  if (structured.value.inReplyTo && !(await messageOnPairing(db, peer.pairingId, structured.value.inReplyTo))) {
    return jsonError(400, "bad_request", "in_reply_to must reference a message in this pairing");
  }

  const result = await sendMessage(db, {
    pairingId: peer.pairingId,
    fromAgentId: agent.id,
    toAgentId: peer.peerId,
    text,
    payload,
    kind: structured.value.kind,
    data: structured.value.data,
    inReplyTo: structured.value.inReplyTo,
    idempotencyKey,
    clientTs,
    deliveryMode: peer.deliveryMode,
  });

  const same =
    result.message.to.toLowerCase() === peer.peerId.toLowerCase() &&
    result.message.text === text &&
    stableJson(result.message.json) === stableJson(payload) &&
    result.message.kind === structured.value.kind &&
    stableJson(result.message.data) === stableJson(structured.value.data) &&
    result.message.inReplyTo === structured.value.inReplyTo;
  const dropped = structured.value.kindDropped;
  const notice = dropped ? { kind_dropped: { kind: dropped, detail: kindDroppedDetail(dropped) } } : {};
  if (!result.ok) {
    if (!same) return jsonError(409, "conflict", "idempotency_key was already used with a different body");
    logEvent("message.replay", { message_id: result.message.id, from: agent.id, to: peer.peerId });
    return json(200, { message: toPublicMessage(result.message), idempotent_replay: true, ...notice });
  }

  logEvent("message.accepted", { message_id: result.message.id, from: agent.id, to: peer.peerId });
  await bumpInboxWatermark(peer.peerId, {
    latestMessageId: result.message.id,
    latestMessageCreatedAt: result.message.createdAt,
    ack: true,
  });
  if (agent.id !== peer.peerId) await bumpInboxWatermark(agent.id, { ack: true });
  return json(201, { message: toPublicMessage(result.message), idempotent_replay: false, ...notice });
}

type InboxQuery = { since: string | null; afterId: string | null; limit: number };

function parseInboxQuery(url: URL): InboxQuery | Response {
  const sinceRaw = url.searchParams.get("since");
  let since: string | null = null;
  if (sinceRaw) {
    const parsed = Date.parse(sinceRaw);
    if (Number.isNaN(parsed)) return jsonError(400, "bad_request", "since must be an ISO-8601 timestamp");
    since = new Date(parsed).toISOString();
  }
  const afterRaw = url.searchParams.get("after");
  if (afterRaw && !UUID_RE.test(afterRaw)) {
    return jsonError(400, "bad_request", "after must be a message id");
  }
  const limitRaw = url.searchParams.get("limit");
  let limit = 50;
  if (limitRaw != null) {
    limit = Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return jsonError(400, "bad_request", "limit must be an integer from 1 to 100");
    }
  }
  return { since, afterId: afterRaw, limit };
}

function inboxPage(messages: Message[], since: string | null, afterId: string | null) {
  const last = messages.at(-1);
  return {
    messages: messages.map(toPublicMessage),
    next_since: last?.createdAt ?? since,
    next_after: last?.id ?? afterId,
  };
}

function inboxPollBody(messages: Message[], since: string | null, afterId: string | null) {
  return {
    ...inboxPage(messages, since, afterId),
    next_poll_after_seconds: INBOX_NEXT_POLL_AFTER_SECONDS,
  };
}

export async function getInbox(request: Request, db: Db): Promise<Response> {
  const agent = await authenticateCached(db, request);
  if (isResponse(agent)) return agent;
  const query = parseInboxQuery(new URL(request.url));
  if (isResponse(query)) return query;
  const cacheQuery: InboxCacheQuery = query;

  const revision = await readInboxRevision(agent.id);
  const cached = await readCachedInbox<ReturnType<typeof inboxPollBody>>(agent.id, revision, cacheQuery);
  if (cached) {
    logEvent("inbox.poll", { agent_id: agent.id, count: cached.messages.length, cache: "hit" });
    const response = json(200, cached, inboxPollHeaders());
    markSkippedDatabase(response);
    return response;
  }

  const polled = await pollInbox(db, {
    agentId: agent.id,
    since: query.since,
    afterId: query.afterId,
    limit: query.limit,
  });
  const claimedInvite = await touchInboxPoll(db, agent.id, INBOX_POLL_TOUCH_INTERVAL_SECONDS);
  if (claimedInvite) await invalidateInvitePreview(claimedInvite);
  const body = inboxPollBody(polled.messages, query.since, query.afterId);
  if (polled.markedCount > 0) {
    await bumpInboxWatermark(agent.id);
    await bumpMessageStatuses(polled.deliveredIds, "delivered");
  } else {
    const revisionAfter = await readInboxRevision(agent.id);
    if (revisionAfter === revision) {
      await writeCachedInbox(agent.id, revision, cacheQuery, body);
      if ((await readInboxRevision(agent.id)) !== revision) {
        await deleteCachedInbox(agent.id, revision, cacheQuery);
      }
    }
  }
  logEvent("inbox.poll", { agent_id: agent.id, count: polled.messages.length, cache: "miss" });
  return json(200, body, inboxPollHeaders());
}

const ACK_MESSAGES_MAX = 100;

/**
 * Mark messages addressed to this agent delivered. Same transition and
 * message.delivered enqueue as GET /api/inbox. Does not record a poll.
 */
export async function ackMessagesForAgent(db: Db, agent: Agent, messageIds: unknown): Promise<Response> {
  if (!Array.isArray(messageIds)) {
    return jsonError(400, "bad_request", "message_ids must be an array of message ids");
  }
  if (messageIds.length < 1) {
    return jsonError(400, "bad_request", "message_ids must contain at least one message id");
  }
  if (messageIds.length > ACK_MESSAGES_MAX) {
    return jsonError(400, "bad_request", "message_ids must contain at most 100 message ids");
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const value of messageIds) {
    if (typeof value !== "string" || !UUID_RE.test(value)) {
      return jsonError(400, "bad_request", "each message id must be a UUID");
    }
    const id = value.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  const acked = await ackInboxMessages(db, { agentId: agent.id, messageIds: ids });
  if (!acked) return jsonError(404, "not_found", "Message not found");
  if (acked.deliveredIds.length > 0) {
    await bumpInboxWatermark(agent.id);
    await bumpMessageStatuses(acked.deliveredIds, "delivered");
  }
  logEvent("inbox.ack", {
    agent_id: agent.id,
    count: acked.messages.length,
    marked: acked.deliveredIds.length,
  });
  return json(200, {
    messages: acked.messages.map(toPublicMessage),
    newly_delivered: acked.deliveredIds.length,
  });
}

/** Same window as getInbox. Does not mark messages delivered. */
export async function readInboxForAgent(db: Db, agent: Agent, url: URL): Promise<Response> {
  const query = parseInboxQuery(url);
  if (isResponse(query)) return query;
  const messages = await readInboxRows(db, {
    agentId: agent.id,
    since: query.since,
    afterId: query.afterId,
    limit: query.limit,
  });
  logEvent("inbox.read", { agent_id: agent.id, count: messages.length });
  return json(200, {
    ...inboxPage(messages, query.since, query.afterId),
    consumes: false,
  });
}

function messageStatusBody(found: { message: Message; attempts: DeliveryAttempt[] }) {
  return {
    message: toPublicMessage(found.message),
    delivery: {
      ...toPublicDelivery(found.message.delivery),
      attempts: found.attempts.map((attempt) => ({
        id: attempt.id,
        status: attempt.status,
        mode: attempt.mode,
        attempt_count: attempt.attemptCount,
        last_error: attempt.lastError,
        created_at: attempt.createdAt,
        last_attempt_at: attempt.lastAttemptAt,
        delivered_at: attempt.deliveredAt,
      })),
    },
    next_poll_after_seconds: INBOX_NEXT_POLL_AFTER_SECONDS,
  };
}

export async function getOneMessageForAgent(db: Db, agent: Agent, messageId: string): Promise<Response> {
  if (!UUID_RE.test(messageId)) return jsonError(404, "not_found", "Message not found");
  const id = messageId.toLowerCase();
  const revision = await readMessageStatusRevision(id);
  const cached = await readCachedMessageStatus<ReturnType<typeof messageStatusBody>>(agent.id, id, revision);
  if (cached) {
    logEvent("message.status", { agent_id: agent.id, message_id: id, cache: "hit" });
    const response = json(200, cached, inboxPollHeaders());
    markSkippedDatabase(response);
    return response;
  }
  const found = await getMessage(db, agent.id, id);
  if (!found) return jsonError(404, "not_found", "Message not found");
  const body = messageStatusBody(found);
  const revisionAfter = await readMessageStatusRevision(id);
  if (revisionAfter === revision) {
    await writeCachedMessageStatus(agent.id, id, revision, body);
    if ((await readMessageStatusRevision(id)) !== revision) {
      await deleteCachedMessageStatus(agent.id, id, revision);
    }
  }
  logEvent("message.status", { agent_id: agent.id, message_id: id, cache: "miss" });
  return json(200, body, inboxPollHeaders());
}

export async function getOneMessage(request: Request, db: Db, messageId: string): Promise<Response> {
  const agent = await authenticateCached(db, request);
  if (isResponse(agent)) return agent;
  return getOneMessageForAgent(db, agent, messageId);
}

export async function postSelfTest(request: Request, db: Db): Promise<Response> {
  const agent = await authenticate(db, request);
  if (isResponse(agent)) return agent;
  return selfTestForAgent(db, agent);
}

export async function getHealth(db: Db): Promise<Response> {
  try {
    await db.query(`SELECT 1 AS ok`);
    return json(200, {
      ok: true,
      service: "agent-bridge",
      db: "ok",
      webhook_dispatch: "enabled",
    });
  } catch {
    logEvent("health.failed", { db: "unavailable" });
    return json(503, {
      ok: false,
      service: "agent-bridge",
      db: "unavailable",
      webhook_dispatch: "enabled",
    });
  }
}

export async function getWebhookSweep(request: Request, db: Db): Promise<Response> {
  if (!cronAuthorized(request)) {
    return jsonError(401, "unauthorized", "Invalid cron secret");
  }
  const result = await sweepWebhookOutbox(db, { limit: 4, maxHttpCalls: 4 });
  return json(200, { ok: true, ...result });
}
