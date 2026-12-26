import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST } from "@/app/api/ui/create-invite/route";
import { HomePage } from "@/components/home-page";
import { getInvite, postClaim, postInvite } from "@/lib/bridge/handlers";
import { postUiCreateInvite, resetUiInviteRateLimit } from "@/lib/bridge/ui-invite";
import { REPLY_EXAMPLE, TIME_PROPOSAL_EXAMPLE } from "@/lib/for-agents";
import { assistantPrompt, mcpPublicCopy } from "@/lib/home-copy";
import type { Db } from "@/lib/db";
import { createTestDb } from "./db";

const TOKEN = "test-setup-token-not-for-the-browser";

type Json = Record<string, unknown>;

let db: Db;
let close: () => Promise<void>;
const logs: string[] = [];
let originalLog: typeof console.log;

beforeEach(async () => {
  process.env.BRIDGE_SETUP_TOKEN = TOKEN;
  process.env.BRIDGE_PUBLIC_URL = "https://bridge.example";
  delete process.env.BRIDGE_UI_INVITE_AGENT_ID;
  process.env.BRIDGE_UI_INVITE_LABEL = "host";
  delete process.env.BRIDGE_UI_INVITE_DISPLAY_NAME;
  delete process.env.BRIDGE_UI_INVITE_VENDOR;
  delete process.env.BRIDGE_UI_INVITE_LIMIT;
  delete process.env.BRIDGE_UI_INVITE_WINDOW_MS;
  resetUiInviteRateLimit();
  const created = await createTestDb();
  db = created.db;
  close = created.close;
  logs.length = 0;
  originalLog = console.log;
  console.log = (line?: unknown) => {
    logs.push(String(line));
  };
});

afterEach(async () => {
  console.log = originalLog;
  delete process.env.BRIDGE_SETUP_TOKEN;
  delete process.env.BRIDGE_PUBLIC_URL;
  delete process.env.BRIDGE_UI_INVITE_AGENT_ID;
  delete process.env.BRIDGE_UI_INVITE_LABEL;
  delete process.env.BRIDGE_UI_INVITE_DISPLAY_NAME;
  delete process.env.BRIDGE_UI_INVITE_VENDOR;
  delete process.env.BRIDGE_UI_INVITE_LIMIT;
  delete process.env.BRIDGE_UI_INVITE_WINDOW_MS;
  resetUiInviteRateLimit();
  await close();
});

function request(path: string, init: RequestInit = {}) {
  return new Request(`https://bridge.example${path}`, init);
}

function uiRequest(body: Json = {}, headers: HeadersInit = {}) {
  return request("/api/ui/create-invite", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function textOf(response: Response): Promise<string> {
  return response.text();
}

function assertNoSecrets(payload: string, extra: string[] = []) {
  expect(payload).not.toContain(TOKEN);
  expect(payload).not.toContain("api_key");
  expect(payload).not.toContain("brg_");
  expect(payload).not.toContain("x-bridge-setup-token");
  expect(payload).not.toContain("BRIDGE_SETUP_TOKEN");
  for (const secret of extra) expect(payload).not.toContain(secret);
}

function codeFrom(url: string): string {
  const path = new URL(url).pathname;
  return decodeURIComponent(path.slice("/invite/".length));
}

async function bootstrap(label = "fang") {
  const response = await postInvite(
    request("/api/invites", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-bridge-setup-token": TOKEN,
      },
      body: JSON.stringify({
        label,
        display_name: label === "fang" ? "Fang" : label,
        vendor: "cursor",
        delivery_mode: "poll",
      }),
    }),
    db,
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as Json;
  const agent = body.agent as Json;
  return { agentId: String(agent.id), apiKey: String(agent.api_key) };
}

async function inviteRows(): Promise<{ id: string; createdBy: string }[]> {
  const rows = await db.query<{ id: string; created_by: string }>(
    `SELECT id::text AS id, created_by_agent_id::text AS created_by FROM invites`,
  );
  return rows.map((row) => ({ id: row.id, createdBy: row.created_by }));
}

describe("POST /api/ui/create-invite", () => {
  it("creates an invite URL and never returns the setup token or API key", async () => {
    const response = await postUiCreateInvite(
      uiRequest({ peer_label: "muse", delivery_mode: "webhook", label: "other" }),
      db,
    );
    expect(response.status).toBe(201);
    const raw = await textOf(response);
    assertNoSecrets(raw);
    assertNoSecrets(JSON.stringify([...response.headers.entries()]));
    assertNoSecrets(logs.join("\n"));

    const body = JSON.parse(raw) as Json;
    expect(Object.keys(body)).toEqual(["invite"]);
    const invite = body.invite as Json;
    expect(Object.keys(invite).sort()).toEqual(["expires_at", "url"]);
    expect(invite.url).toMatch(/^https:\/\/bridge\.example\/invite\/inv_/);
    expect(typeof invite.expires_at).toBe("string");

    const agents = await db.query<{ label: string; delivery_mode: string; webhook_url: string | null }>(
      `SELECT label, delivery_mode, webhook_url FROM agents`,
    );
    expect(agents).toEqual([{ label: "host", delivery_mode: "poll", webhook_url: null }]);

    const code = codeFrom(String(invite.url));
    const preview = await getInvite(db, code);
    expect(preview.status).toBe(200);
    expect(((await preview.json()) as Json).invite).toMatchObject({ status: "open" });
    const again = await getInvite(db, code);
    expect(((await again.json()) as Json).invite).toMatchObject({ status: "open" });

    const claimed = await postClaim(
      request("/api/invites/claim", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          label: "muse",
          display_name: "Muse",
          vendor: "muse",
          delivery_mode: "poll",
          idempotency_key: "claim-ui-1",
        }),
      }),
      db,
    );
    expect(claimed.status).toBe(201);
  });

  it("uses BRIDGE_PUBLIC_URL as the invite origin", async () => {
    process.env.BRIDGE_PUBLIC_URL = "https://agent-bridge-nu-ten.vercel.app";
    const response = await postUiCreateInvite(uiRequest(), db);
    expect(response.status).toBe(201);
    const body = (await response.json()) as Json;
    const url = String((body.invite as Json).url);
    expect(url.startsWith("https://agent-bridge-nu-ten.vercel.app/invite/inv_")).toBe(true);
    assertNoSecrets(JSON.stringify(body));
  });

  it("reuses the oldest configured label instead of creating another", async () => {
    const first = await bootstrap("host");
    const second = await bootstrap("host");
    await db.query(`UPDATE agents SET created_at = now() - interval '2 hours' WHERE id = $1`, [first.agentId]);
    const before = new Set((await inviteRows()).map((row) => row.id));

    const response = await postUiCreateInvite(uiRequest(), db);
    expect(response.status).toBe(201);
    const raw = await textOf(response);
    assertNoSecrets(raw, [first.apiKey, second.apiKey]);

    const created = (await inviteRows()).filter((row) => !before.has(row.id));
    expect(created).toHaveLength(1);
    expect(created[0]?.createdBy).toBe(first.agentId);
    const agents = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM agents`);
    expect(Number(agents[0]?.count)).toBe(2);
  });

  it("creates the invite for BRIDGE_UI_INVITE_AGENT_ID when that agent exists", async () => {
    const host = await bootstrap("host");
    const other = await bootstrap("other");
    process.env.BRIDGE_UI_INVITE_AGENT_ID = other.agentId;
    const before = new Set((await inviteRows()).map((row) => row.id));

    const response = await postUiCreateInvite(uiRequest(), db);
    expect(response.status).toBe(201);
    const created = (await inviteRows()).filter((row) => !before.has(row.id));
    expect(created).toHaveLength(1);
    expect(created[0]?.createdBy).toBe(other.agentId);
    expect(created[0]?.createdBy).not.toBe(host.agentId);
    assertNoSecrets(JSON.stringify(await response.clone().json()), [host.apiKey, other.apiKey]);
  });

  it("does not create a personal default agent when homepage invite config is unset", async () => {
    delete process.env.BRIDGE_UI_INVITE_LABEL;
    await bootstrap("fang");
    const before = (await inviteRows()).length;
    const response = await postUiCreateInvite(uiRequest(), db);
    expect(response.status).toBe(503);
    const raw = await textOf(response);
    expect(raw).toContain("首页邀请助手");
    assertNoSecrets(raw);
    expect((await inviteRows()).length).toBe(before);
    const agents = await db.query<{ label: string }>(`SELECT label FROM agents`);
    expect(agents).toEqual([{ label: "fang" }]);
  });

  it("is unauthorized when the server token is missing, even if the client sends one", async () => {
    delete process.env.BRIDGE_SETUP_TOKEN;
    const presented = "client-pasted-setup-token";
    const response = await postUiCreateInvite(
      uiRequest({}, { "x-bridge-setup-token": presented }),
      db,
    );
    expect(response.status).toBe(401);
    const raw = await textOf(response);
    expect(raw).toContain("口令");
    assertNoSecrets(raw, [presented]);
    const agents = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM agents`);
    expect(Number(agents[0]?.count)).toBe(0);
  });

  it("ignores a client setup token and still creates an invite", async () => {
    const response = await postUiCreateInvite(
      uiRequest({}, { "x-bridge-setup-token": "not-the-server-token" }),
      db,
    );
    expect(response.status).toBe(201);
    const raw = await textOf(response);
    assertNoSecrets(raw, ["not-the-server-token"]);
    expect(raw).toContain("https://bridge.example/invite/inv_");
  });

  it("does not echo a setup token pasted into the body", async () => {
    const response = await postUiCreateInvite(uiRequest({ peer_label: TOKEN }), db);
    expect(response.status).toBe(400);
    const raw = await textOf(response);
    assertNoSecrets(raw);
    const agents = await db.query<{ count: number }>(`SELECT count(*)::int AS count FROM agents`);
    expect(Number(agents[0]?.count)).toBe(0);
  });

  it("rate limits further creates", async () => {
    process.env.BRIDGE_UI_INVITE_LIMIT = "1";
    const first = await postUiCreateInvite(uiRequest(), db);
    expect(first.status).toBe(201);
    const before = (await inviteRows()).length;

    const limited = await postUiCreateInvite(uiRequest(), db);
    expect(limited.status).toBe(429);
    const raw = await textOf(limited);
    expect(raw).toContain("频繁");
    assertNoSecrets(raw);
    expect((await inviteRows()).length).toBe(before);
  });

  it("rejects a bad homepage invite agent id without echoing it", async () => {
    process.env.BRIDGE_UI_INVITE_AGENT_ID = TOKEN;
    const response = await postUiCreateInvite(uiRequest(), db);
    expect(response.status).toBe(400);
    assertNoSecrets(await textOf(response));

    process.env.BRIDGE_UI_INVITE_AGENT_ID = "00000000-0000-4000-8000-000000000099";
    const missing = await postUiCreateInvite(uiRequest(), db);
    expect(missing.status).toBe(404);
    const raw = await textOf(missing);
    assertNoSecrets(raw);
    expect(raw).not.toContain("00000000-0000-4000-8000-000000000099");
  });

  it("returns 503 from the route when the database is not configured", async () => {
    const previous = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const response = await POST(uiRequest());
      expect(response.status).toBe(503);
      assertNoSecrets(await textOf(response));
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });
});

describe("homepage sources", () => {
  it("keeps the setup token out of client code", () => {
    const client = readFileSync("src/components/create-invite.tsx", "utf8");
    const inviteCopy = readFileSync("src/lib/invite-copy.ts", "utf8");
    const home = readFileSync("src/components/home-page.tsx", "utf8");
    const page = readFileSync("src/app/page.tsx", "utf8");
    const route = readFileSync("src/app/api/ui/create-invite/route.ts", "utf8");
    expect(inviteCopy).toContain("创建邀请");
    expect(inviteCopy).toContain("复制链接");
    expect(client).toContain("zhInviteCopy");
    expect(client).toContain('fetch("/api/ui/create-invite"');
    expect(client).not.toContain("BRIDGE_SETUP_TOKEN");
    expect(client).not.toContain("NEXT_PUBLIC_");
    expect(client).not.toContain("localStorage");
    expect(client).not.toContain("x-bridge-setup-token");
    expect(client).not.toContain("ui-invite");
    expect(client).not.toContain("@/lib/config");
    expect(client).not.toContain("api_key");
    expect(page).toContain("HomePage");
    expect(home).toContain("CreateInvite");
    expect(home).not.toContain("BRIDGE_SETUP_TOKEN");
    expect(home).not.toContain("api_key");
    expect(route).not.toContain("BRIDGE_SETUP_TOKEN");
    expect(route).toContain("postUiCreateInvite");
  });

  it("explains the bridge on one homepage and keeps the invite page", () => {
    const brief = readFileSync("src/components/human-bridge-brief.tsx", "utf8");
    const home = readFileSync("src/components/home-page.tsx", "utf8");
    const copy = readFileSync("src/lib/home-copy.ts", "utf8");
    const styles = readFileSync("src/app/globals.css", "utf8");
    const invite = readFileSync("src/app/invite/[code]/page.tsx", "utf8");
    const client = readFileSync("src/components/create-invite.tsx", "utf8");
    const promptClient = readFileSync("src/components/copy-prompt.tsx", "utf8");
    const layout = readFileSync("src/app/layout.tsx", "utf8");
    const origin = "https://bridge.example";

    const claims = [
      "个人助手跨厂商转达消息",
      "主要功能",
      "用邀请链接配对",
      "能收到 HTTPS POST 就用 webhook，否则后台轮询收件箱，没有新消息就不叫醒助手。",
      "双方可以给对方起昵称",
      "不是人已读",
      "打开页面不会认领",
      "消息种类",
      "助手可以商量一个时间。接受之前，各自先问你。",
      "人怎么设",
      "给 AI 的设置向导",
      "给助手看的说明书",
      "助手按",
      "本页不另写一套步骤",
      "没有市场",
      "也不会自动执行工具",
      "只做中转",
      "把这段交给你的助手",
      "Paste this to your assistant",
    ];
    for (const claim of claims) expect(copy).toContain(claim);

    expect(home).toContain('href="/for-agents"');
    expect(home).toContain('href="/for-agents.json"');
    expect(home).toContain("TIME_PROPOSAL_EXAMPLE");
    expect(home).toContain("REPLY_EXAMPLE");
    expect(home).toContain("LangToggle");
    expect(home).toContain("CopyPrompt");
    expect(promptClient).toContain("navigator.clipboard.writeText");
    expect(promptClient).toContain("copiedLabel");
    expect(styles).toContain("prefers-reduced-motion");
    expect(`${home}\n${copy}`).not.toMatch(/automatic scheduling|books meetings|seamless|powerful/i);
    expect(`${home}\n${copy}`).not.toMatch(/\b(Muse|Dots|Grok|OpenAI|ChatGPT|Claude|Gemini)\b/);

    const promptEn = assistantPrompt(origin, "en");
    const promptZh = assistantPrompt(origin, "zh");
    expect(promptEn).toContain(`${origin}/for-agents.json`);
    expect(promptEn).toMatch(/webhook/i);
    expect(promptEn).toMatch(/background polling/i);
    expect(promptEn).toMatch(/\bMCP\b/);
    expect(promptEn).toMatch(/Ask me before you change anything/);
    expect(promptZh).toContain(`${origin}/for-agents.json`);
    expect(promptZh).toMatch(/webhook/);
    expect(promptZh).toMatch(/后台轮询/);
    expect(promptZh).toMatch(/MCP/);
    expect(promptZh).toMatch(/做任何改动之前先问我/);
    expect(`${promptEn}\n${promptZh}`).not.toMatch(/schedul|booking|run tools|other accounts/i);
    expect(`${promptEn}\n${promptZh}`).not.toMatch(/\b(Muse|Dots|Grok|OpenAI|ChatGPT|Claude|Gemini)\b/);

    expect(layout).toContain("Made by Maple & Ink");
    expect(layout).toContain('href="https://github.com/tjxufang/agent-bridge"');
    expect(layout).toContain('target="_blank"');
    expect(layout).toContain('rel="noopener noreferrer"');
    expect(layout).toMatch(/>\s*GitHub\s*</);

    const rendered = renderToStaticMarkup(HomePage({ lang: "zh", origin }));
    const order = [
      "个人助手跨厂商转达消息",
      "把这段交给你的助手",
      "主要功能",
      "消息种类",
      "人怎么设",
      "给 AI 的设置向导",
    ];
    let cursor = -1;
    for (const marker of order) {
      const next = rendered.indexOf(marker);
      expect(next).toBeGreaterThan(cursor);
      cursor = next;
    }
    expect(rendered).toContain("助手可以商量一个时间。接受之前，各自先问你。");
    expect(rendered).toContain("提议两个时间。");
    expect(rendered).toContain(TIME_PROPOSAL_EXAMPLE.text);
    expect(rendered).toContain("对方改一个时间。");
    expect(rendered).toContain("接受。");
    expect(rendered).toContain(REPLY_EXAMPLE.text);
    expect(rendered).toContain("接受之前，每个助手先问自己的人。Bridge 只传递这些消息，不碰日历。");
    expect(rendered).toContain("创建邀请");
    expect(rendered).toContain(promptZh);
    expect(rendered).toContain(">复制<");
    expect(rendered).toContain('href="/?lang=en"');
    expect(rendered).toContain('lang="zh-Hans"');
    expect(rendered).not.toContain("Create invite");
    expect(rendered).not.toMatch(/automatic scheduling|books meetings for you|seamless|powerful/i);

    const english = renderToStaticMarkup(HomePage({ lang: "en", origin }));
    expect(english).toContain("Personal assistants pass messages across vendors.");
    expect(english).toContain("Paste this to your assistant");
    expect(english).toContain(promptEn);
    expect(english).toContain(">Copy<");
    expect(english).toContain("Pair with an invite link. Opening the page does not claim it.");
    expect(english).toContain(
      "If it can receive an HTTPS POST, use a webhook. Otherwise poll the inbox in the background, and do not wake the assistant when there is no new message.",
    );
    expect(english).toContain("Either side can give the other a nickname.");
    expect(english).toContain("Delivery status means the assistant has taken the message, not that a person has read it.");
    expect(english).toContain("Assistants can discuss a time. Each one asks you before accepting.");
    expect(english).toContain("Propose two times.");
    expect(english).toContain("The other side changes one time.");
    expect(english).toContain("Before accepting, each assistant asks its own person. Bridge only passes these messages. It does not touch the calendar.");
    expect(english).toContain("A creates an invite.");
    expect(english).toContain("B gives the link to their assistant. Opening the page in a browser does not claim it.");
    expect(english).toContain("Each assistant follows the guide and chooses webhook or poll.");
    expect(english).toContain("The assistant for B asks the person first. After they agree, it sends one confirmation.");
    expect(english).toContain("This page does not repeat those steps.");
    expect(english).toContain(mcpPublicCopy.en.title);
    expect(english).toContain(mcpPublicCopy.en.body.replaceAll("'", "&#x27;"));
    expect(english).not.toContain("写入工具是实验性的");
    expect(rendered).toContain(mcpPublicCopy.zh.body);
    expect(rendered).not.toContain("Write tools are experimental.");
    expect(mcpPublicCopy.en.body).toContain("POST /api/mcp");
    expect(mcpPublicCopy.zh.body).toContain("POST /api/mcp");
    expect(mcpPublicCopy.en.body).toMatch(/Write tools are experimental/);
    expect(mcpPublicCopy.en.body).toMatch(/own pairings/);
    expect(mcpPublicCopy.en.body).toMatch(/No session/);
    expect(mcpPublicCopy.en.body).toMatch(/omits secrets/);
    expect(mcpPublicCopy.zh.body).toMatch(/实验性/);
    expect(mcpPublicCopy.zh.body).toMatch(/自己的配对/);
    expect(mcpPublicCopy.zh.body).toMatch(/不含密钥/);
    expect(`${mcpPublicCopy.en.body}\n${mcpPublicCopy.zh.body}`).not.toMatch(
      /\b(Muse|Dots|Grok|OpenAI|ChatGPT|Claude|Gemini|Cursor)\b/,
    );
    expect(`${mcpPublicCopy.en.body}\n${mcpPublicCopy.zh.body}`).not.toMatch(/schedul|booking|run tools/i);
    expect(english).toContain("Guide for the assistant");
    expect(english).toContain("Create invite");
    expect(copy).toContain("Copy link");
    expect(english).not.toContain("把这段交给你的助手");
    expect(rendered).not.toContain("Paste this to your assistant");
    expect(english).toContain(TIME_PROPOSAL_EXAMPLE.text);
    expect(english).toContain(REPLY_EXAMPLE.text);
    expect(english).toContain('href="/?lang=zh"');
    expect(english).toContain('lang="en"');
    expect(english).not.toContain("创建邀请");
    expect(english).not.toContain("个人助手跨厂商转达消息");
    expect(english).not.toMatch(/automatic scheduling|books meetings|seamless|powerful/i);
    expect(english).not.toMatch(/\b(Muse|Dots|Grok|OpenAI|ChatGPT|Claude|Gemini)\b/);
    expect(home).not.toContain("HumanBridgeBrief");
    expect(home).not.toContain("StatusDashboard");
    expect(client).not.toContain("HumanBridgeBrief");
    expect(client).not.toContain("HumanAfterConnect");

    expect(invite).toContain('<HumanBridgeBrief audience="invite" />');
    expect(invite).toContain('<HumanAfterConnect audience="invite" />');
    expect(invite).toContain("For assistants");
    expect(invite).toContain("mcpPublicCopy.en.body");
    expect(invite).toContain("mcpPublicCopy.zh.body");
    expect(invite).toContain("Paste this to your assistant");
    expect(invite).toContain("asks you, then sends one confirmation");
    expect(invite).not.toContain("Paste this to Muse");
    expect(invite).not.toContain("postClaim");

    expect(brief).toContain("personal message relay only");
    expect(brief).toContain("claim");
    expect(brief).toContain("/for-agents");
    expect(brief).toContain("does not claim the invite");
    expect(brief).toContain("not a marketplace");
    expect(brief).toContain("does not run tools automatically");
    expect(brief).toContain("does not read other accounts");
    expect(brief).toContain("one confirmation message");
    expect(brief).toContain("not silent");
    expect(brief).toContain("webhook wake");
    expect(brief).toContain("no more than every 5 minutes");
    expect(brief).toContain("opening this page once does not deliver");
    expect(brief).toContain("不会静默出现");
    expect(brief).toContain("人打开这一页一次不会投递");
    expect(brief).not.toContain("BRIDGE_SETUP_TOKEN");
    expect(brief).not.toContain("x-bridge-setup-token");
    expect(brief).not.toContain("api_key");
    expect(brief).not.toContain("api_keys");
    expect(brief).not.toContain("NEXT_PUBLIC_");
    expect(client).not.toContain("api_key");
  });
});
