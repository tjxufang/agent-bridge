import Link from "next/link";
import type { Lang } from "@/lib/locale";

const itemClass = (active: boolean) =>
  [
    "inline-flex min-h-11 items-center px-2 text-sm",
    active
      ? "font-medium text-[var(--foreground)] underline decoration-[var(--accent)] decoration-2 underline-offset-8"
      : "text-[var(--muted)] hover:text-[var(--foreground)]",
    "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]",
  ].join(" ");

export function LangToggle({ lang, label }: { lang: Lang; label: string }) {
  return (
    <nav aria-label={label} className="flex items-center">
      <Link
        href="/?lang=zh"
        hrefLang="zh-Hans"
        lang="zh-Hans"
        aria-current={lang === "zh" ? "true" : undefined}
        className={itemClass(lang === "zh")}
      >
        中文
      </Link>
      <span aria-hidden="true" className="text-[var(--line)]">
        /
      </span>
      <Link
        href="/?lang=en"
        hrefLang="en"
        lang="en"
        aria-current={lang === "en" ? "true" : undefined}
        className={itemClass(lang === "en")}
      >
        English
      </Link>
    </nav>
  );
}
