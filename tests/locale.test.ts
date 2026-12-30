import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { proxy } from "@/proxy";
import { HOME_CANONICAL_PATH, HOME_HREFLANG_PATH, homeCanonicalUrl, htmlLangFor, resolveLang } from "@/lib/locale";

function pngSize(path: string): { width: number; height: number } {
  const buf = readFileSync(path);
  expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function forwardedLang(response: Response): string | null {
  return response.headers.get("x-middleware-request-x-bridge-lang");
}

/** Ink box of the arc (crest, including stroke) and the two dots. */
function markCenter(svg: string): { x: number; y: number } {
  const path = svg.match(/M([\d.]+) ([\d.]+)A([\d.]+) [\d.]+ 0 0 1 ([\d.]+) ([\d.]+)/);
  const stroke = svg.match(/stroke-width="([\d.]+)"/);
  const dots = [...svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)" fill="#1c1915"/g)];
  if (!path || !stroke || dots.length !== 2) throw new Error("mark geometry missing");
  const y = Number(path[2]);
  const arcR = Number(path[3]);
  const strokeW = Number(stroke[1]);
  const left = Number(dots[0][1]);
  const right = Number(dots[1][1]);
  const dot = Number(dots[0][3]);
  expect(Number(path[5])).toBe(y);
  expect(Number(dots[0][2])).toBe(y);
  expect(Number(dots[1][2])).toBe(y);
  expect(Number(dots[1][3])).toBe(dot);
  const top = y - arcR - strokeW / 2;
  const bottom = y + dot;
  return { x: (left + right) / 2, y: (top + bottom) / 2 };
}

type Raster = { width: number; height: number; rgba: Buffer };

function decodePng(buf: Buffer): Raster {
  expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  let offset = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === "IDAT") {
      idat.push(Buffer.from(data));
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + len;
  }
  const inflated = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const rgba = Buffer.alloc(width * height * 4);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = inflated[src++];
    if (filter !== 0) throw new Error(`unsupported png filter ${filter}`);
    inflated.copy(rgba, y * stride, src, src + stride);
    src += stride;
  }
  return { width, height, rgba };
}

function pngsInIco(ico: Buffer): Raster[] {
  const count = ico.readUInt16LE(4);
  const images: Raster[] = [];
  for (let i = 0; i < count; i++) {
    const entry = 6 + i * 16;
    const size = ico.readUInt32LE(entry + 8);
    const start = ico.readUInt32LE(entry + 12);
    images.push(decodePng(ico.subarray(start, start + size)));
  }
  return images;
}

function inkCenter(image: Raster): { x: number; y: number } {
  let minX = image.width;
  let minY = image.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const i = (y * image.width + x) * 4;
      const a = image.rgba[i + 3];
      if (a < 16) continue;
      const dr = image.rgba[i] - 244;
      const dg = image.rgba[i + 1] - 240;
      const db = image.rgba[i + 2] - 230;
      if (dr * dr + dg * dg + db * db < 40 * 40) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  expect(maxX).toBeGreaterThanOrEqual(0);
  return { x: (minX + maxX + 1) / 2, y: (minY + maxY + 1) / 2 };
}

describe("language resolution", () => {
  it("prefers an explicit lang query, then the cookie, otherwise English", () => {
    expect(resolveLang({ query: "en", cookie: "zh" })).toBe("en");
    expect(resolveLang({ query: "zh-Hans", cookie: "en" })).toBe("zh");
    expect(resolveLang({ query: "nope", cookie: "zh" })).toBe("zh");
    expect(resolveLang({ cookie: "zh" })).toBe("zh");
    expect(resolveLang({ cookie: "en" })).toBe("en");
    expect(resolveLang({ cookie: "zh-CN" })).toBe("en");
    expect(resolveLang({})).toBe("en");
  });

  it("does not consult Accept-Language", () => {
    const sources = ["src/lib/locale.ts", "src/lib/request-lang.ts", "src/proxy.ts", "src/app/page.tsx"];
    for (const path of sources) {
      expect(readFileSync(path, "utf8").toLowerCase()).not.toContain("accept-language");
    }
  });

  it("keeps English when the browser asks for Chinese, and still honors query and cookie", () => {
    const browserZh = { "accept-language": "zh-CN,zh;q=0.9,en;q=0.8" };

    const bare = proxy(new NextRequest("https://bridge.example/", { headers: browserZh }));
    expect(forwardedLang(bare)).toBe("en");
    expect(bare.headers.get("set-cookie") ?? "").toContain("bridge_lang=en");
    expect((bare.headers.get("vary") ?? "").toLowerCase()).not.toContain("accept-language");

    const saved = proxy(
      new NextRequest("https://bridge.example/", {
        headers: { ...browserZh, cookie: "bridge_lang=zh" },
      }),
    );
    expect(forwardedLang(saved)).toBe("zh");
    expect(saved.headers.get("set-cookie")).toBeNull();

    const query = proxy(
      new NextRequest("https://bridge.example/?lang=en", {
        headers: { ...browserZh, cookie: "bridge_lang=zh" },
      }),
    );
    expect(forwardedLang(query)).toBe("en");
    expect(query.headers.get("set-cookie") ?? "").toContain("bridge_lang=en");

    const chinese = proxy(
      new NextRequest("https://bridge.example/?lang=zh", {
        headers: { "accept-language": "en-US,en;q=0.9" },
      }),
    );
    expect(forwardedLang(chinese)).toBe("zh");
    expect(chinese.headers.get("set-cookie") ?? "").toContain("bridge_lang=zh");
  });

  it("ships an svg favicon, png sizes, and an apple touch icon", () => {
    const svg = readFileSync("src/app/icon.svg", "utf8");
    const mark = readFileSync("src/components/brand-mark.tsx", "utf8");
    expect(svg).toContain("<svg");
    expect(svg).toContain("#f4f0e6");
    expect(svg).toContain("#1c1915");
    expect(svg).not.toContain("#9a3412");
    expect(markCenter(svg)).toEqual({ x: 32, y: 32 });
    expect(mark).toContain('d="M20.5 36.25A11.5 11.5 0 0 1 43.5 36.25"');
    expect(pngSize("src/app/icon.png")).toEqual({ width: 32, height: 32 });
    expect(pngSize("src/app/apple-icon.png")).toEqual({ width: 180, height: 180 });
    const ico = readFileSync("src/app/favicon.ico");
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(2);
    const images = [
      decodePng(readFileSync("src/app/icon.png")),
      decodePng(readFileSync("src/app/apple-icon.png")),
      ...pngsInIco(ico),
    ];
    for (const image of images) {
      const center = inkCenter(image);
      expect(Math.abs(center.x - image.width / 2)).toBeLessThan(0.75);
      expect(Math.abs(center.y - image.height / 2)).toBeLessThan(0.75);
    }
  });

  it("sets html lang to zh-Hans only for the Chinese homepage", () => {
    expect(htmlLangFor("/", "zh")).toBe("zh-Hans");
    expect(htmlLangFor("/", "en")).toBe("en");
    expect(htmlLangFor("/for-agents", "zh")).toBe("en");
    expect(htmlLangFor("/invite/inv_example", "zh")).toBe("en");
    expect(htmlLangFor(null, "zh")).toBe("en");
  });

  it("keeps homepage canonicals on / and /?lang=zh", () => {
    expect(HOME_CANONICAL_PATH).toEqual({ en: "/", zh: "/?lang=zh" });
    expect(HOME_HREFLANG_PATH).toEqual({
      en: "/",
      "zh-Hans": "/?lang=zh",
      "x-default": "/",
    });
    expect(homeCanonicalUrl("https://bridge.example", "en")).toBe("https://bridge.example");
    expect(homeCanonicalUrl("https://bridge.example", "zh")).toBe("https://bridge.example/?lang=zh");
  });
});
