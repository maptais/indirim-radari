import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { PRIVATE_NO_STORE_CACHE_CONTROL } from "@/lib/security-headers";
import {
  getHardenedSupabaseCookieOptions,
  getPublicSupabaseConfig,
} from "./config";

const AUTH_PAGES = new Set(["/login", "/register"]);
const ONBOARDING_GUARDED_PAGES = new Set(["/", "/settings"]);

/**
 * Halka açık ve `Cache-Control: public` ile önbelleklenen katalog API yanıtlarında
 * oturum yenilemesi yapılıp `Set-Cookie` eklenmesini engeller.
 */
export function shouldSkipSessionRefresh(pathname: string): boolean {
  return pathname === "/api/catalog" || pathname.startsWith("/api/catalog/");
}

function buildRedirectWithCookies(
  request: NextRequest,
  targetPath: string,
  sourceResponse: NextResponse
): NextResponse {
  const url = request.nextUrl.clone();
  const [pathname, search] = targetPath.split("?");
  url.pathname = pathname;
  url.search = search ? `?${search}` : "";

  const redirectResponse = NextResponse.redirect(url);
  redirectResponse.headers.set("Cache-Control", PRIVATE_NO_STORE_CACHE_CONTROL);
  redirectResponse.headers.set("Pragma", "no-cache");
  redirectResponse.headers.set("Vary", "Cookie");

  const hardenedCookieOptions = getHardenedSupabaseCookieOptions();
  for (const cookie of sourceResponse.cookies.getAll()) {
    redirectResponse.cookies.set({
      ...cookie,
      httpOnly: true,
      sameSite: "lax",
      secure: hardenedCookieOptions.secure,
    });
  }
  return redirectResponse;
}

/**
 * Supabase Auth oturumunu yeniler ve ilk kez hesap oluşturan kullanıcıları
 * (`onboarding_completed = false`) tek seferlik `/onboarding` adımına yönlendirir.
 * Misafir kullanıcılar `/` akışını serbestçe görüntülemeye devam eder.
 */
export async function updateSupabaseSession(
  request: NextRequest
): Promise<NextResponse> {
  const pathname = request.nextUrl.pathname;
  if (shouldSkipSessionRefresh(pathname)) {
    return NextResponse.next({ request });
  }

  const config = getPublicSupabaseConfig();
  if (!config) {
    return NextResponse.next({ request });
  }

  let response = NextResponse.next({ request });
  const hardenedCookieOptions = getHardenedSupabaseCookieOptions();

  const supabase = createServerClient(config.url, config.anonKey, {
    cookieOptions: hardenedCookieOptions,
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, {
            ...options,
            httpOnly: true,
            sameSite: "lax",
            secure: hardenedCookieOptions.secure,
          });
        }
      },
    },
  });

  let userId: string | null = null;
  try {
    const { data } = await supabase.auth.getUser();
    userId = data.user?.id ?? null;
  } catch {
    return response;
  }

  // API ve callback uç noktalarında yalnızca oturum çerezini yenile, yönlendirme yapma
  if (pathname.startsWith("/api/") || pathname.startsWith("/auth/")) {
    return response;
  }

  // Misafir kullanıcı /onboarding'e erişmeye çalışırsa giriş sayfasına yönlendir
  if (!userId) {
    if (pathname === "/onboarding") {
      return buildRedirectWithCookies(
        request,
        "/login?next=/onboarding",
        response
      );
    }
    return response;
  }

  // Giriş yapmış kullanıcı için yalnızca ilgili sayfa rotalarında onboarding durumunu kontrol et
  const shouldCheckOnboarding =
    pathname === "/onboarding" ||
    AUTH_PAGES.has(pathname) ||
    ONBOARDING_GUARDED_PAGES.has(pathname);

  if (!shouldCheckOnboarding) {
    return response;
  }

  try {
    const { data: profile, error } = await supabase
      .from("user_profiles")
      .select("onboarding_completed")
      .eq("user_id", userId)
      .maybeSingle();

    if (error) {
      // Migrasyon henüz uygulanmadıysa veya geçici ağ hatasında kullanıcıyı engelleme
      return response;
    }

    const completed = profile?.onboarding_completed === true;

    if (!completed && pathname !== "/onboarding") {
      return buildRedirectWithCookies(request, "/onboarding", response);
    }

    if (completed && (pathname === "/onboarding" || AUTH_PAGES.has(pathname))) {
      return buildRedirectWithCookies(request, "/", response);
    }
  } catch {
    return response;
  }

  return response;
}
