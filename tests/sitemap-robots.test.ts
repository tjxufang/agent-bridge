import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CANONICAL_PUBLIC_BASE_URL } from "@/lib/config";

const headerState = vi.hoisted(() => ({
  host: "localhost:3000" as string | null,
  forwardedHost: null as string | null,
  forwardedProto: null as string | null,
}));

vi.mock("next/headers", () => ({
  headers: async () => ({
    get: (name: string) => {
      if (name === "host") return headerState.host;
      if (name === "x-forwarded-host") return headerState.forwardedHost;
      if (name === "x-forwarded-proto") return headerState.forwardedProto;
      return null;
    },
  }),
}));

async function loadSitemap() {
  const { default: sitemap } = await import("@/app/sitemap");
  return sitemap();
}

async function loadRobots() {
  const { default: robots } = await import("@/app/robots");
  return robots();
}

describe("sitemap.xml", () => {
  beforeEach(() => {
    delete process.env.BRIDGE_PUBLIC_URL;
    headerState.host = "localhost:3000";
    headerState.forwardedHost = null;
    headerState.forwardedProto = null;
  });

  afterEach(() => {
    delete process.env.BRIDGE_PUBLIC_URL;
  });

  it("lists the homepage and /for-agents from BRIDGE_PUBLIC_URL", async () => {
    process.env.BRIDGE_PUBLIC_URL = "https://selfhost.example/ignored";
    const entries = await loadSitemap();
    expect(entries.map((entry) => entry.url)).toEqual([
      "https://selfhost.example",
      "https://selfhost.example/for-agents",
    ]);
  });

  it("uses the request origin when BRIDGE_PUBLIC_URL is unset", async () => {
    headerState.host = "127.0.0.1:3000";
    headerState.forwardedHost = "preview.example";
    const entries = await loadSitemap();
    expect(entries.map((entry) => entry.url)).toEqual([
      "https://preview.example",
      "https://preview.example/for-agents",
    ]);
  });

  it("falls back to the canonical host when the request has no origin", async () => {
    headerState.host = null;
    const entries = await loadSitemap();
    expect(entries.map((entry) => entry.url)).toEqual([
      CANONICAL_PUBLIC_BASE_URL,
      `${CANONICAL_PUBLIC_BASE_URL}/for-agents`,
    ]);
  });

  it("omits Chinese query URLs, API routes, invite links, and /status", async () => {
    const urls = (await loadSitemap()).map((entry) => entry.url).join("\n");
    expect(urls).not.toContain("lang=zh");
    expect(urls).not.toContain("/api/");
    expect(urls).not.toContain("/invite");
    expect(urls).not.toContain("/status");
    expect(urls).not.toContain("/for-agents.json");
  });
});

describe("robots.txt", () => {
  beforeEach(() => {
    delete process.env.BRIDGE_PUBLIC_URL;
    headerState.host = "agent-bridge-brown.vercel.app";
    headerState.forwardedHost = null;
    headerState.forwardedProto = "https";
  });

  afterEach(() => {
    delete process.env.BRIDGE_PUBLIC_URL;
  });

  it("allows public pages, keeps agent docs crawlable, and points at the sitemap", async () => {
    const doc = await loadRobots();
    expect(doc.rules).toEqual({
      userAgent: "*",
      allow: ["/", "/for-agents", "/for-agents.json"],
      disallow: "/api/",
    });
    expect(doc.sitemap).toBe(`${CANONICAL_PUBLIC_BASE_URL}/sitemap.xml`);
  });

  it("builds the sitemap URL from BRIDGE_PUBLIC_URL", async () => {
    process.env.BRIDGE_PUBLIC_URL = "https://selfhost.example";
    const doc = await loadRobots();
    expect(doc.sitemap).toBe("https://selfhost.example/sitemap.xml");
  });
});
