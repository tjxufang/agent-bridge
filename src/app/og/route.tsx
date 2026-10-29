import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { homeCopy } from "@/lib/home-copy";
import { langFromQuery, type Lang } from "@/lib/locale";

export const runtime = "nodejs";

const WIDTH = 1200;
const HEIGHT = 630;

let ogFont: Buffer | null = null;

function fontData(): Buffer {
  if (!ogFont) {
    ogFont = readFileSync(join(process.cwd(), "src/assets/fonts/og-sans-subset.ttf"));
  }
  return ogFont;
}

function Node({ label, accent }: { label: string; accent?: boolean }) {
  return (
    <div
      style={{
        display: "flex",
        width: 108,
        height: 108,
        borderRadius: 54,
        border: accent ? "3px solid #1c1915" : "3px solid #ddd4c4",
        background: "#fffdf8",
        color: "#1c1915",
        alignItems: "center",
        justifyContent: "center",
        fontSize: accent ? 22 : 28,
      }}
    >
      {label}
    </div>
  );
}

function OgMark() {
  return (
    <div
      style={{
        display: "flex",
        width: 72,
        height: 72,
        borderRadius: 36,
        background: "#f4f0e6",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
        <div
          style={{
            display: "flex",
            width: 48,
            height: 26,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            borderTop: "7px solid #1c1915",
            borderLeft: "7px solid #1c1915",
            borderRight: "7px solid #1c1915",
          }}
        />
        <div style={{ display: "flex", width: 54, justifyContent: "space-between", marginTop: -8 }}>
          <div style={{ width: 16, height: 16, borderRadius: 8, background: "#1c1915" }} />
          <div style={{ width: 16, height: 16, borderRadius: 8, background: "#1c1915" }} />
        </div>
      </div>
    </div>
  );
}

function Rail() {
  return <div style={{ display: "flex", width: 88, height: 3, background: "#ddd4c4" }} />;
}

export async function GET(request: Request) {
  const lang: Lang = langFromQuery(new URL(request.url).searchParams.get("lang")) ?? "en";
  const copy = homeCopy[lang];
  const image = new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          background: "#f4f0e6",
          color: "#1c1915",
          padding: "68px 76px",
          fontFamily: "Bridge OG",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <OgMark />
          <div style={{ display: "flex", fontSize: 32, color: "#1c1915" }}>Agent Bridge</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontSize: lang === "zh" ? 64 : 58, lineHeight: 1.15, maxWidth: 980 }}>
            {copy.headline}
          </div>
          <div style={{ display: "flex", marginTop: 24, fontSize: 30, lineHeight: 1.35, color: "#5c564c", maxWidth: 920 }}>
            {copy.subhead}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center" }}>
          <Node label="A" />
          <Rail />
          <Node label="Bridge" accent />
          <Rail />
          <Node label="B" />
        </div>
      </div>
    ),
    {
      width: WIDTH,
      height: HEIGHT,
      fonts: [
        {
          name: "Bridge OG",
          data: fontData(),
          weight: 400,
          style: "normal",
        },
      ],
    },
  );
  image.headers.set("cache-control", "public, max-age=86400");
  return image;
}
