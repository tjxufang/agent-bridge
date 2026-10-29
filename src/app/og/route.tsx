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
        border: accent ? "3px solid #9a3412" : "3px solid #ddd4c4",
        background: "#fffdf8",
        color: accent ? "#9a3412" : "#1c1915",
        alignItems: "center",
        justifyContent: "center",
        fontSize: accent ? 22 : 28,
      }}
    >
      {label}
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
        <div style={{ display: "flex", fontSize: 28, color: "#9a3412" }}>Agent Bridge</div>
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
