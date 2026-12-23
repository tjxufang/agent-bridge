import type { ReactNode } from "react";
import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";
import { BridgeDiagram } from "@/components/bridge-diagram";
import { CopyPrompt } from "@/components/copy-prompt";
import { CreateInvite } from "@/components/create-invite";
import { LangToggle } from "@/components/lang-toggle";
import { REPLY_EXAMPLE, TIME_PROPOSAL_EXAMPLE } from "@/lib/for-agents";
import { assistantPrompt, homeCopy } from "@/lib/home-copy";
import type { Lang } from "@/lib/locale";

const linkClass =
  "text-[var(--accent)] underline decoration-[var(--line)] underline-offset-4 hover:decoration-[var(--accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]";

const EXAMPLES = {
  proposal: TIME_PROPOSAL_EXAMPLE.text,
  reply: REPLY_EXAMPLE.text,
} as const;

export function HomePage({ lang, origin }: { lang: Lang; origin: string }) {
  const copy = homeCopy[lang];
  const htmlLang = lang === "zh" ? "zh-Hans" : "en";
  const prompt = assistantPrompt(origin, lang);

  return (
    <main
      lang={htmlLang}
      className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-6 py-8 sm:px-10 sm:py-12 lg:px-12 lg:py-14"
    >
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <Link
          href="/"
          className="inline-flex min-h-11 items-center gap-2.5 text-base font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          <BrandMark className="size-10 shrink-0" />
          Agent Bridge
        </Link>
        <LangToggle lang={lang} label={copy.languageLabel} />
      </header>

      <section aria-labelledby="hero-title" className="mt-16 grid items-center gap-16 lg:mt-24 lg:grid-cols-2 lg:gap-20">
        <div className="flex flex-col items-start gap-8">
          <h1
            id="hero-title"
            className="max-w-xl text-4xl leading-[1.12] font-medium text-balance sm:text-5xl sm:leading-[1.08] lg:text-6xl"
          >
            {copy.headline}
          </h1>
          <p className="max-w-lg text-lg leading-8 text-pretty text-[var(--muted)] sm:text-xl sm:leading-9">
            {copy.subhead}
          </p>
          <CreateInvite
            variant="hero"
            copy={copy.invite}
            aside={
              <a href="/for-agents" className={`inline-flex min-h-11 items-center text-base ${linkClass}`}>
                {copy.guideLink}
              </a>
            }
          />
        </div>
        <BridgeDiagram
          label={copy.diagramLabel}
          assistant={copy.assistant}
          relay={copy.relay}
        />
      </section>

      <section aria-labelledby="assistant-prompt" className="mt-16 flex flex-col gap-6 sm:mt-20">
        <div className="flex max-w-2xl flex-col gap-3">
          <h2 id="assistant-prompt" className="text-2xl font-medium tracking-tight text-balance sm:text-3xl">
            {copy.promptTitle}
          </h2>
          <p className="text-base leading-7 text-pretty text-[var(--muted)]">{copy.promptLead}</p>
        </div>
        <CopyPrompt
          prompt={prompt}
          copyLabel={copy.promptCopy}
          copiedLabel={copy.promptCopied}
          fallback={copy.promptCopyFallback}
        />
      </section>

      <Section id="features" title={copy.cardsTitle}>
        <ul className="grid gap-4 sm:grid-cols-2 sm:gap-5">
          {copy.cards.map((card) => (
            <li
              key={card.id}
              className="flex flex-col gap-4 rounded-3xl border border-[var(--line)] bg-[var(--card)] p-8 sm:p-10"
            >
              <h3 className="text-xl font-medium tracking-tight">{card.title}</h3>
              <p className="text-base leading-7 text-pretty text-[var(--muted)]">{card.body}</p>
            </li>
          ))}
        </ul>
      </Section>

      <Section id="kinds" title={copy.kindsTitle}>
        <p className="max-w-2xl text-lg leading-8 text-pretty text-[var(--muted)]">{copy.kindsIntro}</p>
        <ol className="grid gap-12 lg:grid-cols-3">
          {copy.kinds.map((step, index) => (
            <li key={step.id} className="flex flex-col gap-4">
              <StepIndex n={index + 1} />
              <h3 className="text-xl font-medium tracking-tight">{step.title}</h3>
              {step.example ? (
                <p className="border-l border-[var(--line)] pl-4 text-base leading-7 text-pretty text-[var(--muted)]">
                  {EXAMPLES[step.example]}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
        <p className="max-w-2xl text-base leading-7 text-pretty text-[var(--muted)]">{copy.kindsClose}</p>
      </Section>

      <Section id="people" title={copy.peopleTitle}>
        <ol className="flex max-w-2xl flex-col gap-8">
          {copy.people.map((step, index) => (
            <li key={step} className="grid grid-cols-[auto_1fr] items-baseline gap-5">
              <StepIndex n={index + 1} />
              <p className="text-base leading-7 text-pretty text-[var(--muted)]">{step}</p>
            </li>
          ))}
        </ol>
      </Section>

      <section
        aria-labelledby="agents"
        className="mt-28 rounded-3xl border border-[var(--line)] bg-[var(--card)] p-8 sm:mt-36 sm:p-12 lg:mt-44"
      >
        <h2 id="agents" className="text-3xl font-medium tracking-tight text-balance sm:text-4xl">
          {copy.guideTitle}
        </h2>
        <p className="mt-8 max-w-2xl text-base leading-7 text-pretty text-[var(--muted)]">
          {copy.guideLead}{" "}
          <a href="/for-agents" className={linkClass}>
            /for-agents
          </a>
          {copy.guideMid}{" "}
          <a href="/for-agents.json" className={linkClass}>
            /for-agents.json
          </a>
          {copy.guideEnd}
        </p>
        <h3 className="mt-10 text-xl font-medium tracking-tight">{copy.mcpTitle}</h3>
        <p className="mt-4 max-w-2xl text-base leading-7 text-pretty text-[var(--muted)]">{copy.mcpBody}</p>
      </section>

      <footer className="mt-28 text-base leading-7 text-[var(--muted)] sm:mt-36">{copy.footer}</footer>
    </main>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-28 flex flex-col gap-10 sm:mt-36 lg:mt-44">
      <h2 id={id} className="text-3xl font-medium tracking-tight text-balance sm:text-4xl">
        {title}
      </h2>
      {children}
    </section>
  );
}

function StepIndex({ n }: { n: number }) {
  return (
    <span className="text-sm font-medium text-[var(--accent)] tabular-nums">{String(n).padStart(2, "0")}</span>
  );
}
