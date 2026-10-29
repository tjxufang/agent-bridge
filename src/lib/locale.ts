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

export function langFromAccept(header: string | null | undefined): Lang {
  if (!header) return "en";
  const ranked = header
    .split(",")
    .map((part, index) => {
      const [tagPart, ...params] = part.trim().split(";");
      let q = 1;
      for (const param of params) {
        const [key, raw] = param.trim().split("=");
        if (key?.trim().toLowerCase() === "q") {
          const parsed = Number(raw);
          q = Number.isFinite(parsed) ? parsed : 0;
        }
      }
      return { tag: tagPart.trim().toLowerCase(), q, index };
    })
    .filter((item) => item.tag.length > 0 && item.tag !== "*")
    .sort((a, b) => b.q - a.q || a.index - b.index);

  for (const item of ranked) {
    if (item.q <= 0) continue;
    if (item.tag === "zh" || item.tag.startsWith("zh-")) return "zh";
    if (item.tag === "en" || item.tag.startsWith("en-")) return "en";
  }
  return "en";
}

export function resolveLang(input: {
  query?: string | null;
  cookie?: string | null;
  acceptLanguage?: string | null;
}): Lang {
  return langFromQuery(input.query) ?? langFromCookie(input.cookie) ?? langFromAccept(input.acceptLanguage);
}

/** Homepage copy follows the saved language. Other pages stay English. */
export function htmlLangFor(pathname: string | null | undefined, lang: Lang): "zh-Hans" | "en" {
  return pathname === "/" && lang === "zh" ? "zh-Hans" : "en";
}
