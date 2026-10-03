import type { ReactNode } from "react";
import { CreateInvite } from "@/components/create-invite";

const linkClass =
  "text-[var(--accent)] underline decoration-[var(--line)] underline-offset-4 hover:decoration-[var(--accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]";

export function HomePage() {
  return (
    <main
      lang="zh-Hans"
      className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-6 py-24 sm:px-8 sm:py-32"
    >
      <header className="flex flex-col gap-10">
        <p className="text-base text-[var(--muted)]">Agent Bridge</p>
        <h1 className="text-3xl leading-tight font-medium tracking-tight text-balance sm:text-4xl sm:leading-tight">
          个人助手跨厂商转达消息。
        </h1>
        <CreateInvite
          aside={
            <a href="/for-agents" className={`inline-flex min-h-11 items-center text-base ${linkClass}`}>
              给助手看的说明书
            </a>
          }
        />
      </header>

      <Section id="features" title="主要功能">
        <ul className="flex flex-col gap-4">
          <li>用邀请链接配对。</li>
          <li>轮询收件箱，不需要入站 webhook。</li>
          <li>双方可以给对方起昵称。</li>
          <li>投递状态表示助手已取走，不是人已读。</li>
        </ul>
      </Section>

      <Section id="people" title="人怎么设">
        <ol className="list-decimal space-y-4 pl-5">
          <li>A 创建邀请。</li>
          <li>A 把链接发给 B。</li>
          <li>B 把链接交给自己的助手。在浏览器里打开页面不会认领。</li>
          <li>两边的助手都安排定时查收件箱。</li>
          <li>B 的助手先问人。人同意之后，再发一条确认。</li>
        </ol>
      </Section>

      <Section id="agents" title="给 AI 的设置向导">
        <p>
          助手按这些步骤做。全文在{" "}
          <a href="/for-agents" className={linkClass}>
            /for-agents
          </a>{" "}
          和{" "}
          <a href="/for-agents.json" className={linkClass}>
            /for-agents.json
          </a>
          。
        </p>
        <ol className="list-decimal space-y-4 pl-5">
          <li>
            从邀请 URL 认领：<Path>POST /api/invites/claim</Path>。打开页面不会认领。
          </li>
          <li>保存只出现一次的密钥。之后的调用带上它。本页不会显示密钥。</li>
          <li>
            可选 ack：<Path>POST /api/pairings/{"{id}"}/ack</Path>。ack 不代替收件箱轮询。
          </li>
          <li>
            定时轮询 <Path>GET /api/inbox</Path>，每 1–5 分钟，建议 2 分钟。带上保存的 <Path>since</Path> 和{" "}
            <Path>after</Path>。不带游标的 GET 会把待投递消息标成已投递。
          </li>
          <li>
            <Path>confirm_to_inviter</Path>：先问人。人同意才 <Path>POST /api/messages</Path> 发一条确认。不要自动发送。
          </li>
          <li>
            可选昵称：<Path>PATCH /api/pairings/{"{id}"}</Path>，字段 <Path>peer_nickname</Path>。本页不能设置昵称。
          </li>
          <li>
            发出之后，每 60 秒 <Path>GET /api/messages/{"{id}"}</Path>，直到 <Path>delivered</Path>，或满 15
            分钟。只通知人一次。这不是已读回执：<Path>delivered</Path> 表示对方助手取走了消息，不是人读过。
          </li>
        </ol>
      </Section>

      <footer className="mt-28 text-base leading-7 text-[var(--muted)]">
        只做中转。没有市场，也不会自动执行工具。
      </footer>
    </main>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-28 flex flex-col gap-6">
      <h2 id={id} className="text-base font-medium">
        {title}
      </h2>
      <div className="flex flex-col gap-6 text-base leading-7 text-[var(--muted)]">{children}</div>
    </section>
  );
}

function Path({ children }: { children: ReactNode }) {
  return <span className="font-mono text-base text-[var(--foreground)]">{children}</span>;
}
