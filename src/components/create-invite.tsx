"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { zhInviteCopy, type InviteCopy } from "@/lib/invite-copy";

type InviteResult = {
  url: string;
  expiresAt: string;
};

export function CreateInvite({
  aside,
  copy = zhInviteCopy,
  variant = "default",
}: {
  aside?: ReactNode;
  copy?: InviteCopy;
  variant?: "default" | "hero";
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<InviteResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyHint, setCopyHint] = useState<string | null>(null);
  const copyTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimer.current != null) window.clearTimeout(copyTimer.current);
    };
  }, []);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    setCopied(false);
    setCopyHint(null);

    try {
      const response = await fetch("/api/ui/create-invite", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({}),
      });
      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok) {
        setResult(null);
        setError(messageFor(response.status, errorMessage(payload), copy));
        return;
      }
      const invite = readInvite(payload);
      if (!invite) {
        setResult(null);
        setError(copy.failed);
        return;
      }
      setResult({ url: invite.url, expiresAt: invite.expiresAt });
    } catch {
      setResult(null);
      setError(copy.network);
    } finally {
      setPending(false);
    }
  }

  async function onCopy() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.url);
      setCopied(true);
      setCopyHint(null);
      if (copyTimer.current != null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
      setCopyHint(copy.copyFallback);
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <form onSubmit={onSubmit} className="flex flex-col gap-6" autoComplete="off">
        {error ? (
          <p role="alert" className="text-base text-[var(--accent)]">
            {error}
          </p>
        ) : null}
        <div
          className={
            variant === "hero"
              ? "flex flex-col items-start gap-4 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-8 sm:gap-y-3"
              : "flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:gap-8"
          }
        >
          <button
            type="submit"
            disabled={pending}
            className={
              variant === "hero"
                ? "inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--accent)] px-6 py-3 text-base text-[var(--background)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-60"
                : "inline-flex min-h-11 w-full items-center justify-center bg-[var(--accent)] px-5 py-3 text-base text-[var(--background)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-60 sm:w-auto"
            }
          >
            {pending ? copy.pending : copy.submit}
          </button>
          {aside}
        </div>
      </form>

      {result ? (
        <div className="flex flex-col items-start gap-4" aria-live="polite">
          <p className="w-full font-mono text-base leading-7 break-all">{result.url}</p>
          <button
            type="button"
            onClick={onCopy}
            className="inline-flex min-h-11 items-center text-base text-[var(--accent)] underline decoration-[var(--line)] underline-offset-4 hover:decoration-[var(--accent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          >
            {copied ? copy.copied : copy.copy}
          </button>
          {copyHint ? <p className="text-base text-[var(--muted)]">{copyHint}</p> : null}
          {result.expiresAt ? (
            <p className="text-base text-[var(--muted)]">
              {copy.expires.replace("{date}", formatExpiry(result.expiresAt, copy.dateLocale))}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function readInvite(payload: unknown): { url: string; expiresAt: string } | null {
  if (!payload || typeof payload !== "object") return null;
  const invite = (payload as { invite?: unknown }).invite;
  if (!invite || typeof invite !== "object") return null;
  const url = (invite as { url?: unknown }).url;
  const expiresAt = (invite as { expires_at?: unknown }).expires_at;
  if (typeof url !== "string" || typeof expiresAt !== "string") return null;
  if (!url.startsWith("https://") && !url.startsWith("http://")) return null;
  return { url, expiresAt };
}

function errorMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const error = (payload as { error?: unknown }).error;
  if (!error || typeof error !== "object") return null;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" ? message : null;
}

function messageFor(status: number, serverMessage: string | null, copy: InviteCopy): string {
  if (status === 401) return copy.unauthorized;
  if (status === 429) return copy.rateLimited;
  if (status === 404) return copy.missingAgent;
  if (status === 503 || status >= 500) return copy.unavailable;
  if (serverMessage && Object.prototype.hasOwnProperty.call(copy.serverMessages, serverMessage)) {
    return copy.serverMessages[serverMessage];
  }
  return copy.failed;
}

function formatExpiry(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(locale);
}
