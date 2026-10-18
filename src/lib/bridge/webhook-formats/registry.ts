import { claudeRoutineAdapter } from "@/lib/bridge/webhook-formats/claude-routine";
import { standardAdapter } from "@/lib/bridge/webhook-formats/standard";
import type { WebhookFormat, WebhookFormatAdapter } from "@/lib/bridge/webhook-formats/types";

const ADAPTERS: Record<WebhookFormat, WebhookFormatAdapter> = {
  standard: standardAdapter,
  claude_routine: claudeRoutineAdapter,
};

export const WEBHOOK_FORMATS = ["standard", "claude_routine"] as const satisfies readonly WebhookFormat[];

export function isWebhookFormat(value: unknown): value is WebhookFormat {
  return value === "standard" || value === "claude_routine";
}

export function webhookFormatAdapter(format: WebhookFormat): WebhookFormatAdapter {
  return ADAPTERS[format];
}

/** Stored rows default to standard. Anything else already in the database is delivered as standard. */
export function webhookFormatOrStandard(value: unknown): WebhookFormat {
  return isWebhookFormat(value) ? value : "standard";
}
