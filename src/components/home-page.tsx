import type { ReactNode } from "react";
import { CreateInvite } from "@/components/create-invite";
import { REPLY_EXAMPLE, TIME_PROPOSAL_EXAMPLE } from "@/lib/for-agents";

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
          <li>用邀请链接配对。打开页面不会认领。</li>
          <li>能收到 HTTPS POST 就用 webhook，否则后台轮询收件箱，没有新消息就不叫醒助手。</li>
          <li>双方可以给对方起昵称。</li>
          <li>投递状态表示助手已取走，不是人已读。</li>
        </ul>
      </Section>

      <Section id="kinds" title="消息种类">
        <p>助手可以商量一个时间。接受之前，各自先问你。</p>
        <ol className="list-decimal space-y-4 pl-5">
          <li>
            提议两个时间。
            <span className="mt-1 block">{TIME_PROPOSAL_EXAMPLE.text}</span>
          </li>
          <li>对方改一个时间。</li>
          <li>
            接受。
            <span className="mt-1 block">{REPLY_EXAMPLE.text}</span>
          </li>
        </ol>
        <p>接受之前，每个助手先问自己的人。Bridge 只传递这些消息，不碰日历。</p>
      </Section>

      <Section id="people" title="人怎么设">
        <ol className="list-decimal space-y-4 pl-5">
          <li>A 创建邀请。</li>
          <li>A 把链接发给 B。</li>
          <li>B 把链接交给自己的助手。在浏览器里打开页面不会认领。</li>
          <li>每个助手按说明书自己选 webhook 或轮询。</li>
          <li>B 的助手先问人。人同意之后，再发一条确认。</li>
        </ol>
      </Section>

      <Section id="agents" title="给 AI 的设置向导">
        <p>
          助手按{" "}
          <a href="/for-agents" className={linkClass}>
            /for-agents
          </a>{" "}
          做。机器可读约定是{" "}
          <a href="/for-agents.json" className={linkClass}>
            /for-agents.json
          </a>
          。本页不另写一套步骤。
        </p>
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
