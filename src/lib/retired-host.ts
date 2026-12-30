import { CANONICAL_PUBLIC_BASE_URL } from "./config";

/** Legacy production host that still auto-deploys `main` on an unreachable Vercel account. */
export const RETIRED_PUBLIC_HOST = "agent-bridge-beta.vercel.app";

export function hostnameFromHost(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    return new URL(`http://${trimmed}`).hostname.toLowerCase();
  } catch {
    return trimmed.toLowerCase();
  }
}

export function requestHostname(hostHeader: string | null, fallbackHost: string): string {
  return hostnameFromHost(hostHeader && hostHeader.trim() ? hostHeader : fallbackHost);
}

export function isRetiredHost(hostname: string): boolean {
  return hostname === RETIRED_PUBLIC_HOST;
}

export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

export function retiredHostTarget(pathname: string, search: string): string {
  return `${CANONICAL_PUBLIC_BASE_URL}${pathname}${search}`;
}

export function retiredHostApiBody() {
  return {
    error: {
      code: "host_moved",
      message: `This host is retired. Send API requests to ${CANONICAL_PUBLIC_BASE_URL}.`,
    },
    new_base_url: CANONICAL_PUBLIC_BASE_URL,
  };
}
