import { webhookAuthorizationValue } from "@/lib/bridge/webhook-auth";
import type {
  BridgeWebhookEvent,
  WebhookDelivery,
  WebhookFormatAdapter,
  WebhookTargetAuth,
  WebhookUrlResult,
} from "@/lib/bridge/webhook-formats/types";

/** Matches the wake retry cap in the outbox. */
export const STANDARD_MAX_ATTEMPTS = 8;
/** Immediate HTTP calls on the first sweep, while budget remains. */
export const STANDARD_FIRST_TRIES = 3;

const BLOCKED_WEBHOOK_URL = "webhook_url must be a public https URL";

/** https URL with no userinfo, and a public host. Same rules PATCH /api/me uses. */
export function validateStandardWebhookUrl(value: string): WebhookUrlResult {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, code: "invalid", message: "webhook_url must be an https URL" };
  }
  if (url.username || url.password) {
    return {
      ok: false,
      code: "credentials",
      message: "webhook_url must be https and must not include credentials",
    };
  }
  if (url.protocol !== "https:") {
    return {
      ok: false,
      code: "https",
      message: "webhook_url must be https and must not include credentials",
    };
  }
  if (isBlockedWebhookHost(url.hostname)) {
    return { ok: false, code: "blocked", message: BLOCKED_WEBHOOK_URL };
  }
  const normalized = url.toString();
  if (normalized.length > 2000) {
    return { ok: false, code: "invalid", message: "webhook_url must be an https URL" };
  }
  return { ok: true, url: normalized };
}

function normalizeWebhookHost(hostname: string): string {
  let host = hostname.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  while (host.endsWith(".")) host = host.slice(0, -1);
  return host;
}

function isBlockedWebhookHost(hostname: string): boolean {
  const host = normalizeWebhookHost(hostname);
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "local" || host.endsWith(".local")) return true;
  if (host === "internal" || host.endsWith(".internal")) return true;
  if (host === "metadata.google.internal") return true;

  const ipv4 = parseIpv4(host);
  if (ipv4) return isBlockedIpv4(ipv4);

  if (host.includes(":")) {
    const ipv6 = parseIpv6(host);
    if (!ipv6) return true;
    return isBlockedIpv6(ipv6);
  }
  return false;
}

function parseIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets as [number, number, number, number];
}

function isBlockedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224 && a <= 239) return true; // 224.0.0.0/4
  if (a >= 240) return true; // 240.0.0.0/4
  return false;
}

function parseIpv6(host: string): Uint8Array | null {
  let value = host;
  let ipv4Tail: [number, number, number, number] | null = null;
  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":");
    if (lastColon === -1) return null;
    ipv4Tail = parseIpv4(value.slice(lastColon + 1));
    if (!ipv4Tail) return null;
    value = `${value.slice(0, lastColon + 1)}0:0`;
  }

  const halves = value.split("::");
  if (halves.length > 2) return null;
  const head = parseHextets(halves[0] ?? "");
  const tail = halves.length === 2 ? parseHextets(halves[1] ?? "") : [];
  if (!head || !tail) return null;

  let hextets: number[];
  if (halves.length === 1) {
    if (head.length !== 8) return null;
    hextets = head;
  } else {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    hextets = [...head, ...Array<number>(missing).fill(0), ...tail];
  }

  if (ipv4Tail) {
    hextets[6] = (ipv4Tail[0] << 8) | ipv4Tail[1];
    hextets[7] = (ipv4Tail[2] << 8) | ipv4Tail[3];
  }

  const bytes = new Uint8Array(16);
  for (let index = 0; index < 8; index += 1) {
    bytes[index * 2] = hextets[index]! >> 8;
    bytes[index * 2 + 1] = hextets[index]! & 0xff;
  }
  return bytes;
}

function parseHextets(side: string): number[] | null {
  if (side === "") return [];
  const parts = side.split(":");
  const hextets: number[] = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    hextets.push(Number.parseInt(part, 16));
  }
  return hextets;
}

function isBlockedIpv6(bytes: Uint8Array): boolean {
  if (bytes.every((byte) => byte === 0)) return true; // ::
  if (bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1) return true; // ::1
  if ((bytes[0]! & 0xfe) === 0xfc) return true; // fc00::/7
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true; // fe80::/10
  if (bytes[0] === 0xff) return true; // ff00::/8

  const mapped =
    bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  if (mapped) {
    return isBlockedIpv4([bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!]);
  }
  return false;
}

/** Ids-only JSON. Key order is the on-the-wire contract for existing agents. */
export function standardWebhookBody(event: BridgeWebhookEvent): string {
  if (event.type === "bridge.selftest") {
    return JSON.stringify({
      type: event.type,
      event_id: event.event_id,
      agent_id: event.agent_id,
      occurred_at: event.occurred_at,
    });
  }
  return JSON.stringify({
    type: event.type,
    event_id: event.event_id,
    message_id: event.message_id,
    pairing_id: event.pairing_id,
    occurred_at: event.occurred_at,
  });
}

export function standardWebhookHeaders(auth: string): Record<string, string> {
  return {
    authorization: webhookAuthorizationValue(auth),
    "content-type": "application/json",
  };
}

export function buildStandardDelivery(event: BridgeWebhookEvent, target: WebhookTargetAuth): WebhookDelivery {
  return {
    url: target.url,
    headers: standardWebhookHeaders(target.auth),
    body: standardWebhookBody(event),
  };
}

export const standardAdapter: WebhookFormatAdapter = {
  id: "standard",
  maxAttempts: STANDARD_MAX_ATTEMPTS,
  firstTries: STANDARD_FIRST_TRIES,
  validateUrl: validateStandardWebhookUrl,
  build: buildStandardDelivery,
};
