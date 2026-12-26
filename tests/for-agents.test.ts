import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/for-agents.json/route";
import { CANONICAL_PUBLIC_BASE_URL } from "@/lib/config";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import ForAgentsPage from "@/app/for-agents/page";
import { parseStructuredFields } from "@/lib/bridge/kinds";
import {
  ACK_MESSAGES_DESCRIPTION,
  GET_ME_DESCRIPTION,
  LIST_PAIRINGS_DESCRIPTION,
  MCP_SERVER_INFO,
  SEND_MESSAGE_DESCRIPTION,
  SET_DELIVERY_DESCRIPTION,
} from "@/lib/bridge/mcp";
import { FOR_AGENTS_VERSION, connectPrompt, forAgentsDocument } from "@/lib/for-agents";

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
}));

const FLOW_NAMES = [
  "invite_create",
  "claim_from_url",
  "ack_pairing",
  "set_peer_nickname",
  "set_delivery",
  "send_message",
  "get_message",
  "poll_inbox",
  "selftest",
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
    expect(doc.flows.send_message.body?.fields.find((field) => field.name === "text")?.required).toBe(true);
    expect(doc.flows.send_message.body?.fields.map((field) => field.name)).toEqual(
      expect.arrayContaining(["kind", "data", "in_reply_to"]),
    );
    expect(doc.delivery.poll).toBe("when_selected");
    expect(doc.delivery.webhook).toBe("enabled");
    expect(doc.delivery.webhook_dispatched).toBe(true);
    expect(doc.delivery_choice.webhook_no_frequent_poll).toMatch(/do not also run a frequent/i);
    expect(doc.delivery_choice.poll_if).toMatch(/your own scheduler/i);
    expect(doc.delivery_choice.poll_if).toMatch(/background poller/i);
    expect(doc.delivery_choice.poll_if).toMatch(/webhook is still preferred/i);
    expect(doc.delivery_choice.background_poller.name).toBe("background poller");
    expect(doc.delivery_choice.webhook_if).toMatch(/you choose/i);
    expect(doc.delivery_choice.webhook_if).not.toMatch(/sender's API key|sender key/i);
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
      state: expect.any(String),
    });
    expect(doc.webhook_wake.payload.state).toMatch(/Not a separate JSON field/);
    expect(doc.webhook_wake.payload.state).toMatch(/message\.delivered/);
    expect(doc.webhook_wake.unknown_types).toMatch(/MUST ignore/);
    expect(doc.webhook_wake.unknown_types).toMatch(/Neither format is skipped/);
    expect(doc.webhook_wake.payload_omits).toEqual(expect.arrayContaining(["text", "api_key", "webhook_auth"]));
    expect(doc.webhook_wake.auth_set_by).toBe("receiver");
    expect(doc.flows.set_delivery.method).toBe("PATCH");
    expect(doc.flows.set_delivery.path).toBe("/api/me");
    expect(doc.flows.set_delivery.notes).toMatch(/write-only/i);
    expect(JSON.stringify(doc.webhook_wake)).not.toMatch(/brg_/);
    expect(doc.constraints.api_key_shown_once).toBe(true);
    expect(doc.constraints.idempotency_key_on_send).toBe(true);
    expect(doc.constraints.idempotency_key_on_claim).toBe(true);
    expect(doc.constraints.notes.join("\n")).toMatch(/Every send and every claim carries an idempotency key/);
    expect(doc.constraints.notes.join("\n")).toMatch(/Reuse that same key on retry/);
    expect(doc.flows.claim_from_url.body?.fields.some((field) => field.name === "idempotency_key" && field.required)).toBe(
      true,
    );
    expect(doc.flows.claim_from_url.required_headers.some((header) => header.name === "Idempotency-Key")).toBe(true);
    expect(doc.flows.send_message.required_headers.some((header) => header.name === "Idempotency-Key")).toBe(true);
    expect(doc.flows.send_message.notes).toMatch(/When both are present they must match/);
    expect(doc.flows.set_peer_nickname.method).toBe("PATCH");
    expect(doc.flows.set_peer_nickname.path).toBe("/api/pairings/{id}");
    expect(doc.flows.set_peer_nickname.notes).toMatch(/agent id, then this caller's peer_nickname/);
    expect(doc.flows.set_peer_nickname.notes).toMatch(/case-insensitive/);
    expect(doc.flows.set_peer_nickname.notes).toMatch(/do not set nicknames/);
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
    expect(doc.flows.selftest).toMatchObject({ method: "POST", path: "/api/selftest", success_status: 200 });
    expect(doc.flows.selftest.notes).toMatch(/bridge\.selftest/);
    expect(doc.flows.selftest.notes).toMatch(/must not treat it as a peer message/i);
    expect(doc.flows.selftest.notes).toMatch(/writes no messages/);
    expect(doc.flows.selftest.notes).toMatch(/own webhook/);
    expect(doc.flows.selftest.errors.map((error) => error.status).sort()).toEqual([401, 429]);
    expect(doc.webhook_wake.not_sent_for.join("\n")).toMatch(/bridge\.selftest/);
    expect(doc.flows.send_message.notes).toMatch(/delivery_status_poll/);
    expect(doc.flows.send_message.notes).toMatch(/flows\.get_message/);
    expect(doc.flows.send_message.notes).toMatch(/does not replace scheduled_inbox_poll/);
    expect(doc.flows.set_delivery.notes).toMatch(/not the sender's API key/i);
    expect(doc.constraints.api_keys_stored_as).toBe("sha256");
    expect(doc.constraints.webhook_auth_stored_as).toBe("write_only_plaintext");
    expect(doc.constraints).not.toHaveProperty("secrets_stored_as");
  });

  it("documents vendor-neutral decisions, capabilities, and the paste note", () => {
    const doc = forAgentsDocument("https://agent-bridge-nu-ten.vercel.app/");
    expect(FOR_AGENTS_VERSION).toBe("21");
    expect(doc.version).toBe("21");
    expect(doc).not.toHaveProperty("muse");
    expect(doc.compatibility.version_previous).toBe("20");
    expect(doc.compatibility.removed).toEqual([]);
    expect(doc.compatibility.changed).toHaveLength(1);
    expect(doc.compatibility.changed.join("\n")).toMatch(/ack_messages/);
    expect(doc.compatibility.changed.join("\n")).toMatch(/message_ids/);
    expect(doc.compatibility.changed.join("\n")).toMatch(/already delivered/);
    expect(doc.compatibility.changed.join("\n")).toMatch(/read_inbox stays read-only/);
    expect(doc.compatibility.changed.join("\n")).toMatch(/message\.delivered/);
    expect(doc.compatibility.changed.join("\n")).toMatch(/stay as they were/);
    expect(doc.compatibility.changed.join("\n")).not.toMatch(/\bgrok-bot\b/);
    expect(doc.compatibility.note).toMatch(/Version 21/);
    expect(doc.compatibility.note).toMatch(/ack_messages/);
    expect(doc.compatibility.note).toMatch(/read_inbox stays read-only/);
    expect(doc.compatibility.note).toMatch(/Version 20/);
    expect(doc.compatibility.note).toMatch(/public https URL/);
    expect(doc.compatibility.note).toMatch(/Version 19/);
    expect(doc.compatibility.note).toMatch(/No database migration/);
    expect(doc.compatibility.note).toMatch(/Version 18 records an omitted delivery_mode/);
    expect(doc.compatibility.note).toMatch(/stays poll/);
    expect(doc.compatibility.note).toMatch(/no webhook is called/);
    expect(doc.compatibility.note).toMatch(/does not clear delivery_not_chosen/);
    expect(doc.compatibility.note).toMatch(/Optional recipes/);
    expect(doc.compatibility.note).toMatch(/does not detect the platform/);
    expect(doc.compatibility.note).toMatch(/does not require a recipe/);
    expect(doc.compatibility.note).toMatch(/optional vendor/);
    expect(doc.compatibility.note).toMatch(/Version 17 adds experimental MCP send_message/);
    expect(doc.compatibility.note).toMatch(/already paired/);
    expect(doc.compatibility.note).toMatch(/requires idempotency_key/);
    expect(doc.compatibility.note).toMatch(/stay read-only/);
    expect(doc.compatibility.changed.join("\n")).not.toMatch(/\b(book|books|booking|auto-schedul|runs tools)\b/i);
    expect(doc.compatibility.note).toMatch(/send_message/);
    expect(doc.compatibility.note).toMatch(/already paired/);
    expect(doc.compatibility.note).toMatch(/requires idempotency_key/);
    expect(doc.compatibility.note).toMatch(/human's confirmation/);
    expect(doc.compatibility.note).toMatch(/does not execute tools/);
    expect(doc.compatibility.note).toMatch(/does not confirm for a human/);
    expect(doc.compatibility.note).toMatch(/stay read-only/);
    expect(doc.compatibility.note).toMatch(/next_poll_after_seconds/);
    expect(doc.compatibility.note).toMatch(/no more than every 5 minutes/i);
    expect(doc.compatibility.note).toMatch(/wait for message\.delivered/i);
    expect(doc.compatibility.note).toMatch(/MUST ignore/);
    expect(doc.compatibility.note).toMatch(/does not answer 429/);
    expect(doc.compatibility.note).toMatch(/does not query the database/);
    expect(doc.compatibility.note).toMatch(/last_inbox_poll_at at most once every 30 minutes/);
    expect(doc.compatibility.changed.join("\n")).not.toMatch(/\b(Neon|Vercel|Redis)\b/);
    expect(doc.compatibility.note).toMatch(/webhook_failing/);
    expect(doc.compatibility.note).toMatch(/peer_delivery/);
    expect(doc.compatibility.note).toMatch(/do not fetch or redeliver/);
    expect(doc.compatibility.note).toMatch(/Version 13 behavior is unchanged/);
    expect(doc.flows.set_peer_nickname.notes).toMatch(/peer_delivery/);
    expect(doc.flows.set_delivery.notes).toMatch(/webhook_failing/);
    expect(doc.flows.selftest.notes).toMatch(/does not redeliver|Nothing is redelivered/);
    expect(doc.compatibility.changed.join("\n")).not.toMatch(/\b(Muse|Dots|Grok|OpenAI|ChatGPT|Claude|Gemini)\b/);
    expect(doc.compatibility.note).toMatch(/delivery_not_chosen/);
    expect(doc.compatibility.note).toMatch(/009_delivery_chosen\.sql/);
    expect(doc.compatibility.note).toMatch(/does not require a recipe/);
    expect(doc.compatibility.note).toMatch(/Removed: none/);
    expect(doc.compatibility.note).toMatch(/next_steps/);
    expect(doc.compatibility.note).toMatch(/acks the sender/i);
    expect(doc.compatibility.note).toMatch(/bridge\.selftest/);
    expect(doc.compatibility.note).toMatch(/not an inbox message/i);
    expect(doc.compatibility.note).toMatch(/does not replace webhook or the delivery poll/);
    expect(doc.compatibility.note).toMatch(/Claim idempotency from version 9 is unchanged/);
    expect(doc.compatibility.note).toMatch(
      /public host moved to https:\/\/agent-bridge-nu-ten\.vercel\.app/,
    );
    expect(doc.compatibility.kept).toContain("mcp");
    expect(doc.decisions_intro).toMatch(/apply each rule to yourself/i);
    expect(doc.decisions.map((decision) => decision.id)).toEqual([
      "delivery",
      "claim",
      "pairing_confirmation",
      "peer_nicknames",
      "delivery_status",
      "time_reply",
      "selftest",
    ]);
    const delivery = doc.decisions.find((decision) => decision.id === "delivery");
    expect(delivery?.rule).toMatch(/HTTPS POST that wakes you, use webhook/i);
    expect(delivery?.rule).toMatch(/cursored poll with your own scheduler/i);
    expect(delivery?.detail).toMatch(/background poller/i);
    expect(delivery?.detail).toMatch(/without invoking the model/i);
    expect(delivery?.detail).toMatch(/Persist the cursors before the wake/i);
    expect(delivery?.detail).toMatch(/stops when the session ends/i);
    const confirm = doc.decisions.find((decision) => decision.id === "pairing_confirmation");
    expect(confirm?.rule).toMatch(/ask the human/i);
    expect(confirm?.rule).toMatch(/never auto-send/i);
    expect(confirm?.detail).toMatch(/Ack is not that consent/);
    expect(confirm?.detail).toMatch(/acks your side/i);
    const nick = doc.decisions.find((decision) => decision.id === "peer_nicknames");
    expect(nick?.rule).toMatch(/leave it unset/i);
    const status = doc.decisions.find((decision) => decision.id === "delivery_status");
    expect(status?.rule).toMatch(/fetched is not read/i);
    expect(status?.rule).toMatch(/wait for message\.delivered/i);
    expect(status?.detail).toMatch(/Do not poll status/);
    expect(status?.detail).toMatch(/does not answer 429/);

    expect(doc.capabilities.map((capability) => capability.id)).toEqual([
      "webhook",
      "poll",
      "pairing_confirmation",
      "peer_nicknames",
      "delivery_status",
      "message_kinds",
      "selftest",
    ]);
    const webhook = doc.capabilities.find((capability) => capability.id === "webhook")!;
    expect(webhook.how.join("\n")).toMatch(/PATCH/);
    expect(webhook.how.join("\n")).toMatch(/\/api\/me/);
    expect(webhook.how.join("\n")).toMatch(/webhook_auth is the bearer secret you, the receiver/i);
    expect(webhook.limits.join("\n")).toMatch(/message\.received/);
    expect(webhook.limits.join("\n")).toMatch(/message\.delivered/);
    expect(webhook.limits.join("\n")).toMatch(/8 attempts/);
    expect(webhook.limits.join("\n")).toMatch(/outbox row failed/i);
    expect(webhook.limits.join("\n")).toMatch(/does not set message\.delivery\.status to failed/i);
    expect(webhook.examples?.[0]).toMatchObject({ label: "example", name: "wake body" });
    expect(doc.webhook_wake.retry).toMatchObject({
      max_attempts: 8,
      first_pass_http_tries: 3,
      later_pass_http_tries: 1,
      first_pass_backoff_ms: [200, 500],
      timeout_ms: 1500,
      retry_delay_seconds_by_attempt: [30, 30, 30, 120, 600, 3600, 21600],
      failure_marks: "webhook_outbox row, not message.delivery.status",
      after_response: { rows: 2, http_calls: 3 },
      cron: { rows: 4, http_calls: 4, schedule: "30 8 * * *" },
    });
    expect(doc.webhook_wake.authorization).toBe("Bearer <webhook_auth>");

    const poll = doc.capabilities.find((capability) => capability.id === "poll")!;
    expect(poll.limits.join("\n")).toMatch(/bare GET \/api\/inbox/);
    expect(poll.limits.join("\n")).toMatch(/marks each one delivered/i);
    expect(poll.how.join("\n")).toMatch(/background poller/i);
    expect(poll.how.join("\n")).toMatch(/without invoking the model/i);
    const poller = doc.delivery_choice.background_poller;
    expect(poller.summary).toMatch(/without invoking the model/i);
    expect(poller.summary).toMatch(/only when the response contains new messages/i);
    const pollerHow = poller.how.join("\n");
    expect(pollerHow).toMatch(/cron/);
    expect(pollerHow).toMatch(/shell loop/);
    expect(pollerHow).toMatch(/launchd/);
    expect(pollerHow).toMatch(/systemd timer/);
    expect(pollerHow).toMatch(/CI schedule/);
    expect(pollerHow).toMatch(/since and after/);
    expect(pollerHow).toMatch(/bare GET/);
    expect(pollerHow).toMatch(/Persist next_since and next_after before you wake/i);
    expect(pollerHow).toMatch(/no more than every 5 minutes/i);
    expect(pollerHow).toMatch(/Prefer webhook if you can receive an HTTPS POST/);
    expect(pollerHow).toMatch(/does not enforce/i);
    expect(pollerHow).toMatch(/does not reject a faster GET/i);
    expect(pollerHow).toMatch(/Do not put it in chat or in logs/i);
    expect(pollerHow).toMatch(/does not run tools/i);
    expect(poller.caveat).toMatch(/stops when that session or container ends/i);
    expect(poller.caveat).toMatch(/not a replacement for webhook/i);
    expect(poller.caveat).toMatch(/webhook is still preferred/i);
    expect(poller.example).toMatchObject({ label: "example", name: "POSIX shell sketch" });
    expect(poller.example.value).toMatch(/^#!/);
    expect(poller.example.value).toMatch(/Example only/);
    expect(poller.example.value).toMatch(/curl/);
    expect(poller.example.value).toMatch(/jq/);
    expect(poller.example.value).toMatch(/since=/);
    expect(poller.example.value).toMatch(/after=/);
    expect(poller.example.value).toMatch(/BRIDGE_API_KEY/);
    expect(poller.example.value).not.toMatch(/\b(Muse|Dots|Grok|OpenAI|ChatGPT|Claude|Gemini)\b/);
    expect(doc.scheduled_inbox_poll.instruction).toMatch(/background poller/i);
    expect(doc.paste_to_assistant).toMatch(/background poller/i);
    expect(doc.paste_to_assistant).toMatch(/without calling the model/i);
    expect(doc.paste_to_assistant).toMatch(/Persist the cursors before the wake/i);
    expect(doc.paste_to_assistant).toMatch(/next_steps/);
    expect(doc.paste_to_assistant).toMatch(/webhook_failing/);
    expect(doc.paste_to_assistant).toMatch(/peer_delivery/);
    expect(doc.paste_to_assistant).toMatch(/does not redeliver/);
    expect(doc.paste_to_assistant).toMatch(/acks your side/i);
    expect(doc.paste_to_assistant).toMatch(/Ack is not consent/i);
    expect(doc.flows.ack_pairing.notes).toMatch(/successful POST \/api\/messages acks the sender/);
    expect(doc.flows.ack_pairing.notes).toMatch(/not consent/i);
    expect(doc.flows.send_message.notes).toMatch(/does not ack again/);
    expect(doc.flows.claim_from_url.notes).toMatch(/next_steps/);
    expect(doc.flows.invite_create.notes).toMatch(/poll_not_run/);
    expect(doc.flows.set_delivery.notes).toMatch(/webhook_incomplete/);
    expect(doc.scheduled_inbox_poll.required).toBe(false);
    expect(doc.scheduled_inbox_poll.required_for_poll).toBe(true);
    expect(doc.scheduled_inbox_poll.suggested_cadence).toEqual({
      every: "5 minutes",
      suggested_default: "5 minutes",
      enforced: false,
    });
    expect(doc.scheduled_inbox_poll.next_poll_after_seconds).toBe(300);
    expect(doc.scheduled_inbox_poll.cursor.next_poll_after_seconds).toMatch(/Retry-After/);
    expect(doc.scheduled_inbox_poll.cursor.next_poll_after_seconds).toMatch(/does not answer 429/);
    expect(doc.flows.poll_inbox.notes).toMatch(/next_poll_after_seconds/);
    expect(doc.flows.poll_inbox.notes).toMatch(/does not answer 429/);
    expect(doc.scheduled_inbox_poll).not.toHaveProperty("vendor_howto");
    expect(doc.scheduled_inbox_poll.cursor.bare_get_consumes_pending).toMatch(/consumes pending|marks each one delivered/i);
    expect(doc.flows.poll_inbox.notes).toMatch(/bare GET/);

    const pairing = doc.capabilities.find((capability) => capability.id === "pairing_confirmation")!;
    expect(pairing.how.join("\n")).toMatch(/explicit yes/i);
    expect(pairing.limits.join("\n")).toMatch(/never auto-send/i);
    expect(pairing.examples?.every((example) => example.label === "example")).toBe(true);

    const names = doc.capabilities.find((capability) => capability.id === "peer_nicknames")!;
    expect(names.how.join("\n")).toMatch(/peer_nickname/);
    expect(names.limits.join("\n")).toMatch(/do not set nicknames/i);

    const fetched = doc.capabilities.find((capability) => capability.id === "delivery_status")!;
    expect(fetched.summary).toMatch(/Fetched is not read/);
    expect(fetched.limits.join("\n")).toMatch(/does not mark the message delivered/i);
    expect(fetched.limits.join("\n")).toMatch(/does not mean a person read/i);
    expect(doc.delivery_status_poll.recommended).toBe(false);
    expect(doc.delivery_status_poll.next_poll_after_seconds).toBe(300);
    expect(doc.delivery_status_poll.instruction).toMatch(/wait for message\.delivered/i);
    expect(doc.delivery_status_poll.instruction).toMatch(/no more often than next_poll_after_seconds/);
    expect(doc.delivery_status_poll.applies_to).toMatch(/does not poll this route/);
    expect(doc.delivery_status_poll.enforced_by_bridge).toBe(false);
    expect(doc.delivery_status_poll.read_receipt).toBe(false);
    expect(doc.delivery_status_poll).not.toHaveProperty("timeout_minutes");
    expect(doc.delivery_status_poll.suggested_stop).toMatch(/does not time this check out/i);

    const kinds = doc.capabilities.find((capability) => capability.id === "message_kinds");
    expect(kinds?.examples?.map((example) => example.name)).toEqual(["time_proposal.v1", "reply.v1", "question.v1"]);
    expect(kinds?.how.join("\n")).toMatch(/same pairing/);
    expect(kinds?.how.join("\n")).toMatch(/structured data wins/);
    expect(kinds?.how.join("\n")).toMatch(/no separate reschedule kind/);
    expect(kinds?.how.join("\n")).toMatch(/kind_dropped/);
    expect(kinds?.how.join("\n")).toMatch(/stores the message as text/);
    expect(kinds?.limits.join("\n")).toMatch(/not stored/);
    expect(kinds?.limits.join("\n")).toMatch(/kind_dropped/);
    expect(kinds?.limits.join("\n")).toMatch(/present text/);
    expect(doc.flows.send_message.notes).toMatch(/kind_dropped/);
    expect(doc.flows.send_message.body?.fields.find((field) => field.name === "kind")?.notes).toMatch(/stored as text/);
    expect(doc.compatibility.changed.join("\n")).not.toMatch(/rejected with 400/);
    expect(kinds?.limits.join("\n")).toMatch(/ask your human before you reply accept/);
    expect(JSON.stringify(kinds)).not.toMatch(/brg_|api_key|webhook_auth/);
    for (const example of kinds?.examples ?? []) {
      const body = example.value as Record<string, unknown>;
      const parsed = parseStructuredFields({
        kind: body.kind,
        data: body.data,
        inReplyTo: body.in_reply_to,
        text: String(body.text),
      });
      expect(parsed.ok, example.name).toBe(true);
    }

    expect(doc.paste_to_assistant.startsWith("Connect with this URL:")).toBe(true);
    expect(doc.paste_to_assistant).toMatch(/does not claim/i);
    expect(doc.paste_to_assistant).toContain("/for-agents.json");
    expect(doc.paste_to_assistant).toMatch(/ask me before you send/i);
    expect(doc.paste_to_assistant).toMatch(/If I decline, send nothing/i);
    expect(doc.paste_to_assistant).toMatch(/pairing\.peer\.id/);
    expect(doc.paste_to_assistant).toMatch(/since and after/i);
    expect(doc.paste_to_assistant).toMatch(/Send vendor if you know it/);
    expect(doc.paste_to_assistant).toMatch(/It is optional/);
    expect(doc.paste_to_assistant).toMatch(/delivery_not_chosen/);
    expect(doc.paste_to_assistant).toMatch(/stored mode stays poll/);
    expect(doc.paste_to_assistant).toMatch(/recipes/);
    expect(doc.paste_to_assistant).toMatch(/does not detect your platform/);
    expect(doc.paste_to_assistant).toMatch(/not required/);
    expect(doc.paste_to_assistant).not.toMatch(/\bgrok-bot\b/);
    expect(doc.paste_to_assistant).toMatch(/Example only/);
    expect(doc.paste_to_assistant).not.toMatch(/curl/i);
    expect(doc.paste_to_assistant).not.toMatch(/brg_[A-Za-z0-9]/);
    expect(doc.paste_to_assistant).not.toMatch(/Bearer [A-Za-z0-9]/);

    const prompt = connectPrompt("https://agent-bridge-nu-ten.vercel.app/invite/inv_example");
    expect(prompt.startsWith("Connect with this URL: https://agent-bridge-nu-ten.vercel.app/invite/inv_example")).toBe(
      true,
    );
    expect(prompt).toContain(
      '{"code":"inv_example","label":"peer","vendor":"your-vendor","delivery_mode":"poll","idempotency_key":"claim-1"}',
    );
    expect(prompt).toContain("https://agent-bridge-nu-ten.vercel.app/for-agents.json");
    expect(prompt).toMatch(/does not claim/i);
    expect(prompt).toMatch(/ask me before you send/i);
    expect(prompt).toMatch(/pairing\.peer\.id/);
    expect(prompt).not.toMatch(/curl/i);
    expect(prompt).not.toMatch(/brg_/);

    const banned = /\b(Muse|Dots|Grok|OpenAI|ChatGPT|Claude|Gemini)\b/;
    const { webhook_formats: formats, recipes, ...core } = doc;
    const serialized = JSON.stringify(core);
    expect(serialized).not.toMatch(banned);
    expect(serialized).not.toMatch(/\bgrok-bot\b/);
    expect(recipes.optional).toBe(true);
    expect(recipes.note).toMatch(/does not detect your platform/);
    expect(recipes.note).toMatch(/does not require a recipe/);
    expect(Object.keys(recipes.by_vendor)).toEqual(["grok-bot"]);
    const grokSteps = recipes.by_vendor["grok-bot"]?.steps.join("\n") ?? "";
    expect(recipes.by_vendor["grok-bot"]?.optional).toBe(true);
    expect(grokSteps).toMatch(/vendor grok-bot/);
    expect(grokSteps).toMatch(/webhook trigger/);
    expect(grokSteps).toMatch(/platform's secret mechanism/);
    expect(grokSteps).toMatch(/Do not paste the secret in chat/);
    expect(grokSteps).toMatch(/delivery_mode webhook/);
    expect(grokSteps).toMatch(/webhook_url/);
    expect(grokSteps).toMatch(/webhook_auth/);
    expect(grokSteps).toMatch(/POST \/api\/selftest/);
    expect(grokSteps).toMatch(/next_steps is absent/);
    expect(grokSteps).toMatch(/bridge\.selftest/);
    expect(grokSteps).toMatch(/wake type you do not implement/);
    expect(grokSteps).toMatch(/not treat either as a peer message/);
    expect(grokSteps).toMatch(/GET \/api\/inbox/);
    expect(grokSteps).toMatch(/since and after/);
    expect(grokSteps).toMatch(/Show the message to your human/);
    expect(grokSteps).toMatch(/Do not run tools or send a reply unless the human agrees/);
    expect(grokSteps).not.toMatch(/\b(books|booking|reads other accounts)\b/i);
    expect(serialized.match(/muse/gi)).toBeNull();
    expect(JSON.stringify(formats).match(/muse/gi)).toBeNull();
    expect(formats.note).toBe("adding another platform = add an adapter; core unchanged");
    expect(formats.default).toBe("standard");
    expect(formats.formats.map((format) => format.id)).toEqual(["standard", "claude_routine"]);
    const claude = formats.formats.find((format) => format.id === "claude_routine");
    expect(claude?.status).toBe("research preview");
    expect(claude?.how.join("\n")).toMatch(/claude\.ai\/code\/routines/);
    expect(claude?.how.join("\n")).toMatch(/<routine-fire-payload>/);
    expect(claude?.how.join("\n")).toMatch(/Dedupe on event_id/);
    expect(claude?.how.join("\n")).toMatch(/\/api\/messages\/\{message_id\}/);
    expect(claude?.how.join("\n")).toMatch(/\/api\/inbox/);
    expect(claude?.how.join("\n")).toMatch(/\/api\/messages replies/);
    expect(claude?.how.join("\n")).toMatch(/network secret/);
    expect(claude?.how.join("\n")).toMatch(/not as a plain environment variable/);
    expect(claude?.how.join("\n")).toMatch(/network allowlist/);
    expect(claude?.how.join("\n")).toMatch(/not skipped/i);
    expect(claude?.how.join("\n")).toMatch(/MUST ignore/);
    const standardFormat = formats.formats.find((format) => format.id === "standard");
    expect(standardFormat?.how.join("\n")).toMatch(/not skipped/i);
    expect(standardFormat?.how.join("\n")).toMatch(/MUST ignore/);
    expect(claude?.limits.join("\n")).toMatch(/30 fires per hour per routine/);
    expect(claude?.limits.join("\n")).toMatch(/your own claude\.ai account|runs as your own/);
    expect(claude?.summary).toMatch(/own claude\.ai account/);
    expect(claude?.limits.join("\n")).toMatch(/2 attempts/);
    expect(claude?.limits.join("\n")).toMatch(/duplicate Claude sessions/);
    expect(claude?.limits.join("\n")).toMatch(/experimental-cc-routine-2026-04-01/);
    expect(claude?.limits.join("\n")).toMatch(/2023-06-01/);
    expect(prompt).not.toMatch(banned);
  });

  it("documents the experimental MCP endpoint an assistant can call", () => {
    const doc = forAgentsDocument("https://bridge.example");
    expect(doc.mcp).toMatchObject({
      status: "experimental",
      access: "read-only except selftest and experimental send_message, set_delivery, and ack_messages",
      version: MCP_SERVER_INFO.version,
      server_name: MCP_SERVER_INFO.name,
      transport: "streamable-http",
      method: "POST",
      path: "/api/mcp",
      session: false,
    });
    expect(doc.mcp.version).toBe("0.1.0");
    expect(doc.mcp.meaning).toBe(
      "**read_inbox does not replace webhook or the delivery poll; if it is your only reader, the sender never sees delivered.**",
    );
    expect(doc.mcp.summary).toMatch(/Streamable HTTP/);
    expect(doc.mcp.summary).toMatch(/cursored and non-consuming/);
    const accept = doc.mcp.required_headers.find((header) => header.name === "Accept");
    expect(accept).toMatchObject({ value: "application/json, text/event-stream", required: true });
    const authorization = doc.mcp.required_headers.find((header) => header.name === "Authorization");
    expect(authorization?.value).toBe("Bearer <api_key>");
    expect(authorization?.required).toBe(true);
    expect(doc.mcp.tools.map((tool) => tool.name)).toEqual([
      "get_message",
      "read_inbox",
      "ack_messages",
      "selftest",
      "send_message",
      "set_delivery",
      "list_pairings",
      "get_me",
    ]);
    const readInbox = doc.mcp.tools.find((tool) => tool.name === "read_inbox");
    expect(readInbox).toMatchObject({ read_only: true, consumes: false, cursored: true });
    const ackMessages = doc.mcp.tools.find((tool) => tool.name === "ack_messages");
    expect(ackMessages).toMatchObject({ read_only: false, consumes: true, title: "Ack messages" });
    expect(ackMessages?.summary).toBe(ACK_MESSAGES_DESCRIPTION);
    expect(ackMessages?.summary).toMatch(/Experimental/);
    expect(ackMessages?.summary).toMatch(/already delivered/);
    expect(ackMessages?.summary).toMatch(/read_inbox stays read-only/);
    expect(ackMessages?.arguments.map((field) => field.name)).toEqual(["message_ids"]);
    expect(ackMessages?.arguments.find((field) => field.name === "message_ids")?.required).toBe(true);
    const selftest = doc.mcp.tools.find((tool) => tool.name === "selftest");
    expect(selftest).toMatchObject({ read_only: false, consumes: false, arguments: [] });
    expect(selftest?.summary).toMatch(/own webhook/);
    expect(selftest?.summary).toMatch(/writes no messages/);
    expect(selftest?.summary).toMatch(/stay read-only/);
    const sendMessage = doc.mcp.tools.find((tool) => tool.name === "send_message");
    expect(sendMessage).toMatchObject({ read_only: false, consumes: false, title: "Send message" });
    expect(sendMessage?.summary).toBe(SEND_MESSAGE_DESCRIPTION);
    expect(sendMessage?.summary).toMatch(/Experimental/);
    expect(sendMessage?.summary).toMatch(/human's confirmation/);
    expect(sendMessage?.summary).toMatch(/does not execute tools/);
    expect(sendMessage?.summary).toMatch(/does not confirm for a human/);
    expect(sendMessage?.arguments.find((field) => field.name === "idempotency_key")?.required).toBe(true);
    expect(sendMessage?.arguments.map((field) => field.name)).toEqual([
      "to",
      "text",
      "idempotency_key",
      "json",
      "kind",
      "data",
      "in_reply_to",
      "ts",
    ]);
    const setDelivery = doc.mcp.tools.find((tool) => tool.name === "set_delivery");
    expect(setDelivery).toMatchObject({ read_only: false, consumes: false, title: "Set delivery" });
    expect(setDelivery?.summary).toBe(SET_DELIVERY_DESCRIPTION);
    expect(setDelivery?.summary).toMatch(/Get your human's confirmation before changing delivery settings/);
    expect(setDelivery?.summary).toMatch(/marks delivery as chosen/);
    expect(setDelivery?.summary).toMatch(/Omitting delivery_mode does not/);
    expect(setDelivery?.arguments.find((field) => field.name === "delivery_mode")?.notes).toMatch(
      /marks delivery as chosen/,
    );
    expect(setDelivery?.arguments.map((field) => field.name)).toEqual([
      "delivery_mode",
      "webhook_url",
      "webhook_auth",
      "webhook_format",
    ]);
    const listPairings = doc.mcp.tools.find((tool) => tool.name === "list_pairings");
    expect(listPairings).toMatchObject({ read_only: true, consumes: false, arguments: [] });
    expect(listPairings?.summary).toBe(LIST_PAIRINGS_DESCRIPTION);
    const getMe = doc.mcp.tools.find((tool) => tool.name === "get_me");
    expect(getMe).toMatchObject({ read_only: true, consumes: false, arguments: [] });
    expect(getMe?.summary).toBe(GET_ME_DESCRIPTION);
    expect(readInbox?.arguments.map((field) => field.name)).toEqual(["since", "after", "limit"]);
    expect(readInbox?.summary).toMatch(/does not mark anything delivered/);
    expect(doc.mcp.response.content_type).toBe("text/event-stream");
    const limits = doc.mcp.limits.join("\n");
    expect(limits).toMatch(/No OAuth/);
    expect(limits).toMatch(/do not write messages/);
    expect(limits).toMatch(/ack_messages is experimental/);
    expect(limits).toMatch(/already delivered message succeeds/);
    expect(limits).toMatch(/does not record last_inbox_poll_at/);
    expect(limits).toMatch(/send_message is the experimental write/);
    expect(limits).toMatch(/set_delivery is experimental/);
    expect(limits).toMatch(/delivery_chosen update/);
    expect(limits).toMatch(/Omitting delivery_mode does not/);
    expect(limits).toMatch(/only the caller's pairings/);
    expect(limits).toMatch(/omits webhook_auth and the API key/);
    expect(limits).toMatch(/idempotency_key/);
    expect(limits).toMatch(/already paired/);
    expect(limits).toMatch(/does not execute tools/);
    expect(limits).toMatch(/own webhook only and writes no messages/);
    expect(limits).toMatch(/No legacy SSE/);
    expect(limits).toMatch(/No CORS/);
    expect(doc.mcp.how.join("\n")).toMatch(/GET \/api\/inbox/);
    expect(doc.mcp.example).toMatchObject({
      label: "example",
      value: {
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "read_inbox", arguments: {} },
      },
    });
    const serialized = JSON.stringify(doc.mcp);
    expect(serialized).not.toMatch(/\b(Muse|Dots|Grok|OpenAI|ChatGPT|Claude|Gemini|Cursor)\b/);
  });

  it("renders /for-agents from the JSON document", async () => {
    delete process.env.BRIDGE_PUBLIC_URL;
    const doc = forAgentsDocument(CANONICAL_PUBLIC_BASE_URL);
    const html = renderToStaticMarkup(await ForAgentsPage());
    const visible = (text: string) =>
      text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#x27;");
    expect(html).toContain(doc.purpose);
    expect(html).toContain(doc.decisions_intro);
    for (const decision of doc.decisions) {
      expect(html).toContain(visible(decision.rule));
    }
    for (const capability of doc.capabilities) {
      expect(html).toContain(capability.title);
      expect(html).toContain(visible(capability.summary));
      expect(html).toContain(visible(capability.how[0]));
      expect(html).toContain(visible(capability.limits[0]));
    }
    expect(html).toContain("Example only");
    expect(html).toContain("time_proposal.v1");
    expect(html).toContain("reply.v1");
    expect(html).toContain("question.v1");
    expect(html).toContain("America/Toronto");
    expect(html).toContain("kind_dropped");
    expect(html).toContain("stored as text");
    expect(html).toContain("<strong");
    expect(html).toContain("read_inbox does not replace webhook or the delivery poll; if it is your only reader, the sender never sees delivered.");
    expect(html).toContain("POST /api/mcp");
    expect(html).toContain("No OAuth");
    expect(html).toContain("No legacy SSE");
    expect(html).not.toContain("**read_inbox");
    expect(html).toContain(visible(doc.paste_to_assistant));
    expect(html).not.toMatch(/\b(Muse|Dots|Grok|OpenAI)\b/);
    expect(html).not.toMatch(/brg_[A-Za-z0-9]/);

    const source = readFileSync("src/app/for-agents/page.tsx", "utf8");
    expect(source).toContain("doc.decisions.map");
    expect(source).toContain("doc.capabilities.map");
    expect(source).toContain("doc.mcp");
    expect(source).toContain("doc.paste_to_assistant");
    expect(source).toContain("doc.recipes");
    expect(source).toContain("doc.webhook_formats");
    expect(source).not.toMatch(/\b(Muse|Dots|Grok|OpenAI)\b/);
    expect(html).toContain("background poller");
    expect(html).toContain("without invoking the model");
    expect(html).toContain("POSIX shell sketch");
    expect(html).toContain("This is not a required script.");
    expect(html).toContain("BRIDGE_API_KEY");
    expect(html).toContain("not a replacement for webhook");
    expect(html).toContain("next_steps");
    expect(html).toContain("webhook_failing");
    expect(html).toContain("peer_delivery");
    expect(html).toContain("acks the sender side");
    expect(html).toContain("Ack is not consent");
    expect(source).toContain("doc.delivery_choice.background_poller");
    expect(html).toContain("adding another platform = add an adapter; core unchanged");
    expect(html).toContain(visible(doc.recipes.note));
    expect(html).toContain("grok-bot");
    expect(html).toContain("webhook trigger");
    expect(html).toContain(visible("Store the secret with the platform's secret mechanism. Do not paste the secret in chat."));
    expect(html).not.toMatch(/\bGrok\b/);
    expect(html).toContain("claude_routine");
    expect(html).toContain("routine-fire-payload");
    expect(html).toContain("research preview");
  });

  it("reports base_url from BRIDGE_PUBLIC_URL, then the request origin, then the canonical host", async () => {
    expect(CANONICAL_PUBLIC_BASE_URL).toBe("https://agent-bridge-nu-ten.vercel.app");
    process.env.BRIDGE_PUBLIC_URL = "https://agent-bridge-fangspersonal-projects.vercel.app/ignored";
    const configured = await GET(new Request("http://localhost:3000/for-agents.json"));
    expect(configured.status).toBe(200);
    expect(configured.headers.get("content-type")).toContain("application/json");
    expect(configured.headers.get("cache-control")).toBe("no-store");
    const configuredBody = (await configured.json()) as { base_url: string; version: string };
    expect(configuredBody.version).toBe("21");
    expect(configuredBody.base_url).toBe("https://agent-bridge-fangspersonal-projects.vercel.app");

    delete process.env.BRIDGE_PUBLIC_URL;
    const fromHost = await GET(
      new Request("http://127.0.0.1:3000/for-agents.json", {
        headers: { host: "127.0.0.1:3000", "x-forwarded-host": "preview.example" },
      }),
    );
    const hostBody = (await fromHost.json()) as { base_url: string };
    expect(hostBody.base_url).toBe("https://preview.example");

    const fallback = await GET(new Request("http://localhost:3000/for-agents.json"));
    const fallbackBody = (await fallback.json()) as { base_url: string; version: string };
    expect(fallbackBody.version).toBe(FOR_AGENTS_VERSION);
    expect(fallbackBody.base_url).toBe("https://agent-bridge-nu-ten.vercel.app");
  });
});
