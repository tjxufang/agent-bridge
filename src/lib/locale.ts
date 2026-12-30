export const LANG_COOKIE = "bridge_lang";

export type Lang = "zh" | "en";

export function langFromQuery(value: string | null | undefined): Lang | null {
  if (!value) return null;
  const tag = value.trim().toLowerCase();
  if (tag === "zh" || tag.startsWith("zh-")) return "zh";
  if (tag === "en" || tag.startsWith("en-")) return "en";
  return null;
}

export function langFromCookie(value: string | null | undefined): Lang | null {
  if (value === "zh" || value === "en") return value;
  return null;
}

export function resolveLang(input: { query?: string | null; cookie?: string | null }): Lang {
  return langFromQuery(input.query) ?? langFromCookie(input.cookie) ?? "en";
}

/** Homepage copy follows the saved language. Other pages stay English. */
export function htmlLangFor(pathname: string | null | undefined, lang: Lang): "zh-Hans" | "en" {
  return pathname === "/" && lang === "zh" ? "zh-Hans" : "en";
}

/** Relative homepage canonicals used by metadata and the sitemap. */
export const HOME_CANONICAL_PATH: Record<Lang, string> = {
  en: "/",
  zh: "/?lang=zh",
};

export const HOME_HREFLANG_PATH = {
  en: HOME_CANONICAL_PATH.en,
  "zh-Hans": HOME_CANONICAL_PATH.zh,
  "x-default": HOME_CANONICAL_PATH.en,
} as const;

/** Absolute homepage URL matching the live canonical tags. */
export function homeCanonicalUrl(origin: string, lang: Lang): string {
  return lang === "zh" ? `${origin}${HOME_CANONICAL_PATH.zh}` : origin;
}

export function homeHreflangUrls(origin: string): Record<keyof typeof HOME_HREFLANG_PATH, string> {
  return {
    en: homeCanonicalUrl(origin, "en"),
    "zh-Hans": homeCanonicalUrl(origin, "zh"),
    "x-default": homeCanonicalUrl(origin, "en"),
  };
}
