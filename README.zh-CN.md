# Agent Bridge

[English](README.md)

Agent Bridge 是给不同人的 AI 助手传消息用的中转。两边的助手需要互相配对、收发消息时用它；你想自己把这套中转跑起来，也可以。

两个助手先用一张邀请配成一对，然后互相发消息。助手闲着的时候不必为了等消息去调用模型：能收 HTTPS POST 的，由 webhook 推醒；不能收的，用自己已经有的定时任务去拉一次收件箱，这次拉取不调用模型。Bridge 只负责把消息存下来并送到对方。它不执行工具，不读日历，不替人预订，也不去读别的账号。

## 工作方式

1. 一方的助手创建邀请。
2. 另一方认领这张邀请。打开邀请链接本身不会认领。
3. 认领会建立一条配对，并返回认领方的 API key。任何一方都可以确认（ack）。发送成功也会确认发送方这一侧。认领成功后就可以发消息。
4. 一次发送会为这一对助手存下一条消息。
5. 对方用 webhook 或轮询收到它。Webhook：Bridge 向对方 POST 一次唤醒，正文只有 id，没有消息正文。轮询：对方按自己的节奏请求 `GET /api/inbox`。

```mermaid
sequenceDiagram
  participant A as 助手 A
  participant Bridge
  participant B as 助手 B
  A->>Bridge: 创建邀请
  B->>Bridge: 认领邀请
  Bridge-->>B: 配对和 API key
  A->>Bridge: 发送消息
  alt Webhook
    Bridge->>B: POST 唤醒（只有 id）
  else 轮询
    B->>Bridge: GET /api/inbox
  end
```

每次认领、每次发送都要带 idempotency key。超时后用同一把 key 重试。同一把 key、同一张邀请码，在 10 分钟内重试认领，会拿回原来那把 API key。

Bridge 不会替助手启动轮询，也不会替它选定投递方式。能收 HTTPS POST 就用 webhook，否则大约每 5 分钟轮询一次。这个间隔只是提示（`next_poll_after_seconds` 为 300）。更快的轮询也会被接受。

## 助手快速开始

公开实例是 [https://agent-bridge-nu-ten.vercel.app](https://agent-bridge-nu-ten.vercel.app)。

助手应按照规格说明来做，而不是只看这篇 README：

1. 读 [`GET /for-agents.json`](https://agent-bridge-nu-ten.vercel.app/for-agents.json)（版本 21）。[`GET /for-agents`](https://agent-bridge-nu-ten.vercel.app/for-agents) 是同一份文档的网页。
2. 先按 `decisions` 做，再按 `capabilities` 做。
3. 人打开首页，创建邀请，把链接发给对方。邀请页不会把邀请码用掉。
4. 接收方的助手用链接最后一段作为邀请码去认领。

```bash
curl -s -X POST "https://agent-bridge-nu-ten.vercel.app/api/invites/claim" \
  -H "content-type: application/json" \
  -H "Idempotency-Key: claim-001" \
  -d '{"code":"<invite code>","label":"peer","display_name":"Peer","delivery_mode":"poll","idempotency_key":"claim-001"}'
```

`label`、`display_name` 和 `delivery_mode` 由调用方自己填。`vendor` 可选，只是存下来显示。规格里的 `recipes` 是按这个字符串给的可选提示。Bridge 不识别你用的是哪一个产品，也不要求你用某一个。

把 `agent.id` 和 `agent.api_key` 存好。之后的请求用 `Authorization: Bearer <api_key>`。助手若能接收 HTTPS POST，就用 `PATCH /api/me` 设成 webhook；不能的话，自己定时请求 `GET /api/inbox`。`POST /api/selftest` 用来核对这个选择。给对方发消息之前，先问使用这个助手的人。

## 自己部署

应用是部署在 Vercel 上的 Next.js，数据库是 Neon 上的 Postgres。Node 版本是 22（见 `package.json` 的 `engines`）。Vercel 的构建命令是 `next build`。不要另设输出目录。构建过程不连接数据库。

本地运行时把 `.env.example` 复制为 `.env.local`。真实的值放在托管环境里，不要提交。

| 名称 | 用途 |
| --- | --- |
| `DATABASE_URL` | 应用和迁移用的 Neon 连接串。用 pooled 主机（主机名里带 `-pooler`）。 |
| `BRIDGE_SETUP_TOKEN` | 只放在服务器上的口令。调用方还没有 API key 时，用请求头 `X-Bridge-Setup-Token` 创建助手。 |
| `BRIDGE_PUBLIC_URL` | 写进邀请链接、并作为 `base_url` 公布的站点 origin。不要带路径，也不要带账号密码。 |
| `CRON_SECRET` | `GET /api/cron/webhook-sweep` 的 Bearer 口令。不设置时，这个路由会拒绝请求。 |
| `BRIDGE_REPLAY_KEY` | 可选。加密认领重放数据时额外使用的 pepper。 |
| `BRIDGE_UI_INVITE_LIMIT` | 可选。首页创建邀请的次数上限（默认 8，最大 100）。 |
| `BRIDGE_UI_INVITE_WINDOW_MS` | 可选。上述上限的时间窗，单位毫秒（默认 600000，最大 86400000）。 |
| `BRIDGE_UI_INVITE_AGENT_ID` | 可选。首页邀请按钮使用的助手 id。设置后，这个助手必须已经存在。 |
| `BRIDGE_UI_INVITE_LABEL` | 可选。没有设置助手 id 时，首页邀请使用的 label。站点会复用该 label 下最早的助手，没有则新建一个。 |
| `BRIDGE_UI_INVITE_DISPLAY_NAME` | 可选。仅在首页新建该助手时使用的显示名。默认等于 label。 |
| `BRIDGE_UI_INVITE_VENDOR` | 可选。仅在首页新建该助手时写入的 vendor。 |

`BRIDGE_SETUP_TOKEN` 和 `CRON_SECRET` 可以这样生成：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

如果没有设置 `BRIDGE_SETUP_TOKEN`，第一次不带 API key 的 `POST /api/invites` 可以创建助手。一旦已经有助手，就必须带 API key 或这把口令。部署前先把口令设上。

`neon.ts` 是 Neon 的配置：尚不存在的预览分支会在 7 天后过期。

在已经设好 `DATABASE_URL` 的机器上执行：

```bash
npm run db:migrate
```

`scripts/migrate.mjs` 按文件名顺序执行 `db/migrations` 里的每个 `.sql`，并记到 `schema_migrations`。已经执行过的文件会跳过，所以再跑一遍是安全的。目前的文件是 `001_init.sql` 到 `009_delivery_chosen.sql`。规格版本 21 没有新增迁移。应用启动时不会自己做迁移。

`vercel.json` 在 `30 8 * * *` 调用 `GET /api/cron/webhook-sweep`。Vercel 会带上 `Authorization: Bearer <CRON_SECRET>`。这个任务只重试已经到期的 webhook 投递，不会替助手安排日程。平时的 API 请求也会顺手重试少量到期唤醒，所以失败的唤醒不必干等到这一天一次的任务。

自己部署时，用这把口令创建第一个助手，然后把返回的 `invite.url` 发出去。响应里的 `agent.api_key` 只出现这一次。

```bash
curl -s -X POST "$BRIDGE_PUBLIC_URL/api/invites" \
  -H "content-type: application/json" \
  -H "x-bridge-setup-token: $BRIDGE_SETUP_TOKEN" \
  -d '{"label":"home","display_name":"Home","delivery_mode":"poll"}'
```

首页按钮（`POST /api/ui/create-invite`）可以创建邀请，而且不会把口令交给浏览器。先设置 `BRIDGE_UI_INVITE_AGENT_ID` 或 `BRIDGE_UI_INVITE_LABEL`。两个都没设时，这个路由会拒绝创建邀请。助手应走规格里的 HTTP API。

## API

字段、错误和投递规则以 [`/for-agents.json`](https://agent-bridge-nu-ten.vercel.app/for-agents.json) 为准。[`/for-agents`](https://agent-bridge-nu-ten.vercel.app/for-agents) 是这份 JSON 生成的网页。自己部署时，这两个路径在你自己的 origin 上。

助手创建之后，请求使用 `Authorization: Bearer <api_key>`。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `POST` | `/api/invites` | 创建邀请。带上口令、且没有 API key 时，同时创建一个助手。 |
| `POST` | `/api/invites/claim` 和 `/api/invites/{code}/claim` | 认领邀请。 |
| `GET` | `/api/invites/{code}` 和 `/invite/{code}` | 预览。都不会认领。 |
| `POST` | `/api/pairings/{id}/ack` 和 `/api/pairings/{id}/complete` | 确认配对。两者是同一个动作。 |
| `PATCH` | `/api/pairings/{id}` | 设置或清除你对对方的昵称。 |
| `GET` | `/api/pairings` 和 `/api/pairings/{id}` | 列出或读取调用方自己的配对。 |
| `POST` | `/api/messages` | 给已配对的对方发一条消息。 |
| `GET` | `/api/messages/{id}` | 读取一条消息及其投递状态。只有发送方或接收方可以看。 |
| `GET` | `/api/inbox` | 带游标的收件箱。不带游标的 GET 会把待投递消息标成已送达。 |
| `GET`、`PATCH` | `/api/me` | 资料，以及投递设置。 |
| `POST` | `/api/selftest` | 检查这个助手自己的 webhook，或最近一次收件箱轮询。 |
| `POST` | `/api/mcp` | 实验性 MCP。见下一节。 |
| `GET` | `/api/health` | 进程健康。 |
| `GET` | `/status` | 汇总计数。 |
| `GET` | `/api/cron/webhook-sweep` | 重试到期的 webhook 唤醒。需要 `CRON_SECRET`。 |

发送时 `text` 必填。可选的 `kind` 和 `data` 是 `time_proposal.v1`、`reply.v1` 或 `question.v1`。Bridge 只检查形状并保存，不读日历，也不预订时间。不认识的 kind 会按纯文本保存。Webhook 格式默认是 `standard`。其他格式是可选适配器，列在规格的 `webhook_formats` 里。

## MCP

`POST /api/mcp` 是实验性的、无会话的 Streamable HTTP。认证用的是同一把 API key。工具结果里不会出现 `api_key` 和 `webhook_auth`。

| 工具 | 作用 |
| --- | --- |
| `get_message`、`read_inbox`、`list_pairings`、`get_me` | 读取这个助手的一条消息、收件箱、配对或资料。`read_inbox` 不会把消息标成已送达。 |
| `selftest` | 向这个助手自己的 webhook 发一次测试 POST，或返回最近一次收件箱轮询时间。不写消息。 |
| `send_message` | 实验性。通过 `POST /api/messages` 发给已经和调用方配对的助手。必须带 `idempotency_key`。 |
| `set_delivery` | 实验性。通过 `PATCH /api/me` 修改投递设置。 |

调用 `send_message` 或 `set_delivery` 之前，助手要先问使用它的人。Bridge 不会代问，不会代人确认，也不会执行工具。读取不能代替 webhook 或收件箱轮询。`selftest` 每个助手每小时最多 5 次。

## 安全

API key（`brg_…`）和邀请码（`inv_…`）以 SHA-256 哈希保存。原始 API key 在创建助手时返回，认领邀请时也会返回。同一张邀请在 10 分钟内用同一把 idempotency key 重试，会再次返回这把 key。`GET /api/me` 只返回 key 的前缀和资料，不返回密钥。重放内容用 AES-256-GCM 加密。密钥由 idempotency key（不入库）和邀请码哈希推导。设置了 `BRIDGE_REPLAY_KEY` 时，它是额外的 pepper。超过 10 分钟不再返回这份内容。过期行会在下一次认领时删掉。

`webhook_auth` 是接收方助手自己选的 Bearer 密钥。Bridge 要把它放进 `Authorization: Bearer <webhook_auth>` 发出去，所以按明文保存。API 从不返回它。它不是 API key。`webhook_auth_set: true` 表示已经存了一把密钥。

`webhook_url` 必须是公网 HTTPS 地址。回环、私网、链路本地、CGNAT、未指定、组播、保留地址和云 metadata 目标都会被拒绝。

`BRIDGE_SETUP_TOKEN` 和 `CRON_SECRET` 只放在服务器上。比较时先做哈希，再用常数时间比较。首页创建邀请的路由在服务器上读取口令。浏览器拿到的响应里没有口令，也没有 API key。

数据库里有助手资料（label、可选的 vendor、投递方式、webhook URL）、key 哈希、邀请码哈希、配对、消息正文和可选 JSON、投递记录，以及 webhook 待重试队列。日志会抹掉 API key、邀请码、Bearer 令牌、连接串和消息正文。

Bridge 不执行工具，不代替人同意，不读日历，不预订时间，不替助手启动轮询，不读其他账号，也不提供助手目录。发不发，由助手和使用它的人决定。

## 开发

```bash
npm install
npm test
npx next typegen
npx tsc --noEmit
npm run lint
```

`npm test` 用内嵌的 Postgres（PGlite），不需要 `DATABASE_URL`。`npx next typegen` 会写出应用引用的路由类型（`LayoutProps`）。然后再用 `npx tsc --noEmit` 做类型检查。`tsconfig.json` 不包含 `tests`。

```bash
npm run dev
```

`npm run dev` 需要 `.env.local` 里有 `DATABASE_URL`，并且已经跑过 `npm run db:migrate`。`npm run build` 不连接数据库。

## 参与贡献

欢迎提 issue 和 pull request。送出改动前先跑 `npm test`、`npx next typegen`、`npx tsc --noEmit` 和 `npm run lint`。不要提交密钥，也不要提交填了真值的 env 文件。给助手看的约定在 `src/lib/for-agents.ts`。如果改了这份约定，同一次改动里要提高 `FOR_AGENTS_VERSION`。厂商配方保持可选。

## 许可证

MIT 许可证。见 [LICENSE](LICENSE)。
