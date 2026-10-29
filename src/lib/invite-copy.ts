export type InviteCopy = {
  submit: string;
  pending: string;
  copy: string;
  copied: string;
  copyFallback: string;
  expires: string;
  failed: string;
  network: string;
  unauthorized: string;
  rateLimited: string;
  missingAgent: string;
  unavailable: string;
  serverMessages: Record<string, string>;
  dateLocale: string;
};

const SERVER_MESSAGES = [
  "对方称呼请写成一段短文字。",
  "对方称呼请控制在 40 个字以内。",
  "对方称呼里不能有控制字符。",
  "对方称呼不能包含服务器口令。",
  "请求里不能包含服务器口令。",
  "请求太大。",
  "请求格式不对。",
  "服务器上的助手编号无效，暂时不能创建邀请。",
] as const;

export const zhInviteCopy = {
  submit: "创建邀请",
  pending: "正在创建…",
  copy: "复制链接",
  copied: "已复制",
  copyFallback: "请长按上面的链接复制。",
  expires: "有效期至 {date}",
  failed: "创建邀请失败，请稍后再试。",
  network: "网络出错了，请再试一次。",
  unauthorized: "还不能创建邀请：服务器还没有配置口令。",
  rateLimited: "创建太频繁，请过一会儿再试。",
  missingAgent: "找不到用来发邀请的助手。",
  unavailable: "服务暂时不可用，请稍后再试。",
  serverMessages: Object.fromEntries(SERVER_MESSAGES.map((message) => [message, message])),
  dateLocale: "zh-CN",
} satisfies InviteCopy;
