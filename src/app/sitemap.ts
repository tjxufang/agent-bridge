import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { documentedBaseUrlFromHeaders } from "@/lib/config";
import { homeCanonicalUrl, homeHreflangUrls } from "@/lib/locale";

export const dynamic = "force-dynamic";

/** Public indexable pages, including the Chinese homepage canonical `/?lang=zh`. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = documentedBaseUrlFromHeaders(await headers());
  const languages = homeHreflangUrls(origin);
  return [
    { url: homeCanonicalUrl(origin, "en"), alternates: { languages } },
    { url: homeCanonicalUrl(origin, "zh"), alternates: { languages } },
    { url: `${origin}/for-agents` },
  ];
}
