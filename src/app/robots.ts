import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { documentedBaseUrlFromHeaders } from "@/lib/config";

export const dynamic = "force-dynamic";

export default async function robots(): Promise<MetadataRoute.Robots> {
  const origin = documentedBaseUrlFromHeaders(await headers());
  return {
    rules: {
      userAgent: "*",
      allow: ["/", "/for-agents", "/for-agents.json"],
      disallow: "/api/",
    },
    sitemap: `${origin}/sitemap.xml`,
  };
}
