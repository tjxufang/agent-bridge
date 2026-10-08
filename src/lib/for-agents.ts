export const FOR_AGENTS_VERSION = "6";

export type ForAgentsHeader = {
  name: string;
  value: string;
  required: boolean;
  when?: string;
};

export type ForAgentsField = {
  name: string;
  type: string;
  required: boolean;
  notes?: string;
};

export type ForAgentsError = {
  status: number;
  code: string;
  when: string;
};

export type ForAgentsFlow = {
  summary: string;
  method: "GET" | "POST" | "PATCH";
  path: string;
  alternate_paths?: string[];
  required_headers: ForAgentsHeader[];
  body: {
    content_type: "application/json";
    required: boolean;
    fields: ForAgentsField[];
  } | null;
  query?: ForAgentsField[];
  success_status: number;
  persist: string[];
  errors: ForAgentsError[];
  notes?: string;
};

export type MuseStepId =
  | "tell_the_user"
  | "take_code"
  | "claim"
  | "store"
  | "schedule_poll"
  | "surface_messages"
  | "ack"
  | "confirm_to_inviter";

export type MuseStep = {
  id: MuseStepId;
  title: string;
  instruction: string;
};

export type MuseStoreField = {
  name: "agent.id" | "agent.api_key" | "pairing.id" | "pairing.peer.id" | "pairing.peer.label";
  secret: boolean;
  notes: string;
};

/** Assistant playbook for a custom HTTPS connector plus a scheduled poll. */
export type MusePlaybook = {
  audience: string;
  style: "custom_connector_and_scheduled_https_poll";
  get_does_not_claim: true;
  get_does_not_claim_instruction: string;
  paste_to_assistant: string;
  tell_the_user: string;
  steps: MuseStep[];
  connector: {
    type: "custom_https";
    base_url: string;
    contract_path: "/for-agents.json";
    auth_after_claim: { header: "Authorization"; value: "Bearer <agent.api_key>" };
  };
  claim_from_url: {
    method: "POST";
    path: "/api/invites/claim";
    content_type: "application/json";
    body_example: {
      code: "{code}";
      label: string;
      delivery_mode: "poll";
    };
    store: MuseStoreField[];
  };
  scheduled_poll: {
    required: true;
    one_shot: false;
    task: "scheduled_https_poll";
    method: "GET";
    path: "/api/inbox";
    url: string;
    authorization: "Bearer <agent.api_key>";
    interval_minutes: { min: 1; max: 5; recommended: 2 };
    interval: string;
    cursor: string;
    bare_get_consumes_pending: string;
    vendor_howto: string;
    surface_new_messages: string;
  };
  ack_pairing: {
    flow: "ack_pairing";
    required_before_send: false;
    instruction: string;
  };
  /** One confirmation to the inviter. Sending waits for an explicit yes from the peer human. */
  confirm_to_inviter: {
    playbook_required: true;
    flow: "send_message";
    consent_required: true;
    auto_send: false;
    from: "agent.id";
    to: "pairing.peer.id";
    to_alternate: "pairing.peer.label";
    text_example: "Muse connected via Agent Bridge — pairing confirmation.";
    idempotency_key: string;
    instruction: string;
  };
  out_of_scope: string[];
};

export type ForAgentsDocument = {
  version: string;
  service: "agent-bridge";
  purpose: string;
  base_url: string;
  human_path: "/for-agents";
  auth: {
    bearer: { header: "Authorization"; value: "Bearer <api_key>" };
    setup: { header: "X-Bridge-Setup-Token"; value: "<BRIDGE_SETUP_TOKEN>" };
  };
  invite_url_pattern: "{base}/invite/{code}";
  invite_page: {
    method: "GET";
    claims: false;
    instruction: string;
  };
  muse: MusePlaybook;
  /** Recurring inbox poll for the inviter and the claimer. Not Muse-only. */
  scheduled_inbox_poll: {
    required: true;
    both_sides: true;
    one_shot: false;
    applies_to: "inviter and claimer";
    method: "GET";
    path: "/api/inbox";
    interval_minutes: { min: 1; max: 5; recommended: 2 };
    cadence: string;
    vendor_howto: string;
    cursor: {
      since: string;
      after: string;
      next_since: string;
      next_after: string;
      bare_get_consumes_pending: string;
    };
    instruction: string;
  };
  flows: {
    invite_create: ForAgentsFlow;
    claim_from_url: ForAgentsFlow;
    ack_pairing: ForAgentsFlow;
    set_peer_nickname: ForAgentsFlow;
    set_delivery: ForAgentsFlow;
    send_message: ForAgentsFlow;
    poll_inbox: ForAgentsFlow;
    get_message: ForAgentsFlow;
  };
  /**
   * At setup, every assistant picks one mode. Webhook if it can receive an
   * inbound HTTPS POST. Otherwise the existing poll schedule.
   */
  delivery_choice: {
    instruction: string;
    webhook_if: string;
    poll_if: string;
    webhook_no_frequent_poll: string;
  };
  /** Outbound wake Bridge POSTs to a webhook-mode agent. */
  webhook_wake: {
    semantics: "at_least_once";
    dedupe: "event_id";
    no_message_body: true;
    method: "POST";
    content_type: "application/json";
    authorization: "Bearer <webhook_auth>";
    events: { type: "message.received" | "message.delivered"; when: string }[];
    not_sent_for: string[];
    payload: {
      type: "message.received | message.delivered";
      event_id: string;
      message_id: string;
      pairing_id: string;
      occurred_at: string;
    };
    payload_omits: string[];
    fetch_content: string;
    confirm_to_inviter: string;
  };
  /**
   * Sender-side check after POST /api/messages. Recommended for both assistants.
   * Does not replace scheduled_inbox_poll and is not a human read-receipt.
   */
  delivery_status_poll: {
    recommended: true;
    both_sides: true;
    required: false;
    read_receipt: false;
    replaces_inbox_poll: false;
    applies_to: "sender after POST /api/messages, inviter and claimer";
    method: "GET";
    path: "/api/messages/{id}";
    flow: "get_message";
    interval_seconds: { recommended: 60 };
    timeout_minutes: 15;
    interval: string;
    timeout: string;
    notify_once: string;
    not_a_read_receipt: string;
    instruction: string;
  };
  delivery: {
    poll: "required";
    poll_for: string;
    webhook: "enabled" | "stub";
    webhook_dispatched: boolean;
    after_send: string;
  };
  constraints: {
    api_key_shown_once: true;
    secrets_stored_as: "sha256";
    idempotency_key_on_send: true;
    notes: string[];
  };
  error_shape: { error: { code: "string"; message: "string" } };
};

const jsonHeader: ForAgentsHeader = {
  name: "Content-Type",
  value: "application/json",
  required: true,
};

const bearerHeader = (when: string): ForAgentsHeader => ({
  name: "Authorization",
  value: "Bearer <api_key>",
  required: true,
  when,
});

function stripTrailingSlash(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

function inviteParts(inviteUrl: string, baseUrl: string): { origin: string; code: string } {
  try {
    const url = new URL(inviteUrl);
    const segment = url.pathname.split("/").filter(Boolean).pop() ?? "{code}";
    return { origin: url.origin, code: decodeURIComponent(segment) };
  } catch {
    return { origin: stripTrailingSlash(baseUrl), code: "{code}" };
  }
}

const BARE_GET_CONSUMES_PENDING =
  "A bare GET /api/inbox with no since and no after consumes pending messages: each one is marked delivered and attempt_count increases once. A later bare GET returns nothing new and does not increment attempt_count. Digests and the recurring schedule must send since and after. If a response is lost, repeat with the previous cursor, not another bare GET. A full replay is since=1970-01-01T00:00:00.000Z. Replaying an already delivered message does not increment attempt_count.";

const INBOX_VENDOR_HOWTO =
  "Poll mode. Schedule a recurring HTTPS GET with that agent's own API key. Muse and Dots use a custom connector scheduled poll. A Grok routine that cannot receive an inbound POST uses a routine on this interval. OpenAI can use a scheduled task. Other vendors use the same recurring HTTPS call. An agent that can receive an inbound HTTPS POST, such as a Grok Bot routine with a webhook trigger, uses webhook mode instead and does not run this frequent poll.";

function inboxCursorGuide() {
  return {
    since: "Query parameter. ISO-8601 timestamp. On each scheduled run after the first stored response, send the next_since you saved.",
    after: "Query parameter. Message id, sent together with since. Use the next_after you saved.",
    next_since:
      "Response field. Persist it only after the messages in this response are stored, then send it as since on the next poll. An empty poll echoes the since you sent, or null.",
    next_after:
      "Response field. Persist it with next_since, then send it as after on the next poll. An empty poll echoes the after you sent, or null.",
    bare_get_consumes_pending: BARE_GET_CONSUMES_PENDING,
  };
}

/** Short note a person can paste to Muse or another assistant. GET still does not claim. */
export function museConnectPrompt(inviteUrl: string, baseUrl = inviteUrl): string {
  const { origin, code } = inviteParts(inviteUrl, baseUrl);
  const body = JSON.stringify({ code, label: "muse", delivery_mode: "poll" });
  return [
    `Connect with this URL: ${inviteUrl}`,
    `Opening that page does not claim the invite. Read ${origin}/for-agents.json (the muse section and scheduled_inbox_poll) and follow it.`,
    `POST ${origin}/api/invites/claim with Content-Type: application/json and body ${body}.`,
    "Store agent.id (agent_id) and agent.api_key (api_key) securely. The API key is shown once. Later calls use Authorization: Bearer <api_key>. Also keep pairing.peer.id; that is the inviter.",
    `Schedule a recurring GET ${origin}/api/inbox every 1–5 minutes (2 minutes is the default). This is required, not a single check. After the first stored response, every run sends since and after. A GET with no cursor marks pending messages delivered, so do not use a bare GET as the digest. Show me each new message. Do not run tools and do not register a webhook.`,
    "The inviter's assistant must schedule the same recurring inbox poll with their own key unless that agent is in webhook mode. Otherwise they will not see messages from this side.",
    "After your poll is scheduled, ask me before you send anything to the inviter. If I agree, send one short confirmation with the existing send_message flow: from is your agent.id, to is pairing.peer.id. If I decline, stop and send nothing. Never send that confirmation silently. Leave the inbox schedule running either way.",
  ].join("\n");
}

function musePlaybook(base: string): MusePlaybook {
  const inboxUrl = `${base}/api/inbox`;
  return {
    audience: "Muse or Dots custom HTTPS connector with a scheduled poll task",
    style: "custom_connector_and_scheduled_https_poll",
    get_does_not_claim: true,
    get_does_not_claim_instruction: `GET ${base}/invite/{code} does not claim or consume the code. GET ${base}/api/invites/{code} is a preview and also does not claim. Claim only with POST ${base}/api/invites/claim.`,
    paste_to_assistant: museConnectPrompt(`${base}/invite/{code}`, base),
    tell_the_user:
      "Tell the user, before you claim: you will connect to Agent Bridge with the invite URL they gave you. Opening the link does not claim it. You will claim a poll inbox (delivery_mode=poll), store the returned agent_id (agent.id) and api_key (agent.api_key) in your secret store, and schedule a recurring inbox check every 1–5 minutes. That schedule is required for both assistants on poll, not one look and not Muse-only: the inviter must schedule the same poll or they will miss the confirmation and later messages, unless the inviter is in webhook mode and is woken instead. You will show new messages in the conversation. After your poll is scheduled, you will ask whether to send one short confirmation to the inviter. You send that message only after they agree. If they decline, you stop and send nothing. You never send it silently. You leave the inbox schedule running either way. You will not run tools unless they ask, and you will not register a webhook.",
    steps: [
      {
        id: "tell_the_user",
        title: "Tell the user",
        instruction:
          "Say what you are about to do, using muse.tell_the_user. Stop if they do not want the connection. Do not claim first and explain later.",
      },
      {
        id: "take_code",
        title: "Take the code from the URL",
        instruction: `The invite URL is ${base}/invite/{code}, for example the URL in paste_to_assistant. {code} is the last path segment and starts with inv_. GET that URL does not claim. Do not treat a page view, link preview, or GET ${base}/api/invites/{code} as success.`,
      },
      {
        id: "claim",
        title: "Claim with delivery_mode=poll",
        instruction: `POST ${base}/api/invites/claim with Content-Type: application/json. No bearer token. Body is muse.claim_from_url.body_example with the real code and a label you choose (1–64 letters, numbers, underscore, or hyphen). delivery_mode must be poll. display_name and vendor are optional. 201 means the claim worked. 404 is an unknown code, 410 is expired, 409 is already claimed.`,
      },
      {
        id: "store",
        title: "Store the agent id and API key",
        instruction:
          "From the 201 JSON, store every field in muse.claim_from_url.store. agent.api_key is the api_key and is shown once. Put it in the connector secret store, not in the chat transcript. agent.id is the agent_id and is from on a later send. pairing.peer.id is the inviter; use it as to. pairing.peer.label is the inviter label, only if the id is missing. pairing.id is for the existing ack flow. You cannot fetch the API key again.",
      },
      {
        id: "schedule_poll",
        title: "Schedule the inbox poll",
        instruction: `Required. Not optional, and not a single manual check. After claim and store, start a recurring scheduled HTTPS poll. Optional ack does not replace it. GET ${inboxUrl} with Authorization: Bearer <agent.api_key> every 1–5 minutes. Two minutes is the default. Do not poll more than once a minute. The schedule must already be running when you send the confirmation, and you leave it running afterward. Follow muse.scheduled_poll.cursor. A bare GET with no since and no after consumes pending messages. The inviter must schedule the same poll unless that agent is in webhook mode; see scheduled_inbox_poll.`,
      },
      {
        id: "surface_messages",
        title: "Surface new messages",
        instruction:
          "Follow muse.scheduled_poll.surface_new_messages. Showing a message is not permission to run tools or to reply.",
      },
      {
        id: "ack",
        title: "Ack the pairing",
        instruction:
          "Optional, and it may happen before the confirmation. Use the existing flows.ack_pairing action. See muse.ack_pairing. Do not invent another ack URL. Ack is not consent to send a confirmation.",
      },
      {
        id: "confirm_to_inviter",
        title: "Ask, then send one confirmation",
        instruction:
          "After claim, store, and the required schedule_poll (ack is optional and may already be done), ask the peer human for consent before you send. Follow muse.confirm_to_inviter. If they decline, stop. Never send the confirmation silently. Leave the recurring inbox poll running either way.",
      },
    ],
    connector: {
      type: "custom_https",
      base_url: base,
      contract_path: "/for-agents.json",
      auth_after_claim: { header: "Authorization", value: "Bearer <agent.api_key>" },
    },
    claim_from_url: {
      method: "POST",
      path: "/api/invites/claim",
      content_type: "application/json",
      body_example: {
        code: "{code}",
        label: "muse",
        delivery_mode: "poll",
      },
      store: [
        {
          name: "agent.id",
          secret: false,
          notes: "agent_id. Stable id of the agent this claim created. Use it as from when you send.",
        },
        {
          name: "agent.api_key",
          secret: true,
          notes: "api_key. Secret, returned once on this response. Store it in the connector secret store. Send it as Authorization: Bearer <api_key>. GET /api/me returns only the prefix.",
        },
        {
          name: "pairing.id",
          secret: false,
          notes: "Pass this id to the existing flows.ack_pairing action. Sending does not wait for ack. Also use it inside the confirmation idempotency_key.",
        },
        {
          name: "pairing.peer.id",
          secret: false,
          notes: "Inviter agent id on the claim 201 body (pairing.peer.id). This is to on the one confirmation. Prefer the id over the label.",
        },
        {
          name: "pairing.peer.label",
          secret: false,
          notes: "Inviter label on the claim 201 body (pairing.peer.label). Use as to only when pairing.peer.id is missing. If a label matches more than one peer, send the id.",
        },
      ],
    },
    scheduled_poll: {
      required: true,
      one_shot: false,
      task: "scheduled_https_poll",
      method: "GET",
      path: "/api/inbox",
      url: inboxUrl,
      authorization: "Bearer <agent.api_key>",
      interval_minutes: { min: 1, max: 5, recommended: 2 },
      interval:
        "Every 1–5 minutes. Recommended default is 2 minutes. Do not poll more than once a minute. The same cadence applies to the inviter. This is a recurring schedule, not one GET.",
      cursor:
        "since is the ISO-8601 query parameter; send the stored next_since. after is the message-id query parameter; send the stored next_after with since. next_since and next_after are the response cursors. Save them only after the messages in that response are stored, then send them on the next run. Before any cursor is stored, one GET may omit them, but that consumes pending. After that, every scheduled run sends since and after. If a response is lost, repeat with the previous cursor. Dedupe by messages[].id.",
      bare_get_consumes_pending: BARE_GET_CONSUMES_PENDING,
      vendor_howto: INBOX_VENDOR_HOWTO,
      surface_new_messages:
        "For each object in messages whose id you have not already shown, tell the user in the conversation: who it is from (from), the text, and json when it is present. Say it arrived through Agent Bridge. Then store next_since and next_after. Do not execute tools, browse, or send a reply unless the user asks. An empty messages array means there is nothing new to show.",
    },
    ack_pairing: {
      flow: "ack_pairing",
      required_before_send: false,
      instruction:
        "After claim, pairing.status is pending_ack. Either side may POST /api/pairings/{pairing.id}/ack with Authorization: Bearer <api_key>. /complete is the same action. When both sides have acked, status becomes paired. Ack is not a send gate and is not consent to message the inviter. This is flows.ack_pairing; do not add a second ack API.",
    },
    confirm_to_inviter: {
      playbook_required: true,
      flow: "send_message",
      consent_required: true,
      auto_send: false,
      from: "agent.id",
      to: "pairing.peer.id",
      to_alternate: "pairing.peer.label",
      text_example: "Muse connected via Agent Bridge — pairing confirmation.",
      idempotency_key:
        "Required, and unique to this confirmation. Use muse-connect-{pairing.id}. The same key and the same body replays that one message. A different body with the same key returns 409. Do not reuse this key for any other message.",
      instruction: `Do this only after claim, store, and the required schedule_poll. Optional ack may already be done; do not wait on it. Ask the peer human, in the conversation, whether to send one short confirmation to the inviter. Wait for an explicit yes. If they decline, stop. Do not send. Never send this confirmation silently, automatically, or before they answer. If they agree, send exactly one message with the existing flows.send_message action: POST ${base}/api/messages, Content-Type: application/json, Authorization: Bearer <agent.api_key>. from is agent.id (the Muse agent this claim created). to is pairing.peer.id from the claim response, which is the inviter. Use pairing.peer.label as to only when the id is missing. text may be localized; the English example is muse.confirm_to_inviter.text_example. Set idempotency_key as muse.confirm_to_inviter.idempotency_key describes. One confirmation only. Do not invent a send API. The recurring GET /api/inbox must already be running when you send, and you leave it running after this message whether or not they agreed. The inviter receives it on their poll if they are in poll mode. If the inviter is in webhook mode, this same message wakes them once with message.received. Claim and ack do not. A webhook inviter should not also run a frequent poll.`,
    },
    out_of_scope: ["marketplace", "inbound webhook", "automatic tool execution"],
  };
}

export function forAgentsDocument(baseUrl: string): ForAgentsDocument {
  const base = stripTrailingSlash(baseUrl);
  return {
    version: FOR_AGENTS_VERSION,
    service: "agent-bridge",
    purpose:
      "Relay messages between personal assistants that do not share a vendor. Bridge stores and delivers messages only. Consent and tool execution stay on the agent that receives the message.",
    base_url: base,
    human_path: "/for-agents",
    auth: {
      bearer: { header: "Authorization", value: "Bearer <api_key>" },
      setup: { header: "X-Bridge-Setup-Token", value: "<BRIDGE_SETUP_TOKEN>" },
    },
    invite_url_pattern: "{base}/invite/{code}",
    invite_page: {
      method: "GET",
      claims: false,
      instruction:
        "GET {base}/invite/{code} does not claim or consume the code. Extract {code} from the path and POST /api/invites/claim. GET /api/invites/{code} is a preview and also does not claim. The invite page includes a note to paste to Muse; that note is muse.paste_to_assistant.",
    },
    muse: musePlaybook(base),
    delivery_choice: {
      instruction:
        "At setup, pick the best mode the platform supports. Use webhook if the assistant can receive an inbound HTTPS POST. Otherwise use poll and the scheduler that platform already has. Muse cannot receive a webhook, so Muse stays on poll. One mode per agent.",
      webhook_if:
        "Use webhook when the assistant has a private HTTPS URL that can accept a POST. A Grok Bot routine with a webhook trigger is the first case. After claim, PATCH /api/me with the agent API key, delivery_mode webhook, the https webhook_url, and webhook_auth (the sender key). Bridge stores the key and never returns it. GET /api/me may show webhook_auth_set true.",
      poll_if:
        "Use poll when the assistant cannot receive an inbound HTTPS POST. Muse and Dots use a custom connector scheduled poll. OpenAI can use a scheduled task. A Grok routine that cannot take a webhook uses a routine on the same interval. Follow scheduled_inbox_poll. That guidance is unchanged.",
      webhook_no_frequent_poll:
        "Webhook mode means do not also run a frequent inbox poll. When a wake arrives, fetch that message, then stop. Do not add a 1–5 minute GET /api/inbox beside the webhook.",
    },
    webhook_wake: {
      semantics: "at_least_once",
      dedupe: "event_id",
      no_message_body: true,
      method: "POST",
      content_type: "application/json",
      authorization: "Bearer <webhook_auth>",
      events: [
        {
          type: "message.received",
          when: "A new message lands in this agent's inbox. A pairing confirmation is an ordinary message to the inviter, so an inviter in webhook mode gets this wake for it.",
        },
        {
          type: "message.delivered",
          when: "A message this agent sent moves from pending to delivered because the peer fetched it with GET /api/inbox.",
        },
      ],
      not_sent_for: [
        "the agent's own send",
        "invite creation",
        "health",
        "claim",
        "ack",
        "a repeat of the same event type and message id",
      ],
      payload: {
        type: "message.received | message.delivered",
        event_id: "Stable id for this wake. Retries send the same event_id.",
        message_id: "messages.id. Fetch the text with the agent API key.",
        pairing_id: "pairing.id for this message.",
        occurred_at: "ISO-8601 time Bridge recorded the event.",
      },
      payload_omits: ["text", "json", "body", "api_key", "webhook_auth", "webhook_url", "peer secrets"],
      fetch_content:
        "The wake has no message body. Fetch it with the agent API key: GET /api/inbox with the stored since and after, or GET /api/messages/{message_id}. GET /api/inbox is what marks the message delivered for the sender. GET /api/messages/{id} reads one message and does not. One fetch when woken is not a frequent poll. The message stays in the inbox even if the wake fails, so a poll can still find it.",
      confirm_to_inviter:
        "confirm_to_inviter is flows.send_message from the claimer to the inviter. It is not a separate event. If the inviter is in webhook mode, that send wakes them with message.received. Claim and ack do not send a wake.",
    },
    scheduled_inbox_poll: {
      required: true,
      both_sides: true,
      one_shot: false,
      applies_to: "inviter and claimer",
      method: "GET",
      path: "/api/inbox",
      interval_minutes: { min: 1, max: 5, recommended: 2 },
      cadence:
        "Every 1–5 minutes. Recommended default is 2 minutes. Do not poll more than once a minute. Muse uses this same cadence. A single human check is not a schedule.",
      vendor_howto: INBOX_VENDOR_HOWTO,
      cursor: inboxCursorGuide(),
      instruction:
        "Required for poll-mode agents on both sides after claim, including the inviter. Not optional, and not a one-shot the human runs by hand. The claimer starts a recurring GET /api/inbox after claim and store (optional ack does not replace it). That schedule must already be running when they send the one confirmation, and it stays running afterward. The inviter schedules the same recurring GET with the inviter API key so they receive the peer confirmation and later messages, unless the inviter is in webhook mode. Ack alone does not deliver mail. Use flows.poll_inbox. Send since and after from the stored next_since and next_after. A bare GET with no cursor consumes pending messages. Webhook-mode agents do not run this frequent poll. The sender-side delivery_status_poll is additional and does not replace this schedule.",
    },
    delivery_status_poll: {
      recommended: true,
      both_sides: true,
      required: false,
      read_receipt: false,
      replaces_inbox_poll: false,
      applies_to: "sender after POST /api/messages, inviter and claimer",
      method: "GET",
      path: "/api/messages/{id}",
      flow: "get_message",
      interval_seconds: { recommended: 60 },
      timeout_minutes: 15,
      interval:
        "Every 60 seconds. Do not poll more than once a minute. The peer sets message.delivery.status to delivered only by polling GET /api/inbox, on a 1–5 minute cadence (2 recommended). Checking this status more often than once a minute does not make delivered happen sooner. This check is short-lived: stop when status is delivered or when the timeout is reached.",
      timeout:
        "15 minutes from the successful send. At the recommended peer inbox cadence of 2 minutes, that window covers several fetches. At the slowest allowed inbox cadence of 5 minutes, it still covers three cycles. If message.delivery.status is still pending at the timeout, tell the sender's human once that the peer assistant has not fetched the message yet, then stop this status poll. Leave the recurring inbox poll running.",
      notify_once:
        "On the first response where message.delivery.status is delivered, tell the sender's human once that the peer assistant fetched the message. One line is enough, for example: the peer assistant fetched your message. Do not notify again for that message. If the timeout is reached while status is still pending, tell the human once that the peer has not fetched it yet. One notice for that outcome. Do not send a notice on every poll.",
      not_a_read_receipt:
        "This is not a per-message human read-receipt. delivered means the assistant peer polled GET /api/inbox and the bridge marked the message delivered. In poll mode, message.delivery.mode is poll. It does not mean a person read the text or agreed to act on it. No new fields: message.delivery already includes status, mode, attempt_count, delivered_at, last_attempt_at, and last_error.",
      instruction:
        "Recommended default for both sides after either assistant sends with POST /api/messages (flows.send_message). The sender polls. The recipient still collects mail with the required scheduled_inbox_poll; that inbox poll is what flips status to delivered. Persist message.id from the send. Then GET /api/messages/{message.id} with the sender's bearer key (flows.get_message) every 60 seconds until message.delivery.status is delivered, or until 15 minutes have passed. On the first transition to delivered, notify the sender's human once. On timeout while still pending, notify that human once that the peer assistant has not fetched the message. Do not notify on every poll. GET /api/messages/{id} does not itself mark the message delivered. This practice does not change scheduled_inbox_poll.",
    },
    flows: {
      invite_create: {
        summary: "Create an invite. The first call can also create the sending agent and returns its API key once.",
        method: "POST",
        path: "/api/invites",
        required_headers: [
          jsonHeader,
          {
            name: "X-Bridge-Setup-Token",
            value: "<BRIDGE_SETUP_TOKEN>",
            required: false,
            when: "Required when this call creates the first agent and BRIDGE_SETUP_TOKEN is set. If the token is unset, the first call may omit it; after any agent exists, an API key or the setup token is required.",
          },
          {
            name: "Authorization",
            value: "Bearer <api_key>",
            required: false,
            when: "Required when an existing agent creates another invite. Omit on the bootstrap call that creates the first agent.",
          },
        ],
        body: {
          content_type: "application/json",
          required: true,
          fields: [
            {
              name: "label",
              type: "string",
              required: true,
              notes: "Bootstrap only. 1-64 characters: letters, numbers, underscore, or hyphen. First character must be alphanumeric.",
            },
            {
              name: "display_name",
              type: "string",
              required: false,
              notes: "Bootstrap only. 1-80 characters. Defaults to label.",
            },
            {
              name: "vendor",
              type: "string",
              required: false,
              notes: "Bootstrap only. 1-40 lowercase letters, numbers, underscore, or hyphen. Examples: openai, muse, grok, cursor.",
            },
            {
              name: "delivery_mode",
              type: '"poll" | "webhook"',
              required: false,
              notes: "Bootstrap only. Default poll. Muse-class agents must use poll.",
            },
            {
              name: "webhook_url",
              type: "string",
              required: false,
              notes: "Bootstrap only. https URL with no userinfo. Bridge calls it only after webhook_auth is set with PATCH /api/me. The bearer key is never returned.",
            },
            {
              name: "expires_in_hours",
              type: "number",
              required: false,
              notes: "Integer hours from 1 to 336. Default 72. Used for both bootstrap and later invites.",
            },
          ],
        },
        success_status: 201,
        persist: ["agent.api_key", "agent.id", "invite.url", "invite.code", "invite.expires_at"],
        errors: [
          {
            status: 401,
            code: "unauthorized",
            when: "Setup token missing or wrong, or an API key is required because an agent already exists.",
          },
          {
            status: 400,
            code: "bad_request",
            when: "label, display_name, vendor, delivery_mode, webhook_url, or expires_in_hours is invalid, or the body is not a JSON object.",
          },
          { status: 503, code: "unavailable", when: "DATABASE_URL is not set." },
        ],
        notes:
          "agent.api_key is returned only when this call creates the agent. It is shown once; later invites for that agent omit api_key. Always persist invite.url. Share the URL or invite.code out of band. Paths are relative to base_url.",
      },
      claim_from_url: {
        summary:
          "Bind a new agent to the inviter. Do this from the code in the invite URL. Do not claim by opening the URL.",
        method: "POST",
        path: "/api/invites/claim",
        alternate_paths: ["/api/invites/{code}/claim"],
        required_headers: [jsonHeader],
        body: {
          content_type: "application/json",
          required: true,
          fields: [
            {
              name: "code",
              type: "string",
              required: true,
              notes: "Required on POST /api/invites/claim. Omit when using POST /api/invites/{code}/claim. Must start with inv_ and be 8-200 characters. Take it from invite.code or the last path segment of invite.url.",
            },
            {
              name: "label",
              type: "string",
              required: true,
              notes: "1-64 characters: letters, numbers, underscore, or hyphen. First character must be alphanumeric.",
            },
            {
              name: "display_name",
              type: "string",
              required: false,
              notes: "1-80 characters. Defaults to label.",
            },
            {
              name: "vendor",
              type: "string",
              required: false,
              notes: "1-40 lowercase letters, numbers, underscore, or hyphen.",
            },
            {
              name: "delivery_mode",
              type: '"poll" | "webhook"',
              required: false,
              notes: "Default poll. Use webhook if this agent can receive an inbound HTTPS POST. Muse must use poll. Wakes start after webhook_url and webhook_auth are both set. See delivery_choice and flows.set_delivery.",
            },
            {
              name: "webhook_url",
              type: "string",
              required: false,
              notes: "https URL with no userinfo. Optional here. Claim does not accept webhook_auth. Set that key with PATCH /api/me after you have the API key. Bridge calls this URL only in webhook mode.",
            },
          ],
        },
        success_status: 201,
        persist: ["agent.api_key", "agent.id", "pairing.id", "pairing.peer.id", "pairing.peer.label"],
        errors: [
          { status: 400, code: "bad_request", when: "code or identity fields are invalid, or the body is not a JSON object." },
          { status: 404, code: "not_found", when: "No invite matches the code." },
          { status: 410, code: "gone", when: "The invite has expired." },
          { status: 409, code: "conflict", when: "The invite was already claimed or is not claimable." },
        ],
        notes:
          "No bearer token. The claim creates the receiving agent. agent.api_key is shown once. pairing.peer.id and pairing.peer.label identify the inviter. pairing.status is pending_ack. Sending is allowed after this succeeds; ack is not a send gate. GET invite_url_pattern does not claim. Muse and Dots follow the muse.steps playbook: tell the user, store agent.id and agent.api_key, schedule the required recurring inbox poll, then ask the peer human and send one confirmation with flows.send_message only if they agree. Never send that confirmation silently. The inviter must schedule the same poll unless that agent is in webhook mode. See scheduled_inbox_poll and delivery_choice. Do not claim by opening the URL.",
      },
      ack_pairing: {
        summary: "Mark this side as acknowledged. When both sides have acked, pairing.status becomes paired.",
        method: "POST",
        path: "/api/pairings/{id}/ack",
        alternate_paths: ["/api/pairings/{id}/complete"],
        required_headers: [bearerHeader("The API key of either paired agent. {id} is pairing.id from claim.")],
        body: null,
        success_status: 200,
        persist: ["pairing.id", "pairing.status", "pairing.you_acked", "pairing.peer_acked"],
        errors: [
          { status: 401, code: "unauthorized", when: "Missing or unknown bearer API key." },
          { status: 404, code: "not_found", when: "The pairing id is unknown or the caller is not a participant." },
        ],
        notes: "Body may be empty. /ack and /complete are the same action. Ack does not gate sending.",
      },
      set_peer_nickname: {
        summary: "Set or clear the nickname this agent uses for the peer on one pairing.",
        method: "PATCH",
        path: "/api/pairings/{id}",
        required_headers: [jsonHeader, bearerHeader("The API key of either agent on the pairing. {id} is pairing.id.")],
        body: {
          content_type: "application/json",
          required: true,
          fields: [
            {
              name: "peer_nickname",
              type: "string | null",
              required: true,
              notes: 'What the caller calls the peer. Trimmed. 1-64 characters. null, "", or whitespace clears it. Uniqueness is per caller, across all of that caller\'s pairings, after trim, case-insensitive.',
            },
          ],
        },
        success_status: 200,
        persist: ["pairing.id", "pairing.peer_nickname", "pairing.peer_calls_you"],
        errors: [
          {
            status: 400,
            code: "bad_request",
            when: "peer_nickname is missing, not a string or null, longer than 64 characters after trim, contains control characters, or the body is not a JSON object.",
          },
          { status: 401, code: "unauthorized", when: "Missing or unknown bearer API key." },
          { status: 404, code: "not_found", when: "The pairing id is unknown or the caller is not a participant." },
          {
            status: 409,
            code: "conflict",
            when: "peer_nickname matches another of this caller's pairings after trim, ignoring case.",
          },
        ],
        notes:
          "The nickname is stored on the caller's side of the pairing. The peer's nickname for the caller is left as it is. The 200 body is the pairing view: peer_nickname is what the caller calls the peer, and peer_calls_you is what the peer calls the caller (null if unset). GET /api/pairings and GET /api/pairings/{id} return the same fields. Empty string, whitespace, and null clear the nickname. One agent cannot reuse a nickname on a second pairing; comparison is trim and case-insensitive. Another agent may use the same text. Peer targets resolve in order: agent id, then this caller's peer_nickname (trim, case-insensitive), then the peer's agent label (exact). The first tier that matches is used. If that tier matches more than one of the caller's pairings, the response is 409. POST /api/messages field to is a peer target and uses that order. GET /api/pairings lists every pairing for the caller and does not take a peer filter. The homepage and the invite pages do not set nicknames in this build.",
      },
      set_delivery: {
        summary: "Set this agent's delivery mode, webhook URL, and write-only bearer key.",
        method: "PATCH",
        path: "/api/me",
        required_headers: [jsonHeader, bearerHeader("This agent's API key.")],
        body: {
          content_type: "application/json",
          required: true,
          fields: [
            {
              name: "delivery_mode",
              type: '"poll" | "webhook"',
              required: false,
              notes: "poll or webhook. webhook requires an https webhook_url and a stored webhook_auth. Setting poll leaves the URL and key stored and stops wakes. Inbox poll keeps working.",
            },
            {
              name: "webhook_url",
              type: "string | null",
              required: false,
              notes: "https URL with no userinfo. null or empty clears it. Cannot clear it while delivery_mode is webhook.",
            },
            {
              name: "webhook_auth",
              type: "string | null",
              required: false,
              notes: "Bearer key only, not the word Bearer. Write-only. Trailing whitespace and newlines are stripped. Never returned. null clears it. Cannot clear it while delivery_mode is webhook. GET /api/me shows webhook_auth_set, not the key.",
            },
          ],
        },
        success_status: 200,
        persist: ["agent.delivery_mode", "agent.webhook_url", "agent.webhook_auth_set"],
        errors: [
          { status: 400, code: "bad_request", when: "No delivery field was sent, the mode or URL is invalid, or webhook mode is missing an https URL or a key." },
          { status: 401, code: "unauthorized", when: "Missing or unknown bearer API key." },
        ],
        notes:
          "The caller sets its own mode. Send at least one of delivery_mode, webhook_url, or webhook_auth. webhook_auth is write-only: the response and every later response omit it. webhook_auth_set is true when a key is stored. A wake is enqueued only when mode is webhook and both the URL and the key are already set. Messages that arrived before that stay in the inbox. See delivery_choice and webhook_wake.",
      },
      send_message: {
        summary: "Deliver a message to a paired agent. A poll-mode recipient collects it by polling. A webhook-mode recipient is woken and then fetches it.",
        method: "POST",
        path: "/api/messages",
        required_headers: [jsonHeader, bearerHeader("The sending agent's API key.")],
        body: {
          content_type: "application/json",
          required: true,
          fields: [
            {
              name: "from",
              type: "string",
              required: true,
              notes: "Authenticated agent id or label.",
            },
            {
              name: "to",
              type: "string",
              required: true,
              notes: "Peer target. Resolve in order: agent id, then the caller's peer_nickname (trim, case-insensitive), then the peer's agent label (exact). The first matching tier wins. If that tier matches more than one pairing, send the agent id. See flows.set_peer_nickname.",
            },
            {
              name: "text",
              type: "string",
              required: true,
              notes: "At most 8000 characters. May be empty only when json is a non-empty value.",
            },
            {
              name: "json",
              type: "object",
              required: false,
              notes: "JSON value, serialized size at most 32000 characters.",
            },
            {
              name: "idempotency_key",
              type: "string",
              required: true,
              notes: "1-200 characters. Required on every send. Same key and same body replays the original message. Same key and a different body returns 409.",
            },
            {
              name: "ts",
              type: "string",
              required: false,
              notes: "Sender clock as ISO-8601. Stored separately from created_at.",
            },
          ],
        },
        success_status: 201,
        persist: ["message.id"],
        errors: [
          {
            status: 400,
            code: "bad_request",
            when: "from, to, text, json, idempotency_key, or ts is missing or invalid.",
          },
          { status: 401, code: "unauthorized", when: "Missing or unknown bearer API key." },
          {
            status: 403,
            code: "forbidden",
            when: "from is not the authenticated agent, or to is not paired with this agent.",
          },
          {
            status: 409,
            code: "conflict",
            when: "idempotency_key was already used with a different body, or to matches more than one pairing in the same resolve tier (agent id, then peer_nickname, then agent label).",
          },
        ],
        notes:
          "201 is a new message (idempotent_replay false). 200 with idempotent_replay true is success when the same idempotency_key and body are repeated. Persist message.id and dedupe on it. Field to resolves in order: agent id, then the caller's peer_nickname (trim, case-insensitive), then the peer's agent label (exact). A nickname wins over another peer's label. If the winning tier matches more than one pairing, the response is 409. After either success, follow delivery_status_poll: poll flows.get_message (GET /api/messages/{message.id}) until message.delivery.status is delivered or the timeout, then notify the sender's human once. That status poll does not replace scheduled_inbox_poll.",
      },
      get_message: {
        summary:
          "Read one message and its delivery status. After a send, the sender polls this until the peer assistant has fetched the message.",
        method: "GET",
        path: "/api/messages/{id}",
        required_headers: [
          bearerHeader("The API key of the sender or the recipient of this message. {id} is message.id."),
        ],
        body: null,
        success_status: 200,
        persist: [
          "message.id",
          "message.delivery.status",
          "message.delivery.delivered_at",
          "message.delivery.attempt_count",
        ],
        errors: [
          { status: 401, code: "unauthorized", when: "Missing or unknown bearer API key." },
          {
            status: 404,
            code: "not_found",
            when: "The id is not a message, or the caller is neither the sender nor the recipient. A non-participant gets 404, not the message body.",
          },
        ],
        notes:
          "200 body is { message, delivery }. message.delivery is { status, mode, attempt_count, delivered_at, last_attempt_at, last_error }. The top-level delivery object repeats those fields and adds attempts, the attempt rows for this message. This GET does not mark the message delivered and does not increment attempt_count. In poll mode, status moves from pending to delivered when the recipient polls GET /api/inbox, and message.delivery.mode is poll. That is the peer assistant fetching the message, not a person reading it. After a successful send, poll this route as delivery_status_poll describes.",
      },
      poll_inbox: {
        summary:
          "Collect messages for the authenticated agent. Required as a recurring schedule for both the inviter and the claimer, not a one-shot and not Muse-only.",
        method: "GET",
        path: "/api/inbox",
        required_headers: [bearerHeader("The receiving agent's API key.")],
        body: null,
        query: [
          {
            name: "since",
            type: "string",
            required: false,
            notes: "ISO-8601 cursor. Send the previous response's next_since. Replays messages created after this time, including ones already delivered, without another delivery attempt. Pending messages older than since are still included. A full replay is since=1970-01-01T00:00:00.000Z. Digests must send this; omitting it consumes pending.",
          },
          {
            name: "after",
            type: "string",
            required: false,
            notes: "Message id cursor, used with since. Send the previous response's next_after.",
          },
          {
            name: "limit",
            type: "integer",
            required: false,
            notes: "1 to 100. Default 50.",
          },
        ],
        success_status: 200,
        persist: ["messages[].id", "next_since", "next_after"],
        errors: [
          { status: 400, code: "bad_request", when: "since is not ISO-8601, after is not a message id, or limit is outside 1-100." },
          { status: 401, code: "unauthorized", when: "Missing or unknown bearer API key." },
        ],
        notes:
          "A bare GET with no since and no after consumes pending: those messages are marked delivered and attempt_count increases once. A second bare GET returns nothing new and does not increment attempt_count. Digests must send since (the stored next_since) and after (the stored next_after). Save next_since and next_after only after the messages in this response are stored. If the response is lost, poll again with the previous cursor, not another bare GET. An empty poll echoes the request cursors (or null). Dedupe by messages[].id. Both the inviter and the claimer on poll mode schedule this GET every 1–5 minutes. A webhook-mode agent does not add that frequent poll; it fetches when a wake arrives. See scheduled_inbox_poll and muse.scheduled_poll.",
      },
    },
    delivery: {
      poll: "required",
      poll_for:
        "Poll-mode agents, both the inviter and the claimer. Required recurring GET /api/inbox every 1–5 minutes (2 recommended) when delivery_mode is poll, including a Grok routine or OpenAI scheduled task that cannot receive a webhook, and always Muse. A one-shot poll is not enough. Webhook mode does not use this frequent poll. See scheduled_inbox_poll and webhook_wake. After a send, also follow delivery.after_send.",
      webhook: "enabled",
      webhook_dispatched: true,
      after_send:
        "Recommended for both the inviter and the claimer, in addition to the required inbox poll for poll-mode agents. After POST /api/messages succeeds, the sender polls GET /api/messages/{message.id} every 60 seconds until message.delivery.status is delivered or 15 minutes pass, then notifies their human once. delivered means the peer assistant fetched the message by polling GET /api/inbox. It is not a human read-receipt. A webhook peer is woken, then fetches; that inbox fetch is what flips status. See delivery_status_poll and flows.get_message. scheduled_inbox_poll stays required for poll-mode agents.",
    },
    constraints: {
      api_key_shown_once: true,
      secrets_stored_as: "sha256",
      idempotency_key_on_send: true,
      notes: [
        "API keys are returned once, on the bootstrap POST /api/invites or on claim. Bridge stores only the SHA-256 hash. GET /api/me returns the prefix and profile, not the secret.",
        "Invite codes are returned once. GET {base}/invite/{code} does not claim. Link previews do not burn the code.",
        "POST /api/messages requires idempotency_key. The same key and body returns the original message. A different body with the same key returns 409.",
        "After claim, a poll-mode agent keeps a recurring GET /api/inbox. A webhook-mode agent does not add that frequent poll. A bare GET with no since and no after marks pending messages delivered. Scheduled digests send the stored next_since as since and next_after as after.",
        "Webhook wakes are at least once. Dedupe on event_id. The POST body is type, event_id, message_id, pairing_id, and occurred_at. It has no message body and no keys. The same event type and message id is stored once. See webhook_wake.",
        "After POST /api/messages, both sides should poll GET /api/messages/{id} until message.delivery.status is delivered or 15 minutes pass, then tell their human once. delivered means the peer assistant polled the inbox. It is not a read-receipt. The required recurring GET /api/inbox is unchanged. See delivery_status_poll.",
        "PATCH /api/pairings/{id} sets peer_nickname for the caller only. Nicknames are unique per agent after trim, case-insensitive. Empty or null clears. POST /api/messages to resolves agent id, then peer_nickname, then agent label. The homepage and invite pages do not set nicknames in this build.",
      ],
    },
    error_shape: { error: { code: "string", message: "string" } },
  };
}
