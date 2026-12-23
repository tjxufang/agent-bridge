/** Stored on the agent. Unknown values are rejected at PATCH /api/me. */
export type WebhookFormat = "standard" | "claude_routine";

/**
 * Ids for one wake or one bridge.selftest probe.
 * Adapters may rename fields. They do not receive message text.
 * `message.delivered` means that message's delivery state is now delivered.
 * The JSON for message.received, message.delivered, and bridge.selftest stays
 * as it is. A format that cannot carry some other type without changing those
 * bytes does not build that type.
 */
export type BridgeWebhookEvent = {
  type: string;
  event_id: string;
  agent_id: string;
  /** ISO-8601. Message created_at, delivery time, or probe time. */
  occurred_at: string;
  message_id?: string;
  pairing_id?: string;
};

export type WebhookTargetAuth = {
  url: string;
  auth: string;
};

export type WebhookDelivery = {
  url: string;
  headers: Record<string, string>;
  body: string;
};

export type WebhookUrlErrorCode = "invalid" | "credentials" | "https" | "pattern" | "blocked";

export type WebhookUrlResult =
  | { ok: true; url: string }
  | { ok: false; code: WebhookUrlErrorCode; message: string };

/**
 * Maps a Bridge event to one HTTPS POST.
 * Outbox, retries, secret storage, and idempotency stay in the core.
 * maxAttempts and firstTries are the only retry knobs an adapter may lower.
 */
export type WebhookFormatAdapter = {
  id: WebhookFormat;
  /** Outbox attempts before the row is failed. */
  maxAttempts: number;
  /** HTTP calls on the first sweep of a new row. Later sweeps try once. */
  firstTries: number;
  validateUrl(value: string): WebhookUrlResult;
  build(event: BridgeWebhookEvent, target: WebhookTargetAuth): WebhookDelivery;
};
