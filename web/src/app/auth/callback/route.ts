import { NextResponse, type NextRequest } from "next/server";
import {
  resolveTrustedSiteOrigin,
  sanitizeInternalNextPath,
} from "@/lib/account/validation";
import { PRIVATE_NO_STORE_CACHE_CONTROL } from "@/lib/security-headers";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const CALLBACK_NO_STORE_HEADERS = {
  "Cache-Control": PRIVATE_NO_STORE_CACHE_CONTROL,
  Pragma: "no-cache",
  Vary: "Cookie",
  "X-Content-Type-Options": "nosniff",
};

function buildCallbackRedirect(
  request: NextRequest,
  targetPath: string
): NextResponse {
  const safePath = sanitizeInternalNextPath(targetPath, "/login");
  const trustedOrigin = resolveTrustedSiteOrigin(request.url);

  if (trustedOrigin) {
    const response = NextResponse.redirect(new URL(safePath, trustedOrigin));
    for (const [key, value] of Object.entries(CALLBACK_NO_STORE_HEADERS)) {
      response.headers.set(key, value);
    }
    return response;
  }

  // Üretimde sabit origin ortam değişkeni tanımlı değilse Host zehirlenmesini önlemek için göreli Location kullan
  return new NextResponse(null, {
    status: 307,
    headers: {
      Location: safePath,
      ...CALLBACK_NO_STORE_HEADERS,
    },
  });
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const code = request.nextUrl.searchParams.get("code");
  const nextPath = sanitizeInternalNextPath(
    request.nextUrl.searchParams.get("next"),
    "/onboarding"
  );

  const supabase = await createServerSupabaseClient();
  if (supabase && code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error && data.user) {
      const { data: profileRow } = await supabase
        .from("user_profiles")
        .select("onboarding_completed")
        .eq("user_id", data.user.id)
        .maybeSingle();

      const target =
        profileRow?.onboarding_completed === true ? nextPath : "/onboarding";
      return buildCallbackRedirect(request, target);
    }
  }

  return buildCallbackRedirect(request, "/login");
}
