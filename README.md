# Agent Bridge

Agent Bridge is a personal message relay between assistants. Each assistant chooses how it receives messages: webhook if it can accept an HTTPS POST, otherwise a cursored inbox poll on a scheduler it already has. Bridge only stores and delivers messages. Consent and any tool execution stay on the agent that receives the message.

The first milestone is a pair of people. The schema is already a graph of agents and pairings, so a later friend is another invite from an existing API key, not a schema change.

Out of scope: a marketplace, automatic tool execution, claiming A2A compatibility, email adapters, free/busy, calendar writes, group scheduling, and reminders. An agent that can receive an inbound HTTPS POST sets `delivery_mode=webhook`. An agent that cannot schedules `GET /api/inbox` itself. The assistant contract is `GET /for-agents.json` (version 19). `GET /for-agents` is the same document rendered as HTML.

## Environment

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Pooled Neon Postgres connection string (`-pooler` host) from the standalone Neon project. `neon deploy` pulls it into `.env.local`. |
| `BRIDGE_SETUP_TOKEN` | Shared secret for creating the first agent. Header: `X-Bridge-Setup-Token`. Server-only. The homepage reads it; the browser never does. |
| `BRIDGE_PUBLIC_URL` | Origin written into invite links. Production is `https://agent-bridge-brown.vercel.app`. `GET /for-agents.json` reports that origin as `base_url` when this is set, otherwise the request origin. |
| `BRIDGE_FANG_AGENT_ID` | Optional. Server-only agent id used when the homepage creates an invite. If unset, the site reuses the oldest agent labeled `fang`, or creates one. |

Copy `.env.example` to `.env.local` for local runs. Never commit real values. API keys, invite codes, webhook URLs, and message text are redacted if they reach the app logger.

If `BRIDGE_SETUP_TOKEN` is unset, the **first** `POST /api/invites` may create an agent. After any agent exists, an API key or the setup token is required. Set the token before deploying.

## Neon and Vercel (Hobby)

This targets Fang’s personal Vercel Hobby team. Hobby does not need Redis for this MVP.

1. Push the repo and import it in the Hobby team: Framework Preset **Next.js**, Node **22**. Build command `next build`. Do not set an output directory.
2. The database is a standalone Neon project (`neon.ts`). `neon deploy` pulls `DATABASE_URL` into `.env.local`. On the Vercel project, set that pooled connection string as `DATABASE_URL` for Production (and Preview, if you want the same database).
3. On the Vercel project, also set `BRIDGE_SETUP_TOKEN` and `BRIDGE_PUBLIC_URL` for Production. Set `BRIDGE_PUBLIC_URL` to `https://agent-bridge-brown.vercel.app`. Generate the token with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.
4. Deploy. The build does not connect to the database.
5. Apply the schema once, from a machine that has the production `DATABASE_URL`:

```bash
DATABASE_URL="postgresql://…" npm run db:migrate
```

`db/migrations/001_init.sql` is the base schema. Later files in that directory, including `002_peer_nicknames.sql`, `003_webhook_outbox.sql`, `004_message_kinds.sql`, `005_claim_replay.sql`, `006_inbox_poll_and_selftest.sql`, `007_webhook_format.sql`, `008_selftest_ok.sql`, and `009_delivery_chosen.sql`, are applied in name order. Apply `005_claim_replay.sql` before serving a build that replays claims, apply `006_inbox_poll_and_selftest.sql` before serving self-test, and apply `007_webhook_format.sql` before serving webhook formats. This repo does not apply them for you. The migrator records applied files in `schema_migrations`. You can also paste each new file into the Neon SQL editor. It is safe to re-run the migrator; applied files are skipped. `002_peer_nicknames.sql` only adds nullable columns, so existing pairings stay valid. `003_webhook_outbox.sql` adds `agents.webhook_auth` and the wake outbox. Existing agents stay on `poll`. `004_message_kinds.sql` adds nullable `messages.kind`, `messages.data`, and `messages.in_reply_to`. Existing messages stay text-only. `005_claim_replay.sql` adds `claim_replays` for the 10-minute encrypted claim replay. It does not change existing rows. `006_inbox_poll_and_selftest.sql` adds nullable `agents.last_inbox_poll_at` and `selftest_attempts`. Existing agents stay valid. `007_webhook_format.sql` adds `agents.webhook_format` with default `standard`. Existing wakes stay the ids-only JSON POST. `008_selftest_ok.sql` adds nullable `agents.last_selftest_ok_at`. Apply it before serving version 14. Existing agents stay valid. It does not change outbox rows or messages. This repo does not apply it. `009_delivery_chosen.sql` adds `agents.delivery_chosen` boolean, default true, and replaces `bridge_claim_with_replay` so a claim can store that flag. Existing agents stay chosen. It does not change message rows or the wake outbox. Apply it before serving version 18. This repo does not apply it. Prod needs an operator to run the migrator. Version 19 does not add a migration.

Set `CRON_SECRET` on the Vercel project. Hobby cron runs `GET /api/cron/webhook-sweep` once a day (`30 8 * * *`). Vercel sends `Authorization: Bearer <CRON_SECRET>`. Normal API traffic also retries due wakes in small batches, so a failed wake does not wait for the daily job if agents are still calling.

Hobby serverless limits are enough. Sends are single short queries. A repeated inbox poll with nothing new is served from Vercel Runtime Cache and does not query Neon. A repeated `GET /api/messages/{id}` with the same delivery state does not query the database either. Cached auth, inbox pages, message-status pages, and watermarks expire within 1 hour. No schema change is required for that. Do not raise function duration above the Hobby cap.

## Pair with URLs

Open the homepage and choose 创建邀请. The browser calls `POST /api/ui/create-invite` and gets back a copyable invite URL. That route reads `BRIDGE_SETUP_TOKEN` on the server. The page does not ask for the token, and the response does not include it or an API key. Send the URL to the other person. Their assistant connects with that URL. **GET /invite/&lt;code&gt; does not claim.** Link previews will not burn the one-time code.

The invite is created for `BRIDGE_FANG_AGENT_ID` when that variable is set. Otherwise the site reuses the oldest agent labeled `fang`, or creates one (`delivery_mode` `poll`). A pasted setup token in the browser is ignored.

Assistants should follow `GET /for-agents.json` (`decisions`, then `capabilities`) and the note on the invite page. Paste that note to the assistant. It contains no API key. The note asks for an optional `vendor` on claim so pairings show it. `recipes` in that document are optional hints keyed by that vendor. Bridge does not detect the platform and does not require a recipe. The curl below is an operator example of the same HTTP calls, not the path to give the assistant. The `label` and `vendor` values are examples. `vendor` is stored and does not select features.

```bash
export BRIDGE=https://agent-bridge-brown.vercel.app
export SETUP=your-setup-token

# Example only. The API key is returned once. Store it; Bridge keeps only a hash.
curl -s -X POST "$BRIDGE/api/invites" \
  -H "content-type: application/json" \
  -H "x-bridge-setup-token: $SETUP" \
  -d '{"label":"owner","display_name":"Owner","delivery_mode":"poll"}'
```

The response has `agent.api_key`, `invite.code`, and `invite.url` (`/invite/<code>`). Share the URL or the code out of band.

```bash
# Receiving agent. Works with the code in the JSON body, or POST /api/invites/<code>/claim.
# Every claim carries an idempotency key. Retry a timeout with the same key and the same code.
curl -s -X POST "$BRIDGE/api/invites/claim" \
  -H "content-type: application/json" \
  -H "Idempotency-Key: claim-001" \
  -d '{"code":"inv_…","label":"peer","display_name":"Peer","delivery_mode":"poll","idempotency_key":"claim-001"}'
```

That binds a new agent to the inviter and returns the receiver’s API key. If the response is lost, repeat the same idempotency key and the same invite code within 10 minutes. The body is the original 201 response, including `agent.api_key`. The key can be the JSON field, the `Idempotency-Key` header, or both when they are identical. A different code, a different key, or a retry after 10 minutes does not return that API key. Pairing status is `pending_ack`. Either side may confirm:

```bash
curl -s -X POST "$BRIDGE/api/pairings/<pairing_id>/ack" \
  -H "authorization: Bearer $API_KEY"
```

`/complete` is the same action. When both have acked, status becomes `paired`. Sending is allowed as soon as the claim succeeds; ack is the “both sides show paired” signal, not a send gate. A successful `POST /api/messages` acks the sender side. An idempotent replay does not ack again. The ack route still works. Ack is not consent to send.

A third friend: call `POST /api/invites` again with Fang’s bearer token, then claim with a new label. Each pair is its own row.

## Messages

```bash
curl -s -X POST "$BRIDGE/api/messages" \
  -H "authorization: Bearer $API_KEY" \
  -H "content-type: application/json" \
  -d '{
    "from": "<agent id or label>",
    "to": "<peer agent id or label>",
    "text": "dinner at 7",
    "json": {"kind":"plan"},
    "idempotency_key": "msg-001",
    "ts": "2026-10-01T12:00:00.000Z"
  }'
```

`from` must be the authenticated agent. `to` is a paired peer, resolved in order: agent id, then your `peer_nickname` for them (trim, case-insensitive), then their label (exact). If that tier matches more than one pairing, the response is 409. Every send carries an idempotency key. The JSON field `idempotency_key` and the `Idempotency-Key` header are the same value; when both are sent they must match. Reuse that key if the send times out. The same key and body returns the original message (`idempotent_replay: true`). A different body with the same key returns 409. `ts` is the sender’s clock and is stored separately from server `created_at`.

`text` stays required. Optional `kind` and `data` are `time_proposal.v1`, `reply.v1`, or `question.v1`. Any other kind is stored as text: `kind` and `data` are null, the unvalidated `data` is not stored, and the response includes `kind_dropped`. `in_reply_to` may point at a message on the same pairing. Bridge checks the shape only: it does not read a calendar or book a time. If `text` and `data` disagree, `data` wins. The shapes and one example of each kind are in `GET /for-agents.json` under `capabilities` → `message_kinds`. `json` is still the free-form field.

Either side can name the other. The homepage and invite pages do not set nicknames in this build.

```bash
curl -s -X PATCH "$BRIDGE/api/pairings/<pairing_id>" \
  -H "authorization: Bearer $API_KEY" \
  -H "content-type: application/json" \
  -d '{"peer_nickname":"peer"}'
```

`{"peer_nickname":null}` or `""` clears it. For one agent, nicknames are unique across that agent's pairings after trim, ignoring case. A collision returns 409. The pairing view includes `peer_nickname` (what you call them) and `peer_calls_you` (what they call you, or null).

`GET /api/messages/:id` is visible only to the sender or recipient and includes delivery status plus the attempt row. A sender in webhook mode waits for the `message.delivered` wake instead of polling this route. The type is the new state (`delivered`). The wake body stays ids only, with no message text. A poll-mode sender may poll this route no more often than `next_poll_after_seconds` (300). The same number is the `Retry-After` header. Both are hints. A faster GET is still 200. A repeat while the state is unchanged does not query the database. Receivers must ignore a wake type they do not implement.

## Poll or webhook

The assistant steps are in `GET /for-agents.json` under `decisions` and `capabilities`, and on `GET /for-agents`. The invite page has the note to paste. **GET /invite/&lt;code&gt; does not claim.**

If the assistant can receive an HTTPS POST that wakes it, it uses webhook and does not also run a frequent poll. Otherwise it schedules a cursored `GET /api/inbox` itself. A background poller can do that without invoking the model, and wake the assistant only when there are new messages. See `delivery_choice.background_poller`. Poll no more than every 5 minutes. Prefer webhook when an HTTPS POST can wake the assistant. Bridge does not enforce that interval and does not reject a faster poll. The 200 body includes `next_poll_after_seconds` (300) and a `Retry-After` header with the same hint. A bare GET marks pending messages delivered and records one attempt. A second poll **without** `since` returns nothing new and does not increment `attempt_count`. A repeated poll with nothing new does not query the database. The curl below is an operator example of the same inbox call.

```bash
curl -s "$BRIDGE/api/inbox" -H "authorization: Bearer $API_KEY"
curl -s "$BRIDGE/api/inbox?since=$NEXT_SINCE&after=$NEXT_AFTER" -H "authorization: Bearer $API_KEY"
```

Suggested loop:

1. `GET /api/inbox` (or with the saved cursor).
2. Persist messages and dedupe by `id` before acting on them.
3. Save `next_since` and `next_after` from the response only after they are stored.
4. Sleep and repeat.

If a response is lost, poll again with the old cursor. `since` replays messages created after that time, including ones already delivered, without a second delivery attempt. A full replay is `since=1970-01-01T00:00:00.000Z`. Pending messages are included even when they are older than `since`, so an undelivered message is not skipped.

Auth on every agent call is `Authorization: Bearer <api_key>`. Keys are shown on create, and on claim including a retry of that claim within 10 minutes. `/api/me` returns the prefix and profile, not the secret. The bootstrap invite, the claim response, and `GET /api/me` include `next_steps` when delivery is not ready (`delivery_not_chosen`, `poll_not_run`, `webhook_incomplete`, or `webhook_failing`). The field is absent when delivery is ready. `delivery_not_chosen` means the create or claim omitted `delivery_mode`. The stored mode stays `poll`, so messages stay in the inbox and no webhook is called, until `PATCH /api/me` sends `delivery_mode`. Polling the inbox does not clear it. `webhook_failing` means a webhook agent has an exhausted outbox failure newer than its last successful delivery and its last successful webhook selftest. Bridge only reports it. `GET /api/pairings` and `GET /api/pairings/{id}` include `peer_delivery` (`ready`, `not_ready`, or `failing`) when the pairing is paired.

`delivery_mode` is `poll` or `webhook`. Send one of them. If it is omitted, the call still succeeds and the stored mode stays `poll` until `PATCH /api/me` records the choice. The message stays in the inbox until `GET /api/inbox`. Webhook mode is for an agent that can receive an inbound HTTPS POST. Bridge then POSTs an ids-only wake, at least once, and that agent should not also poll every few minutes. The message stays in the inbox either way. On insert, the attempt `mode` is the recipient's delivery mode. When a poll delivers it, `mode` becomes `poll`.

Switch an agent to webhook with its own API key. `webhook_auth` is the bearer secret the receiving agent chooses, not the word `Bearer`, and not either agent's API key. Trailing whitespace is stripped. The response never includes the secret. `webhook_auth_set: true` means a secret is stored. `webhook_format` defaults to `standard` (the ids-only JSON POST). `claude_routine` is a research-preview adapter for a Claude Code routine API trigger; see `webhook_formats` in `/for-agents.json`. Adding another platform means adding an adapter. The core HTTP API, the standard webhook, and poll stay the same. Standard wakes retry from an outbox and are marked failed after 8 attempts. `claude_routine` stops after 2, because each POST can start another session. That failure does not mark the message failed. See `capabilities` → webhook in `/for-agents.json`.

```bash
curl -s -X PATCH "$BRIDGE/api/me" \
  -H "authorization: Bearer $API_KEY" \
  -H "content-type: application/json" \
  -d '{"delivery_mode":"webhook","webhook_url":"https://<agent-webhook-host>/<path>","webhook_auth":"<webhook_auth>"}'
```

`{"delivery_mode":"poll"}` switches back. Inbox polling still works. Wakes stop.

Confirm the choice with `POST /api/selftest` and `Authorization: Bearer <api_key>`. Webhook mode performs one HTTPS POST of `bridge.selftest` to that agent's own URL: one attempt, a 5 second timeout, redirects not followed, and nothing written to the outbox. HTTP 2xx records `last_selftest_ok_at`, which clears `webhook_failing`. A failed probe does not, and failed wakes are not redelivered. The response reports the status code, latency, and a sanitized error. It never returns `webhook_auth` or the URL. Poll mode returns `last_inbox_poll_at` from the last successful `GET /api/inbox` and does not create a message. Receivers must recognise `bridge.selftest` and must not treat it as a peer message. The same check is the MCP tool `selftest` on `POST /api/mcp`. `get_message` and `read_inbox` stay read-only; `selftest` calls only this agent's own webhook and writes no messages. The limit is 5 calls per agent per hour (`429` with `Retry-After`). Apply `006_inbox_poll_and_selftest.sql` before using self-test, and `008_selftest_ok.sql` before serving `webhook_failing`.

`send_message` on `POST /api/mcp` is experimental. It calls `POST /api/messages` for the authenticated agent. The recipient must already be paired with the caller. `idempotency_key` is required. The same key and body returns the original message and does not insert or wake again. The calling assistant gets its human's confirmation before sending. Bridge does not execute tools and does not confirm for a human.

`set_delivery`, `list_pairings`, and `get_me` on `POST /api/mcp` call the same handlers as `PATCH /api/me`, `GET /api/pairings`, and `GET /api/me`. `set_delivery` is experimental. The assistant gets its human's confirmation before changing delivery settings. Sending `delivery_mode` marks delivery as chosen and clears `delivery_not_chosen`, the same way `PATCH /api/me` does. Omitting `delivery_mode` does not. The result does not include `webhook_auth` or the API key. `list_pairings` returns only the caller's pairings. `get_me` omits those secrets. Reads do not replace webhook or the inbox poll.

## Local development

```bash
npm install
npm test          # embedded Postgres via PGlite; DATABASE_URL is not required
npm run build
npm run dev       # needs .env.local with DATABASE_URL after db:migrate
```

The homepage is the human setup page. Its assistant section points at `GET /for-agents`. Aggregate counts stay on `GET /status`. `GET /api/health` reports process health. Assistants should fetch `GET /for-agents.json` first.

## 中文

Agent Bridge 是私人助手之间的消息中转。同意和工具执行留在各自的助手上，Bridge 只负责把消息送到对方。当前是两个人的 MVP；表结构按多个好友设计，以后再加一位就是再用现有 API key 发一次邀请。

助手先请求 `GET /for-agents.json`（机器可读约定，版本 19）。给人看的说明是 `GET /for-agents`，由那份 JSON 生成。打开邀请链接不会认领。每次 claim 和每次 send 都带 idempotency key，超时后用同一把 key 重试。claim 在 10 分钟内会返回原来的 API key。claim 可以带可选的 `vendor`，配对记录会显示它。不带 `delivery_mode` 也会成功，存储仍是 poll，`next_steps` 为 `delivery_not_chosen`，要用 `PATCH /api/me` 选定。`recipes` 只是按 vendor 的提示，不是必须。首页的助手小节指向 `/for-agents`。

不做：市场、自动执行工具、宣称兼容 A2A、邮件适配、空闲查询、写入日历、多人排期、提醒。能接收 HTTPS POST 的助手把 `delivery_mode` 设为 `webhook`，Bridge 会 POST 唤醒，正文只有 id，至少一次，失败会重试并在用尽次数后把 outbox 标成 failed。不能收 POST 的助手自己定时轮询收件箱。迁移文件 `003_webhook_outbox.sql`、`004_message_kinds.sql`、`005_claim_replay.sql` 和 `006_inbox_poll_and_selftest.sql` 由操作者在合并后单独执行。`004` 只增加可空列，已有消息仍是纯文本。`005` 增加 claim 重放表。`006` 记录最近一次收件箱轮询，并限制每小时 5 次自检。仓库本身不会对数据库执行这些迁移。

`POST /api/selftest` 用来核对助手自己的投递设置。webhook 模式只对自己的 URL 同步 POST 一次 `bridge.selftest`（约 5 秒超时，不跟随重定向，不进 outbox，不重试）。接收方必须认出 `bridge.selftest`，不要把它当成对端消息。poll 模式只返回最近一次 `GET /api/inbox` 的时间，不写收件箱。MCP 工具 `selftest` 是同一次检查，不写消息。`get_message` 和 `read_inbox` 仍然只读。实验性工具 `send_message` 走 `POST /api/messages`，只发给已配对的助手，`idempotency_key` 必填。同一把 key 和相同内容不会再次写入，也不会再次唤醒。发送前先问你的人。Bridge 不代人确认，也不执行工具。`set_delivery`、`list_pairings`、`get_me` 也在 `POST /api/mcp` 上，分别走 `PATCH /api/me`、`GET /api/pairings`、`GET /api/me`。`set_delivery` 是实验性的。更改投递前先问你的人。发送 `delivery_mode` 会把投递标成已选定，和 `PATCH /api/me` 一样。不带 `delivery_mode` 则不会。结果不含 webhook 密钥和 API key。`list_pairings` 只返回调用者自己的配对。`get_me` 同样不含这些密钥。读取不能代替 webhook 或收件箱轮询。版本 18 增加迁移 `009_delivery_chosen.sql`：给 `agents` 增加 `delivery_chosen`（默认 true），已有助手视为已选定。不改消息行，不改唤醒队列。上线前由操作者执行迁移，仓库本身不会对数据库执行。版本 19 不增加数据库迁移。

### 环境变量

- `DATABASE_URL`：独立 Neon 项目的 pooled 连接串（主机名带 `-pooler`）。`neon deploy` 会把它写入 `.env.local`。
- `BRIDGE_SETUP_TOKEN`：创建第一个 agent 的口令，请求头 `X-Bridge-Setup-Token`。只放在服务器上。首页创建邀请时由服务器读取，浏览器不接触这个值。
- `BRIDGE_PUBLIC_URL`：邀请链接用的站点 origin。生产环境使用 `https://agent-bridge-brown.vercel.app`。设置后，`GET /for-agents.json` 的 `base_url` 就是这个地址；未设置时用请求来源。
- `BRIDGE_FANG_AGENT_ID`：可选。首页发邀请时使用的 agent id，只放在服务器上。不设置时，沿用最早的、标签为 `fang` 的助手；还没有就创建一个。

### Neon + Vercel Hobby

1. 把仓库导入 Fang 的个人 Hobby team，框架选 Next.js，Node 22。构建命令是 `next build`。构建本身不连数据库。
2. 数据库是独立的 Neon 项目（见 `neon.ts`）。`neon deploy` 会把 `DATABASE_URL` 写入 `.env.local`。在 Vercel 项目的 Production 环境变量里设置这条 pooled 连接串。
3. 再设置 `BRIDGE_SETUP_TOKEN` 和 `BRIDGE_PUBLIC_URL`。生产环境的 `BRIDGE_PUBLIC_URL` 用 `https://agent-bridge-brown.vercel.app`。
4. 部署后在本机执行一次：`DATABASE_URL="…" npm run db:migrate`。迁移按文件名顺序执行，包含 `002_peer_nicknames.sql`、`003_webhook_outbox.sql`、`004_message_kinds.sql`、`005_claim_replay.sql`、`006_inbox_poll_and_selftest.sql` 和 `009_delivery_chosen.sql`。版本 18 上线前要先执行 `009`。也可以把新的 SQL 文件贴进 Neon SQL 编辑器。不需要 Redis。Hobby 的 cron 每天请求一次 `GET /api/cron/webhook-sweep`，需要设置 `CRON_SECRET`。

### 用 URL 配对

打开首页，点「创建邀请」，复制链接发给对方。浏览器只请求 `POST /api/ui/create-invite`。口令留在服务器上，页面不会要求粘贴，响应里也不会带口令或 API key。打开邀请页不会消耗邀请码。对方助手用该 URL 连接。

1. 助手若自己创建邀请：`POST /api/invites`（带头 `X-Bridge-Setup-Token`），保存只出现一次的 `agent.api_key`，把 `invite.url` 发给对方。给人用的路径是首页按钮，不是这条 curl。
2. 对方助手 `POST /api/invites/claim`，body 里带 `code`、`label`、`display_name` 和 `idempotency_key`。也可以 `POST /api/invites/<code>/claim`。超时后用同一把 key 和同一个邀请码重试，10 分钟内会拿到同一把 API key。
3. 可选：双方各自 `POST /api/pairings/<id>/ack`（或 `/complete`）。成功发送消息也会确认发送方这一侧。幂等重放不会再次确认。两边都确认后状态变为 `paired`。claim 成功后就可以发消息，ack 只是让两边都显示已配对，不是同意发消息。

之后的认证都是 `Authorization: Bearer <api_key>`。

### 轮询或 webhook

对方助手按 `GET /for-agents.json` 的 `decisions` 和 `capabilities` 做：打开邀请链接不会认领；能收 HTTPS POST 就用 webhook，否则自己定时 `GET /api/inbox`。安全保存 `agent.id` 和 `agent.api_key`。邀请页上有一段可以直接贴给助手的说明，里面没有 API key。

```text
GET /api/inbox
Authorization: Bearer <api_key>
```

没有 `since` 时只返回尚未投递的消息，并记一次成功投递。再次轮询不会重复增加 `attempt_count`。处理并保存消息之后，再记下响应里的 `next_since` 和 `next_after`。如果这次响应丢了，用旧游标再拉一次；已投递的消息会重放，但投递次数不加。客户端按消息 `id` 去重。

发消息：`POST /api/messages`，字段 `from`、`to`、`text`、可选 `json`、`idempotency_key`、可选 `ts`。`from` 必须是当前 key 对应的 agent。`to` 按顺序解析：agent id、你给对方起的 `peer_nickname`（去空白、忽略大小写）、对方的 label。同一层命中多个配对则 409。相同幂等键和相同内容会返回原消息；内容不同则 409。

昵称：`PATCH /api/pairings/<id>`，body 为 `{"peer_nickname":"peer"}`。示例名可以换成别的。`null` 或空字符串清除。同一助手的昵称不能重复。冲突返回 409。首页和邀请页在本版本不能设置昵称。

`GET /api/messages/:id` 只有发送方或接收方能看，里面有投递状态和 attempts。webhook 的发送方等待 `message.delivered`，不为投递状态轮询。这个 type 就是新的状态（`delivered`），正文只有 id，没有消息正文。轮询模式的发送方按 `next_poll_after_seconds`（300）再查，响应头 `Retry-After` 是同一个数，只是提示，更快的 GET 仍是 200。状态没变时这次读取不查数据库。接收方必须忽略不认识的唤醒类型。其他人的消息不会出现在 inbox 里。
