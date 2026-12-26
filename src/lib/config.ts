/** Default public origin when BRIDGE_PUBLIC_URL and the request host are both absent. */
export const CANONICAL_PUBLIC_BASE_URL = "https://agent-bridge-nu-ten.vercel.app";

export function setupToken(): string | null {
  const token = process.env.BRIDGE_SETUP_TOKEN?.trim();
  return token ? token : null;
}

function configuredPublicOrigin(): string | null {
  const configured = process.env.BRIDGE_PUBLIC_URL?.trim();
  if (!configured) return null;
  try {
    return new URL(configured).origin;
  } catch {
    return null;
  }
}

function requestPublicOrigin(request: Request): string | null {
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!host) return null;
  const forwarded = request.headers.get("x-forwarded-proto");
  const proto =
    forwarded ??
    (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
  return `${proto}://${host}`;
}

/**
 * Origin reported by `/for-agents.json`, the for-agents page, and metadata.
 * BRIDGE_PUBLIC_URL, then the request origin, then the canonical host.
 */
export function documentedBaseUrl(request?: Request): string {
  return configuredPublicOrigin() ?? (request ? requestPublicOrigin(request) : null) ?? CANONICAL_PUBLIC_BASE_URL;
}

/** Build a request whose origin headers match a Next.js header list. */
export function documentedBaseUrlFromHeaders(headerList: { get(name: string): string | null }): string {
  const requestHeaders = new Headers();
  const host = headerList.get("host");
  if (host) requestHeaders.set("host", host);
  const forwardedHost = headerList.get("x-forwarded-host");
  if (forwardedHost) requestHeaders.set("x-forwarded-host", forwardedHost);
  const forwardedProto = headerList.get("x-forwarded-proto");
  if (forwardedProto) requestHeaders.set("x-forwarded-proto", forwardedProto);
  return documentedBaseUrl(new Request("http://localhost/", { headers: requestHeaders }));
}

/** Origin written into invite links. Production should set BRIDGE_PUBLIC_URL to CANONICAL_PUBLIC_BASE_URL. */
export function publicBaseUrl(request: Request): string {
  const configured = configuredPublicOrigin();
  if (configured) return configured;

  const fromRequest = requestPublicOrigin(request);
  if (fromRequest) return fromRequest;

  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return "http://localhost:3000";
}
