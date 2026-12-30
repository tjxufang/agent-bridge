import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({
  accept: null as string | null,
  bridge: null as string | null,
  cookie: null as string | null,
}));

vi.mock("next/headers", () => ({
  headers: async () => ({
    get: (name: string) => {
      if (name === "accept-language") return env.accept;
      if (name === "x-bridge-lang") return env.bridge;
      if (name === "x-pathname") return "/";
      return null;
    },
  }),
  cookies: async () => ({
    get: (name: string) => (name === "bridge_lang" && env.cookie ? { value: env.cookie } : undefined),
  }),
}));

async function metadataFor(lang?: string) {
  vi.resetModules();
  const { generateMetadata } = await import("@/app/page");
  const searchParams = Promise.resolve(lang ? { lang } : {});
  return generateMetadata({ searchParams });
}

function imageUrl(meta: Awaited<ReturnType<typeof metadataFor>>): string {
  const images = meta.openGraph?.images;
  const first = Array.isArray(images) ? images[0] : images;
  if (first && typeof first === "object" && "url" in first) return String(first.url);
  return String(first);
}

describe("homepage metadata language", () => {
  beforeEach(() => {
    env.accept = "zh-CN,zh;q=0.9,en;q=0.8";
    env.bridge = null;
    env.cookie = null;
  });

  it("defaults description and og:image to English when Accept-Language is Chinese", async () => {
    const meta = await metadataFor();
    expect(meta.description).toMatch(/^Personal assistants/);
    expect(imageUrl(meta)).toBe("/og?lang=en");
    expect(meta.openGraph?.locale).toBe("en_US");
    expect(meta.alternates?.canonical).toBe("/");
    expect(meta.alternates?.languages).toEqual({
      en: "/",
      "zh-Hans": "/?lang=zh",
      "x-default": "/",
    });
  });

  it("follows ?lang= and the saved cookie ahead of Accept-Language", async () => {
    const fromQuery = await metadataFor("zh");
    expect(fromQuery.description).toMatch(/^个人助手/);
    expect(imageUrl(fromQuery)).toBe("/og?lang=zh");
    expect(fromQuery.alternates?.canonical).toBe("/?lang=zh");

    env.cookie = "zh";
    const fromCookie = await metadataFor();
    expect(fromCookie.description).toMatch(/^个人助手/);
    expect(imageUrl(fromCookie)).toBe("/og?lang=zh");

    env.cookie = "zh";
    const queryWins = await metadataFor("en");
    expect(queryWins.description).toMatch(/^Personal assistants/);
    expect(imageUrl(queryWins)).toBe("/og?lang=en");
  });

  it("follows the proxy language header for html lang's sibling metadata", async () => {
    env.bridge = "en";
    env.cookie = "zh";
    env.accept = "zh-CN";
    const meta = await metadataFor();
    expect(meta.description).toMatch(/^Personal assistants/);
    expect(imageUrl(meta)).toBe("/og?lang=en");
  });
});
