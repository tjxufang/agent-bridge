import { describe, expect, it } from "vitest";
import { validateStandardWebhookUrl } from "@/lib/bridge/webhook-formats/standard";

const BLOCKED = [
  "https://localhost/hook",
  "https://LOCALHOST./hook",
  "https://foo.localhost/hook",
  "https://printer.local/hook",
  "https://db.internal/hook",
  "https://metadata.google.internal/computeMetadata/v1/",
  "https://127.0.0.1/hook",
  "https://127.1/hook",
  "https://2130706433/hook",
  "https://0.0.0.0/hook",
  "https://10.0.0.1/hook",
  "https://100.64.0.1/hook",
  "https://169.254.169.254/latest/meta-data",
  "https://172.16.0.1/hook",
  "https://192.168.1.1/hook",
  "https://224.0.0.1/hook",
  "https://240.0.0.1/hook",
  "https://[::]/hook",
  "https://[::1]/hook",
  "https://[fc00::1]/hook",
  "https://[fd12:3456:789a::1]/hook",
  "https://[fe80::1]/hook",
  "https://[ff02::1]/hook",
  "https://[::ffff:127.0.0.1]/hook",
  "https://[::ffff:7f00:1]/hook",
  "https://[::ffff:10.0.0.1]/hook",
  "https://[::ffff:169.254.169.254]/hook",
  "https://[::ffff:192.168.0.1]/hook",
];

const ALLOWED = [
  "https://example.com/hook",
  "https://hooks.example.com/agent-bridge",
  "https://8.8.8.8/hook",
  "https://[2001:db8::1]/hook",
  "https://[::ffff:8.8.8.8]/hook",
  "https://api.anthropic.com/v1/claude_code/routines/trig_01ABCDEFGHJKLMNOPQRSTUVW/fire",
];

describe("validateStandardWebhookUrl", () => {
  it("rejects loopback, private, link-local, and metadata webhook URLs", () => {
    for (const url of BLOCKED) {
      const result = validateStandardWebhookUrl(url);
      expect(result.ok, url).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("blocked");
        expect(result.message).toBe("webhook_url must be a public https URL");
      }
    }
  });

  it("accepts public HTTPS webhook URLs", () => {
    for (const url of ALLOWED) {
      expect(validateStandardWebhookUrl(url), url).toEqual({
        ok: true,
        url: new URL(url).toString(),
      });
    }
  });

  it("still rejects non-https URLs and credentials", () => {
    expect(validateStandardWebhookUrl("http://example.com/hook")).toMatchObject({
      ok: false,
      code: "https",
    });
    expect(validateStandardWebhookUrl("https://user:secret@example.com/hook")).toMatchObject({
      ok: false,
      code: "credentials",
    });
  });
});
