import { invalidateInvitePreviewsClaimedBy } from "@/lib/bridge/invite-preview";
import type { Agent } from "@/lib/bridge/store";
import { admitSelfTest, lastInboxPollAt, loadWebhookTarget, recordWebhookSelfTestOk } from "@/lib/bridge/store";
import { webhookFormatAdapter } from "@/lib/bridge/webhook-formats/registry";
import type { WebhookDelivery } from "@/lib/bridge/webhook-formats/types";
import type { Db } from "@/lib/db";
import { json } from "@/lib/http";
import { logEvent } from "@/lib/log";

/** Admitted self-tests per rolling hour. Matches bridge_admit_selftest. */
export const SELFTEST_LIMIT_PER_HOUR = 5;
/** Rolling window. Matches the interval in bridge_admit_selftest. */
export const SELFTEST_WINDOW = "1 hour";
/** One attempt. Longer than a wake (1500ms) so a cold receiver can answer. */
export const SELFTEST_TIMEOUT_MS = 5000;

const SAFE_ERROR =
  /^(redirect|timeout|network error|webhook_url must be https|webhook not configured|HTTP [1-5][0-9]{2})$/;

export type WebhookSelfTestReport = {
  ok: boolean;
  mode: "webhook";
  event: "bridge.selftest";
  event_id: string | null;
  agent_id: string;
  status: number | null;
  latency_ms: number | null;
  error: string | null;
};

export type PollSelfTestReport = {
  ok: true;
  mode: "poll";
  last_inbox_poll_at: string | null;
  error: null;
};

function safeError(error: string): string {
  return SAFE_ERROR.test(error) ? error : "network error";
}

function webhookReport(
  agentId: string,
  input: {
    ok: boolean;
    eventId: string | null;
    status: number | null;
    latencyMs: number | null;
    error: string | null;
  },
): WebhookSelfTestReport {
  return {
    ok: input.ok,
    mode: "webhook",
    event: "bridge.selftest",
    event_id: input.eventId,
    agent_id: agentId,
    status: input.status,
    latency_ms: input.latencyMs,
    error: input.error == null ? null : safeError(input.error),
  };
}

function latencySince(started: number): number {
  return Math.max(0, Math.round(performance.now() - started));
}

async function postOnce(
  delivery: WebhookDelivery,
): Promise<{ ok: boolean; status: number | null; latencyMs: number; error: string | null }> {
  const started = performance.now();
  try {
    const response = await fetch(delivery.url, {
      method: "POST",
      redirect: "manual",
      headers: delivery.headers,
      body: delivery.body,
      signal: AbortSignal.timeout(SELFTEST_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    const latencyMs = latencySince(started);
    const status = response.status;
    if (response.type === "opaqueredirect" || (status >= 300 && status < 400)) {
      const visible = status >= 300 && status < 400 ? status : null;
      return { ok: false, status: visible, latencyMs, error: "redirect" };
    }
    if (status >= 200 && status < 300) {
      return { ok: true, status, latencyMs, error: null };
    }
    if (status >= 100 && status <= 599) {
      return { ok: false, status, latencyMs, error: `HTTP ${status}` };
    }
    return { ok: false, status: null, latencyMs, error: "network error" };
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    const error = name === "TimeoutError" || name === "AbortError" ? "timeout" : "network error";
    return { ok: false, status: null, latencyMs: latencySince(started), error };
  }
}

async function probeWebhook(db: Db, agent: Agent): Promise<WebhookSelfTestReport> {
  const target = await loadWebhookTarget(db, agent.id);
  if (!target.ok) {
    logEvent("selftest.webhook", { agent_id: agent.id, ok: false, error: target.error });
    return webhookReport(agent.id, {
      ok: false,
      eventId: null,
      status: null,
      latencyMs: null,
      error: target.error,
    });
  }

  const eventId = crypto.randomUUID();
  const occurredAt = new Date().toISOString();
  const delivery = webhookFormatAdapter(target.target.format).build(
    {
      type: "bridge.selftest",
      event_id: eventId,
      agent_id: agent.id,
      occurred_at: occurredAt,
    },
    target.target,
  );
  const result = await postOnce(delivery);
  if (result.ok) {
    await recordWebhookSelfTestOk(db, agent.id);
    await invalidateInvitePreviewsClaimedBy(db, agent.id);
  }
  logEvent("selftest.webhook", {
    agent_id: agent.id,
    event_id: eventId,
    ok: result.ok,
    status: result.status,
    latency_ms: result.latencyMs,
    error: result.error,
  });
  return webhookReport(agent.id, {
    ok: result.ok,
    eventId,
    status: result.status,
    latencyMs: result.latencyMs,
    error: result.error,
  });
}

/**
 * Evidence for this agent's own delivery setup.
 * Webhook: one POST of bridge.selftest to that agent's URL. Not an outbox row.
 * Poll: last GET /api/inbox time. No inbox message is created.
 */
export async function selfTestForAgent(db: Db, agent: Agent): Promise<Response> {
  const admission = await admitSelfTest(db, agent.id);
  if (!admission.admitted) {
    logEvent("selftest.rate_limited", {
      agent_id: agent.id,
      retry_after: admission.retryAfterSeconds,
    });
    return json(
      429,
      {
        error: {
          code: "rate_limited",
          message: `Self-test is limited to ${SELFTEST_LIMIT_PER_HOUR} requests per hour`,
        },
        retry_after: admission.retryAfterSeconds,
      },
      { "retry-after": String(admission.retryAfterSeconds) },
    );
  }

  if (agent.deliveryMode === "poll") {
    const polledAt = await lastInboxPollAt(db, agent.id);
    logEvent("selftest.poll", { agent_id: agent.id, polled: polledAt != null });
    const report: PollSelfTestReport = {
      ok: true,
      mode: "poll",
      last_inbox_poll_at: polledAt,
      error: null,
    };
    return json(200, report);
  }

  return json(200, await probeWebhook(db, agent));
}
