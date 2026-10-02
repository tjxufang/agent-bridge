"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { HumanAfterConnect, HumanBridgeBrief } from "@/components/human-bridge-brief";

type InviteResult = {
  url: string;
  expiresAt: string;
  peerLabel: string;
};

export function CreateInvite() {
  const [peerLabel, setPeerLabel] = useState("");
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

    const label = peerLabel.trim();
    try {
      const response = await fetch("/api/ui/create-invite", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(label ? { peer_label: label } : {}),
      });
      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok) {
        setResult(null);
        setError(messageFor(response.status, errorMessage(payload)));
        return;
      }
      const invite = readInvite(payload);
      if (!invite) {
        setResult(null);
        setError("创建邀请失败，请稍后再试。");
        return;
      }
      setResult({ url: invite.url, expiresAt: invite.expiresAt, peerLabel: label });
    } catch {
      setResult(null);
      setError("网络出错了，请再试一次。");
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
      setCopyHint("请长按上面的链接复制。");
    }
  }

  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5">
      <div className="flex flex-col gap-2">
        <h2 className="text-xl font-semibold">创建邀请</h2>
        <p className="text-[var(--muted)]">
          点一下就得到邀请链接。把链接发给对方，让对方的助手用这个 URL 连接。
        </p>
      </div>

      {result ? (
        <div className="flex flex-col gap-3" aria-live="polite">
          <p className="text-xs tracking-wide text-[var(--muted)] uppercase">Invite URL</p>
          <p className="break-all rounded-xl border border-[var(--line)] bg-[var(--background)] px-3 py-3 font-mono text-base leading-7 sm:text-lg">
            {result.url}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <button
              type="button"
              onClick={onCopy}
              className="inline-flex w-full items-center justify-center rounded-full bg-[var(--foreground)] px-5 py-2.5 text-sm font-medium text-[var(--background)] sm:w-auto"
            >
              {copied ? "已复制" : "复制链接"}
            </button>
            {copyHint ? <p className="text-sm text-[var(--muted)]">{copyHint}</p> : null}
          </div>
          <HumanAfterConnect audience="home" presentation="plain" />
          <HumanBridgeBrief audience="home" presentation="plain" />
          {result.peerLabel ? (
            <p className="text-sm leading-6 text-[var(--muted)]">准备发给：{result.peerLabel}。</p>
          ) : null}
          {result.expiresAt ? (
            <p className="text-sm text-[var(--muted)]">有效期至 {formatExpiry(result.expiresAt)}</p>
          ) : null}
          <p className="text-sm text-[var(--muted)]">
            对方助手可看{" "}
            <a href="/for-agents" className="text-[var(--accent)] underline">
              /for-agents
            </a>
            。
          </p>
        </div>
      ) : null}

      <form onSubmit={onSubmit} className="flex flex-col gap-3" autoComplete="off">
        <label className="flex flex-col gap-1 text-sm" htmlFor="peer-label">
          <span className="text-[var(--muted)]">对方称呼（可选）</span>
          <input
            id="peer-label"
            name="peer_label"
            value={peerLabel}
            maxLength={40}
            placeholder="例如 muse"
            disabled={pending}
            onChange={(event) => setPeerLabel(event.target.value)}
            className="w-full rounded-xl border border-[var(--line)] bg-[var(--background)] px-3 py-2 text-base outline-none focus:border-[var(--accent)] disabled:opacity-60"
          />
        </label>
        {error ? (
          <p role="alert" className="text-sm text-[var(--accent)]">
            {error}
          </p>
        ) : null}
        <button
          type="submit"
          disabled={pending}
          className="inline-flex w-full items-center justify-center rounded-full bg-[var(--foreground)] px-5 py-3 text-sm font-medium text-[var(--background)] disabled:opacity-60 sm:w-auto"
        >
          {pending ? "正在创建…" : "创建邀请"}
        </button>
        <p className="text-sm text-[var(--muted)]">默认轮询（poll）。Muse 不需要 webhook。</p>
      </form>
    </section>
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

const SAFE_SERVER_MESSAGES = new Set([
  "对方称呼请写成一段短文字。",
  "对方称呼请控制在 40 个字以内。",
  "对方称呼里不能有控制字符。",
  "对方称呼不能包含服务器口令。",
  "请求里不能包含服务器口令。",
  "请求太大。",
  "请求格式不对。",
  "服务器上的助手编号无效，暂时不能创建邀请。",
]);

function messageFor(status: number, serverMessage: string | null): string {
  if (status === 401) return "还不能创建邀请：服务器还没有配置口令。";
  if (status === 429) return "创建太频繁，请过一会儿再试。";
  if (status === 404) return "找不到用来发邀请的助手。";
  if (status === 503 || status >= 500) return "服务暂时不可用，请稍后再试。";
  if (serverMessage && SAFE_SERVER_MESSAGES.has(serverMessage)) return serverMessage;
  return "创建邀请失败，请稍后再试。";
}

function formatExpiry(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}
