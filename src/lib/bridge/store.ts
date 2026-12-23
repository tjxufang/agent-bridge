import type { Db, Row } from "@/lib/db";
import { deliveryHealth, type DeliveryFacts, type DeliveryHealth } from "@/lib/bridge/delivery-state";
import { webhookFormatAdapter, webhookFormatOrStandard } from "@/lib/bridge/webhook-formats/registry";
import type { WebhookFormat } from "@/lib/bridge/webhook-formats/types";

export type DeliveryMode = "poll" | "webhook";
export type PairingStatus = "pending_ack" | "paired" | "revoked";
export type DeliveryStatus = "pending" | "delivered" | "failed";

export type Agent = {
  id: string;
  userId: string;
  displayName: string;
  label: string;
  vendor: string | null;
  deliveryMode: DeliveryMode;
  /** False when create omitted delivery_mode and no later PATCH sent one. */
  deliveryChosen: boolean;
  webhookUrl: string | null;
  /** Wake body format. standard matches the original ids-only POST. */
  webhookFormat: WebhookFormat;
  /** True when a bearer key is stored. The key itself is never loaded here. */
  webhookAuthSet: boolean;
  apiKeyPrefix: string;
  createdAt: string;
};

export type Pairing = {
  id: string;
  status: PairingStatus;
  agentAId: string;
  agentBId: string;
  youAcked: boolean;
  peerAcked: boolean;
  createdAt: string;
  pairedAt: string | null;
  /** Nickname the viewer uses for the peer. Null when unset. */
  peerNickname: string | null;
  /** Nickname the peer uses for the viewer. Null when unset. */
  peerCallsYou: string | null;
  peer: {
    id: string;
    label: string;
    vendor: string | null;
    deliveryMode: DeliveryMode;
  };
  /** Inputs for peer_delivery. Not part of the JSON body. */
  peerFacts: DeliveryFacts;
};

export type Delivery = {
  status: DeliveryStatus;
  mode: DeliveryMode;
  attemptCount: number;
  deliveredAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
};

export type DeliveryAttempt = Delivery & {
  id: string;
  createdAt: string;
};

export type Message = {
  id: string;
  from: string;
  to: string;
  text: string;
  json: unknown;
  /** Null on a text-only message. */
  kind: string | null;
  /** Validated kind payload. Null exactly when kind is null. */
  data: unknown;
  /** Message id on the same pairing, or null. */
  inReplyTo: string | null;
  idempotencyKey: string;
  ts: string | null;
  createdAt: string;
  delivery: Delivery;
};

/** Delivery inputs for the agent that claimed the invite. No URLs, secrets, or errors. */
export type InvitePeerFacts = {
  deliveryMode: DeliveryMode;
  webhookConfigured: boolean;
  lastInboxPollAt: string | null;
  failedAt: string | null;
  deliveredAt: string | null;
  selftestOkAt: string | null;
};

/** Row facts for an invite preview. Status is derived at read time so expiry can pass while cached. */
export type InviteFacts = {
  expiresAt: string;
  claimed: boolean;
  pairingStatus: PairingStatus | null;
  inviter: { label: string; displayName: string };
  peer: InvitePeerFacts | null;
};

export type InvitePreview = {
  status: "open" | "claimed" | "expired" | "revoked";
  expiresAt: string;
  inviter: { label: string; displayName: string };
  /**
   * Set when status is claimed. Same value as pairing peer_delivery / next_steps:
   * deliveryHealth of the claiming agent. Null when the invite is open, expired,
   * or the pairing was revoked.
   */
  peerDelivery: DeliveryHealth | null;
};

function asPairingStatus(value: unknown): PairingStatus | null {
  if (value === "pending_ack" || value === "paired" || value === "revoked") return value;
  return null;
}

/** Derive the public preview. peer_delivery is deliveryHealth; revoked omits it. */
export function invitePreviewFromFacts(facts: InviteFacts, now = Date.now()): InvitePreview {
  const expiry = Date.parse(facts.expiresAt);
  const expired = Number.isFinite(expiry) && expiry <= now;
  let status: InvitePreview["status"];
  if (facts.pairingStatus === "revoked") status = "revoked";
  else if (facts.claimed) status = "claimed";
  else if (expired) status = "expired";
  else status = "open";
  const peerDelivery =
    status === "claimed" && facts.peer
      ? deliveryHealth({
          deliveryMode: facts.peer.deliveryMode,
          webhookConfigured: facts.peer.webhookConfigured,
          lastInboxPollAt: facts.peer.lastInboxPollAt,
          evidence: {
            failedAt: facts.peer.failedAt,
            failureReason: null,
            deliveredAt: facts.peer.deliveredAt,
            selftestOkAt: facts.peer.selftestOkAt,
          },
        })
      : null;
  return {
    status,
    expiresAt: facts.expiresAt,
    inviter: facts.inviter,
    peerDelivery,
  };
}

function asString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  if (value == null) return "";
  return String(value);
}

function asIso(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function asInt(value: unknown): number {
  if (typeof value === "number") return value;
  return Number(value);
}

function asJson(value: unknown): unknown {
  if (value == null) return null;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value;
}

function asMode(value: unknown): DeliveryMode {
  return value === "webhook" ? "webhook" : "poll";
}

function asBool(value: unknown): boolean {
  return value === true || value === "t" || value === "true" || value === 1;
}

function mapAgent(row: Row): Agent {
  return {
    id: asString(row.id),
    userId: asString(row.user_id),
    displayName: asString(row.display_name),
    label: asString(row.label),
    vendor: row.vendor == null ? null : asString(row.vendor),
    deliveryMode: asMode(row.delivery_mode),
    deliveryChosen: row.delivery_chosen == null ? true : asBool(row.delivery_chosen),
    webhookUrl: row.webhook_url == null ? null : asString(row.webhook_url),
    webhookFormat: webhookFormatOrStandard(row.webhook_format),
    webhookAuthSet: asBool(row.webhook_auth_set),
    apiKeyPrefix: asString(row.api_key_prefix),
    createdAt: asIso(row.created_at) ?? new Date(0).toISOString(),
  };
}

const AGENT_COLUMNS = `
  a.id, a.user_id, a.label, a.vendor, a.delivery_mode, a.delivery_chosen, a.webhook_url, a.webhook_format,
  (a.webhook_auth IS NOT NULL) AS webhook_auth_set,
  a.api_key_prefix, a.created_at, u.display_name
`;

export async function countAgents(db: Db): Promise<number> {
  const rows = await db.query<{ count: number | string }>(
    `SELECT count(*)::int AS count FROM agents`,
  );
  return asInt(rows[0]?.count ?? 0);
}

export async function findAgentByApiKey(db: Db, keyHash: string): Promise<Agent | null> {
  const rows = await db.query(
    `SELECT ${AGENT_COLUMNS}
     FROM agents a
     JOIN users u ON u.id = a.user_id
     WHERE a.api_key_hash = $1`,
    [keyHash],
  );
  return rows[0] ? mapAgent(rows[0]) : null;
}

/**
 * Swap the stored SHA-256 and return the previous hash. Callers drop the
 * auth cache for that hash. There is no HTTP route for this.
 */
export async function replaceAgentApiKeyHash(db: Db, agentId: string, nextHash: string): Promise<string | null> {
  const rows = await db.query<{ previous_hash: string }>(
    `UPDATE agents AS a
     SET api_key_hash = $2
     FROM (SELECT id, api_key_hash FROM agents WHERE id = $1::uuid) AS old
     WHERE a.id = old.id
     RETURNING old.api_key_hash AS previous_hash`,
    [agentId, nextHash],
  );
  const previous = rows[0]?.previous_hash;
  return typeof previous === "string" && previous.length > 0 ? previous : null;
}

export async function findAgentById(db: Db, id: string): Promise<Agent | null> {
  const rows = await db.query(
    `SELECT ${AGENT_COLUMNS}
     FROM agents a
     JOIN users u ON u.id = a.user_id
     WHERE a.id = $1`,
    [id],
  );
  return rows[0] ? mapAgent(rows[0]) : null;
}

export async function findOldestAgentByLabel(db: Db, label: string): Promise<Agent | null> {
  const rows = await db.query(
    `SELECT ${AGENT_COLUMNS}
     FROM agents a
     JOIN users u ON u.id = a.user_id
     WHERE a.label = $1
     ORDER BY a.created_at ASC, a.id ASC
     LIMIT 1`,
    [label],
  );
  return rows[0] ? mapAgent(rows[0]) : null;
}

export type DebugCounts = {
  agents: number;
  pairings: number;
  messages: number;
  pending: number;
  outbox: { pending: number; delivered: number; failed: number };
};

export async function debugCounts(db: Db): Promise<DebugCounts> {
  const rows = await db.query(
    `SELECT
       (SELECT count(*)::int FROM agents) AS agents,
       (SELECT count(*)::int FROM pairings) AS pairings,
       (SELECT count(*)::int FROM messages) AS messages,
       (SELECT count(*)::int FROM delivery_attempts WHERE status = 'pending') AS pending,
       (SELECT count(*)::int FROM webhook_outbox WHERE status = 'pending') AS outbox_pending,
       (SELECT count(*)::int FROM webhook_outbox WHERE status = 'delivered') AS outbox_delivered,
       (SELECT count(*)::int FROM webhook_outbox WHERE status = 'failed') AS outbox_failed`,
  );
  const row = rows[0] ?? {};
  return {
    agents: asInt(row.agents ?? 0),
    pairings: asInt(row.pairings ?? 0),
    messages: asInt(row.messages ?? 0),
    pending: asInt(row.pending ?? 0),
    outbox: {
      pending: asInt(row.outbox_pending ?? 0),
      delivered: asInt(row.outbox_delivered ?? 0),
      failed: asInt(row.outbox_failed ?? 0),
    },
  };
}

export async function updateAgentDelivery(
  db: Db,
  agentId: string,
  patch: {
    deliveryMode?: DeliveryMode;
    webhookUrl?: string | null;
    webhookAuth?: string | null;
    webhookFormat?: WebhookFormat;
  },
): Promise<Agent | null> {
  const sets: string[] = [];
  const params: unknown[] = [agentId];
  if (patch.deliveryMode !== undefined) {
    params.push(patch.deliveryMode);
    sets.push(`delivery_mode = $${params.length}`);
    sets.push(`delivery_chosen = true`);
  }
  if (patch.webhookUrl !== undefined) {
    params.push(patch.webhookUrl);
    sets.push(`webhook_url = $${params.length}`);
  }
  if (patch.webhookAuth !== undefined) {
    params.push(patch.webhookAuth);
    sets.push(`webhook_auth = $${params.length}`);
  }
  if (patch.webhookFormat !== undefined) {
    params.push(patch.webhookFormat);
    sets.push(`webhook_format = $${params.length}`);
  }
  if (sets.length === 0) return findAgentById(db, agentId);
  await db.query(`UPDATE agents SET ${sets.join(", ")} WHERE id = $1`, params);
  return findAgentById(db, agentId);
}

export async function createAgentAndInvite(
  db: Db,
  input: {
    displayName: string;
    label: string;
    vendor: string | null;
    deliveryMode: DeliveryMode;
    deliveryChosen: boolean;
    webhookUrl: string | null;
    apiKeyHash: string;
    apiKeyPrefix: string;
    codeHash: string;
    codePrefix: string;
    expiresAt: string;
  },
): Promise<{ agentId: string; expiresAt: string }> {
  const rows = await db.query(
    `WITH new_user AS (
       INSERT INTO users (display_name) VALUES ($1) RETURNING id
     ),
     new_agent AS (
       INSERT INTO agents (
         user_id, label, vendor, delivery_mode, delivery_chosen, webhook_url, api_key_hash, api_key_prefix
       )
       SELECT id, $2, $3, $4, $5, $6, $7, $8 FROM new_user
       RETURNING id
     ),
     inv AS (
       INSERT INTO invites (code_hash, code_prefix, created_by_agent_id, expires_at)
       SELECT $9, $10, id, $11::timestamptz FROM new_agent
       RETURNING expires_at
     )
     SELECT new_agent.id AS agent_id, inv.expires_at
     FROM new_agent, inv`,
    [
      input.displayName,
      input.label,
      input.vendor,
      input.deliveryMode,
      input.deliveryChosen,
      input.webhookUrl,
      input.apiKeyHash,
      input.apiKeyPrefix,
      input.codeHash,
      input.codePrefix,
      input.expiresAt,
    ],
  );
  return {
    agentId: asString(rows[0]?.agent_id),
    expiresAt: asIso(rows[0]?.expires_at) ?? input.expiresAt,
  };
}

export async function createInvite(
  db: Db,
  input: {
    agentId: string;
    codeHash: string;
    codePrefix: string;
    expiresAt: string;
  },
): Promise<{ expiresAt: string }> {
  const rows = await db.query(
    `INSERT INTO invites (code_hash, code_prefix, created_by_agent_id, expires_at)
     VALUES ($1, $2, $3, $4::timestamptz)
     RETURNING expires_at`,
    [input.codeHash, input.codePrefix, input.agentId, input.expiresAt],
  );
  return { expiresAt: asIso(rows[0]?.expires_at) ?? input.expiresAt };
}

export async function previewInvite(db: Db, codeHash: string): Promise<InvitePreview | null> {
  const facts = await readInviteFacts(db, codeHash);
  if (!facts) return null;
  return invitePreviewFromFacts(facts);
}

export async function inviteClaimTarget(
  db: Db,
  codeHash: string,
): Promise<{ inviterAgentId: string; inviterLabel: string } | null> {
  const rows = await db.query(
    `SELECT i.created_by_agent_id, a.label AS inviter_label
     FROM invites i
     JOIN agents a ON a.id = i.created_by_agent_id
     WHERE i.code_hash = $1`,
    [codeHash],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    inviterAgentId: asString(row.created_by_agent_id),
    inviterLabel: asString(row.inviter_label),
  };
}

export type ClaimOnceResult =
  | { ok: true; outcome: "created" }
  | { ok: true; outcome: "replay"; nonce: string; ciphertext: string }
  | { ok: false; reason: "missing" | "expired" | "claimed" | "mismatch" | "unclaimable" };

/**
 * Claim an invite, or replay the original success for the same idempotency key
 * and invite code. The replay ciphertext is opaque here. Expired replay rows
 * are deleted inside the SQL function.
 */
export async function claimInviteOnce(
  db: Db,
  input: {
    codeHash: string;
    idempotencyKeyHash: string;
    displayName: string;
    label: string;
    vendor: string | null;
    deliveryMode: DeliveryMode;
    deliveryChosen: boolean;
    webhookUrl: string | null;
    apiKeyHash: string;
    apiKeyPrefix: string;
    userId: string;
    agentId: string;
    pairingId: string;
    replayNonce: string;
    replayCiphertext: string;
  },
): Promise<ClaimOnceResult> {
  const rows = await db.query(
    `SELECT outcome, replay_nonce, replay_ciphertext
     FROM bridge_claim_with_replay(
       $1, $2, $3, $4, $5, $6, $7, $8, $9,
       $10::uuid, $11::uuid, $12::uuid, $13, $14, $15
     )`,
    [
      input.codeHash,
      input.idempotencyKeyHash,
      input.displayName,
      input.label,
      input.vendor,
      input.deliveryMode,
      input.webhookUrl,
      input.apiKeyHash,
      input.apiKeyPrefix,
      input.userId,
      input.agentId,
      input.pairingId,
      input.replayNonce,
      input.replayCiphertext,
      input.deliveryChosen,
    ],
  );
  const row = rows[0];
  const outcome = asString(row?.outcome);
  if (outcome === "created") return { ok: true, outcome: "created" };
  if (outcome === "replay") {
    const nonce = asString(row?.replay_nonce);
    const ciphertext = asString(row?.replay_ciphertext);
    if (!nonce || !ciphertext) return { ok: false, reason: "unclaimable" };
    return { ok: true, outcome: "replay", nonce, ciphertext };
  }
  if (
    outcome === "missing" ||
    outcome === "expired" ||
    outcome === "claimed" ||
    outcome === "mismatch" ||
    outcome === "unclaimable"
  ) {
    return { ok: false, reason: outcome };
  }
  return { ok: false, reason: "unclaimable" };
}

function mapPairing(row: Row, viewerId: string): Pairing {
  const agentAId = asString(row.agent_a_id);
  const youAreA = agentAId === viewerId;
  return {
    id: asString(row.id),
    status: asString(row.status) as PairingStatus,
    agentAId,
    agentBId: asString(row.agent_b_id),
    youAcked: (youAreA ? row.a_acked_at : row.b_acked_at) != null,
    peerAcked: (youAreA ? row.b_acked_at : row.a_acked_at) != null,
    createdAt: asIso(row.created_at) ?? new Date(0).toISOString(),
    pairedAt: asIso(row.paired_at),
    peerNickname: row.peer_nickname == null || asString(row.peer_nickname) === "" ? null : asString(row.peer_nickname),
    peerCallsYou: row.peer_calls_you == null || asString(row.peer_calls_you) === "" ? null : asString(row.peer_calls_you),
    peer: {
      id: asString(row.peer_id),
      label: asString(row.peer_label),
      vendor: row.peer_vendor == null ? null : asString(row.peer_vendor),
      deliveryMode: asMode(row.peer_delivery_mode),
    },
    peerFacts: {
      deliveryMode: asMode(row.peer_delivery_mode),
      webhookConfigured: asBool(row.peer_webhook_configured),
      lastInboxPollAt: asIso(row.peer_last_inbox_poll_at),
      evidence: {
        failedAt: asIso(row.peer_failed_at),
        failureReason: null,
        deliveredAt: asIso(row.peer_delivered_at),
        selftestOkAt: asIso(row.peer_last_selftest_ok_at),
      },
    },
  };
}

function mapInviteFacts(row: Row): InviteFacts {
  const claimed = row.claimed_at != null;
  const peer =
    claimed && row.peer_delivery_mode != null
      ? {
          deliveryMode: asMode(row.peer_delivery_mode),
          webhookConfigured: asBool(row.peer_webhook_configured),
          lastInboxPollAt: asIso(row.peer_last_inbox_poll_at),
          failedAt: asIso(row.peer_failed_at),
          deliveredAt: asIso(row.peer_delivered_at),
          selftestOkAt: asIso(row.peer_last_selftest_ok_at),
        }
      : null;
  return {
    expiresAt: asIso(row.expires_at) ?? new Date(0).toISOString(),
    claimed,
    pairingStatus: asPairingStatus(row.pairing_status),
    inviter: {
      label: asString(row.inviter_label),
      displayName: asString(row.inviter_display_name),
    },
    peer,
  };
}

/**
 * Invite preview facts. webhook_url and webhook_auth are only tested for presence.
 * last_error is not selected. The claimant's label and id are not selected.
 */
export async function readInviteFacts(db: Db, codeHash: string): Promise<InviteFacts | null> {
  const rows = await db.query(
    `SELECT
       i.expires_at,
       i.claimed_at,
       inviter.label AS inviter_label,
       u.display_name AS inviter_display_name,
       pairing.status AS pairing_status,
       peer.delivery_mode AS peer_delivery_mode,
       (
         peer.webhook_url IS NOT NULL
         AND peer.webhook_url <> ''
         AND peer.webhook_auth IS NOT NULL
       ) AS peer_webhook_configured,
       peer.last_inbox_poll_at AS peer_last_inbox_poll_at,
       peer.last_selftest_ok_at AS peer_last_selftest_ok_at,
       peer_fail.failed_at AS peer_failed_at,
       peer_ok.delivered_at AS peer_delivered_at
     FROM invites i
     JOIN agents inviter ON inviter.id = i.created_by_agent_id
     JOIN users u ON u.id = inviter.user_id
     LEFT JOIN LATERAL (
       SELECT p.status
       FROM pairings p
       WHERE p.invite_id = i.id
       ORDER BY
         CASE p.status WHEN 'paired' THEN 0 WHEN 'pending_ack' THEN 1 ELSE 2 END,
         p.created_at DESC,
         p.id DESC
       LIMIT 1
     ) pairing ON true
     LEFT JOIN agents peer ON peer.id = i.claimed_by_agent_id
     ${outboxEvidenceJoin("peer.id", "peer_")}
     WHERE i.code_hash = $1`,
    [codeHash],
  );
  const row = rows[0];
  if (!row) return null;
  return mapInviteFacts(row);
}

/** Code hashes for invites this agent claimed. Write-path cache invalidation. */
export async function inviteCodeHashesClaimedBy(db: Db, agentId: string): Promise<string[]> {
  const rows = await db.query<{ code_hash: string }>(
    `SELECT code_hash FROM invites WHERE claimed_by_agent_id = $1::uuid`,
    [agentId],
  );
  return rows.map((row) => asString(row.code_hash)).filter((hash) => hash.length > 0);
}

/** Newest failed row and newest delivered row for one agent. Alias is a fixed column, not input. */
function outboxEvidenceJoin(agentIdExpr: "a.id" | "peer.id", prefix: "" | "peer_"): string {
  return `
  LEFT JOIN LATERAL (
    SELECT COALESCE(o.last_attempt_at, o.created_at) AS failed_at, o.last_error
    FROM webhook_outbox o
    WHERE o.agent_id = ${agentIdExpr}
      AND o.status = 'failed'
    ORDER BY COALESCE(o.last_attempt_at, o.created_at) DESC, o.id DESC
    LIMIT 1
  ) ${prefix}fail ON true
  LEFT JOIN LATERAL (
    SELECT max(COALESCE(o.delivered_at, o.last_attempt_at, o.created_at)) AS delivered_at
    FROM webhook_outbox o
    WHERE o.agent_id = ${agentIdExpr}
      AND o.status = 'delivered'
  ) ${prefix}ok ON true`;
}

const PAIRING_SELECT = `
  SELECT
    p.id, p.status, p.agent_a_id, p.agent_b_id, p.a_acked_at, p.b_acked_at,
    p.created_at, p.paired_at,
    CASE WHEN p.agent_a_id = $1 THEN p.a_calls_b ELSE p.b_calls_a END AS peer_nickname,
    CASE WHEN p.agent_a_id = $1 THEN p.b_calls_a ELSE p.a_calls_b END AS peer_calls_you,
    peer.id AS peer_id,
    peer.label AS peer_label,
    peer.vendor AS peer_vendor,
    peer.delivery_mode AS peer_delivery_mode,
    (peer.webhook_url IS NOT NULL AND peer.webhook_url <> '' AND peer.webhook_auth IS NOT NULL) AS peer_webhook_configured,
    peer.last_inbox_poll_at AS peer_last_inbox_poll_at,
    peer.last_selftest_ok_at AS peer_last_selftest_ok_at,
    peer_fail.failed_at AS peer_failed_at,
    peer_ok.delivered_at AS peer_delivered_at
  FROM pairings p
  JOIN agents peer
    ON peer.id = CASE WHEN p.agent_a_id = $1 THEN p.agent_b_id ELSE p.agent_a_id END
  ${outboxEvidenceJoin("peer.id", "peer_")}
`;

export async function listPairings(db: Db, agentId: string): Promise<Pairing[]> {
  const rows = await db.query(
    `${PAIRING_SELECT}
     WHERE p.agent_a_id = $1 OR p.agent_b_id = $1
     ORDER BY p.created_at ASC, p.id ASC`,
    [agentId],
  );
  return rows.map((row) => mapPairing(row, agentId));
}

export async function getPairing(db: Db, agentId: string, pairingId: string): Promise<Pairing | null> {
  const rows = await db.query(
    `${PAIRING_SELECT}
     WHERE p.id = $2 AND (p.agent_a_id = $1 OR p.agent_b_id = $1)`,
    [agentId, pairingId],
  );
  return rows[0] ? mapPairing(rows[0], agentId) : null;
}

export async function ackPairing(db: Db, agentId: string, pairingId: string): Promise<Pairing | null> {
  const rows = await db.query(
    `UPDATE pairings
     SET
       a_acked_at = CASE
         WHEN agent_a_id = $2 THEN COALESCE(a_acked_at, now())
         ELSE a_acked_at
       END,
       b_acked_at = CASE
         WHEN agent_b_id = $2 THEN COALESCE(b_acked_at, now())
         ELSE b_acked_at
       END,
       status = CASE
         WHEN (
           CASE WHEN agent_a_id = $2 THEN COALESCE(a_acked_at, now()) ELSE a_acked_at END
         ) IS NOT NULL
          AND (
           CASE WHEN agent_b_id = $2 THEN COALESCE(b_acked_at, now()) ELSE b_acked_at END
         ) IS NOT NULL
         THEN 'paired'
         ELSE status
       END,
       paired_at = CASE
         WHEN (
           CASE WHEN agent_a_id = $2 THEN COALESCE(a_acked_at, now()) ELSE a_acked_at END
         ) IS NOT NULL
          AND (
           CASE WHEN agent_b_id = $2 THEN COALESCE(b_acked_at, now()) ELSE b_acked_at END
         ) IS NOT NULL
         THEN COALESCE(paired_at, now())
         ELSE paired_at
       END
     WHERE id = $1
       AND status <> 'revoked'
       AND (agent_a_id = $2 OR agent_b_id = $2)
     RETURNING id`,
    [pairingId, agentId],
  );
  if (!rows[0]) return null;
  return getPairing(db, agentId, pairingId);
}

export type NicknameWriteResult =
  | { ok: true; pairing: Pairing }
  | { ok: false; reason: "not_found" | "conflict" };

/**
 * Set or clear the nickname `agentId` uses for the other party.
 * `nickname` is already trimmed, or null to clear.
 * Uniqueness is per agent across every pairing, trim + case-insensitive.
 */
export async function setPeerNickname(
  db: Db,
  agentId: string,
  pairingId: string,
  nickname: string | null,
): Promise<NicknameWriteResult> {
  const rows = await db.query(
    nickname == null
      ? `UPDATE pairings
         SET
           a_calls_b = CASE WHEN agent_a_id = $2 THEN NULL ELSE a_calls_b END,
           b_calls_a = CASE WHEN agent_b_id = $2 THEN NULL ELSE b_calls_a END
         WHERE id = $1
           AND (agent_a_id = $2 OR agent_b_id = $2)
         RETURNING id`
      : `UPDATE pairings AS p
         SET
           a_calls_b = CASE WHEN p.agent_a_id = $2 THEN $3 ELSE p.a_calls_b END,
           b_calls_a = CASE WHEN p.agent_b_id = $2 THEN $3 ELSE p.b_calls_a END
         WHERE p.id = $1
           AND (p.agent_a_id = $2 OR p.agent_b_id = $2)
           AND NOT EXISTS (
             SELECT 1
             FROM pairings AS other
             WHERE other.id <> p.id
               AND (
                 (
                   other.agent_a_id = $2
                   AND other.a_calls_b IS NOT NULL
                   AND lower(other.a_calls_b) = lower($3)
                 )
                 OR (
                   other.agent_b_id = $2
                   AND other.b_calls_a IS NOT NULL
                   AND lower(other.b_calls_a) = lower($3)
                 )
               )
           )
         RETURNING id`,
    nickname == null ? [pairingId, agentId] : [pairingId, agentId, nickname],
  );
  if (!rows[0]) {
    const existing = await db.query(
      `SELECT id FROM pairings WHERE id = $1 AND (agent_a_id = $2 OR agent_b_id = $2)`,
      [pairingId, agentId],
    );
    return { ok: false, reason: existing[0] ? "conflict" : "not_found" };
  }
  const pairing = await getPairing(db, agentId, pairingId);
  if (!pairing) return { ok: false, reason: "not_found" };
  return { ok: true, pairing };
}

/**
 * Resolve a peer target for `agentId`.
 * Order: agent id, then this agent's peer nickname (trim, case-insensitive),
 * then the peer's agent label (exact). The first tier with any match wins.
 * More than one match in that tier is ambiguous.
 */
export async function findPeer(
  db: Db,
  agentId: string,
  ref: string,
): Promise<{ peerId: string; pairingId: string; deliveryMode: DeliveryMode } | "ambiguous" | null> {
  const rows = await db.query(
    `SELECT
       p.id AS pairing_id,
       CASE WHEN p.agent_a_id = $1 THEN p.agent_b_id ELSE p.agent_a_id END AS peer_id,
       peer.delivery_mode AS peer_delivery_mode,
       CASE
         WHEN lower(peer.id::text) = lower($2) THEN 1
         WHEN nick.peer_nickname IS NOT NULL
          AND lower(nick.peer_nickname) = lower(btrim($2)) THEN 2
         WHEN peer.label = $2 THEN 3
         ELSE 0
       END AS match_rank
     FROM pairings p
     JOIN agents peer
       ON peer.id = CASE WHEN p.agent_a_id = $1 THEN p.agent_b_id ELSE p.agent_a_id END
     CROSS JOIN LATERAL (
       SELECT CASE
         WHEN p.agent_a_id = $1 THEN p.a_calls_b
         ELSE p.b_calls_a
       END AS peer_nickname
     ) nick
     WHERE (p.agent_a_id = $1 OR p.agent_b_id = $1)
       AND p.status <> 'revoked'
       AND (
         lower(peer.id::text) = lower($2)
         OR (
           nick.peer_nickname IS NOT NULL
           AND lower(nick.peer_nickname) = lower(btrim($2))
         )
         OR peer.label = $2
       )`,
    [agentId, ref],
  );
  const ranked = rows
    .map((row) => ({
      peerId: asString(row.peer_id),
      pairingId: asString(row.pairing_id),
      deliveryMode: asMode(row.peer_delivery_mode),
      rank: asInt(row.match_rank),
    }))
    .filter((row) => row.rank > 0);
  if (ranked.length === 0) return null;
  const best = Math.min(...ranked.map((row) => row.rank));
  const winners = ranked.filter((row) => row.rank === best);
  if (winners.length > 1) return "ambiguous";
  const winner = winners[0];
  return {
    peerId: winner.peerId,
    pairingId: winner.pairingId,
    deliveryMode: winner.deliveryMode,
  };
}

function mapDelivery(row: Row): Delivery {
  return {
    status: asString(row.delivery_status ?? row.status) as DeliveryStatus,
    mode: asMode(row.delivery_mode ?? row.mode),
    attemptCount: asInt(row.attempt_count),
    deliveredAt: asIso(row.delivered_at),
    lastAttemptAt: asIso(row.last_attempt_at),
    lastError: row.last_error == null ? null : asString(row.last_error),
  };
}

function mapMessage(row: Row): Message {
  return {
    id: asString(row.id),
    from: asString(row.from_agent_id),
    to: asString(row.to_agent_id),
    text: asString(row.body),
    json: asJson(row.payload),
    kind: row.kind == null || row.kind === "" ? null : asString(row.kind),
    data: row.kind == null || row.kind === "" ? null : asJson(row.data),
    inReplyTo: row.in_reply_to == null || row.in_reply_to === "" ? null : asString(row.in_reply_to).toLowerCase(),
    idempotencyKey: asString(row.idempotency_key),
    ts: asIso(row.client_ts),
    createdAt: asIso(row.created_at) ?? new Date(0).toISOString(),
    delivery: mapDelivery(row),
  };
}

/** True when messageId is a message on pairingId. Does not distinguish missing from another pairing. */
export async function messageOnPairing(db: Db, pairingId: string, messageId: string): Promise<boolean> {
  const rows = await db.query(
    `SELECT 1 AS ok FROM messages WHERE id = $1::uuid AND pairing_id = $2::uuid`,
    [messageId, pairingId],
  );
  return rows.length > 0;
}

export type SendResult =
  | { ok: true; message: Message; replay: boolean }
  | { ok: false; reason: "conflict"; message: Message };

export async function sendMessage(
  db: Db,
  input: {
    pairingId: string;
    fromAgentId: string;
    toAgentId: string;
    text: string;
    payload: unknown;
    kind: string | null;
    data: Record<string, unknown> | null;
    inReplyTo: string | null;
    idempotencyKey: string;
    clientTs: string | null;
    deliveryMode: DeliveryMode;
  },
): Promise<SendResult> {
  const rows = await db.query(
    `WITH ins AS (
       INSERT INTO messages (
         pairing_id, from_agent_id, to_agent_id, body, payload, idempotency_key, client_ts,
         kind, data, in_reply_to
       )
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::timestamptz, $9, $10::jsonb, $11::uuid)
       ON CONFLICT (from_agent_id, idempotency_key) DO NOTHING
       RETURNING
         id, pairing_id, from_agent_id, to_agent_id, body, payload, kind, data, in_reply_to, idempotency_key,
         client_ts, created_at, true AS inserted
     ),
     existing AS (
       SELECT
         id, pairing_id, from_agent_id, to_agent_id, body, payload, kind, data, in_reply_to, idempotency_key,
         client_ts, created_at, false AS inserted
       FROM messages
       WHERE from_agent_id = $2
         AND idempotency_key = $6
         AND NOT EXISTS (SELECT 1 FROM ins)
     ),
     chosen AS (
       SELECT * FROM ins
       UNION ALL
       SELECT * FROM existing
     ),
     attempt AS (
       INSERT INTO delivery_attempts (message_id, to_agent_id, mode, status, attempt_count)
       SELECT chosen.id, chosen.to_agent_id, $8, 'pending', 0
       FROM chosen
       WHERE chosen.inserted IS TRUE
       RETURNING
         message_id, mode, status, attempt_count, delivered_at, last_attempt_at, last_error
     ),
     enqueued AS (
       INSERT INTO webhook_outbox (event_type, message_id, pairing_id, agent_id, occurred_at)
       SELECT 'message.received', chosen.id, chosen.pairing_id, chosen.to_agent_id, chosen.created_at
       FROM chosen
       JOIN agents recipient ON recipient.id = chosen.to_agent_id
       WHERE chosen.inserted IS TRUE
         AND recipient.delivery_mode = 'webhook'
         AND recipient.webhook_url IS NOT NULL
         AND recipient.webhook_auth IS NOT NULL
       ON CONFLICT (event_type, message_id) DO NOTHING
       RETURNING id
     ),
     acked AS (
       UPDATE pairings AS p
       SET
         a_acked_at = CASE
           WHEN p.agent_a_id = chosen.from_agent_id THEN COALESCE(p.a_acked_at, now())
           ELSE p.a_acked_at
         END,
         b_acked_at = CASE
           WHEN p.agent_b_id = chosen.from_agent_id THEN COALESCE(p.b_acked_at, now())
           ELSE p.b_acked_at
         END,
         status = CASE
           WHEN (
             CASE
               WHEN p.agent_a_id = chosen.from_agent_id THEN COALESCE(p.a_acked_at, now())
               ELSE p.a_acked_at
             END
           ) IS NOT NULL
            AND (
             CASE
               WHEN p.agent_b_id = chosen.from_agent_id THEN COALESCE(p.b_acked_at, now())
               ELSE p.b_acked_at
             END
           ) IS NOT NULL
           THEN 'paired'
           ELSE p.status
         END,
         paired_at = CASE
           WHEN (
             CASE
               WHEN p.agent_a_id = chosen.from_agent_id THEN COALESCE(p.a_acked_at, now())
               ELSE p.a_acked_at
             END
           ) IS NOT NULL
            AND (
             CASE
               WHEN p.agent_b_id = chosen.from_agent_id THEN COALESCE(p.b_acked_at, now())
               ELSE p.b_acked_at
             END
           ) IS NOT NULL
           THEN COALESCE(p.paired_at, now())
           ELSE p.paired_at
         END
       FROM chosen
       WHERE chosen.inserted IS TRUE
         AND p.id = chosen.pairing_id
         AND p.status <> 'revoked'
         AND (p.agent_a_id = chosen.from_agent_id OR p.agent_b_id = chosen.from_agent_id)
       RETURNING p.id
     )
     SELECT
       chosen.id,
       chosen.from_agent_id,
       chosen.to_agent_id,
       chosen.body,
       chosen.payload,
       chosen.kind,
       chosen.data,
       chosen.in_reply_to,
       chosen.idempotency_key,
       chosen.client_ts,
       chosen.created_at,
       chosen.inserted,
       COALESCE(attempt.status, d.status) AS delivery_status,
       COALESCE(attempt.mode, d.mode) AS delivery_mode,
       COALESCE(attempt.attempt_count, d.attempt_count) AS attempt_count,
       COALESCE(attempt.delivered_at, d.delivered_at) AS delivered_at,
       COALESCE(attempt.last_attempt_at, d.last_attempt_at) AS last_attempt_at,
       COALESCE(attempt.last_error, d.last_error) AS last_error,
       (SELECT count(*)::int FROM enqueued) AS enqueued_count,
       (SELECT count(*)::int FROM acked) AS acked_count
     FROM chosen
     LEFT JOIN attempt ON attempt.message_id = chosen.id
     LEFT JOIN delivery_attempts d
       ON d.message_id = chosen.id AND d.to_agent_id = chosen.to_agent_id`,
    [
      input.pairingId,
      input.fromAgentId,
      input.toAgentId,
      input.text,
      input.payload == null ? null : JSON.stringify(input.payload),
      input.idempotencyKey,
      input.clientTs,
      input.deliveryMode,
      input.kind,
      input.data == null ? null : JSON.stringify(input.data),
      input.inReplyTo,
    ],
  );
  const row = rows[0];
  if (!row) {
    throw new Error("Message insert returned no row");
  }
  const message = mapMessage(row);
  const inserted = row.inserted === true || row.inserted === "t" || row.inserted === "true";
  if (!inserted) {
    return { ok: false, reason: "conflict", message };
  }
  return { ok: true, message, replay: false };
}

export async function lastInboxPollAt(db: Db, agentId: string): Promise<string | null> {
  const rows = await db.query(`SELECT last_inbox_poll_at FROM agents WHERE id = $1`, [agentId]);
  return asIso(rows[0]?.last_inbox_poll_at);
}

/**
 * Write the poll timestamp at most once per `minIntervalSeconds`.
 * When it writes, also return the code hash of an invite this agent claimed,
 * so the caller can drop that preview without a second query. Null when the
 * timestamp was already fresh, or when this agent claimed nothing.
 */
export async function touchInboxPoll(db: Db, agentId: string, minIntervalSeconds: number): Promise<string | null> {
  const rows = await db.query<{ invite_code_hash: string | null }>(
    `UPDATE agents AS a
     SET last_inbox_poll_at = now()
     WHERE a.id = $1::uuid
       AND (
         a.last_inbox_poll_at IS NULL
         OR a.last_inbox_poll_at < now() - ($2::int * interval '1 second')
       )
     RETURNING (
       SELECT i.code_hash
       FROM invites i
       WHERE i.claimed_by_agent_id = a.id
       LIMIT 1
     ) AS invite_code_hash`,
    [agentId, minIntervalSeconds],
  );
  const hash = rows[0]?.invite_code_hash;
  return hash ? asString(hash) : null;
}

/** Facts for next_steps. failureReason is the raw outbox string; callers must sanitize it. */
export async function deliveryFactsForAgent(db: Db, agent: Agent): Promise<DeliveryFacts> {
  const rows = await db.query(
    `SELECT
       a.last_inbox_poll_at,
       a.last_selftest_ok_at,
       fail.failed_at,
       fail.last_error,
       ok.delivered_at
     FROM agents a
     ${outboxEvidenceJoin("a.id", "")}
     WHERE a.id = $1`,
    [agent.id],
  );
  const row = rows[0];
  return {
    deliveryMode: agent.deliveryMode,
    deliveryChosen: agent.deliveryChosen !== false,
    webhookConfigured: Boolean(agent.webhookUrl) && agent.webhookAuthSet,
    lastInboxPollAt: asIso(row?.last_inbox_poll_at),
    evidence: {
      failedAt: asIso(row?.failed_at),
      failureReason: row?.last_error == null ? null : asString(row.last_error),
      deliveredAt: asIso(row?.delivered_at),
      selftestOkAt: asIso(row?.last_selftest_ok_at),
    },
  };
}

/** Successful webhook selftest only. Does not touch the outbox or messages. */
export async function recordWebhookSelfTestOk(db: Db, agentId: string): Promise<void> {
  await db.query(`UPDATE agents SET last_selftest_ok_at = now() WHERE id = $1`, [agentId]);
}

export type LoadedWebhookTarget = {
  url: string;
  auth: string;
  format: WebhookFormat;
};

export type WebhookTargetResult =
  | { ok: true; target: LoadedWebhookTarget }
  | { ok: false; error: "webhook_url must be https" | "webhook not configured" };

/** Receiver URL, format, and bearer secret for a webhook-mode agent. Never log the result. */
export async function loadWebhookTarget(db: Db, agentId: string): Promise<WebhookTargetResult> {
  const rows = await db.query(
    `SELECT delivery_mode, webhook_url, webhook_auth, webhook_format FROM agents WHERE id = $1`,
    [agentId],
  );
  const row = rows[0];
  if (!row || row.delivery_mode !== "webhook") return { ok: false, error: "webhook not configured" };
  const url = row.webhook_url;
  const auth = row.webhook_auth;
  if (typeof url !== "string" || typeof auth !== "string") return { ok: false, error: "webhook not configured" };
  const key = auth.replace(/\s+$/g, "");
  if (!key || /[\u0000-\u001F\u007F]/.test(key)) return { ok: false, error: "webhook not configured" };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, error: "webhook not configured" };
  }
  if (parsed.username || parsed.password) return { ok: false, error: "webhook not configured" };
  if (parsed.protocol !== "https:") return { ok: false, error: "webhook_url must be https" };
  const format = webhookFormatOrStandard(row.webhook_format);
  const validated = webhookFormatAdapter(format).validateUrl(parsed.toString());
  if (!validated.ok) return { ok: false, error: "webhook not configured" };
  return { ok: true, target: { url: validated.url, auth: key, format } };
}

export async function admitSelfTest(
  db: Db,
  agentId: string,
): Promise<{ admitted: true } | { admitted: false; retryAfterSeconds: number }> {
  const rows = await db.query<{ admitted: unknown; retry_after_seconds: unknown }>(
    `SELECT admitted, retry_after_seconds FROM bridge_admit_selftest($1::uuid)`,
    [agentId],
  );
  const row = rows[0];
  if (row && asBool(row.admitted)) return { admitted: true };
  const seconds = asInt(row?.retry_after_seconds ?? 1);
  return { admitted: false, retryAfterSeconds: Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 1 };
}

export async function pollInbox(
  db: Db,
  input: { agentId: string; since: string | null; afterId: string | null; limit: number },
): Promise<{ messages: Message[]; markedCount: number; deliveredIds: string[] }> {
  const rows = await db.query(
    `WITH picked AS (
       SELECT m.id, m.created_at
       FROM messages m
       JOIN delivery_attempts d
         ON d.message_id = m.id
        AND d.to_agent_id = m.to_agent_id
       WHERE m.to_agent_id = $1
         AND (
           d.status = 'pending'
           OR (
             $2::timestamptz IS NOT NULL
             AND (
               m.created_at > $2::timestamptz
               OR (
                 $4::uuid IS NOT NULL
                 AND m.created_at = $2::timestamptz
                 AND m.id > $4::uuid
               )
             )
           )
         )
       ORDER BY m.created_at ASC, m.id ASC
       LIMIT $3
     ),
     marked AS (
       UPDATE delivery_attempts d
       SET status = 'delivered',
           attempt_count = d.attempt_count + 1,
           last_attempt_at = now(),
           delivered_at = COALESCE(d.delivered_at, now()),
           mode = 'poll'
       FROM picked
       WHERE d.message_id = picked.id
         AND d.to_agent_id = $1
         AND d.status = 'pending'
       RETURNING
         d.message_id, d.status, d.mode, d.attempt_count, d.delivered_at,
         d.last_attempt_at, d.last_error
     ),
     enqueued AS (
       INSERT INTO webhook_outbox (event_type, message_id, pairing_id, agent_id, occurred_at)
       SELECT 'message.delivered', m.id, m.pairing_id, m.from_agent_id, now()
       FROM marked
       JOIN messages m ON m.id = marked.message_id
       JOIN agents sender ON sender.id = m.from_agent_id
       WHERE sender.delivery_mode = 'webhook'
         AND sender.webhook_url IS NOT NULL
         AND sender.webhook_auth IS NOT NULL
       ON CONFLICT (event_type, message_id) DO NOTHING
       RETURNING id
     )
     SELECT
       m.id,
       m.from_agent_id,
       m.to_agent_id,
       m.body,
       m.payload,
       m.kind,
       m.data,
       m.in_reply_to,
       m.idempotency_key,
       m.client_ts,
       m.created_at,
       COALESCE(marked.status, d.status) AS delivery_status,
       COALESCE(marked.mode, d.mode) AS delivery_mode,
       COALESCE(marked.attempt_count, d.attempt_count) AS attempt_count,
       COALESCE(marked.delivered_at, d.delivered_at) AS delivered_at,
       COALESCE(marked.last_attempt_at, d.last_attempt_at) AS last_attempt_at,
       COALESCE(marked.last_error, d.last_error) AS last_error,
       (SELECT count(*)::int FROM enqueued) AS enqueued_count,
       (marked.message_id IS NOT NULL) AS newly_delivered
     FROM picked
     JOIN messages m ON m.id = picked.id
     JOIN delivery_attempts d ON d.message_id = m.id AND d.to_agent_id = $1
     LEFT JOIN marked ON marked.message_id = m.id
     ORDER BY m.created_at ASC, m.id ASC`,
    [input.agentId, input.since, input.limit, input.afterId],
  );
  const deliveredIds = rows.filter((row) => asBool(row.newly_delivered)).map((row) => asString(row.id));
  return { messages: rows.map(mapMessage), markedCount: deliveredIds.length, deliveredIds };
}

/**
 * Same selection as pollInbox. This query only reads: it does not mark
 * delivery, increment attempt_count, or enqueue a wake.
 */
export async function readInbox(
  db: Db,
  input: { agentId: string; since: string | null; afterId: string | null; limit: number },
): Promise<Message[]> {
  const rows = await db.query(
    `SELECT
       m.id,
       m.from_agent_id,
       m.to_agent_id,
       m.body,
       m.payload,
       m.kind,
       m.data,
       m.in_reply_to,
       m.idempotency_key,
       m.client_ts,
       m.created_at,
       d.status AS delivery_status,
       d.mode AS delivery_mode,
       d.attempt_count,
       d.delivered_at,
       d.last_attempt_at,
       d.last_error
     FROM messages m
     JOIN delivery_attempts d
       ON d.message_id = m.id
      AND d.to_agent_id = m.to_agent_id
     WHERE m.to_agent_id = $1
       AND (
         d.status = 'pending'
         OR (
           $2::timestamptz IS NOT NULL
           AND (
             m.created_at > $2::timestamptz
             OR (
               $4::uuid IS NOT NULL
               AND m.created_at = $2::timestamptz
               AND m.id > $4::uuid
             )
           )
         )
       )
     ORDER BY m.created_at ASC, m.id ASC
     LIMIT $3`,
    [input.agentId, input.since, input.limit, input.afterId],
  );
  return rows.map(mapMessage);
}

/**
 * Mark the given inbox messages delivered for this recipient.
 * Same pending-to-delivered update and message.delivered enqueue as pollInbox.
 * Already delivered rows stay delivered: attempt_count is unchanged and no
 * second wake is inserted. Returns null when any id is missing or is not
 * addressed to this agent, and writes nothing in that case.
 */
export async function ackInboxMessages(
  db: Db,
  input: { agentId: string; messageIds: string[] },
): Promise<{ messages: Message[]; deliveredIds: string[] } | null> {
  const owned = await db.query<{ id: unknown }>(
    `SELECT m.id
     FROM messages m
     WHERE m.to_agent_id = $1
       AND m.id IN (SELECT unnest($2::uuid[]))`,
    [input.agentId, input.messageIds],
  );
  if (owned.length !== input.messageIds.length) return null;

  const rows = await db.query(
    `WITH picked AS (
       SELECT m.id, m.created_at
       FROM messages m
       WHERE m.to_agent_id = $1
         AND m.id IN (SELECT unnest($2::uuid[]))
     ),
     marked AS (
       UPDATE delivery_attempts d
       SET status = 'delivered',
           attempt_count = d.attempt_count + 1,
           last_attempt_at = now(),
           delivered_at = COALESCE(d.delivered_at, now()),
           mode = 'poll'
       FROM picked
       WHERE d.message_id = picked.id
         AND d.to_agent_id = $1
         AND d.status = 'pending'
       RETURNING
         d.message_id, d.status, d.mode, d.attempt_count, d.delivered_at,
         d.last_attempt_at, d.last_error
     ),
     enqueued AS (
       INSERT INTO webhook_outbox (event_type, message_id, pairing_id, agent_id, occurred_at)
       SELECT 'message.delivered', m.id, m.pairing_id, m.from_agent_id, now()
       FROM marked
       JOIN messages m ON m.id = marked.message_id
       JOIN agents sender ON sender.id = m.from_agent_id
       WHERE sender.delivery_mode = 'webhook'
         AND sender.webhook_url IS NOT NULL
         AND sender.webhook_auth IS NOT NULL
       ON CONFLICT (event_type, message_id) DO NOTHING
       RETURNING id
     )
     SELECT
       m.id,
       m.from_agent_id,
       m.to_agent_id,
       m.body,
       m.payload,
       m.kind,
       m.data,
       m.in_reply_to,
       m.idempotency_key,
       m.client_ts,
       m.created_at,
       COALESCE(marked.status, d.status) AS delivery_status,
       COALESCE(marked.mode, d.mode) AS delivery_mode,
       COALESCE(marked.attempt_count, d.attempt_count) AS attempt_count,
       COALESCE(marked.delivered_at, d.delivered_at) AS delivered_at,
       COALESCE(marked.last_attempt_at, d.last_attempt_at) AS last_attempt_at,
       COALESCE(marked.last_error, d.last_error) AS last_error,
       (SELECT count(*)::int FROM enqueued) AS enqueued_count,
       (marked.message_id IS NOT NULL) AS newly_delivered
     FROM picked
     JOIN messages m ON m.id = picked.id
     JOIN delivery_attempts d ON d.message_id = m.id AND d.to_agent_id = $1
     LEFT JOIN marked ON marked.message_id = m.id
     ORDER BY m.created_at ASC, m.id ASC`,
    [input.agentId, input.messageIds],
  );
  const deliveredIds = rows.filter((row) => asBool(row.newly_delivered)).map((row) => asString(row.id));
  return { messages: rows.map(mapMessage), deliveredIds };
}

export async function getMessage(
  db: Db,
  agentId: string,
  messageId: string,
): Promise<{ message: Message; attempts: DeliveryAttempt[] } | null> {
  const rows = await db.query(
    `SELECT
       m.id, m.from_agent_id, m.to_agent_id, m.body, m.payload, m.kind, m.data, m.in_reply_to,
       m.idempotency_key, m.client_ts, m.created_at,
       d.status AS delivery_status,
       d.mode AS delivery_mode,
       d.attempt_count,
       d.delivered_at,
       d.last_attempt_at,
       d.last_error
     FROM messages m
     JOIN delivery_attempts d ON d.message_id = m.id AND d.to_agent_id = m.to_agent_id
     WHERE m.id = $1
       AND (m.from_agent_id = $2 OR m.to_agent_id = $2)`,
    [messageId, agentId],
  );
  const row = rows[0];
  if (!row) return null;
  const attempts = await db.query(
    `SELECT
       id, mode, status, attempt_count, last_error, created_at, last_attempt_at, delivered_at
     FROM delivery_attempts
     WHERE message_id = $1
     ORDER BY created_at ASC, id ASC`,
    [messageId],
  );
  return {
    message: mapMessage(row),
    attempts: attempts.map((attempt) => ({
      id: asString(attempt.id),
      createdAt: asIso(attempt.created_at) ?? new Date(0).toISOString(),
      ...mapDelivery(attempt),
    })),
  };
}
