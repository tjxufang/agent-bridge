import { cache } from "react";
import { cookies, headers } from "next/headers";
import { LANG_COOKIE, langFromCookie, langFromQuery, resolveLang, type Lang } from "@/lib/locale";

export const requestLang = cache(async (query: string | null): Promise<Lang> => {
  const fromQuery = langFromQuery(query);
  if (fromQuery) return fromQuery;

  const headerList = await headers();
  const fromProxy = langFromCookie(headerList.get("x-bridge-lang"));
  if (fromProxy) return fromProxy;

  const jar = await cookies();
  return resolveLang({
    cookie: jar.get(LANG_COOKIE)?.value,
    acceptLanguage: headerList.get("accept-language"),
  });
});
