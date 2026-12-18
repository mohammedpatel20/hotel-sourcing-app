import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import type { Database } from "@hsa/shared";
import { COOKIE_OPTIONS, publicAnonKey, serverUrl } from "@/lib/supabase/config";

// Mock mode (FE development / Playwright): skip auth. Never honoured in production builds.
const MOCKS = process.env.NEXT_PUBLIC_API_MOCKS === "1" && process.env.NODE_ENV !== "production";

export async function middleware(req: NextRequest) {
  if (MOCKS) return NextResponse.next({ request: req });
  let res = NextResponse.next({ request: req });
  const supabase = createServerClient<Database>(serverUrl(), publicAnonKey(), {
    cookieOptions: COOKIE_OPTIONS,
    cookies: {
      getAll: () => req.cookies.getAll(),
      setAll: (list) => {
        for (const { name, value } of list) req.cookies.set(name, value);
        res = NextResponse.next({ request: req });
        for (const { name, value, options } of list) res.cookies.set(name, value, options);
      },
    },
  });
  const { data } = await supabase.auth.getUser();
  if (data.user) return res;

  const { pathname } = req.nextUrl;
  if (pathname === "/login" || pathname.startsWith("/login/")) return res;
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: { code: "unauthorized", message: "Sign in required" } }, { status: 401 });
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map|woff2?|webm|mp4)$|mock/|mockServiceWorker).*)"],
};
