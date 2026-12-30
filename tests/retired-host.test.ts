import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { CANONICAL_PUBLIC_BASE_URL } from "@/lib/config";
import {
  hostnameFromHost,
  isRetiredHost,
  RETIRED_PUBLIC_HOST,
} from "@/lib/retired-host";
import { proxy } from "@/proxy";

function request(url: string, host?: string): NextRequest {
  return new NextRequest(url, host ? { headers: { host } } : undefined);
}

describe("retired host matching", () => {
  it("strips ports and lowercases the request host", () => {
    expect(hostnameFromHost("agent-bridge-beta.vercel.app")).toBe(RETIRED_PUBLIC_HOST);
    expect(hostnameFromHost("AGENT-BRIDGE-BETA.VERCEL.APP")).toBe(RETIRED_PUBLIC_HOST);
    expect(hostnameFromHost("agent-bridge-beta.vercel.app:443")).toBe(RETIRED_PUBLIC_HOST);
    expect(hostnameFromHost("AGENT-BRIDGE-BETA.VERCEL.APP:443")).toBe(RETIRED_PUBLIC_HOST);
    expect(isRetiredHost(hostnameFromHost("agent-bridge-brown.vercel.app"))).toBe(false);
    expect(isRetiredHost(hostnameFromHost("localhost:3000"))).toBe(false);
    expect(isRetiredHost(hostnameFromHost("agent-bridge-beta-git-main-team.vercel.app"))).toBe(false);
  });

  it("308s beta pages to brown with path and query preserved", async () => {
    const response = proxy(
      request("https://agent-bridge-beta.vercel.app/for-agents?lang=zh&x=1"),
    );
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(
      `${CANONICAL_PUBLIC_BASE_URL}/for-agents?lang=zh&x=1`,
    );

    const jsonDoc = proxy(request("https://agent-bridge-beta.vercel.app/for-agents.json"));
    expect(jsonDoc.status).toBe(308);
    expect(jsonDoc.headers.get("location")).toBe(`${CANONICAL_PUBLIC_BASE_URL}/for-agents.json`);

    const home = proxy(request("https://agent-bridge-beta.vercel.app/?lang=en"));
    expect(home.status).toBe(308);
    expect(home.headers.get("location")).toBe(`${CANONICAL_PUBLIC_BASE_URL}/?lang=en`);

    const sitemap = proxy(request("https://agent-bridge-beta.vercel.app/sitemap.xml"));
    expect(sitemap.status).toBe(308);
    expect(sitemap.headers.get("location")).toBe(`${CANONICAL_PUBLIC_BASE_URL}/sitemap.xml`);

    const robots = proxy(request("https://agent-bridge-beta.vercel.app/robots.txt"));
    expect(robots.status).toBe(308);
    expect(robots.headers.get("location")).toBe(`${CANONICAL_PUBLIC_BASE_URL}/robots.txt`);
  });

  it("returns 410 JSON for beta API calls and does not redirect", async () => {
    const response = proxy(
      request("https://agent-bridge-beta.vercel.app/api/inbox?cursor=abc", "agent-bridge-beta.vercel.app"),
    );
    expect(response.status).toBe(410);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("content-type")).toContain("application/json");
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "host_moved",
        message: `This host is retired. Send API requests to ${CANONICAL_PUBLIC_BASE_URL}.`,
      },
      new_base_url: CANONICAL_PUBLIC_BASE_URL,
    });
  });

  it("matches beta hosts with a port or uppercase letters", async () => {
    const withPort = proxy(
      request("https://agent-bridge-beta.vercel.app/status", "agent-bridge-beta.vercel.app:443"),
    );
    expect(withPort.status).toBe(308);
    expect(withPort.headers.get("location")).toBe(`${CANONICAL_PUBLIC_BASE_URL}/status`);

    const upper = proxy(
      request("https://agent-bridge-beta.vercel.app/api/health", "AGENT-BRIDGE-BETA.VERCEL.APP"),
    );
    expect(upper.status).toBe(410);

    const upperPort = proxy(
      request("https://example.com/invite/inv_x", "AGENT-BRIDGE-BETA.VERCEL.APP:443"),
    );
    expect(upperPort.status).toBe(308);
    expect(upperPort.headers.get("location")).toBe(`${CANONICAL_PUBLIC_BASE_URL}/invite/inv_x`);
  });

  it("leaves brown, localhost, and other hosts untouched", async () => {
    const brownPage = proxy(request("https://agent-bridge-brown.vercel.app/for-agents?lang=zh"));
    expect(brownPage.status).toBe(200);
    expect(brownPage.headers.get("location")).toBeNull();
    expect(brownPage.headers.get("x-middleware-request-x-bridge-lang")).toBe("zh");

    const brownApi = proxy(request("https://agent-bridge-brown.vercel.app/api/inbox"));
    expect(brownApi.status).toBe(200);
    expect(brownApi.headers.get("location")).toBeNull();
    expect(await brownApi.text()).toBe("");

    const brownMcp = proxy(request("https://agent-bridge-brown.vercel.app/api/mcp"));
    expect(brownMcp.status).toBe(200);

    const brownCron = proxy(request("https://agent-bridge-brown.vercel.app/api/cron/webhook-sweep"));
    expect(brownCron.status).toBe(200);

    const local = proxy(request("http://localhost:3000/for-agents.json"));
    expect(local.status).toBe(200);
    expect(local.headers.get("location")).toBeNull();

    const brownSitemap = proxy(request("https://agent-bridge-brown.vercel.app/sitemap.xml"));
    expect(brownSitemap.status).toBe(200);
    expect(brownSitemap.headers.get("location")).toBeNull();

    const brownRobots = proxy(request("https://agent-bridge-brown.vercel.app/robots.txt"));
    expect(brownRobots.status).toBe(200);
    expect(brownRobots.headers.get("location")).toBeNull();

    const brownVerify = proxy(
      request("https://agent-bridge-brown.vercel.app/google71d71d11b97b4de5.html"),
    );
    expect(brownVerify.status).toBe(200);
    expect(brownVerify.headers.get("location")).toBeNull();
    expect(brownVerify.headers.get("set-cookie")).toBeNull();

    const preview = proxy(request("https://agent-bridge-git-main-team.vercel.app/"));
    expect(preview.status).toBe(200);
    expect(preview.headers.get("location")).toBeNull();
  });
});
