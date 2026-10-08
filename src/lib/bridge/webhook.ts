import { after } from "next/server";
import type { Db } from "@/lib/db";
import { logEvent } from "@/lib/log";
import { secretsEqual } from "@/lib/secrets";

const MAX_ATTEMPTS = 8;
const FETCH_TIMEOUT_MS = 1500;
const FIRST_TRIES = 3;
const DEFAULT_BACKOFF_MS = [200, 500];
const RETRY_DELAY_SECONDS = [30, 30, 30, 120, 600, 3600, 21600];

export type SweepResult = {
  attempted: number;
  delivered: number;
  retrying: number;
  failed: number;
};

type Claimed = {
  id: string;
  eventType: string;
  messageId: string;
  pairingId: string;
  agentId: string;
  occurredAt: unknown;
  attemptCount: number;
};

type Target = {
  url: string;
  auth: string;
};

/** Bearer value for the outbound wake. Trailing whitespace breaks the receiver, so it is removed. */
export function webhookAuthorizationValue(secret: string): string {
  return `Bearer ${secret.replace(/\s+$/g, "")}`;
}

export function cronAuthorized(request: Request): boolean {
  const expected = (process.env.CRON_SECRET ?? "").replace(/\s+$/g, "");
  if (!expected) return false;
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S[\s\S]*)$/i.exec(header);
  if (!match) return false;
  const presented = match[1].replace(/\s+$/g, "");
  if (presented.length < 1 || presented.length > 500) return false;
  return secretsEqual(presented, expected);
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function iso(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return new Date(0).toISOString();
  return date.toISOString();
}

function asInt(value: unknown): number {
  if (typeof value === "number") return value;
  return Number(value);
}

function retryDelaySeconds(attemptCount: number): number {
  const index = Math.min(Math.max(attemptCount, 1), RETRY_DELAY_SECONDS.length) - 1;
  return RETRY_DELAY_SECONDS[index] ?? 21600;
}

function eventBody(row: Claimed): string {
  return JSON.stringify({
    type: row.eventType,
    event_id: row.id,
    message_id: row.messageId,
    pairing_id: row.pairingId,
    occurred_at: iso(row.occurredAt),
  });
}

function usableTarget(mode: unknown, url: unknown, auth: unknown): Target | null {
  if (mode !== "webhook" || typeof url !== "string" || typeof auth !== "string") return null;
  const key = auth.replace(/\s+$/g, "");
  if (!key || /[\u0000-\u001F\u007F]/.test(key)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    return { url: parsed.toString(), auth: key };
  } catch {
    return null;
  }
}

async function claimOne(db: Db): Promise<Claimed | null> {
  const rows = await db.query(
    `WITH due AS (
       SELECT id
       FROM webhook_outbox
       WHERE status = 'pending'
         AND next_attempt_at <= now()
       ORDER BY next_attempt_at ASC, id ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE webhook_outbox AS o
     SET attempt_count = o.attempt_count + 1,
         next_attempt_at = now() + interval '60 seconds'
     FROM due
     WHERE o.id = due.id
     RETURNING o.id, o.event_type, o.message_id, o.pairing_id, o.agent_id, o.occurred_at, o.attempt_count`,
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: String(row.id),
    eventType: String(row.event_type),
    messageId: String(row.message_id),
    pairingId: String(row.pairing_id),
    agentId: String(row.agent_id),
    occurredAt: row.occurred_at,
    attemptCount: asInt(row.attempt_count),
  };
}

async function loadTarget(db: Db, agentId: string): Promise<Target | null> {
  const rows = await db.query(
    `SELECT delivery_mode, webhook_url, webhook_auth FROM agents WHERE id = $1`,
    [agentId],
  );
  const row = rows[0];
  if (!row) return null;
  return usableTarget(row.delivery_mode, row.webhook_url, row.webhook_auth);
}

async function postOnce(target: Target, body: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const response = await fetch(target.url, {
      method: "POST",
      redirect: "manual",
      headers: {
        authorization: webhookAuthorizationValue(target.auth),
        "content-type": "application/json",
      },
      body,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    if (response.status >= 200 && response.status < 300) return { ok: true };
    return { ok: false, error: `HTTP ${response.status}`.slice(0, 500) };
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") return { ok: false, error: "timeout" };
    return { ok: false, error: "network error" };
  }
}

async function finish(
  db: Db,
  id: string,
  input: { status: "pending" | "delivered" | "failed"; attemptCount: number; lastError: string | null; delaySeconds: number },
): Promise<void> {
  await db.query(
    `UPDATE webhook_outbox
     SET status = $2,
         attempt_count = $3,
         last_error = $4,
         last_attempt_at = now(),
         next_attempt_at = CASE
           WHEN $2 = 'pending' THEN now() + ($5::int * interval '1 second')
           ELSE next_attempt_at
         END,
         delivered_at = CASE WHEN $2 = 'delivered' THEN now() ELSE delivered_at END
     WHERE id = $1
       AND status = 'pending'`,
    [id, input.status, input.attemptCount, input.lastError, input.delaySeconds],
  );
}

async function deliverClaimed(
  db: Db,
  row: Claimed,
  options: { budget: number; backoffMs: number[] },
): Promise<{ status: "pending" | "delivered" | "failed"; httpCalls: number; attemptCount: number }> {
  const target = await loadTarget(db, row.agentId);
  if (!target) {
    await finish(db, row.id, {
      status: "failed",
      attemptCount: row.attemptCount,
      lastError: "webhook not configured",
      delaySeconds: 0,
    });
    return { status: "failed", httpCalls: 0, attemptCount: row.attemptCount };
  }

  const tries = row.attemptCount === 1 ? Math.min(FIRST_TRIES, options.budget) : Math.min(1, options.budget);
  const body = eventBody(row);
  let attempts = row.attemptCount;
  let lastError = "network error";
  let httpCalls = 0;
  let delivered = false;

  for (let i = 0; i < tries; i++) {
    if (i > 0) {
      if (attempts >= MAX_ATTEMPTS) break;
      attempts += 1;
      await sleep(options.backoffMs[i - 1] ?? 500);
    }
    httpCalls += 1;
    const result = await postOnce(target, body);
    if (result.ok) {
      delivered = true;
      break;
    }
    lastError = result.error;
    if (attempts >= MAX_ATTEMPTS) break;
  }

  const status = delivered ? "delivered" : attempts >= MAX_ATTEMPTS ? "failed" : "pending";
  await finish(db, row.id, {
    status,
    attemptCount: attempts,
    lastError: delivered ? null : lastError,
    delaySeconds: status === "pending" ? retryDelaySeconds(attempts) : 0,
  });
  logEvent(delivered ? "webhook.delivered" : "webhook.attempt_failed", {
    event_id: row.id,
    event_type: row.eventType,
    agent_id: row.agentId,
    attempt_count: attempts,
    status,
  });
  return { status, httpCalls, attemptCount: attempts };
}

/** Deliver due outbox rows. Bounded so a request stays inside the function time budget. */
export async function sweepWebhookOutbox(
  db: Db,
  options: { limit?: number; maxHttpCalls?: number; backoffMs?: number[] } = {},
): Promise<SweepResult> {
  const limit = options.limit ?? 2;
  const maxHttpCalls = options.maxHttpCalls ?? 3;
  const backoffMs = options.backoffMs ?? DEFAULT_BACKOFF_MS;
  const result: SweepResult = { attempted: 0, delivered: 0, retrying: 0, failed: 0 };
  let budget = maxHttpCalls;

  for (let n = 0; n < limit && budget > 0; n++) {
    const row = await claimOne(db);
    if (!row) break;
    result.attempted += 1;
    const outcome = await deliverClaimed(db, row, { budget, backoffMs });
    budget -= outcome.httpCalls;
    if (outcome.status === "delivered") result.delivered += 1;
    else if (outcome.status === "failed") result.failed += 1;
    else result.retrying += 1;
  }

  return result;
}

/** First attempt and later retries run after the response. No-op outside a request. */
export function scheduleWebhookSweep(db: Db): void {
  try {
    after(async () => {
      try {
        await sweepWebhookOutbox(db, { limit: 2, maxHttpCalls: 3 });
      } catch (err) {
        logEvent("webhook.sweep_failed", { error: err instanceof Error ? err.name : "Error" });
      }
    });
  } catch {
    // Unit tests call handlers directly, outside a Next request.
  }
}
