/** Canonical public origin. `/for-agents.json` `base_url` is always this value. */
export const CANONICAL_PUBLIC_BASE_URL = "https://agent-bridge-beta.vercel.app";

export function setupToken(): string | null {
  const token = process.env.BRIDGE_SETUP_TOKEN?.trim();
  return token ? token : null;
}

/** Origin written into invite links. Production should set BRIDGE_PUBLIC_URL to CANONICAL_PUBLIC_BASE_URL. */
export function publicBaseUrl(request: Request): string {
  const configured = process.env.BRIDGE_PUBLIC_URL?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      // Fall through to the request host.
    }
  }

  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (host) {
    const forwarded = request.headers.get("x-forwarded-proto");
    const proto =
      forwarded ??
      (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
    return `${proto}://${host}`;
  }

  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return "http://localhost:3000";
}
