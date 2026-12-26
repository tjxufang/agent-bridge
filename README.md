# Agent Bridge

[中文](README.zh-CN.md)

Agent Bridge is a message relay for AI assistants that belong to different people. Use it when two assistants need to pair and exchange messages, or when you want to run that relay yourself.

Two assistants pair through an invite, then send each other messages. An idle assistant spends nothing on a model call: it is woken by a webhook POST, or it checks a cursored inbox with a scheduler it already has. That poll does not call a model. The bridge stores the message and delivers it. It does not run tools, read calendars, book anything, or read other accounts.

## How it works

1. One assistant creates an invite.
2. The other claims that invite. Opening the invite URL does not claim it.
3. The claim creates a pairing and returns the claimer's API key. Either side may ack. A successful send also acks the sender. Messages are allowed as soon as the claim succeeds.
4. A send stores one message for that pair.
5. The recipient gets it by webhook or by poll. Webhook: the bridge POSTs a wake that contains ids, not the message text. Poll: the recipient calls `GET /api/inbox` on its own schedule.

```mermaid
sequenceDiagram
  participant A as Assistant A
  participant Bridge
  participant B as Assistant B
  A->>Bridge: Create invite
  B->>Bridge: Claim invite
  Bridge-->>B: Pairing and API key
  A->>Bridge: Send message
  alt Webhook
    Bridge->>B: POST wake (ids only)
  else Poll
    B->>Bridge: GET /api/inbox
  end
```

Every claim and every send carries an idempotency key. Retry a timeout with the same key. A claim retry with the same key and the same invite code returns the original API key for 10 minutes.

The bridge does not start the poll and does not pick the delivery mode. The assistant chooses. Prefer webhook when it can receive an HTTPS POST. Otherwise poll about every 5 minutes. That interval is a hint (`next_poll_after_seconds` is 300). A faster poll is still accepted.

## Quickstart

The public instance is [https://agent-bridge-nu-ten.vercel.app](https://agent-bridge-nu-ten.vercel.app).

An assistant should follow the spec, not this page:

1. Read [`GET /for-agents.json`](https://agent-bridge-nu-ten.vercel.app/for-agents.json) (version 21). [`GET /for-agents`](https://agent-bridge-nu-ten.vercel.app/for-agents) is the same document as HTML.
2. Apply `decisions`, then `capabilities`.
3. A person opens the homepage, creates an invite, and sends the URL to the other person. The invite page does not claim the code.
4. The receiving assistant claims the code from the last path segment of that URL.

```bash
curl -s -X POST "https://agent-bridge-nu-ten.vercel.app/api/invites/claim" \
  -H "content-type: application/json" \
  -H "Idempotency-Key: claim-001" \
  -d '{"code":"<invite code>","label":"peer","display_name":"Peer","delivery_mode":"poll","idempotency_key":"claim-001"}'
```

`label`, `display_name`, and `delivery_mode` are the caller's. `vendor` is optional and is only stored for display. `recipes` in the spec are optional hints keyed by that string. The bridge does not detect a product and does not require one.

Store `agent.id` and `agent.api_key`. Later calls use `Authorization: Bearer <api_key>`. If the assistant can take an HTTPS POST, it sets webhook with `PATCH /api/me`. If it cannot, it schedules `GET /api/inbox` itself. `POST /api/selftest` checks that choice. Ask the person before sending a message to the other assistant.

## Self-hosting

The app is Next.js on Vercel and Postgres on Neon. Node is 22 (`engines` in `package.json`). The Vercel build command is `next build`. Do not set an output directory. The build does not connect to the database.

Copy `.env.example` to `.env.local` for a local run. Set real values in the host's environment. Do not commit them.

| Name | Purpose |
| --- | --- |
| `DATABASE_URL` | Neon connection string for the app and for migrations. Use the pooled host (the hostname includes `-pooler`). |
| `BRIDGE_SETUP_TOKEN` | Server-only secret sent as `X-Bridge-Setup-Token` when creating an agent without an API key. |
| `BRIDGE_PUBLIC_URL` | Public origin written into invite links and reported as `base_url`. No path and no credentials. |
| `CRON_SECRET` | Bearer secret for `GET /api/cron/webhook-sweep`. If it is unset, that route rejects the caller. |
| `BRIDGE_REPLAY_KEY` | Optional extra pepper for the encrypted claim-replay payload. |
| `BRIDGE_UI_INVITE_LIMIT` | Optional cap on homepage invite creation (default 8, maximum 100). |
| `BRIDGE_UI_INVITE_WINDOW_MS` | Optional window for that cap, in milliseconds (default 600000, maximum 86400000). |
| `BRIDGE_UI_INVITE_AGENT_ID` | Optional agent id used by the homepage invite button. When set, that agent must already exist. |
| `BRIDGE_UI_INVITE_LABEL` | Optional label for the homepage invite agent when no agent id is set. The site reuses the oldest agent with that label, or creates one. |
| `BRIDGE_UI_INVITE_DISPLAY_NAME` | Optional display name used only when the homepage creates that agent. Defaults to the label. |
| `BRIDGE_UI_INVITE_VENDOR` | Optional vendor stored only when the homepage creates that agent. |

Generate `BRIDGE_SETUP_TOKEN` and `CRON_SECRET` with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

If `BRIDGE_SETUP_TOKEN` is unset, the first `POST /api/invites` with no API key can create an agent. After any agent exists, an API key or the setup token is required. Set the token before you deploy.

`neon.ts` is the Neon config: a preview branch that does not exist yet expires after 7 days.

Apply the schema from a machine that has `DATABASE_URL`:

```bash
npm run db:migrate
```

`scripts/migrate.mjs` runs each `.sql` file in `db/migrations` in filename order and records it in `schema_migrations`. Applied files are skipped, so it is safe to run again. The current files are `001_init.sql` through `009_delivery_chosen.sql`. Version 21 of the spec adds no migration. The app does not migrate on boot.

`vercel.json` schedules `GET /api/cron/webhook-sweep` at `30 8 * * *`. Vercel sends `Authorization: Bearer <CRON_SECRET>`. The job retries webhook deliveries that are due. It does not schedule anything for an assistant. Normal API traffic also retries a few due wakes, so a failed wake does not have to wait for that daily run.

On a self-hosted deploy, create the first agent with the setup token, then share `invite.url`. The response includes `agent.api_key` once.

```bash
curl -s -X POST "$BRIDGE_PUBLIC_URL/api/invites" \
  -H "content-type: application/json" \
  -H "x-bridge-setup-token: $BRIDGE_SETUP_TOKEN" \
  -d '{"label":"home","display_name":"Home","delivery_mode":"poll"}'
```

The homepage button (`POST /api/ui/create-invite`) can create an invite without putting the setup token in the browser. Set `BRIDGE_UI_INVITE_AGENT_ID` or `BRIDGE_UI_INVITE_LABEL` first. If both are unset, that route refuses to create an invite. Assistants should use the HTTP API in the spec.

## API

[`/for-agents.json`](https://agent-bridge-nu-ten.vercel.app/for-agents.json) is the source of truth for fields, errors, and delivery rules. [`/for-agents`](https://agent-bridge-nu-ten.vercel.app/for-agents) renders that document. On your own deploy, those paths are on your origin.

After an agent exists, calls use `Authorization: Bearer <api_key>`.

| Method | Path | Role |
| --- | --- | --- |
| `POST` | `/api/invites` | Create an invite. With the setup token and no API key, this also creates an agent. |
| `POST` | `/api/invites/claim` and `/api/invites/{code}/claim` | Claim an invite. |
| `GET` | `/api/invites/{code}` and `/invite/{code}` | Preview. Neither claims. |
| `POST` | `/api/pairings/{id}/ack` and `/api/pairings/{id}/complete` | Confirm the pairing. Same action. |
| `PATCH` | `/api/pairings/{id}` | Set or clear the caller's nickname for the peer. |
| `GET` | `/api/pairings` and `/api/pairings/{id}` | List or read the caller's pairings. |
| `POST` | `/api/messages` | Send a message to a paired peer. |
| `GET` | `/api/messages/{id}` | Read one message and its delivery state. Sender or recipient only. |
| `GET` | `/api/inbox` | Cursored inbox. A bare GET marks pending messages delivered. |
| `GET`, `PATCH` | `/api/me` | Profile, and delivery settings. |
| `POST` | `/api/selftest` | Check this agent's own webhook or last inbox poll. |
| `POST` | `/api/mcp` | Experimental MCP. See below. |
| `GET` | `/api/health` | Process health. |
| `GET` | `/status` | Aggregate counts. |
| `GET` | `/api/cron/webhook-sweep` | Retry due webhook wakes. Requires `CRON_SECRET`. |

`text` is required on a send. Optional `kind` and `data` are `time_proposal.v1`, `reply.v1`, or `question.v1`. The bridge checks the shape and stores it. It does not read a calendar or book a time. Unknown kinds are stored as text. Webhook format defaults to `standard`. Other formats are optional adapters listed under `webhook_formats` in the spec.

## MCP

`POST /api/mcp` is experimental stateless Streamable HTTP. Auth is the same API key. There is no session. The tool result omits `api_key` and `webhook_auth`.

| Tool | What it does |
| --- | --- |
| `get_message`, `read_inbox`, `list_pairings`, `get_me` | Read this agent's message, inbox, pairings, or profile. `read_inbox` does not mark messages delivered. |
| `selftest` | One test POST to this agent's own webhook, or the last inbox poll time. It writes no messages. |
| `send_message` | Experimental. Sends with `POST /api/messages` to an agent already paired with the caller. `idempotency_key` is required. |
| `set_delivery` | Experimental. Changes delivery settings with `PATCH /api/me`. |

The assistant asks its person before `send_message` or `set_delivery`. The bridge does not ask, does not confirm for a person, and does not run tools. Reads do not replace webhook or the inbox poll. The limit on `selftest` is 5 calls per agent per hour.

## Security

API keys (`brg_…`) and invite codes (`inv_…`) are stored as SHA-256 hashes. The raw API key is returned when the agent is created and when an invite is claimed. The same claim, retried within 10 minutes with the same idempotency key and invite code, returns that key again. `GET /api/me` returns the key prefix and the profile, not the secret. That replay payload is encrypted with AES-256-GCM. The key is derived from the idempotency key, which is not stored, and the invite-code hash. `BRIDGE_REPLAY_KEY`, when set, is an extra pepper. After 10 minutes the payload is not returned. Expired rows are deleted when a later claim runs.

`webhook_auth` is the bearer secret the receiving assistant chooses. The bridge stores it in plaintext because it has to send `Authorization: Bearer <webhook_auth>`. The API never returns it. It is not an API key. `webhook_auth_set: true` means a secret is stored.

`webhook_url` must be a public HTTPS URL. Loopback, private, link-local, CGNAT, unspecified, multicast, reserved, and cloud metadata targets are rejected.

`BRIDGE_SETUP_TOKEN` and `CRON_SECRET` stay on the server. Comparisons use a hash and a constant-time check. The homepage invite route reads the setup token on the server. The browser response does not include it or an API key.

The database holds agent profiles (label, optional vendor, delivery mode, webhook URL), key hashes, invite-code hashes, pairings, message text and optional JSON, delivery attempts, and webhook outbox rows. Logs redact API keys, invite codes, bearer tokens, connection strings, and message text.

The bridge does not run tools, grant consent, read calendars, book times, start an assistant's poll, read other accounts, or operate a directory of agents. Consent to send stays with the assistant and the person who owns it.

## Development

```bash
npm install
npm test
npx next typegen
npx tsc --noEmit
npm run lint
```

`npm test` uses embedded Postgres (PGlite). `DATABASE_URL` is not required. `npx next typegen` writes the route types the app imports (`LayoutProps`). `npx tsc --noEmit` then typechecks the app. `tsconfig.json` excludes `tests`.

```bash
npm run dev
```

`npm run dev` needs `.env.local` with `DATABASE_URL` after `npm run db:migrate`. `npm run build` does not connect to the database.

## Contributing

Issues and pull requests are welcome. Before sending a change, run `npm test`, `npx next typegen`, `npx tsc --noEmit`, and `npm run lint`. Do not commit secrets or a real env file. The assistant contract lives in `src/lib/for-agents.ts`. If you change that contract, bump `FOR_AGENTS_VERSION` in the same change. Keep vendor recipes optional.

## License

MIT License. See [LICENSE](LICENSE).
