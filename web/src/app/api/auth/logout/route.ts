import { NextResponse } from "next/server";
import { extractOwnerToken, isSecureRequest } from "@/lib/push/auth";
import { OWNER_TOKEN_COOKIE_NAME } from "@/lib/push/constants";
import { unlinkPushSubscriptionForUserByToken } from "@/lib/push/repository";
import { PRIVATE_NO_STORE_CACHE_CONTROL } from "@/lib/security-headers";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const NO_STORE_HEADERS = {
  "Cache-Control": PRIVATE_NO_STORE_CACHE_CONTROL,
  Pragma: "no-cache",
  Vary: "Cookie",
  "X-Content-Type-Options": "nosniff",
};

export async function POST(request: Request): Promise<NextResponse> {
  const rawPushOwnerToken = extractOwnerToken(request.headers);
  const supabase = await createServerSupabaseClient();

  if (supabase) {
    if (rawPushOwnerToken) {
      try {
        const { data: authData } = await supabase.auth.getUser();
        const userId = authData.user?.id ?? null;
        if (userId) {
          await unlinkPushSubscriptionForUserByToken(rawPushOwnerToken, userId);
        }
      } catch {
        // Push abonelik bağı koparılırken oluşan geçici hata çıkışı engellememeli
      }
    }
    await supabase.auth.signOut();
  }

  const response = NextResponse.json(
    { ok: true },
    { status: 200, headers: NO_STORE_HEADERS }
  );

  // Paylaşımlı cihazda önceki kullanıcının push sahiplik çerezini temizle
  response.cookies.set(OWNER_TOKEN_COOKIE_NAME, "", {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    maxAge: 0,
  });

  return response;
}
