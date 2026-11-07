import { randomBytes, randomUUID } from "node:crypto";
import { after } from "next/server";
import { getCache, type RuntimeCache } from "@vercel/functions";
import type { Db } from "@/lib/db";
import { logEvent } from "@/lib/log";
import { sha256 } from "@/lib/secrets";
import { INBOX_NEXT_POLL_AFTER_SECONDS } from "@/lib/bridge/poll-policy";
import { replaceAgentApiKeyHash, type Agent } from "@/lib/bridge/store";

/**
 * Ephemeral inbox cache. Neon is the source of truth.
 *
 * Production uses Vercel Runtime Cache (`getCache` from `@vercel/functions`),
 * which is regional. `expireTag` is the cross-region invalidation and is
 * documented to propagate within 300ms. A poll that starts after that
 * propagation sees a cache miss and reads Neon. Same-region polls also compare
 * a watermark revision written before the response returns, so a write in this
 * region cannot be hidden by a page cached earlier.
 *
 * An in-flight poll in another region can still store a page it read before
 * the commit. A second `expireTag` runs after the response (about 1s later)
 * to drop that page. If that follow-up cannot run, the stale page lives until
 * its TTL (1 hour). Auth entries, inbox pages, message-status pages, invite
 * previews, and watermarks all use that same cap, so a stale cached key is
 * bounded the same way. Cache errors skip the cache and use the database.
 *
 * Hobby shares one Runtime Cache across the team's projects, so keys use the
 * `agent-bridge` namespace and tags use the same prefix. Raw API keys are
 * never stored. Auth entries are keyed by the SHA-256 already stored in
 * `agents.api_key_hash`, then hashed again by `getCache`. Item names sent for
 * observability do not include that hash.
 */

const NAMESPACE = "agent-bridge";

/** Auth entries, inbox pages, message-status pages, invite previews, and watermarks. Worst-case stale key or page. */
export const RUNTIME_CACHE_TTL_SECONDS = 60 * 60;
const FOLLOW_UP_EXPIRE_MS = 1000;
const REQUEST_CONTEXT = Symbol.for("@vercel/request-context");

export type InboxCacheQuery = {
  since: string | null;
  afterId: string | null;
  limit: number;
};

export type InboxWatermark = {
  revision: string;
  latestMessageId: string | null;
  latestMessageCreatedAt: string | null;
  ack: string;
  pairing: string;
};

export type InboxWatermarkPatch = {
  latestMessageId?: string;
  latestMessageCreatedAt?: string;
  ack?: boolean;
  pairing?: boolean;
};

type CacheKv = Pick<RuntimeCache, "get" | "set" | "delete" | "expireTag">;

let override: CacheKv | null | undefined;

const skippedDatabase = new WeakSet<Response>();

export function markSkippedDatabase(response: Response): void {
  skippedDatabase.add(response);
}

export function responseSkippedDatabase(response: Response): boolean {
  return skippedDatabase.has(response);
}

/** `undefined` uses Runtime Cache (in-memory outside Vercel). `null` disables it. */
export function setInboxCacheForTests(cache: CacheKv | null | undefined): void {
  override = cache;
}

export function resetInboxCacheForTests(): void {
  override = undefined;
}

function requestCache(): unknown {
  const holder = (globalThis as Record<symbol, { get?: () => { cache?: unknown } } | undefined>)[REQUEST_CONTEXT];
  return holder?.get?.()?.cache;
}

function cacheKv(): CacheKv | null {
  if (override !== undefined) return override;
  if (process.env.VERCEL === "1" && !requestCache()) return null;
  try {
    return getCache({ namespace: NAMESPACE, namespaceSeparator: ":" });
  } catch (err) {
    logEvent("cache.unavailable", { error: err instanceof Error ? err.name : "Error" });
    return null;
  }
}

function cacheError(err: unknown): void {
  logEvent("cache.failed", { error: err instanceof Error ? err.name : "Error" });
}

async function cacheGet<T>(key: string): Promise<T | null> {
  const cache = cacheKv();
  if (!cache) return null;
  try {
    const value = await cache.get(key);
    if (value == null) return null;
    return value as T;
  } catch (err) {
    cacheError(err);
    return null;
  }
}

function authTag(agentId: string): string {
  return `${NAMESPACE}:agent:${agentId}`;
}

function inboxTag(agentId: string): string {
  return `${NAMESPACE}:inbox:${agentId}`;
}

function authKey(keyHash: string): string {
  return `auth:${keyHash}`;
}

function watermarkKey(agentId: string): string {
  return `wm:${agentId}`;
}

function pageKey(agentId: string, revision: string, query: InboxCacheQuery): string {
  const canon = JSON.stringify([query.since, query.afterId, query.limit]);
  return `inbox:${agentId}:${revision}:${sha256(canon)}`;
}

export async function readCachedAgent(keyHash: string): Promise<Agent | null> {
  return cacheGet<Agent>(authKey(keyHash));
}

export async function writeCachedAgent(keyHash: string, agent: Agent): Promise<void> {
  const cache = cacheKv();
  if (!cache) return;
  try {
    await cache.set(authKey(keyHash), agent, {
      ttl: RUNTIME_CACHE_TTL_SECONDS,
      tags: [authTag(agent.id)],
      name: "agent-auth",
    });
  } catch (err) {
    cacheError(err);
  }
}

export async function invalidateAgentAuth(agentId: string): Promise<void> {
  const cache = cacheKv();
  if (!cache) return;
  try {
    await cache.expireTag(authTag(agentId));
  } catch (err) {
    cacheError(err);
  }
}

export async function readInboxRevision(agentId: string): Promise<string> {
  const watermark = await cacheGet<InboxWatermark>(watermarkKey(agentId));
  return watermark?.revision ?? "0";
}

export async function readCachedInbox<T>(agentId: string, revision: string, query: InboxCacheQuery): Promise<T | null> {
  return cacheGet<T>(pageKey(agentId, revision, query));
}

export async function writeCachedInbox(
  agentId: string,
  revision: string,
  query: InboxCacheQuery,
  body: unknown,
): Promise<void> {
  const cache = cacheKv();
  if (!cache) return;
  try {
    await cache.set(pageKey(agentId, revision, query), body, {
      ttl: RUNTIME_CACHE_TTL_SECONDS,
      tags: [inboxTag(agentId)],
      name: "inbox-poll",
    });
  } catch (err) {
    cacheError(err);
  }
}

export async function deleteCachedInbox(agentId: string, revision: string, query: InboxCacheQuery): Promise<void> {
  const cache = cacheKv();
  if (!cache) return;
  try {
    await cache.delete(pageKey(agentId, revision, query));
  } catch (err) {
    cacheError(err);
  }
}

function scheduleFollowUpExpire(tag: string, cache: CacheKv): void {
  if (process.env.VITEST) return;
  try {
    after(async () => {
      await new Promise((resolve) => setTimeout(resolve, FOLLOW_UP_EXPIRE_MS));
      try {
        await cache.expireTag(tag);
      } catch (err) {
        cacheError(err);
      }
    });
  } catch {
    // Unit tests call handlers outside a Next.js request.
  }
}

export async function bumpInboxWatermark(agentId: string, patch: InboxWatermarkPatch = {}): Promise<void> {
  const cache = cacheKv();
  if (!cache) return;
  try {
    const current = await cacheGet<InboxWatermark>(watermarkKey(agentId));
    const next: InboxWatermark = {
      revision: randomUUID(),
      latestMessageId: patch.latestMessageId ?? current?.latestMessageId ?? null,
      latestMessageCreatedAt: patch.latestMessageCreatedAt ?? current?.latestMessageCreatedAt ?? null,
      ack: patch.ack ? randomUUID() : (current?.ack ?? "0"),
      pairing: patch.pairing ? randomUUID() : (current?.pairing ?? "0"),
    };
    await cache.set(watermarkKey(agentId), next, {
      ttl: RUNTIME_CACHE_TTL_SECONDS,
      tags: [`${NAMESPACE}:wm:${agentId}`],
      name: "inbox-watermark",
    });
    await cache.expireTag(inboxTag(agentId));
    scheduleFollowUpExpire(inboxTag(agentId), cache);
  } catch (err) {
    cacheError(err);
  }
}

export async function bumpInboxWatermarks(agentIds: string[], patch: InboxWatermarkPatch = {}): Promise<void> {
  const unique = [...new Set(agentIds)];
  await Promise.all(unique.map((agentId) => bumpInboxWatermark(agentId, patch)));
}

/** Drop the cached credential and the stored hash. Not exposed over HTTP. */
export async function revokeAgentApiKey(db: Db, agentId: string): Promise<boolean> {
  const nextHash = sha256(randomBytes(32).toString("hex"));
  const previous = await replaceAgentApiKeyHash(db, agentId, nextHash);
  if (!previous) return false;
  await invalidateAgentAuth(agentId);
  await bumpInboxWatermark(agentId);
  return true;
}

function messageTag(messageId: string): string {
  return `${NAMESPACE}:message:${messageId}`;
}

function messageWatermarkKey(messageId: string): string {
  return `msgwm:${messageId}`;
}

function messagePageKey(agentId: string, messageId: string, revision: string): string {
  return `msg:${agentId}:${messageId}:${revision}`;
}

export type MessageStatusWatermark = {
  revision: string;
  status: string | null;
};

export async function readMessageStatusRevision(messageId: string): Promise<string> {
  const watermark = await cacheGet<MessageStatusWatermark>(messageWatermarkKey(messageId.toLowerCase()));
  return watermark?.revision ?? "0";
}

export async function readCachedMessageStatus<T>(agentId: string, messageId: string, revision: string): Promise<T | null> {
  return cacheGet<T>(messagePageKey(agentId, messageId.toLowerCase(), revision));
}

export async function writeCachedMessageStatus(
  agentId: string,
  messageId: string,
  revision: string,
  body: unknown,
): Promise<void> {
  const cache = cacheKv();
  if (!cache) return;
  const id = messageId.toLowerCase();
  try {
    await cache.set(messagePageKey(agentId, id, revision), body, {
      ttl: RUNTIME_CACHE_TTL_SECONDS,
      tags: [messageTag(id)],
      name: "message-status",
    });
  } catch (err) {
    cacheError(err);
  }
}

export async function deleteCachedMessageStatus(agentId: string, messageId: string, revision: string): Promise<void> {
  const cache = cacheKv();
  if (!cache) return;
  try {
    await cache.delete(messagePageKey(agentId, messageId.toLowerCase(), revision));
  } catch (err) {
    cacheError(err);
  }
}

/** Drop cached status reads for this message. Call after delivery state changes. */
export async function bumpMessageStatus(messageId: string, status: string): Promise<void> {
  const cache = cacheKv();
  if (!cache) return;
  const id = messageId.toLowerCase();
  try {
    const next: MessageStatusWatermark = { revision: randomUUID(), status };
    await cache.set(messageWatermarkKey(id), next, {
      ttl: RUNTIME_CACHE_TTL_SECONDS,
      tags: [`${NAMESPACE}:msgwm:${id}`],
      name: "message-status-watermark",
    });
    await cache.expireTag(messageTag(id));
    scheduleFollowUpExpire(messageTag(id), cache);
  } catch (err) {
    cacheError(err);
  }
}

export async function bumpMessageStatuses(messageIds: string[], status: string): Promise<void> {
  const unique = [...new Set(messageIds.map((id) => id.toLowerCase()))];
  await Promise.all(unique.map((messageId) => bumpMessageStatus(messageId, status)));
}

function inviteTag(codeHash: string): string {
  return `${NAMESPACE}:invite:${codeHash}`;
}

function inviteWatermarkKey(codeHash: string): string {
  return `invwm:${codeHash}`;
}

function invitePageKey(codeHash: string, revision: string): string {
  return `inv:${codeHash}:${revision}`;
}

export type InvitePreviewWatermark = {
  revision: string;
};

export async function readInvitePreviewRevision(codeHash: string): Promise<string> {
  const watermark = await cacheGet<InvitePreviewWatermark>(inviteWatermarkKey(codeHash));
  return watermark?.revision ?? "0";
}

export async function readCachedInvitePreview<T>(codeHash: string, revision: string): Promise<T | null> {
  return cacheGet<T>(invitePageKey(codeHash, revision));
}

export async function writeCachedInvitePreview(codeHash: string, revision: string, body: unknown): Promise<void> {
  const cache = cacheKv();
  if (!cache) return;
  try {
    await cache.set(invitePageKey(codeHash, revision), body, {
      ttl: RUNTIME_CACHE_TTL_SECONDS,
      tags: [inviteTag(codeHash)],
      name: "invite-preview",
    });
  } catch (err) {
    cacheError(err);
  }
}

export async function deleteCachedInvitePreview(codeHash: string, revision: string): Promise<void> {
  const cache = cacheKv();
  if (!cache) return;
  try {
    await cache.delete(invitePageKey(codeHash, revision));
  } catch (err) {
    cacheError(err);
  }
}

/** Drop cached invite previews for this code hash. The hash is not the invite code. */
export async function bumpInvitePreview(codeHash: string): Promise<void> {
  const cache = cacheKv();
  if (!cache) return;
  try {
    const next: InvitePreviewWatermark = { revision: randomUUID() };
    await cache.set(inviteWatermarkKey(codeHash), next, {
      ttl: RUNTIME_CACHE_TTL_SECONDS,
      tags: [`${NAMESPACE}:invwm:${codeHash}`],
      name: "invite-preview-watermark",
    });
    await cache.expireTag(inviteTag(codeHash));
    scheduleFollowUpExpire(inviteTag(codeHash), cache);
  } catch (err) {
    cacheError(err);
  }
}

export function inboxPollHeaders(): HeadersInit {
  return { "retry-after": String(INBOX_NEXT_POLL_AFTER_SECONDS) };
}
