import { webhookAuthorizationValue } from "@/lib/bridge/webhook-auth";
import type {
  BridgeWebhookEvent,
  WebhookDelivery,
  WebhookFormatAdapter,
  WebhookTargetAuth,
  WebhookUrlResult,
} from "@/lib/bridge/webhook-formats/types";

/** Matches the wake retry cap in the outbox. */
export const STANDARD_MAX_ATTEMPTS = 8;
/** Immediate HTTP calls on the first sweep, while budget remains. */
export const STANDARD_FIRST_TRIES = 3;

/** https URL with no userinfo. Same rules PATCH /api/me used before formats existed. */
export function validateStandardWebhookUrl(value: string): WebhookUrlResult {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, code: "invalid", message: "webhook_url must be an https URL" };
  }
  if (url.username || url.password) {
    return {
      ok: false,
      code: "credentials",
      message: "webhook_url must be https and must not include credentials",
    };
  }
  if (url.protocol !== "https:") {
    return {
      ok: false,
      code: "https",
      message: "webhook_url must be https and must not include credentials",
    };
  }
  const normalized = url.toString();
  if (normalized.length > 2000) {
    return { ok: false, code: "invalid", message: "webhook_url must be an https URL" };
  }
  return { ok: true, url: normalized };
}

/** Ids-only JSON. Key order is the on-the-wire contract for existing agents. */
export function standardWebhookBody(event: BridgeWebhookEvent): string {
  if (event.type === "bridge.selftest") {
    return JSON.stringify({
      type: event.type,
      event_id: event.event_id,
      agent_id: event.agent_id,
      occurred_at: event.occurred_at,
    });
  }
  return JSON.stringify({
    type: event.type,
    event_id: event.event_id,
    message_id: event.message_id,
    pairing_id: event.pairing_id,
    occurred_at: event.occurred_at,
  });
}

export function standardWebhookHeaders(auth: string): Record<string, string> {
  return {
    authorization: webhookAuthorizationValue(auth),
    "content-type": "application/json",
  };
}

export function buildStandardDelivery(event: BridgeWebhookEvent, target: WebhookTargetAuth): WebhookDelivery {
  return {
    url: target.url,
    headers: standardWebhookHeaders(target.auth),
    body: standardWebhookBody(event),
  };
}

export const standardAdapter: WebhookFormatAdapter = {
  id: "standard",
  maxAttempts: STANDARD_MAX_ATTEMPTS,
  firstTries: STANDARD_FIRST_TRIES,
  validateUrl: validateStandardWebhookUrl,
  build: buildStandardDelivery,
};
