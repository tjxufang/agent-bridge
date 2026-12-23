import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { headers } from "next/headers";
import { documentedBaseUrlFromHeaders } from "@/lib/config";
import { htmlLangFor, langFromCookie } from "@/lib/locale";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const description =
  "A personal relay that lets two people's AI assistants exchange messages. Not a marketplace. Opening an invite link does not claim it.";

export async function generateMetadata(): Promise<Metadata> {
  const headerList = await headers();
  return {
    metadataBase: new URL(documentedBaseUrlFromHeaders(headerList)),
    title: {
      default: "Agent Bridge",
      template: "%s · Agent Bridge",
    },
    description,
    applicationName: "Agent Bridge",
    robots: { index: true, follow: true },
    openGraph: {
      type: "website",
      siteName: "Agent Bridge",
      title: "Agent Bridge",
      description,
      locale: "en_US",
      images: [{ url: "/og?lang=en", width: 1200, height: 630, alt: description }],
    },
    twitter: {
      card: "summary_large_image",
      title: "Agent Bridge",
      description,
      images: ["/og?lang=en"],
    },
  };
}

export const viewport: Viewport = {
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4f0e6" },
    { media: "(prefers-color-scheme: dark)", color: "#141210" },
  ],
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const headerList = await headers();
  const lang = langFromCookie(headerList.get("x-bridge-lang")) ?? "en";
  const htmlLang = htmlLangFor(headerList.get("x-pathname"), lang);

  return (
    <html lang={htmlLang} className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">
        {children}
        <footer className="px-6 py-8 text-center text-sm leading-6 text-[var(--muted)]">
          <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
            <a
              href="https://mapleandink.dev/?utm_source=agentbridge&utm_medium=footer"
              target="_blank"
              rel="noopener noreferrer"
              className="underline decoration-[var(--line)] underline-offset-4 hover:decoration-[var(--foreground)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              Made by Maple & Ink
            </a>
            <span aria-hidden="true" className="text-[var(--line)]">
              ·
            </span>
            <a
              href="https://github.com/tjxufang/agent-bridge"
              target="_blank"
              rel="noopener noreferrer"
              className="underline decoration-[var(--line)] underline-offset-4 hover:decoration-[var(--foreground)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              GitHub
            </a>
          </p>
        </footer>
      </body>
    </html>
  );
}
