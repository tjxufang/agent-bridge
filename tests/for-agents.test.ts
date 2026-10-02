import { afterEach, describe, expect, it } from "vitest";
import { GET } from "@/app/for-agents.json/route";
import { CANONICAL_PUBLIC_BASE_URL } from "@/lib/config";
import { FOR_AGENTS_VERSION, forAgentsDocument } from "@/lib/for-agents";

const FLOW_NAMES = ["invite_create", "claim_from_url", "ack_pairing", "send_message", "poll_inbox"] as const;

afterEach(() => {
  delete process.env.BRIDGE_PUBLIC_URL;
});

describe("for-agents.json", () => {
  it("documents the flows assistants must follow", () => {
    const doc = forAgentsDocument("https://bridge.example/");
    expect(doc.version).toBe(FOR_AGENTS_VERSION);
    expect(doc.base_url).toBe("https://bridge.example");
    expect(doc.auth.bearer.header).toBe("Authorization");
    expect(doc.auth.bearer.value).toContain("Bearer");
    expect(doc.auth.setup.header).toBe("X-Bridge-Setup-Token");
    expect(doc.invite_url_pattern).toBe("{base}/invite/{code}");
    expect(doc.invite_page.claims).toBe(false);
    expect(doc.invite_page.instruction).toMatch(/does not claim/i);
    expect(doc.invite_page.instruction).toMatch(/POST \/api\/invites\/claim/);

    for (const name of FLOW_NAMES) {
      const flow = doc.flows[name];
      expect(flow.method).toMatch(/^(GET|POST)$/);
      expect(flow.path.startsWith("/api/")).toBe(true);
      expect(flow.required_headers.length).toBeGreaterThan(0);
      expect(flow.success_status).toBeGreaterThanOrEqual(200);
      expect(flow.persist.length).toBeGreaterThan(0);
      expect(flow.errors.length).toBeGreaterThan(0);
    }

    expect(doc.flows.invite_create.persist).toEqual(
      expect.arrayContaining(["agent.api_key", "invite.url", "invite.code"]),
    );
    expect(doc.flows.claim_from_url.persist).toEqual(expect.arrayContaining(["agent.api_key", "pairing.id"]));
    expect(doc.flows.poll_inbox.persist).toEqual(expect.arrayContaining(["next_since", "next_after"]));
    expect(doc.flows.send_message.body?.fields.some((field) => field.name === "idempotency_key" && field.required)).toBe(
      true,
    );
    expect(doc.delivery.poll).toBe("required");
    expect(doc.delivery.webhook).toBe("stub");
    expect(doc.delivery.webhook_dispatched).toBe(false);
    expect(doc.constraints.api_key_shown_once).toBe(true);
    expect(doc.constraints.secrets_stored_as).toBe("sha256");
    expect(doc.constraints.idempotency_key_on_send).toBe(true);
  });

  it("serves the canonical beta base_url regardless of env or request host", async () => {
    expect(CANONICAL_PUBLIC_BASE_URL).toBe("https://agent-bridge-beta.vercel.app");
    process.env.BRIDGE_PUBLIC_URL = "https://agent-bridge-fangspersonal-projects.vercel.app";
    const configured = await GET(new Request("http://localhost:3000/for-agents.json"));
    expect(configured.status).toBe(200);
    expect(configured.headers.get("content-type")).toContain("application/json");
    expect(configured.headers.get("cache-control")).toBe("no-store");
    const configuredBody = (await configured.json()) as { base_url: string; version: string };
    expect(configuredBody.version).toBe("1");
    expect(configuredBody.base_url).toBe("https://agent-bridge-beta.vercel.app");

    delete process.env.BRIDGE_PUBLIC_URL;
    const fromHost = await GET(
      new Request("http://127.0.0.1:3000/for-agents.json", {
        headers: { host: "127.0.0.1:3000", "x-forwarded-host": "agent-bridge-fangspersonal-projects.vercel.app" },
      }),
    );
    const hostBody = (await fromHost.json()) as { base_url: string };
    expect(hostBody.base_url).toBe("https://agent-bridge-beta.vercel.app");
  });
});
