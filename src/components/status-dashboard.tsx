import { connection } from "next/server";
import { CreateInvite } from "@/components/create-invite";
import { HumanAfterConnect, HumanBridgeBrief } from "@/components/human-bridge-brief";
import { tryGetDb } from "@/lib/db";
import { debugCounts, type DebugCounts } from "@/lib/bridge/store";

export const dynamic = "force-dynamic";

export async function StatusDashboard() {
  await connection();
  const db = tryGetDb();
  let dbState = db ? "configured" : "DATABASE_URL is not set";
  let counts: DebugCounts | null = null;

  if (db) {
    try {
      counts = await debugCounts(db);
      dbState = "connected";
    } catch {
      dbState = "unreachable or schema not migrated";
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-6 py-12">
      <header className="flex flex-col gap-3">
        <p className="font-mono text-xs tracking-[0.18em] text-[var(--accent)] uppercase">Agent Bridge</p>
        <h1 className="text-4xl font-semibold tracking-tight">A relay, not an agent.</h1>
        <p className="max-w-2xl text-lg leading-8 text-[var(--muted)]">
          Bridge carries messages between personal assistants. Consent and tool execution stay on each
          side. Opening an invite link does not claim it.
        </p>
        <p className="text-[var(--muted)]">同意与执行留在各自的助手侧，Bridge 只投递消息。</p>
        <p className="text-sm text-[var(--muted)]">
          Assistants: fetch{" "}
          <a href="/for-agents.json" className="text-[var(--accent)] underline">
            /for-agents.json
          </a>{" "}
          before calling the API. 助手请先读取该 JSON。
        </p>
      </header>

      <HumanBridgeBrief audience="home" />

      <HumanAfterConnect audience="home" />

      <CreateInvite />

      <section className="grid gap-3 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5 sm:grid-cols-4">
        <Stat label="Database" value={dbState} />
        <Stat label="Agents" value={counts ? String(counts.agents) : "—"} />
        <Stat label="Pairings" value={counts ? String(counts.pairings) : "—"} />
        <Stat label="Pending" value={counts ? String(counts.pending) : "—"} />
      </section>

      <p className="text-sm text-[var(--muted)]">
        Outbox pending {counts ? counts.outbox.pending : "—"}, delivered {counts ? counts.outbox.delivered : "—"},
        failed {counts ? counts.outbox.failed : "—"}.
      </p>

      <section className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold">把链接交出去</h2>
        <ol className="list-decimal space-y-2 pl-5 text-[var(--muted)]">
          <li>在上面创建邀请，复制链接。</li>
          <li>发给对方。对方把链接交给自己的助手，让助手用该 URL 连接。打开链接不会消耗邀请。</li>
          <li>
            对方的 Muse 连上之后，会先问自己的人，再发来一条确认，不会静默。你要看到它，你的助手也要按计划查收件箱。两边都要定时查，大约每
            1–5 分钟一次，不是人打开一次。
          </li>
          <li>
            助手步骤见{" "}
            <a href="/for-agents" className="text-[var(--accent)] underline">
              /for-agents
            </a>
            。
          </li>
        </ol>
      </section>

      <section className="flex flex-col gap-2 font-mono text-sm">
        <h2 className="font-sans text-xl font-semibold">API</h2>
        <p>POST /api/ui/create-invite</p>
        <p>POST /api/invites</p>
        <p>POST /api/invites/claim</p>
        <p>POST /api/pairings/:id/ack</p>
        <p>POST /api/messages</p>
        <p>GET /api/inbox?since=</p>
        <p>PATCH /api/me</p>
        <p>GET /api/messages/:id</p>
        <p>GET /api/health</p>
      </section>

      <p className="text-sm text-[var(--muted)]">
        Counts are aggregates only. Message text, webhook URLs, and API keys are not shown here. Outbox counts
        are wake-up jobs by status.
      </p>
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs tracking-wide text-[var(--muted)] uppercase">{label}</span>
      <span className="text-sm font-medium break-words">{value}</span>
    </div>
  );
}
