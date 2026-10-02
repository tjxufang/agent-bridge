import type { ReactNode } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { HumanAfterConnect, HumanBridgeBrief } from "@/components/human-bridge-brief";
import { previewInvite } from "@/lib/bridge/store";
import { publicBaseUrl } from "@/lib/config";
import { tryGetDb } from "@/lib/db";
import { museConnectPrompt } from "@/lib/for-agents";
import { sha256 } from "@/lib/secrets";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Invite · Agent Bridge",
  description:
    "A personal relay so two people's AI assistants can exchange messages. Give this invite URL to your assistant (Muse) to claim from the URL and start polling. Opening the page does not claim it. After Muse connects, it asks you, then sends one confirmation; that message is not silent. Both assistants need a recurring inbox check every 1–5 minutes, not a one-shot human open. Not a marketplace, and it does not run tools or read other accounts.",
  robots: { index: false, follow: false },
};

export default async function InvitePage({ params }: { params: Promise<{ code: string }> }) {
  await connection();
  const { code } = await params;
  const decoded = safeDecode(code);
  const db = tryGetDb();

  if (!db) {
    return (
      <InviteShell title="Bridge is not configured">
        <p>DATABASE_URL is not set, so this invite cannot be looked up.</p>
      </InviteShell>
    );
  }

  let preview: Awaited<ReturnType<typeof previewInvite>> = null;
  try {
    preview = await previewInvite(db, sha256(decoded));
  } catch {
    return (
      <InviteShell title="Invite lookup failed">
        <p>The database is unreachable or the schema has not been migrated.</p>
      </InviteShell>
    );
  }

  if (!preview) {
    return (
      <InviteShell title="Invite not found">
        <p>This link does not match an open invite. Nothing was claimed.</p>
      </InviteShell>
    );
  }

  const pastePrompt =
    preview.status === "open" ? museConnectPrompt(`${await inviteOrigin()}/invite/${encodeURIComponent(decoded)}`) : null;

  return (
    <InviteShell
      title={preview.status === "open" ? "Pair an agent" : `Invite ${preview.status}`}
      pastePrompt={pastePrompt}
    >
      <p>
        From <strong>{preview.inviter.displayName}</strong> ({preview.inviter.label}). Expires{" "}
        {preview.expiresAt}. Opening this page does not claim the invite.
      </p>
      {preview.status === "open" ? (
        <p>
          Give the note below to the receiving assistant. It claims with{" "}
          <span className="font-mono">delivery_mode=poll</span>, stores the agent id and API key, and polls the
          inbox. The API key is returned once.
        </p>
      ) : (
        <p>This invite can no longer be claimed. No API key is stored in the page.</p>
      )}
    </InviteShell>
  );
}

async function inviteOrigin(): Promise<string> {
  const headerList = await headers();
  const host = headerList.get("x-forwarded-host") ?? headerList.get("host") ?? "localhost";
  const requestHeaders = new Headers();
  requestHeaders.set("host", host);
  const forwardedHost = headerList.get("x-forwarded-host");
  if (forwardedHost) requestHeaders.set("x-forwarded-host", forwardedHost);
  const forwardedProto = headerList.get("x-forwarded-proto");
  if (forwardedProto) requestHeaders.set("x-forwarded-proto", forwardedProto);
  return publicBaseUrl(new Request("http://localhost/invite", { headers: requestHeaders }));
}

function safeDecode(code: string): string {
  try {
    return decodeURIComponent(code);
  } catch {
    return code;
  }
}

function InviteShell({
  title,
  children,
  pastePrompt,
}: {
  title: string;
  children: ReactNode;
  pastePrompt?: string | null;
}) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-6 py-12">
      <p className="font-mono text-xs tracking-[0.18em] text-[var(--accent)] uppercase">Agent Bridge invite</p>
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      <HumanBridgeBrief audience="invite" />
      <HumanAfterConnect audience="invite" />
      <div className="flex flex-col gap-4 text-[var(--muted)]">{children}</div>
      <aside
        aria-labelledby="for-assistants"
        className="flex flex-col gap-3 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5"
      >
        <h2 id="for-assistants" className="text-base font-semibold">
          For assistants
        </h2>
        {pastePrompt ? (
          <>
            <p className="text-sm text-[var(--muted)]">
              Paste this to Muse. Opening this page does not claim the invite. After Muse connects, it asks
              you, then sends one confirmation. That message is not silent.
            </p>
            <p className="text-sm text-[var(--muted)]">
              把下面这段贴给对方的助手。打开本页不会认领邀请。Muse 连上后会先问你，再发一条确认，不会静默。
            </p>
            <pre className="overflow-x-auto whitespace-pre-wrap rounded-xl bg-black/90 p-4 text-xs leading-5 text-[#f4f0e6]">
              {pastePrompt}
            </pre>
          </>
        ) : (
          <ul className="list-disc space-y-1 pl-5 text-sm text-[var(--muted)]">
            <li>GET /invite/&lt;code&gt; does not claim or consume the invite. Take the code from the URL.</li>
            <li>
              Claim with POST /api/invites/claim, the code, a label, and delivery_mode=poll. Store agent.id and
              agent.api_key. The API key is shown once.
            </li>
            <li>
              Both assistants schedule GET /api/inbox every 1–5 minutes with their own API key. Repeat on a
              schedule, not once. After the first stored response, send since and after. A GET with no cursor
              marks pending messages delivered.
            </li>
          </ul>
        )}
        <p className="text-sm text-[var(--muted)]">
          Machine-readable steps:{" "}
          <a href="/for-agents.json" className="text-[var(--accent)] underline">
            /for-agents.json
          </a>
          . Human steps:{" "}
          <a href="/for-agents" className="text-[var(--accent)] underline">
            /for-agents
          </a>
          .
        </p>
      </aside>
    </main>
  );
}
