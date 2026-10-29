import { NextResponse, type NextRequest } from "next/server";
import { LANG_COOKIE, resolveLang } from "./lib/locale";

const YEAR_SECONDS = 60 * 60 * 24 * 365;

export function proxy(request: NextRequest) {
  const lang = resolveLang({
    query: request.nextUrl.searchParams.get("lang"),
    cookie: request.cookies.get(LANG_COOKIE)?.value,
    acceptLanguage: request.headers.get("accept-language"),
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-bridge-lang", lang);
  requestHeaders.set("x-pathname", request.nextUrl.pathname);

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });

  if (request.cookies.get(LANG_COOKIE)?.value !== lang) {
    response.cookies.set(LANG_COOKIE, lang, {
      path: "/",
      maxAge: YEAR_SECONDS,
      sameSite: "lax",
      httpOnly: true,
      secure: request.nextUrl.protocol === "https:",
    });
  }

  response.headers.append("Vary", "Accept-Language");
  return response;
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|og|.*\\..*).*)"],
};
