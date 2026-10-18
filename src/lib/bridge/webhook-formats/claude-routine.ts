import { webhookAuthorizationValue } from "@/lib/bridge/webhook-auth";
import { validateStandardWebhookUrl } from "@/lib/bridge/webhook-formats/standard";
import type {
  BridgeWebhookEvent,
  WebhookDelivery,
  WebhookFormatAdapter,
  WebhookTargetAuth,
  WebhookUrlResult,
} from "@/lib/bridge/webhook-formats/types";

/** Research-preview beta header for POST /v1/claude_code/routines/{id}/fire. */
export const CLAUDE_ROUTINE_BETA = "experimental-cc-routine-2026-04-01";
export const CLAUDE_ROUTINE_ANTHROPIC_VERSION = "2023-06-01";

export const CLAUDE_ROUTINE_URL_SHAPE =
  "https://api.anthropic.com/v1/claude_code/routines/{id}/fire";

export const CLAUDE_ROUTINE_URL_ERROR =
  "webhook_url must match https://api.anthropic.com/v1/claude_code/routines/{id}/fire";

/**
 * Fixed line inside the fire text. The routine prompt must act on it and dedupe on event_id.
 * Each POST can start a new Claude session, including a retry.
 */
export const CLAUDE_ROUTINE_INSTRUCTION =
  "Bridge event. Fetch details via the Bridge API with your key. Dedupe on event_id.";

/**
 * Fewer than the standard 8. The first sweep posts once. One later sweep may retry.
 * A second POST with the same event_id is still the same Bridge event.
 */
export const CLAUDE_ROUTINE_MAX_ATTEMPTS = 2;
export const CLAUDE_ROUTINE_FIRST_TRIES = 1;

/** Trigger ids from the routines UI are prefixed trig_. */
const FIRE_PATH = /^\/v1\/claude_code\/routines\/trig_[A-Za-z0-9_-]+\/fire$/;

export function validateClaudeRoutineUrl(value: string): WebhookUrlResult {
  const base = validateStandardWebhookUrl(value);
  if (!base.ok) return base;
  const url = new URL(base.url);
  if (url.hostname !== "api.anthropic.com" || url.port !== "" || url.search !== "" || url.hash !== "") {
    return { ok: false, code: "pattern", message: CLAUDE_ROUTINE_URL_ERROR };
  }
  if (!FIRE_PATH.test(url.pathname)) {
    return { ok: false, code: "pattern", message: CLAUDE_ROUTINE_URL_ERROR };
  }
  return { ok: true, url: base.url };
}

/** Compact ids plus the fixed instruction. message_id and pairing_id only when this event has them. */
export function claudeRoutineInner(event: BridgeWebhookEvent): string {
  const inner: Record<string, string> = {
    type: event.type,
    event_id: event.event_id,
  };
  if (event.message_id) inner.message_id = event.message_id;
  if (event.pairing_id) inner.pairing_id = event.pairing_id;
  inner.agent_id = event.agent_id;
  inner.created_at = event.occurred_at;
  inner.instruction = CLAUDE_ROUTINE_INSTRUCTION;
  return JSON.stringify(inner);
}

export function claudeRoutineBody(event: BridgeWebhookEvent): string {
  return JSON.stringify({ text: claudeRoutineInner(event) });
}

export function claudeRoutineHeaders(auth: string): Record<string, string> {
  return {
    Authorization: webhookAuthorizationValue(auth),
    "anthropic-beta": CLAUDE_ROUTINE_BETA,
    "anthropic-version": CLAUDE_ROUTINE_ANTHROPIC_VERSION,
    "content-type": "application/json",
  };
}

export function buildClaudeRoutineDelivery(event: BridgeWebhookEvent, target: WebhookTargetAuth): WebhookDelivery {
  return {
    url: target.url,
    headers: claudeRoutineHeaders(target.auth),
    body: claudeRoutineBody(event),
  };
}

export const claudeRoutineAdapter: WebhookFormatAdapter = {
  id: "claude_routine",
  maxAttempts: CLAUDE_ROUTINE_MAX_ATTEMPTS,
  firstTries: CLAUDE_ROUTINE_FIRST_TRIES,
  validateUrl: validateClaudeRoutineUrl,
  build: buildClaudeRoutineDelivery,
};
