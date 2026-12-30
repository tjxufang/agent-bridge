import { NextResponse, type NextRequest } from "next/server";
import { json } from "./lib/http";
import { LANG_COOKIE, resolveLang } from "./lib/locale";
import {
  isApiPath,
  isRetiredHost,
  requestHostname,
  retiredHostApiBody,
  retiredHostTarget,
} from "./lib/retired-host";

const YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Paths the language proxy already handled before retired-host matching. */
function usesLangProxy(pathname: string): boolean {
  const rest = pathname.startsWith("/") ? pathname.slice(1) : pathname;
  if (rest.startsWith("api")) return false;
  if (rest.startsWith("_next/static") || rest.startsWith("_next/image")) return false;
  if (rest.startsWith("og")) return false;
  if (rest.includes(".")) return false;
  return true;
}

function retiredHostResponse(request: NextRequest): Response | null {
  const hostname = requestHostname(request.headers.get("host"), request.nextUrl.host);
  if (!isRetiredHost(hostname)) return null;

  if (isApiPath(request.nextUrl.pathname)) {
    return json(410, retiredHostApiBody());
  }

  return NextResponse.redirect(
    retiredHostTarget(request.nextUrl.pathname, request.nextUrl.search),
    308,
  );
}

export function proxy(request: NextRequest) {
  const retired = retiredHostResponse(request);
  if (retired) return retired;

  if (!usesLangProxy(request.nextUrl.pathname)) {
    return NextResponse.next();
  }

  const lang = resolveLang({
    query: request.nextUrl.searchParams.get("lang"),
    cookie: request.cookies.get(LANG_COOKIE)?.value,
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

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"],
};
