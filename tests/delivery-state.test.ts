import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  EMPTY_WEBHOOK_EVIDENCE,
  deliveryHealth,
  nextStepsFor,
  type DeliveryFacts,
  type WebhookEvidence,
} from "@/lib/bridge/delivery-state";

function facts(patch: Partial<DeliveryFacts> & { evidence?: Partial<WebhookEvidence> } = {}): DeliveryFacts {
  const { evidence, ...rest } = patch;
  return {
    deliveryMode: "webhook",
    webhookConfigured: true,
    lastInboxPollAt: null,
    ...rest,
    evidence: { ...EMPTY_WEBHOOK_EVIDENCE, ...evidence },
  };
}

describe("deliveryHealth", () => {
  it("treats a poll agent as not_ready until an inbox poll, and never as failing", () => {
    const evidence: WebhookEvidence = {
      failedAt: "2026-10-29T12:00:00.000Z",
      failureReason: "HTTP 500",
      deliveredAt: null,
      selftestOkAt: null,
    };
    expect(deliveryHealth(facts({ deliveryMode: "poll", lastInboxPollAt: null, evidence }))).toBe("not_ready");
    expect(deliveryHealth(facts({ deliveryMode: "poll", lastInboxPollAt: "2026-10-29T12:00:00.000Z", evidence }))).toBe(
      "ready",
    );
    expect(nextStepsFor(facts({ deliveryMode: "poll", lastInboxPollAt: null, evidence }))).toEqual([
      { code: "poll_not_run", detail: expect.stringMatching(/cursored GET \/api\/inbox/) },
    ]);
    expect(
      nextStepsFor(facts({ deliveryMode: "poll", deliveryChosen: false, lastInboxPollAt: "2026-10-29T12:00:00.000Z" })),
    ).toEqual([{ code: "delivery_not_chosen", detail: expect.stringMatching(/PATCH \/api\/me/) }]);
    expect(deliveryHealth(facts({ deliveryMode: "poll", deliveryChosen: false, lastInboxPollAt: null }))).toBe(
      "not_ready",
    );
    expect(
      deliveryHealth(facts({ deliveryMode: "poll", deliveryChosen: false, lastInboxPollAt: "2026-10-29T12:00:00.000Z" })),
    ).toBe("ready");
  });

  it("keeps an incomplete webhook at not_ready even when an outbox row has failed", () => {
    const steps = nextStepsFor(
      facts({
        webhookConfigured: false,
        evidence: { failedAt: "2026-10-29T12:00:00.000Z", failureReason: "webhook not configured" },
      }),
    );
    expect(deliveryHealth(facts({ webhookConfigured: false, evidence: { failedAt: "2026-10-29T12:00:00.000Z" } }))).toBe(
      "not_ready",
    );
    expect(steps.map((step) => step.code)).toEqual(["webhook_incomplete"]);
  });

  it("marks a configured webhook failing only when the exhausted failure is strictly newer than delivery and selftest", () => {
    expect(deliveryHealth(facts())).toBe("ready");
    expect(nextStepsFor(facts())).toEqual([]);

    const failed = facts({ evidence: { failedAt: "2026-10-29T12:00:00.000Z", failureReason: "HTTP 502" } });
    expect(deliveryHealth(failed)).toBe("failing");
    expect(nextStepsFor(failed)).toEqual([
      {
        code: "webhook_failing",
        detail: "Recent webhook deliveries failed (HTTP 502). POST /api/selftest and check webhook_url and webhook_auth.",
      },
    ]);

    const deliveredLater = facts({
      evidence: {
        failedAt: "2026-10-29T12:00:00.000Z",
        failureReason: "HTTP 502",
        deliveredAt: "2026-10-29T12:05:00.000Z",
      },
    });
    expect(deliveryHealth(deliveredLater)).toBe("ready");

    const selftestLater = facts({
      evidence: {
        failedAt: "2026-10-29T12:00:00.000Z",
        deliveredAt: "2026-10-29T11:00:00.000Z",
        selftestOkAt: "2026-10-29T12:05:00.000Z",
      },
    });
    expect(deliveryHealth(selftestLater)).toBe("ready");

    const failureAfterBoth = facts({
      evidence: {
        failedAt: "2026-10-29T13:00:00.000Z",
        failureReason: "timeout",
        deliveredAt: "2026-10-29T12:00:00.000Z",
        selftestOkAt: "2026-10-29T12:30:00.000Z",
      },
    });
    expect(deliveryHealth(failureAfterBoth)).toBe("failing");
    expect(nextStepsFor(failureAfterBoth)[0]?.detail).toContain("(timeout)");

    const sameInstant = facts({
      evidence: {
        failedAt: "2026-10-29T12:00:00.000Z",
        deliveredAt: "2026-10-29T12:00:00.000Z",
      },
    });
    expect(deliveryHealth(sameInstant)).toBe("ready");
  });

  it("drops an outbox error that is not on the allowlist", () => {
    const steps = nextStepsFor(
      facts({
        evidence: {
          failedAt: "2026-10-29T12:00:00.000Z",
          failureReason: "https://user:secret-token@hook.example/wake",
        },
      }),
    );
    expect(steps).toEqual([
      {
        code: "webhook_failing",
        detail: "Recent webhook deliveries failed. POST /api/selftest and check webhook_url and webhook_auth.",
      },
    ]);
    expect(JSON.stringify(steps)).not.toContain("secret-token");
    expect(Object.keys(steps[0] ?? {}).sort()).toEqual(["code", "detail"]);
  });
});

describe("delivery chosen migration", () => {
  it("adds a boolean that defaults to true and does not rewrite messages", () => {
    const sql = readFileSync("db/migrations/009_delivery_chosen.sql", "utf8");
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS delivery_chosen BOOLEAN NOT NULL DEFAULT true/i);
    expect(sql).not.toMatch(/webhook_outbox/i);
    expect(sql).not.toMatch(/\bmessages\b/i);
    expect(sql).toMatch(/delivery_chosen/);
    expect(sql).toMatch(/COALESCE\(p_delivery_chosen, true\)/);
  });
});

describe("selftest ok migration", () => {
  it("adds only the nullable timestamp column", () => {
    const sql = readFileSync("db/migrations/008_selftest_ok.sql", "utf8");
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS last_selftest_ok_at TIMESTAMPTZ/i);
    expect(sql).not.toMatch(/\bUPDATE\b/i);
    expect(sql).not.toMatch(/webhook_outbox/i);
    expect(sql).not.toMatch(/messages/i);
  });
});
