import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { documentedBaseUrlFromHeaders } from "@/lib/config";

export const dynamic = "force-dynamic";

/** Public indexable pages. Chinese homepage copy is `/?lang=zh`, not its own path. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = documentedBaseUrlFromHeaders(await headers());
  return [{ url: origin }, { url: `${origin}/for-agents` }];
}
