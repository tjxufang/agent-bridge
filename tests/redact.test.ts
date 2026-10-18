import { describe, expect, it } from "vitest";
import { redact } from "@/lib/redact";
import { logEvent } from "@/lib/log";

describe("redact", () => {
  it("strips secrets from structured logs", () => {
    const safe = redact({
      agent_id: "agent-1",
      api_key: "brg_supersecretvalue",
      invite_code: "inv_one_time",
      nested: { authorization: "Bearer brg_other", note: "keep" },
      database_url: "postgresql://user:pass@localhost/db",
      text: "private message",
      idempotency_key: "claim.timeout/1",
    });
    const encoded = JSON.stringify(safe);
    expect(encoded).not.toContain("brg_supersecretvalue");
    expect(encoded).not.toContain("inv_one_time");
    expect(encoded).not.toContain("Bearer");
    expect(encoded).not.toContain("postgresql://");
    expect(encoded).not.toContain("private message");
    expect(encoded).not.toContain("claim.timeout/1");
    expect(encoded).toContain("agent-1");
    expect(encoded).toContain("keep");
  });

  it("scrubs secret-shaped strings even under a safe key", () => {
    const safe = redact({ detail: "failed for brg_abc and inv_xyz" });
    expect(JSON.stringify(safe)).not.toContain("brg_abc");
    expect(JSON.stringify(safe)).not.toContain("inv_xyz");
  });

  it("logEvent does not print raw secrets", () => {
    const lines: string[] = [];
    const original = console.log;
    console.log = (line?: unknown) => {
      lines.push(String(line));
    };
    try {
      logEvent("invite.created", { api_key: "brg_should_not_appear", agent_id: "a1" });
    } finally {
      console.log = original;
    }
    expect(lines.join("\n")).not.toContain("brg_should_not_appear");
    expect(lines.join("\n")).toContain("a1");
  });
});
