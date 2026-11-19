export type DeliveryHealth = "ready" | "not_ready" | "failing";

export type WebhookEvidence = {
  /** Newest exhausted failure: last_attempt_at, or created_at when that is null. */
  failedAt: string | null;
  /** Raw outbox last_error. Never copy this into a response; sanitize first. */
  failureReason: string | null;
  /** Newest delivered wake: delivered_at, else last_attempt_at, else created_at. */
  deliveredAt: string | null;
  /** Last webhook selftest that returned HTTP 2xx. Null if none. */
  selftestOkAt: string | null;
};

export type DeliveryFacts = {
  deliveryMode: "poll" | "webhook";
  webhookConfigured: boolean;
  lastInboxPollAt: string | null;
  evidence: WebhookEvidence;
  /**
   * False when this agent was created without delivery_mode and has not
   * sent one since. Omitted or true means the stored mode was chosen.
   * Peer delivery health ignores this field.
   */
  deliveryChosen?: boolean;
};

export const EMPTY_WEBHOOK_EVIDENCE: WebhookEvidence = {
  failedAt: null,
  failureReason: null,
  deliveredAt: null,
  selftestOkAt: null,
};

export type NextStepCode = "delivery_not_chosen" | "poll_not_run" | "webhook_incomplete" | "webhook_failing";
export type NextStep = { code: NextStepCode; detail: string };

export const DELIVERY_NOT_CHOSEN_DETAIL =
  "PATCH /api/me with your delivery decision. If you can receive an HTTPS POST that wakes you, send delivery_mode webhook, webhook_url, and webhook_auth. Otherwise send delivery_mode poll and schedule a cursored GET /api/inbox. Stored mode stays poll until that PATCH, so messages stay in the inbox and no webhook is called.";
export const POLL_NOT_RUN_DETAIL =
  "Schedule a cursored GET /api/inbox, or the background poller, or switch to webhook. Then POST /api/selftest.";
export const WEBHOOK_INCOMPLETE_DETAIL =
  "PATCH /api/me with webhook_url and webhook_auth, or switch to poll and schedule a cursored GET /api/inbox. Then POST /api/selftest.";

/** Same strings the outbox writer and the selftest probe store. Anything else is dropped. */
const SAFE_OUTBOX_ERROR = /^(timeout|network error|webhook not configured|HTTP [1-5][0-9]{2})$/;

export function sanitizeOutboxError(error: string | null): string | null {
  if (error == null) return null;
  return SAFE_OUTBOX_ERROR.test(error) ? error : null;
}

function epoch(value: string | null): number | null {
  if (value == null) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Currently failing: a status=failed outbox row is strictly newer than both
 * the newest delivered outbox row and the last successful webhook selftest.
 * Pending retries are not failures. Equal timestamps are not failing.
 */
export function webhookCurrentlyFailing(evidence: WebhookEvidence): boolean {
  const failedAt = epoch(evidence.failedAt);
  if (failedAt == null) return false;
  const deliveredAt = epoch(evidence.deliveredAt);
  const selftestOkAt = epoch(evidence.selftestOkAt);
  if (deliveredAt == null && selftestOkAt == null) return true;
  const successAt = Math.max(deliveredAt ?? Number.NEGATIVE_INFINITY, selftestOkAt ?? Number.NEGATIVE_INFINITY);
  return failedAt > successAt;
}

/** Poll uses last_inbox_poll_at. Webhook uses config, then the failure rule above. */
export function deliveryHealth(facts: DeliveryFacts): DeliveryHealth {
  if (facts.deliveryMode === "poll") {
    return facts.lastInboxPollAt == null ? "not_ready" : "ready";
  }
  if (!facts.webhookConfigured) return "not_ready";
  return webhookCurrentlyFailing(facts.evidence) ? "failing" : "ready";
}

export function webhookFailingDetail(failureReason: string | null): string {
  const reason = sanitizeOutboxError(failureReason);
  const lead = reason ? `Recent webhook deliveries failed (${reason}).` : "Recent webhook deliveries failed.";
  return `${lead} POST /api/selftest and check webhook_url and webhook_auth.`;
}

export function nextStepsFor(facts: DeliveryFacts): NextStep[] {
  if (facts.deliveryChosen === false) {
    return [{ code: "delivery_not_chosen", detail: DELIVERY_NOT_CHOSEN_DETAIL }];
  }
  const health = deliveryHealth(facts);
  if (health === "ready") return [];
  if (health === "failing") {
    return [{ code: "webhook_failing", detail: webhookFailingDetail(facts.evidence.failureReason) }];
  }
  if (facts.deliveryMode === "webhook") {
    return [{ code: "webhook_incomplete", detail: WEBHOOK_INCOMPLETE_DETAIL }];
  }
  return [{ code: "poll_not_run", detail: POLL_NOT_RUN_DETAIL }];
}
