import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { htmlLangFor, langFromAccept, resolveLang } from "@/lib/locale";

function pngSize(path: string): { width: number; height: number } {
  const buf = readFileSync(path);
  expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe("language resolution", () => {
  it("prefers an explicit lang query, then the cookie, then Accept-Language", () => {
    expect(resolveLang({ query: "en", cookie: "zh", acceptLanguage: "zh-CN" })).toBe("en");
    expect(resolveLang({ query: "zh-Hans", cookie: "en", acceptLanguage: "en" })).toBe("zh");
    expect(resolveLang({ query: "nope", cookie: "zh", acceptLanguage: "en" })).toBe("zh");
    expect(resolveLang({ cookie: "zh-CN", acceptLanguage: "en-US" })).toBe("en");
    expect(resolveLang({ acceptLanguage: "fr-FR,fr;q=0.9" })).toBe("en");
    expect(resolveLang({})).toBe("en");
  });

  it("reads Accept-Language quality values and falls back to English", () => {
    expect(langFromAccept(null)).toBe("en");
    expect(langFromAccept("")).toBe("en");
    expect(langFromAccept("*")).toBe("en");
    expect(langFromAccept("zh-CN,zh;q=0.9,en;q=0.8")).toBe("zh");
    expect(langFromAccept("en-US,en;q=0.9,zh;q=0.8")).toBe("en");
    expect(langFromAccept("en;q=0.5,zh;q=0.9")).toBe("zh");
    expect(langFromAccept("zh;q=0,en;q=0.1")).toBe("en");
    expect(langFromAccept("zh-TW")).toBe("zh");
    expect(langFromAccept("de;q=1, zh-CN;q=0.4, en;q=0.2")).toBe("zh");
  });

  it("ships an svg favicon, png sizes, and an apple touch icon", () => {
    const svg = readFileSync("src/app/icon.svg", "utf8");
    expect(svg).toContain("<svg");
    expect(svg).toContain("#f4f0e6");
    expect(svg).toContain("#1c1915");
    expect(svg).not.toContain("#9a3412");
    expect(pngSize("src/app/icon.png")).toEqual({ width: 32, height: 32 });
    expect(pngSize("src/app/apple-icon.png")).toEqual({ width: 180, height: 180 });
    const ico = readFileSync("src/app/favicon.ico");
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(2);
  });

  it("sets html lang to zh-Hans only for the Chinese homepage", () => {
    expect(htmlLangFor("/", "zh")).toBe("zh-Hans");
    expect(htmlLangFor("/", "en")).toBe("en");
    expect(htmlLangFor("/for-agents", "zh")).toBe("en");
    expect(htmlLangFor("/invite/inv_example", "zh")).toBe("en");
    expect(htmlLangFor(null, "zh")).toBe("en");
  });
});
