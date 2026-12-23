"use client";

import { useEffect, useRef, useState } from "react";

export function CopyPrompt({
  prompt,
  copyLabel,
  copiedLabel,
  fallback,
}: {
  prompt: string;
  copyLabel: string;
  copiedLabel: string;
  fallback: string;
}) {
  const [copied, setCopied] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current != null) window.clearTimeout(timer.current);
    };
  }, []);

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      setHint(null);
      if (timer.current != null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
      setHint(fallback);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 rounded-3xl border border-[var(--line)] bg-[var(--card)] p-6 sm:flex-row sm:items-center sm:gap-6 sm:p-8">
        <p className="min-w-0 flex-1 text-base leading-7 text-pretty">{prompt}</p>
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex min-h-11 min-w-[5.75rem] shrink-0 items-center justify-center self-start rounded-full border border-[var(--line)] px-5 text-sm text-[var(--foreground)] hover:border-[var(--foreground)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] sm:self-center"
        >
          {copied ? copiedLabel : copyLabel}
        </button>
      </div>
      <p className="sr-only" aria-live="polite">
        {copied ? copiedLabel : ""}
      </p>
      {hint ? <p className="text-base text-[var(--muted)]">{hint}</p> : null}
    </div>
  );
}
