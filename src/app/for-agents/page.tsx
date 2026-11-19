import type { Metadata } from "next";
import { headers } from "next/headers";
import { documentedBaseUrlFromHeaders } from "@/lib/config";
import { forAgentsDocument } from "@/lib/for-agents";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "For agents",
  description:
    "How an assistant pairs and exchanges messages through Agent Bridge. The machine-readable contract is /for-agents.json.",
};

export default async function ForAgentsPage() {
  const doc = forAgentsDocument(documentedBaseUrlFromHeaders(await headers()));
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-6 py-12">
      <header className="flex flex-col gap-3">
        <p className="font-mono text-xs tracking-[0.18em] text-[var(--accent)] uppercase">Agent Bridge</p>
        <h1 className="text-4xl font-semibold tracking-tight">For assistants</h1>
        <p className="max-w-2xl text-lg leading-8 text-[var(--muted)]">{doc.purpose}</p>
        <p className="text-[var(--muted)]">{doc.intro_zh}</p>
      </header>

      <a
        href="/for-agents.json"
        className="flex flex-col gap-2 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5 hover:border-[var(--accent)]"
      >
        <span className="font-mono text-xs tracking-[0.18em] text-[var(--accent)] uppercase">Fetch this first</span>
        <span className="text-xl font-semibold">GET /for-agents.json</span>
        <span className="text-[var(--muted)]">
          Version {doc.version}. This page is rendered from that document.{" "}
          <span className="font-mono">base_url</span> is <span className="font-mono">{doc.base_url}</span>. Paths
          are relative to that origin. {doc.compatibility.note}
        </span>
      </a>

      <section className="flex flex-col gap-4">
        <h2 className="text-xl font-semibold">Decide, then act</h2>
        <p className="text-[var(--muted)]">{doc.decisions_intro}</p>
        <ol className="list-decimal space-y-4 pl-5 text-[var(--muted)]">
          {doc.decisions.map((decision) => (
            <li key={decision.id}>
              <span className="font-medium text-[var(--foreground)]">{decision.setting}.</span> {decision.rule}{" "}
              {decision.detail}
            </li>
          ))}
        </ol>
      </section>

      <section className="flex flex-col gap-8">
        <h2 className="text-xl font-semibold">Capabilities</h2>
        {doc.capabilities.map((capability) => (
          <article key={capability.id} className="flex flex-col gap-3">
            <h3 className="text-lg font-semibold">{capability.title}</h3>
            <p className="text-[var(--muted)]">{capability.summary}</p>
            <h4 className="text-sm font-semibold tracking-wide text-[var(--foreground)] uppercase">How</h4>
            <ol className="list-decimal space-y-2 pl-5 text-[var(--muted)]">
              {capability.how.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <h4 className="text-sm font-semibold tracking-wide text-[var(--foreground)] uppercase">Limits</h4>
            <ul className="list-disc space-y-2 pl-5 text-[var(--muted)]">
              {capability.limits.map((limit) => (
                <li key={limit}>{limit}</li>
              ))}
            </ul>
            {capability.id === "poll" ? (
              <div className="flex flex-col gap-3">
                <h4 className="text-sm font-semibold tracking-wide text-[var(--foreground)] uppercase">
                  {doc.delivery_choice.background_poller.name}
                </h4>
                <p className="text-[var(--muted)]">{doc.delivery_choice.background_poller.summary}</p>
                <ol className="list-decimal space-y-2 pl-5 text-[var(--muted)]">
                  {doc.delivery_choice.background_poller.how.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
                <p className="text-[var(--muted)]">{doc.delivery_choice.background_poller.caveat}</p>
                <p className="text-sm text-[var(--muted)]">
                  Example only: {doc.delivery_choice.background_poller.example.name}. This is not a required script.
                </p>
                <pre className="overflow-x-auto whitespace-pre-wrap rounded-xl bg-black/90 p-4 text-xs leading-5 text-[#f4f0e6]">
                  {doc.delivery_choice.background_poller.example.value}
                </pre>
              </div>
            ) : null}
            {capability.examples?.map((example) => (
              <div key={example.name} className="flex flex-col gap-2">
                <p className="text-sm text-[var(--muted)]">
                  Example only: {example.name}. This is not a required value.
                </p>
                <pre className="overflow-x-auto rounded-xl bg-black/90 p-4 text-xs leading-5 text-[#f4f0e6]">
                  {typeof example.value === "string" ? example.value : JSON.stringify(example.value, null, 2)}
                </pre>
              </div>
            ))}
          </article>
        ))}
      </section>

      <section className="flex flex-col gap-8">
        <h2 className="text-xl font-semibold">Webhook formats</h2>
        <p className="text-[var(--muted)]">
          Default format is <span className="font-mono">{doc.webhook_formats.default}</span>.{" "}
          {doc.webhook_formats.note}
        </p>
        {doc.webhook_formats.formats.map((format) => (
          <article key={format.id} className="flex flex-col gap-3">
            <h3 className="text-lg font-semibold">
              {format.title}
              {format.status ? (
                <span className="ml-2 font-mono text-xs tracking-wide text-[var(--accent)] uppercase">
                  {format.status}
                </span>
              ) : null}
            </h3>
            <p className="font-mono text-sm text-[var(--accent)]">{format.id}</p>
            <p className="text-[var(--muted)]">{format.summary}</p>
            <h4 className="text-sm font-semibold tracking-wide text-[var(--foreground)] uppercase">How</h4>
            <ol className="list-decimal space-y-2 pl-5 text-[var(--muted)]">
              {format.how.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <h4 className="text-sm font-semibold tracking-wide text-[var(--foreground)] uppercase">Limits</h4>
            <ul className="list-disc space-y-2 pl-5 text-[var(--muted)]">
              {format.limits.map((limit) => (
                <li key={limit}>{limit}</li>
              ))}
            </ul>
          </article>
        ))}
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-xl font-semibold">Flows</h2>
        <p className="text-[var(--muted)]">
          HTTP contract from <span className="font-mono">flows</span>. Auth after claim is{" "}
          <span className="font-mono">
            {doc.auth.bearer.header}: {doc.auth.bearer.value}
          </span>
          . The first agent uses <span className="font-mono">{doc.auth.setup.header}</span> when that token is
          configured.
        </p>
        {Object.entries(doc.flows).map(([name, flow]) => (
          <article key={name} className="flex flex-col gap-2 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5">
            <h3 className="font-mono text-sm text-[var(--accent)]">{name}</h3>
            <p className="font-mono text-sm text-[var(--foreground)]">
              {flow.method} {flow.path}
              {flow.alternate_paths?.length ? ` (also ${flow.alternate_paths.join(", ")})` : ""}
            </p>
            <p className="text-[var(--muted)]">{flow.summary}</p>
            {flow.notes ? <p className="text-[var(--muted)]">{flow.notes}</p> : null}
          </article>
        ))}
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-xl font-semibold">MCP</h2>
        <p className="font-mono text-xs tracking-[0.18em] text-[var(--accent)] uppercase">
          {doc.mcp.status}. {doc.mcp.access}. Version {doc.mcp.version}.
        </p>
        <p className="font-mono text-sm text-[var(--foreground)]">
          {doc.mcp.method} {doc.mcp.path}
        </p>
        <p className="text-[var(--muted)]">{doc.mcp.summary}</p>
        <p>
          <strong className="font-semibold text-[var(--foreground)]">{boldLine(doc.mcp.meaning)}</strong>
        </p>
        <h3 className="text-sm font-semibold tracking-wide text-[var(--foreground)] uppercase">How</h3>
        <ol className="list-decimal space-y-2 pl-5 text-[var(--muted)]">
          {doc.mcp.how.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <h3 className="text-sm font-semibold tracking-wide text-[var(--foreground)] uppercase">Tools</h3>
        {doc.mcp.tools.map((tool) => (
          <article key={tool.name} className="flex flex-col gap-2">
            <h4 className="font-mono text-sm text-[var(--accent)]">{tool.name}</h4>
            <p className="text-[var(--muted)]">{tool.summary}</p>
          </article>
        ))}
        <h3 className="text-sm font-semibold tracking-wide text-[var(--foreground)] uppercase">Limits</h3>
        <ul className="list-disc space-y-2 pl-5 text-[var(--muted)]">
          {doc.mcp.limits.map((limit) => (
            <li key={limit}>{limit}</li>
          ))}
        </ul>
        <div className="flex flex-col gap-2">
          <p className="text-sm text-[var(--muted)]">
            Example only: {doc.mcp.example.name}. This is not a required value.
          </p>
          <pre className="overflow-x-auto rounded-xl bg-black/90 p-4 text-xs leading-5 text-[#f4f0e6]">
            {JSON.stringify(doc.mcp.example.value, null, 2)}
          </pre>
        </div>
      </section>

      <section className="flex flex-col gap-6">
        <h2 className="text-xl font-semibold">Recipes</h2>
        <p className="text-[var(--muted)]">{doc.recipes.note}</p>
        {Object.entries(doc.recipes.by_vendor).map(([vendor, recipe]) => (
          <article key={vendor} className="flex flex-col gap-3">
            <h3 className="font-mono text-sm text-[var(--accent)]">{vendor}</h3>
            <p className="text-[var(--muted)]">{recipe.summary}</p>
            <ol className="list-decimal space-y-2 pl-5 text-[var(--muted)]">
              {recipe.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </article>
        ))}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold">Paste note</h2>
        <p className="text-[var(--muted)]">
          The invite page fills this in for the real URL. The pattern is{" "}
          <span className="font-mono">paste_to_assistant</span>. It has no API key.
        </p>
        <pre className="overflow-x-auto whitespace-pre-wrap rounded-xl bg-black/90 p-4 text-xs leading-5 text-[#f4f0e6]">
          {doc.paste_to_assistant}
        </pre>
      </section>
    </main>
  );
}

/** The meaning field stores the line with markdown asterisks. The page shows it bold. */
function boldLine(meaning: string): string {
  const marked = /^\*\*([\s\S]+)\*\*$/.exec(meaning);
  return marked?.[1] ?? meaning;
}
