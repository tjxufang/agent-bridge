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
