import { publicBaseUrl, setupToken } from "@/lib/config";
import type { Db } from "@/lib/db";
import { isResponse, json, jsonError } from "@/lib/http";
import { logEvent } from "@/lib/log";
import { newSecret } from "@/lib/secrets";
import { postInvite } from "@/lib/bridge/handlers";
import {
  createInvite,
  findAgentById,
  findOldestAgentByLabel,
  type Agent,
} from "@/lib/bridge/store";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LABEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const VENDOR_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const DEFAULT_LIMIT = 8;
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
const INVITE_HOURS = 72;

const MISSING_TOKEN = "还不能创建邀请：服务器还没有配置口令。";
const UNCONFIGURED_AGENT = "还不能创建邀请：服务器还没有配置首页邀请助手。";
const BAD_INVITE_CONFIG = "服务器上的首页邀请配置无效，暂时不能创建邀请。";
const RATE_LIMITED = "创建太频繁，请过一会儿再试。";
const CREATE_FAILED = "创建邀请失败，请稍后再试。";

const hits = new Map<string, number[]>();

export function resetUiInviteRateLimit(): void {
  hits.clear();
}

function positiveInt(value: string | undefined, fallback: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) return fallback;
  return parsed;
}

function clientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  const ip = forwarded?.split(",")[0]?.trim() || "local";
  return ip.slice(0, 80);
}

function takeSlot(key: string, limit: number, windowMs: number, now: number): boolean {
  const recent = (hits.get(key) ?? []).filter((ts) => now - ts < windowMs);
  if (recent.length >= limit) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 500) {
    const oldest = hits.keys().next().value;
    if (oldest && oldest !== key) hits.delete(oldest);
  }
  return true;
}

function withinRateLimit(request: Request): boolean {
  const limit = positiveInt(process.env.BRIDGE_UI_INVITE_LIMIT, DEFAULT_LIMIT, 100);
  const windowMs = positiveInt(process.env.BRIDGE_UI_INVITE_WINDOW_MS, DEFAULT_WINDOW_MS, 86_400_000);
  const now = Date.now();
  if (!takeSlot(`ip:${clientKey(request)}`, limit, windowMs, now)) return false;
  return takeSlot("global", limit, windowMs, now);
}

function inviteResponse(url: string, expiresAt: string): Response {
  return json(201, {
    invite: {
      url,
      expires_at: expiresAt,
    },
  });
}

function safeInviteResponse(url: string, expiresAt: string, token: string): Response {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return jsonError(500, "internal", CREATE_FAILED);
  }
  if (parsed.username || parsed.password || !parsed.pathname.startsWith("/invite/")) {
    return jsonError(500, "internal", CREATE_FAILED);
  }
  if (token.length >= 16 && (url.includes(token) || expiresAt.includes(token))) {
    return jsonError(500, "internal", CREATE_FAILED);
  }
  return inviteResponse(url, expiresAt);
}

async function readBody(request: Request, token: string | null): Promise<Record<string, unknown> | Response> {
  const text = await request.text();
  if (text.length > 2000) return jsonError(400, "bad_request", "请求太大。");
  if (token && token.length >= 16 && text.includes(token)) {
    return jsonError(400, "bad_request", "请求里不能包含服务器口令。");
  }
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonError(400, "bad_request", "请求格式不对。");
    }
    return parsed as Record<string, unknown>;
  } catch {
    return jsonError(400, "bad_request", "请求格式不对。");
  }
}

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) <= 31) return true;
  }
  return false;
}

function rejectBadPeerLabel(body: Record<string, unknown>, token: string | null): Response | null {
  if (body.peer_label == null || body.peer_label === "") return null;
  if (typeof body.peer_label !== "string") {
    return jsonError(400, "bad_request", "对方称呼请写成一段短文字。");
  }
  const label = body.peer_label.trim();
  if (!label) return null;
  if (label.length > 40) return jsonError(400, "bad_request", "对方称呼请控制在 40 个字以内。");
  if (hasControlChar(label)) return jsonError(400, "bad_request", "对方称呼里不能有控制字符。");
  if (token && token.length >= 16 && label.includes(token)) {
    return jsonError(400, "bad_request", "对方称呼不能包含服务器口令。");
  }
  return null;
}

function configuredInviteAgentId(): string | null | Response {
  const raw = process.env.BRIDGE_UI_INVITE_AGENT_ID?.trim();
  if (!raw) return null;
  if (!UUID_RE.test(raw)) {
    return jsonError(400, "bad_request", BAD_INVITE_CONFIG);
  }
  return raw;
}

function configuredInviteLabel(): string | null | Response {
  const raw = process.env.BRIDGE_UI_INVITE_LABEL?.trim();
  if (!raw) return null;
  if (!LABEL_RE.test(raw)) {
    return jsonError(400, "bad_request", BAD_INVITE_CONFIG);
  }
  return raw;
}

function bootstrapProfile(label: string): { label: string; display_name: string; vendor?: string } | Response {
  const displayName = process.env.BRIDGE_UI_INVITE_DISPLAY_NAME?.trim() || label;
  if (displayName.length < 1 || displayName.length > 80 || hasControlChar(displayName)) {
    return jsonError(400, "bad_request", BAD_INVITE_CONFIG);
  }
  const vendor = process.env.BRIDGE_UI_INVITE_VENDOR?.trim();
  if (vendor && !VENDOR_RE.test(vendor)) {
    return jsonError(400, "bad_request", BAD_INVITE_CONFIG);
  }
  return vendor ? { label, display_name: displayName, vendor } : { label, display_name: displayName };
}

function bootstrapRequest(
  request: Request,
  token: string,
  profile: { label: string; display_name: string; vendor?: string },
): Request {
  const headers = new Headers({
    "content-type": "application/json",
    "x-bridge-setup-token": token,
  });
  const forwardedHost = request.headers.get("x-forwarded-host");
  const forwardedProto = request.headers.get("x-forwarded-proto");
  if (forwardedHost) headers.set("x-forwarded-host", forwardedHost);
  if (forwardedProto) headers.set("x-forwarded-proto", forwardedProto);
  return new Request(request.url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      ...profile,
      delivery_mode: "poll",
    }),
  });
}

async function createForAgent(request: Request, db: Db, agent: Agent, token: string): Promise<Response> {
  const code = newSecret("inv");
  const expiresAt = new Date(Date.now() + INVITE_HOURS * 60 * 60 * 1000).toISOString();
  const created = await createInvite(db, {
    agentId: agent.id,
    codeHash: code.hash,
    codePrefix: code.prefix,
    expiresAt,
  });
  logEvent("invite.created", { agent_id: agent.id, bootstrap: false, source: "ui" });
  const url = `${publicBaseUrl(request)}/invite/${encodeURIComponent(code.raw)}`;
  return safeInviteResponse(url, created.expiresAt, token);
}

async function bootstrapInviteAgent(
  request: Request,
  db: Db,
  token: string,
  profile: { label: string; display_name: string; vendor?: string },
): Promise<Response> {
  const upstream = await postInvite(bootstrapRequest(request, token, profile), db);
  if (upstream.status !== 201) {
    return jsonError(500, "internal", CREATE_FAILED);
  }
  let payload: unknown;
  try {
    payload = await upstream.json();
  } catch {
    return jsonError(500, "internal", CREATE_FAILED);
  }
  const invite =
    payload && typeof payload === "object" ? (payload as { invite?: unknown }).invite : null;
  const url = invite && typeof invite === "object" ? (invite as { url?: unknown }).url : null;
  const expiresAt =
    invite && typeof invite === "object" ? (invite as { expires_at?: unknown }).expires_at : null;
  if (typeof url !== "string" || typeof expiresAt !== "string") {
    return jsonError(500, "internal", CREATE_FAILED);
  }
  logEvent("invite.created", { bootstrap: true, source: "ui" });
  return safeInviteResponse(url, expiresAt, token);
}

/**
 * Homepage invite creation. Reads the setup token from the server environment.
 * The token is never copied into the JSON body or response headers.
 */
export async function postUiCreateInvite(request: Request, db: Db): Promise<Response> {
  const token = setupToken();
  const body = await readBody(request, token);
  if (isResponse(body)) return body;
  const peerLabelError = rejectBadPeerLabel(body, token);
  if (peerLabelError) return peerLabelError;
  if (!token) return jsonError(401, "unauthorized", MISSING_TOKEN);
  if (!withinRateLimit(request)) return jsonError(429, "rate_limited", RATE_LIMITED);

  const configuredId = configuredInviteAgentId();
  if (isResponse(configuredId)) return configuredId;
  if (configuredId) {
    const agent = await findAgentById(db, configuredId);
    if (!agent) return jsonError(404, "not_found", "找不到用来发邀请的助手，请检查服务器配置。");
    return createForAgent(request, db, agent, token);
  }

  const label = configuredInviteLabel();
  if (isResponse(label)) return label;
  if (!label) return jsonError(503, "unavailable", UNCONFIGURED_AGENT);

  const existing = await findOldestAgentByLabel(db, label);
  if (existing) return createForAgent(request, db, existing, token);

  const profile = bootstrapProfile(label);
  if (isResponse(profile)) return profile;
  return bootstrapInviteAgent(request, db, token, profile);
}
