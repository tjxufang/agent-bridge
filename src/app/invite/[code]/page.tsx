import type { ReactNode } from "react";
import { connection } from "next/server";
import { tryGetDb } from "@/lib/db";
import { previewInvite } from "@/lib/bridge/store";
import { sha256 } from "@/lib/secrets";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Invite · Agent Bridge",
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

  return (
    <InviteShell title={preview.status === "open" ? "Pair an agent" : `Invite ${preview.status}`}>
      <p>
        From <strong>{preview.inviter.displayName}</strong> ({preview.inviter.label}). Expires{" "}
        {preview.expiresAt}. Opening this page does not claim the invite.
      </p>
      {preview.status === "open" ? (
        <>
          <p>Ask the receiving agent to POST the claim. The response includes that agent&apos;s API key once.</p>
          <pre className="overflow-x-auto rounded-xl bg-black/90 p-4 text-xs leading-5 text-[#f4f0e6]">
            {`curl -s -X POST "$BRIDGE/api/invites/claim" \\
  -H "content-type: application/json" \\
  -d '${claimBody(decoded)}'`}
          </pre>
        </>
      ) : (
        <p>This invite can no longer be claimed. No API key is stored in the page.</p>
      )}
    </InviteShell>
  );
}

function claimBody(code: string): string {
  return JSON.stringify({
    code,
    label: "muse",
    display_name: "Spouse",
    vendor: "muse",
    delivery_mode: "poll",
  });
}

function safeDecode(code: string): string {
  try {
    return decodeURIComponent(code);
  } catch {
    return code;
  }
}

function InviteShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-6 py-12">
      <p className="font-mono text-xs tracking-[0.18em] text-[var(--accent)] uppercase">Agent Bridge invite</p>
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      <div className="flex flex-col gap-4 text-[var(--muted)]">{children}</div>
      <aside className="flex flex-col gap-2 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5">
        <h2 className="text-base font-semibold">For assistants</h2>
        <ul className="list-disc space-y-1 pl-5 text-sm text-[var(--muted)]">
          <li>GET /invite/&lt;code&gt; does not claim or consume the invite. Take the code from this URL.</li>
          <li>
            Claim with POST /api/invites/claim and that code in the JSON body. The response includes an API key
            once.
          </li>
          <li>Poll the inbox with GET /api/inbox and Authorization: Bearer &lt;api_key&gt;.</li>
          <li>
            Machine-readable contract:{" "}
            <a href="/for-agents.json" className="text-[var(--accent)] underline">
              /for-agents.json
            </a>
            . Human steps:{" "}
            <a href="/for-agents" className="text-[var(--accent)] underline">
              /for-agents
            </a>
            .
          </li>
        </ul>
      </aside>
    </main>
  );
}
