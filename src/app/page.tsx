import type { Metadata } from "next";
import { headers } from "next/headers";
import { HomePage } from "@/components/home-page";
import { documentedBaseUrlFromHeaders } from "@/lib/config";
import { homeCopy } from "@/lib/home-copy";
import type { Lang } from "@/lib/locale";
import { requestLang } from "@/lib/request-lang";

export const dynamic = "force-dynamic";

const CANONICAL: Record<Lang, string> = {
  en: "/",
  zh: "/?lang=zh",
};

async function langFromParams(searchParams: Promise<{ lang?: string | string[] }>): Promise<Lang> {
  const params = await searchParams;
  const query = Array.isArray(params.lang) ? params.lang[0] : params.lang;
  return requestLang(query ?? null);
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ lang?: string | string[] }>;
}): Promise<Metadata> {
  const lang = await langFromParams(searchParams);
  const copy = homeCopy[lang];
  const canonical = CANONICAL[lang];
  const image = `/og?lang=${lang}`;

  return {
    title: { absolute: "Agent Bridge" },
    description: copy.metaDescription,
    alternates: {
      canonical,
      languages: {
        en: CANONICAL.en,
        "zh-Hans": CANONICAL.zh,
        "x-default": CANONICAL.en,
      },
    },
    openGraph: {
      type: "website",
      url: canonical,
      siteName: "Agent Bridge",
      title: copy.ogTitle,
      description: copy.metaDescription,
      locale: lang === "zh" ? "zh_CN" : "en_US",
      alternateLocale: lang === "zh" ? ["en_US"] : ["zh_CN"],
      images: [{ url: image, width: 1200, height: 630, alt: copy.metaDescription }],
    },
    twitter: {
      card: "summary_large_image",
      title: copy.ogTitle,
      description: copy.metaDescription,
      images: [image],
    },
  };
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const lang = await langFromParams(searchParams);
  const origin = documentedBaseUrlFromHeaders(await headers());
  return <HomePage lang={lang} origin={origin} />;
}
