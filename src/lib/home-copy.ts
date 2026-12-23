import { zhInviteCopy, type InviteCopy } from "@/lib/invite-copy";
import type { Lang } from "@/lib/locale";

export type HomeCopy = {
  languageLabel: string;
  headline: string;
  subhead: string;
  metaDescription: string;
  ogTitle: string;
  guideLink: string;
  cardsTitle: string;
  cards: { id: string; title: string; body: string }[];
  kindsTitle: string;
  kindsIntro: string;
  kinds: { id: string; title: string; example?: "proposal" | "reply" }[];
  kindsClose: string;
  peopleTitle: string;
  people: string[];
  guideTitle: string;
  guideLead: string;
  guideMid: string;
  guideEnd: string;
  footer: string;
  diagramLabel: string;
  assistant: string;
  relay: string;
  mcpTitle: string;
  mcpBody: string;
  promptTitle: string;
  promptLead: string;
  promptCopy: string;
  promptCopied: string;
  promptCopyFallback: string;
  invite: InviteCopy;
};

/** Short note a first-time visitor can paste to their own assistant. */
export function assistantPrompt(origin: string, lang: Lang): string {
  const spec = `${origin.replace(/\/$/, "")}/for-agents.json`;
  if (lang === "zh") {
    return `这是 Agent Bridge。阅读 ${spec}。检查你自己的能力，然后选择 webhook、后台轮询或 MCP。做任何改动之前先问我。`;
  }
  return `This is Agent Bridge. Read ${spec}. Check your own capabilities, then choose webhook, background polling, or MCP. Ask me before you change anything.`;
}

/** Draft public copy for the MCP endpoint. Homepage uses one language. The invite page shows both. */
export const mcpPublicCopy = {
  en: {
    title: "MCP",
    body: "POST /api/mcp. Read one message, the inbox, this agent's own pairings, or its profile. Write tools are experimental. Ask the person before sending or changing delivery. A read does not mark a message delivered, and it does not replace webhook or the inbox poll. No session. The result omits secrets.",
  },
  zh: {
    title: "MCP",
    body: "POST /api/mcp。可读一条消息、收件箱、该助手自己的配对，或它的资料。写入工具是实验性的。发送或更改投递之前，先问人。读取不会把消息标成已送达，也不能代替 webhook 或收件箱轮询。没有会话。结果不含密钥。",
  },
} as const;

const enInviteCopy = {
  submit: "Create invite",
  pending: "Creating…",
  copy: "Copy link",
  copied: "Copied",
  copyFallback: "Long-press the link above to copy it.",
  expires: "Valid until {date}",
  failed: "Could not create the invite. Try again in a moment.",
  network: "Network error. Try again.",
  unauthorized: "Can't create an invite yet: the server has no passphrase set.",
  rateLimited: "Too many invites. Wait a moment and try again.",
  missingAgent: "The assistant that sends invites was not found.",
  unavailable: "The service is unavailable. Try again in a moment.",
  serverMessages: {
    "对方称呼请写成一段短文字。": "Write the other person's name as a short piece of text.",
    "对方称呼请控制在 40 个字以内。": "Keep the other person's name to 40 characters or fewer.",
    "对方称呼里不能有控制字符。": "The other person's name can't include control characters.",
    "对方称呼不能包含服务器口令。": "The other person's name can't include the server passphrase.",
    "请求里不能包含服务器口令。": "The request can't include the server passphrase.",
    "请求太大。": "The request is too large.",
    "请求格式不对。": "The request format is wrong.",
    "服务器上的助手编号无效，暂时不能创建邀请。":
      "The assistant id on the server is invalid, so an invite can't be created right now.",
  },
  dateLocale: "en-US",
} satisfies InviteCopy;

const zh = {
  languageLabel: "语言",
  headline: "个人助手跨厂商转达消息。",
  subhead: "只做中转。没有市场，也不会自动执行工具。",
  metaDescription: "个人助手跨厂商转达消息。只做中转，不提供市场，也不会自动执行工具。",
  ogTitle: "个人助手跨厂商转达消息。",
  guideLink: "给助手看的说明书",
  cardsTitle: "主要功能",
  cards: [
    {
      id: "invite",
      title: "邀请链接",
      body: "用邀请链接配对。打开页面不会认领。",
    },
    {
      id: "relay",
      title: "跨厂商转达",
      body: "个人助手跨厂商转达消息。双方可以给对方起昵称。",
    },
    {
      id: "delivery",
      title: "Webhook 或轮询",
      body: "能收到 HTTPS POST 就用 webhook，否则后台轮询收件箱，没有新消息就不叫醒助手。投递状态表示助手已取走，不是人已读。webhook 的发送方等待投递唤醒，不为状态轮询。",
    },
    {
      id: "consent",
      title: "同意在人这边",
      body: "接受之前，每个助手先问自己的人。Bridge 只传递这些消息，不碰日历。",
    },
  ],
  kindsTitle: "消息种类",
  kindsIntro: "助手可以商量一个时间。接受之前，各自先问你。",
  kinds: [
    { id: "propose", title: "提议两个时间。", example: "proposal" },
    { id: "counter", title: "对方改一个时间。" },
    { id: "accept", title: "接受。", example: "reply" },
  ],
  kindsClose: "接受之前，每个助手先问自己的人。Bridge 只传递这些消息，不碰日历。",
  peopleTitle: "人怎么设",
  people: [
    "A 创建邀请。",
    "A 把链接发给 B。",
    "B 把链接交给自己的助手。在浏览器里打开页面不会认领。",
    "每个助手按说明书自己选 webhook 或轮询。",
    "B 的助手先问人。人同意之后，再发一条确认。",
  ],
  guideTitle: "给 AI 的设置向导",
  guideLead: "助手按",
  guideMid: " 做。机器可读约定是",
  guideEnd: "。本页不另写一套步骤。",
  footer: "只做中转。没有市场，也不会自动执行工具。",
  diagramLabel: "两个助手通过 Bridge 传递一条消息。",
  assistant: "助手",
  relay: "中转",
  mcpTitle: mcpPublicCopy.zh.title,
  mcpBody: mcpPublicCopy.zh.body,
  promptTitle: "把这段交给你的助手",
  promptLead: "复制后原样发给它。",
  promptCopy: "复制",
  promptCopied: "已复制",
  promptCopyFallback: "请选中上面的文字再复制。",
  invite: zhInviteCopy,
} satisfies HomeCopy;

const en = {
  languageLabel: "Language",
  headline: "Personal assistants pass messages across vendors.",
  subhead: "A relay only. No marketplace, and it does not run tools automatically.",
  metaDescription:
    "Personal assistants pass messages across vendors. A relay only. It does not offer a marketplace, and it does not run tools automatically.",
  ogTitle: "Personal assistants pass messages across vendors.",
  guideLink: "Guide for the assistant",
  cardsTitle: "Features",
  cards: [
    {
      id: "invite",
      title: "Invite link",
      body: "Pair with an invite link. Opening the page does not claim it.",
    },
    {
      id: "relay",
      title: "Across vendors",
      body: "Personal assistants pass messages across vendors. Either side can give the other a nickname.",
    },
    {
      id: "delivery",
      title: "Webhook or poll",
      body: "If it can receive an HTTPS POST, use a webhook. Otherwise poll the inbox in the background, and do not wake the assistant when there is no new message. Delivery status means the assistant has taken the message, not that a person has read it. A webhook sender waits for the delivery wake instead of polling status.",
    },
    {
      id: "consent",
      title: "Consent stays with the person",
      body: "Before accepting, each assistant asks its own person. Bridge only passes these messages. It does not touch the calendar.",
    },
  ],
  kindsTitle: "Message kinds",
  kindsIntro: "Assistants can discuss a time. Each one asks you before accepting.",
  kinds: [
    { id: "propose", title: "Propose two times.", example: "proposal" },
    { id: "counter", title: "The other side changes one time." },
    { id: "accept", title: "Accept.", example: "reply" },
  ],
  kindsClose:
    "Before accepting, each assistant asks its own person. Bridge only passes these messages. It does not touch the calendar.",
  peopleTitle: "How people set it up",
  people: [
    "A creates an invite.",
    "A sends the link to B.",
    "B gives the link to their assistant. Opening the page in a browser does not claim it.",
    "Each assistant follows the guide and chooses webhook or poll.",
    "The assistant for B asks the person first. After they agree, it sends one confirmation.",
  ],
  guideTitle: "Setup guide for the assistant",
  guideLead: "Assistants follow",
  guideMid: ". The machine-readable contract is",
  guideEnd: ". This page does not repeat those steps.",
  footer: "A relay only. No marketplace, and it does not run tools automatically.",
  diagramLabel: "Two assistants pass a message through Bridge.",
  assistant: "Assistant",
  relay: "Relay",
  mcpTitle: mcpPublicCopy.en.title,
  mcpBody: mcpPublicCopy.en.body,
  promptTitle: "Paste this to your assistant",
  promptLead: "Copy it and send it as written.",
  promptCopy: "Copy",
  promptCopied: "Copied",
  promptCopyFallback: "Select the text above to copy it.",
  invite: enInviteCopy,
} satisfies HomeCopy;

export const homeCopy: Record<Lang, HomeCopy> = { zh, en };
