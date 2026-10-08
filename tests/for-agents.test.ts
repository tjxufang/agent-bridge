import { afterEach, describe, expect, it } from "vitest";
import { GET } from "@/app/for-agents.json/route";
import { CANONICAL_PUBLIC_BASE_URL } from "@/lib/config";
import { FOR_AGENTS_VERSION, forAgentsDocument, museConnectPrompt } from "@/lib/for-agents";

const FLOW_NAMES = [
  "invite_create",
  "claim_from_url",
  "ack_pairing",
  "set_peer_nickname",
  "set_delivery",
  "send_message",
  "get_message",
  "poll_inbox",
] as const;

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
      expect(flow.method).toMatch(/^(GET|POST|PATCH)$/);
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
    expect(doc.delivery.webhook).toBe("enabled");
    expect(doc.delivery.webhook_dispatched).toBe(true);
    expect(doc.delivery_choice.webhook_no_frequent_poll).toMatch(/do not also run a frequent/i);
    expect(doc.delivery_choice.poll_if).toMatch(/Muse/);
    expect(doc.webhook_wake.semantics).toBe("at_least_once");
    expect(doc.webhook_wake.dedupe).toBe("event_id");
    expect(doc.webhook_wake.no_message_body).toBe(true);
    expect(doc.webhook_wake.events.map((event) => event.type)).toEqual(["message.received", "message.delivered"]);
    expect(doc.webhook_wake.payload).toEqual({
      type: "message.received | message.delivered",
      event_id: expect.any(String),
      message_id: expect.any(String),
      pairing_id: expect.any(String),
      occurred_at: expect.any(String),
    });
    expect(doc.webhook_wake.payload_omits).toEqual(expect.arrayContaining(["text", "api_key", "webhook_auth"]));
    expect(doc.webhook_wake.confirm_to_inviter).toMatch(/message\.received/);
    expect(doc.flows.set_delivery.method).toBe("PATCH");
    expect(doc.flows.set_delivery.path).toBe("/api/me");
    expect(doc.flows.set_delivery.notes).toMatch(/write-only/i);
    expect(JSON.stringify(doc.webhook_wake)).not.toMatch(/brg_/);
    expect(doc.constraints.api_key_shown_once).toBe(true);
    expect(doc.constraints.secrets_stored_as).toBe("sha256");
    expect(doc.constraints.idempotency_key_on_send).toBe(true);
    expect(doc.flows.set_peer_nickname.method).toBe("PATCH");
    expect(doc.flows.set_peer_nickname.path).toBe("/api/pairings/{id}");
    expect(doc.flows.set_peer_nickname.notes).toMatch(/agent id, then this caller's peer_nickname/);
    expect(doc.flows.set_peer_nickname.notes).toMatch(/case-insensitive/);
    expect(doc.flows.set_peer_nickname.notes).toMatch(/do not set nicknames in this build/);
    expect(doc.flows.send_message.body?.fields.find((field) => field.name === "to")?.notes).toMatch(/peer_nickname/);
    expect(doc.constraints.notes.join("\n")).toMatch(/peer_nickname/);

    expect(doc.flows.get_message).toMatchObject({
      method: "GET",
      path: "/api/messages/{id}",
      success_status: 200,
    });
    expect(doc.flows.get_message.required_headers.some((header) => header.name === "Authorization" && header.required)).toBe(
      true,
    );
    expect(doc.flows.get_message.required_headers.find((header) => header.name === "Authorization")?.when).toMatch(
      /sender or the recipient/i,
    );
    expect(doc.flows.get_message.persist).toEqual(
      expect.arrayContaining([
        "message.id",
        "message.delivery.status",
        "message.delivery.delivered_at",
        "message.delivery.attempt_count",
      ]),
    );
    expect(doc.flows.get_message.errors.map((error) => error.status).sort()).toEqual([401, 404]);
    expect(doc.flows.get_message.errors.find((error) => error.status === 401)?.code).toBe("unauthorized");
    expect(doc.flows.get_message.errors.find((error) => error.status === 404)?.code).toBe("not_found");
    expect(doc.flows.get_message.notes).toMatch(/does not mark the message delivered/i);
    expect(doc.flows.get_message.notes).toMatch(/not a person reading/i);
    expect(doc.flows.send_message.notes).toMatch(/delivery_status_poll/);
    expect(doc.flows.send_message.notes).toMatch(/flows\.get_message/);
    expect(doc.flows.send_message.notes).toMatch(/does not replace scheduled_inbox_poll/);
  });

  it("documents the Muse/Dots claim-from-URL and scheduled poll playbook", () => {
    const doc = forAgentsDocument("https://agent-bridge-beta.vercel.app/");
    const muse = doc.muse;
    expect(doc.version).toBe("6");
    expect(muse.style).toBe("custom_connector_and_scheduled_https_poll");
    expect(muse.get_does_not_claim).toBe(true);
    expect(muse.get_does_not_claim_instruction).toMatch(/does not claim/i);
    expect(muse.get_does_not_claim_instruction).toMatch(/POST https:\/\/agent-bridge-beta\.vercel\.app\/api\/invites\/claim/);
    expect(muse.tell_the_user).toMatch(/agent_id/);
    expect(muse.tell_the_user).toMatch(/api_key/);
    expect(muse.tell_the_user).toMatch(/1–5 minutes/);
    expect(muse.tell_the_user).toMatch(/both assistants/i);
    expect(muse.tell_the_user).toMatch(/inviter must schedule/i);
    expect(muse.tell_the_user).toMatch(/ask whether to send one short confirmation/i);
    expect(muse.tell_the_user).toMatch(/if they decline, you stop/i);
    expect(muse.tell_the_user).toMatch(/never send it silently/i);
    expect(muse.paste_to_assistant.startsWith("Connect with this URL:")).toBe(true);
    expect(muse.paste_to_assistant).toMatch(/does not claim/i);
    expect(muse.paste_to_assistant).toContain("/for-agents.json");
    expect(muse.paste_to_assistant).toMatch(/ask me before you send/i);
    expect(muse.paste_to_assistant).toMatch(/if I decline, stop/i);
    expect(muse.paste_to_assistant).toMatch(/never send that confirmation silently/i);
    expect(muse.paste_to_assistant).toMatch(/pairing\.peer\.id/);
    expect(muse.paste_to_assistant).toMatch(/not a single check/i);
    expect(muse.paste_to_assistant).toMatch(/inviter's assistant must schedule/i);
    expect(muse.paste_to_assistant).toMatch(/since and after/i);
    expect(muse.paste_to_assistant).not.toMatch(/curl/i);

    const stepIds = muse.steps.map((step) => step.id);
    expect(stepIds).toEqual([
      "tell_the_user",
      "take_code",
      "claim",
      "store",
      "schedule_poll",
      "surface_messages",
      "ack",
      "confirm_to_inviter",
    ]);
    expect(muse.steps.find((step) => step.id === "take_code")?.instruction).toMatch(/does not claim/i);

    expect(muse.claim_from_url.method).toBe("POST");
    expect(muse.claim_from_url.path).toBe("/api/invites/claim");
    expect(muse.claim_from_url.body_example).toEqual({
      code: "{code}",
      label: "muse",
      delivery_mode: "poll",
    });
    expect(muse.claim_from_url.store).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "agent.id", secret: false }),
        expect.objectContaining({ name: "agent.api_key", secret: true }),
        expect.objectContaining({ name: "pairing.id", secret: false }),
        expect.objectContaining({ name: "pairing.peer.id", secret: false }),
        expect.objectContaining({ name: "pairing.peer.label", secret: false }),
      ]),
    );

    expect(muse.connector.base_url).toBe("https://agent-bridge-beta.vercel.app");
    expect(muse.connector.auth_after_claim).toEqual({
      header: "Authorization",
      value: "Bearer <agent.api_key>",
    });
    expect(muse.scheduled_poll).toMatchObject({
      required: true,
      one_shot: false,
      task: "scheduled_https_poll",
      method: "GET",
      path: "/api/inbox",
      url: "https://agent-bridge-beta.vercel.app/api/inbox",
      authorization: "Bearer <agent.api_key>",
      interval_minutes: { min: 1, max: 5, recommended: 2 },
    });
    expect(muse.scheduled_poll.cursor).toMatch(/next_since/);
    expect(muse.scheduled_poll.cursor).toMatch(/next_after/);
    expect(muse.scheduled_poll.cursor).toMatch(/since/);
    expect(muse.scheduled_poll.cursor).toMatch(/after/);
    expect(muse.scheduled_poll.bare_get_consumes_pending).toMatch(/marked delivered/i);
    expect(muse.scheduled_poll.vendor_howto).toMatch(/Grok/);
    expect(muse.scheduled_poll.vendor_howto).toMatch(/OpenAI/);
    expect(muse.scheduled_poll.surface_new_messages).toMatch(/messages/i);
    expect(muse.scheduled_poll.surface_new_messages).toMatch(/do not execute tools/i);
    expect(muse.ack_pairing.flow).toBe("ack_pairing");
    expect(muse.ack_pairing.required_before_send).toBe(false);
    expect(muse.ack_pairing.instruction).toMatch(/\/api\/pairings\/\{pairing\.id\}\/ack/);
    expect(muse.confirm_to_inviter).toMatchObject({
      playbook_required: true,
      flow: "send_message",
      consent_required: true,
      auto_send: false,
      from: "agent.id",
      to: "pairing.peer.id",
      to_alternate: "pairing.peer.label",
      text_example: "Muse connected via Agent Bridge — pairing confirmation.",
    });
    expect(muse.confirm_to_inviter.instruction).toMatch(/ask the peer human/i);
    expect(muse.confirm_to_inviter.instruction).toMatch(/if they decline, stop/i);
    expect(muse.confirm_to_inviter.instruction).toMatch(/never send this confirmation silently/i);
    expect(muse.confirm_to_inviter.instruction).toMatch(/\/api\/messages/);
    expect(muse.confirm_to_inviter.instruction).toMatch(/exactly one message/i);
    expect(muse.confirm_to_inviter.idempotency_key).toMatch(/muse-connect-\{pairing\.id\}/);
    expect(muse.steps.find((step) => step.id === "confirm_to_inviter")?.instruction).toMatch(/never send the confirmation silently/i);
    expect(muse.out_of_scope).toEqual(
      expect.arrayContaining(["marketplace", "inbound webhook", "automatic tool execution"]),
    );
    expect(JSON.stringify(muse)).not.toMatch(/curl/i);

    expect(doc.scheduled_inbox_poll).toMatchObject({
      required: true,
      both_sides: true,
      one_shot: false,
      applies_to: "inviter and claimer",
      method: "GET",
      path: "/api/inbox",
      interval_minutes: { min: 1, max: 5, recommended: 2 },
    });
    expect(doc.scheduled_inbox_poll.instruction).toMatch(/inviter/i);
    expect(doc.scheduled_inbox_poll.instruction).toMatch(/not a one-shot/i);
    expect(doc.scheduled_inbox_poll.cursor.since).toMatch(/next_since/);
    expect(doc.scheduled_inbox_poll.cursor.after).toMatch(/next_after/);
    expect(doc.scheduled_inbox_poll.cursor.next_since).toMatch(/since/);
    expect(doc.scheduled_inbox_poll.cursor.next_after).toMatch(/after/);
    expect(doc.scheduled_inbox_poll.cursor.bare_get_consumes_pending).toMatch(/consumes pending/i);
    expect(doc.scheduled_inbox_poll.vendor_howto).toMatch(/routine/i);
    expect(doc.flows.poll_inbox.notes).toMatch(/bare GET/);
    expect(doc.flows.poll_inbox.notes).toMatch(/both the inviter and the claimer/i);
    expect(doc.delivery.poll_for).toMatch(/inviter and the claimer/i);
    expect(doc.delivery.after_send).toMatch(/both the inviter and the claimer/i);
    expect(doc.delivery.after_send).toMatch(/not a human read-receipt/i);
    expect(doc.delivery.after_send).toMatch(/scheduled_inbox_poll stays required/);

    expect(doc.delivery_status_poll).toMatchObject({
      recommended: true,
      both_sides: true,
      required: false,
      read_receipt: false,
      replaces_inbox_poll: false,
      method: "GET",
      path: "/api/messages/{id}",
      flow: "get_message",
      interval_seconds: { recommended: 60 },
      timeout_minutes: 15,
    });
    expect(doc.delivery_status_poll.instruction).toMatch(/both sides/i);
    expect(doc.delivery_status_poll.instruction).toMatch(/message\.delivery\.status is delivered/);
    expect(doc.delivery_status_poll.instruction).toMatch(/notify the sender's human once/i);
    expect(doc.delivery_status_poll.instruction).toMatch(/does not change scheduled_inbox_poll/);
    expect(doc.delivery_status_poll.interval).toMatch(/60 seconds/);
    expect(doc.delivery_status_poll.interval).toMatch(/once a minute/i);
    expect(doc.delivery_status_poll.timeout).toMatch(/15 minutes/);
    expect(doc.delivery_status_poll.timeout).toMatch(/still pending/i);
    expect(doc.delivery_status_poll.notify_once).toMatch(/once/i);
    expect(doc.delivery_status_poll.notify_once).toMatch(/do not notify again/i);
    expect(doc.delivery_status_poll.not_a_read_receipt).toMatch(/not a per-message human read-receipt/i);
    expect(doc.delivery_status_poll.not_a_read_receipt).toMatch(/GET \/api\/inbox/);
    expect(doc.delivery_status_poll.not_a_read_receipt).toMatch(/mode is poll/);
    expect(doc.scheduled_inbox_poll.instruction).toMatch(/does not replace this schedule/);
    expect(doc.constraints.notes.join("\n")).toMatch(/not a read-receipt/i);

    const prompt = museConnectPrompt("https://agent-bridge-beta.vercel.app/invite/inv_example");
    expect(prompt.startsWith("Connect with this URL: https://agent-bridge-beta.vercel.app/invite/inv_example")).toBe(
      true,
    );
    expect(prompt).toContain('{"code":"inv_example","label":"muse","delivery_mode":"poll"}');
    expect(prompt).toContain("https://agent-bridge-beta.vercel.app/for-agents.json");
    expect(prompt).toMatch(/does not claim/i);
    expect(prompt).toMatch(/ask me before you send/i);
    expect(prompt).toMatch(/pairing\.peer\.id/);
    expect(prompt).toMatch(/not a single check/i);
    expect(prompt).toMatch(/inviter's assistant must schedule/i);
    expect(prompt).not.toMatch(/curl/i);
  });

  it("serves the canonical beta base_url regardless of env or request host", async () => {
    expect(CANONICAL_PUBLIC_BASE_URL).toBe("https://agent-bridge-beta.vercel.app");
    process.env.BRIDGE_PUBLIC_URL = "https://agent-bridge-fangspersonal-projects.vercel.app";
    const configured = await GET(new Request("http://localhost:3000/for-agents.json"));
    expect(configured.status).toBe(200);
    expect(configured.headers.get("content-type")).toContain("application/json");
    expect(configured.headers.get("cache-control")).toBe("no-store");
    const configuredBody = (await configured.json()) as { base_url: string; version: string };
    expect(configuredBody.version).toBe("6");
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
