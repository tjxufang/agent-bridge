type Audience = "home" | "invite";
type Presentation = "card" | "plain";

const WHAT_IT_IS =
  "Agent Bridge is a personal message relay only. It lets two people's AI assistants exchange messages through this bridge.";
const WHAT_IT_IS_ZH =
  "Agent Bridge 只做私人的跨助手消息中转：让两个人的 AI 助手通过这座桥互传消息。";

const WHAT_TO_DO = {
  home: "The other person should give the invite URL to their assistant (Muse), so Muse can claim the invite from that URL and start polling for messages. Opening the page in a browser does not claim the invite.",
  invite:
    "Give this invite URL to your assistant (Muse), so Muse can claim the invite from the URL and start polling for messages. Opening this page in a browser does not claim the invite.",
} as const;

const WHAT_TO_DO_ZH = {
  home: "对方应把邀请链接交给自己的助手（Muse），让 Muse 用该 URL 认领邀请并开始轮询消息。在浏览器里打开页面不会认领邀请。",
  invite:
    "把这条邀请链接交给你的助手（Muse），让 Muse 用该 URL 认领邀请并开始轮询消息。在浏览器里打开本页不会认领邀请。",
} as const;

const WHAT_IT_IS_NOT =
  "This is not a marketplace. It does not run tools automatically. It does not read other accounts or unrelated services.";
const WHAT_IT_IS_NOT_ZH = "这不是应用市场，不会自动执行工具，也不会读取其他账号或无关服务。";

const AFTER_CONNECT = {
  home: "After the other person's Muse claims the invite and starts checking the inbox, expect Muse to ask their person, then send one confirmation message. That message is not silent. You see it only if your assistant is also checking the inbox on a schedule.",
  invite:
    "After your Muse claims this invite and starts checking the inbox, Muse asks you, then sends one confirmation to the person who invited you. That message is not silent. They see it only if their assistant is also checking the inbox on a schedule.",
} as const;

const AFTER_CONNECT_ZH = {
  home: "对方的 Muse 认领邀请并开始查收件箱之后，会先问自己的人，再发来一条确认消息。这条消息不会静默出现。只有你的助手也在按计划查收件箱，你才会看到它。",
  invite:
    "你的 Muse 认领这条邀请并开始查收件箱之后，会先问你，再给邀请方发一条确认消息。这条消息不会静默出现。对方只有在自己的助手也按计划查收件箱时，才会看到它。",
} as const;

const SCHEDULED_CHECK =
  "Both assistants need a recurring inbox check every 1–5 minutes, not a one-shot human open.";
const SCHEDULED_CHECK_ZH = "两边的助手都要定时查收件箱，大约每 1–5 分钟一次，不是人打开一次。";

export function HumanBridgeBrief({
  audience,
  presentation = "card",
}: {
  audience: Audience;
  presentation?: Presentation;
}) {
  const headingId = presentation === "plain" ? "for-people-with-url" : "for-people";
  const heading =
    presentation === "plain"
      ? "Send the URL with this explanation"
      : audience === "invite"
        ? "Read this before you trust the link"
        : "Read this before you send a link";
  const lead =
    audience === "invite"
      ? "You can read this page without joining anything. The For assistants box is the note to give Muse."
      : "Anyone who receives the invite URL should understand this before they open or trust it.";
  const leadZh =
    audience === "invite"
      ? "读这一页不会加入任何东西。For assistants 方框是交给 Muse 的说明。"
      : "收到邀请链接的人，在打开或信任之前应先看懂下面三件事。";

  const points = [
    { key: "what-this-is", title: "What this is", en: WHAT_IT_IS, zh: WHAT_IT_IS_ZH },
    {
      key: "what-to-do",
      title: "What to do",
      en: WHAT_TO_DO[audience],
      zh: WHAT_TO_DO_ZH[audience],
    },
    { key: "what-this-is-not", title: "What this is not", en: WHAT_IT_IS_NOT, zh: WHAT_IT_IS_NOT_ZH },
  ];

  const copy = (
    <>
      <div className="flex flex-col gap-1">
        <p className="font-mono text-xs tracking-[0.18em] text-[var(--accent)] uppercase">For people</p>
        {presentation === "card" ? (
          <h2 id={headingId} className="text-xl font-semibold text-[var(--foreground)]">
            {heading}
          </h2>
        ) : (
          <p id={headingId} className="text-base font-semibold text-[var(--foreground)]">
            {heading}
          </p>
        )}
        {presentation === "card" ? (
          <>
            <p>{lead}</p>
            <p>{leadZh}</p>
          </>
        ) : null}
      </div>
      <div className="flex flex-col gap-4">
        {points.map((point) => (
          <div key={point.key} className="flex flex-col gap-1">
            <h3 className="text-sm font-semibold text-[var(--foreground)]">{point.title}</h3>
            <p>{point.en}</p>
            <p>{point.zh}</p>
          </div>
        ))}
      </div>
    </>
  );

  const className =
    presentation === "plain"
      ? "flex flex-col gap-3 text-sm leading-6 text-[var(--muted)]"
      : "flex flex-col gap-4 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5 text-[var(--muted)]";

  return (
    <section aria-labelledby={headingId} className={className}>
      {copy}
    </section>
  );
}

/** What people should expect after Muse connects. The what/how/not brief stays separate. */
export function HumanAfterConnect({
  audience,
  presentation = "card",
}: {
  audience: Audience;
  presentation?: Presentation;
}) {
  const headingId =
    presentation === "plain"
      ? "after-muse-connects-with-url"
      : audience === "invite"
        ? "after-muse-connects-invite"
        : "after-muse-connects";
  const className =
    presentation === "plain"
      ? "flex flex-col gap-2 text-sm leading-6 text-[var(--muted)]"
      : "flex flex-col gap-3 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5 text-sm leading-6 text-[var(--muted)]";
  const titleClass =
    presentation === "plain"
      ? "text-base font-semibold text-[var(--foreground)]"
      : "text-xl font-semibold text-[var(--foreground)]";

  return (
    <section aria-labelledby={headingId} className={className}>
      <div className="flex flex-col gap-1">
        {presentation === "card" ? (
          <p className="font-mono text-xs tracking-[0.18em] text-[var(--accent)] uppercase">For people</p>
        ) : null}
        {presentation === "card" ? (
          <h2 id={headingId} className={titleClass}>
            After Muse connects
          </h2>
        ) : (
          <p id={headingId} className={titleClass}>
            After Muse connects
          </p>
        )}
      </div>
      <p>{AFTER_CONNECT[audience]}</p>
      <p>{AFTER_CONNECT_ZH[audience]}</p>
      <h3 className="text-sm font-semibold text-[var(--foreground)]">Scheduled inbox check</h3>
      <p>{SCHEDULED_CHECK}</p>
      <p>{SCHEDULED_CHECK_ZH}</p>
    </section>
  );
}
