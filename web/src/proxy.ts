import type { NextRequest } from "next/server";
import { updateSupabaseSession } from "@/lib/supabase/session";

/**
 * Next.js 16 Proxy (`middleware.ts` karşılığı):
 * Supabase Auth oturum çerezlerini güvenli şekilde yeniler ve yeni hesapları
 * tek seferlik `/onboarding` kurulum adımına yönlendirir.
 */
export async function proxy(request: NextRequest) {
  return updateSupabaseSession(request);
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|sw.js|manifest.json|apple-touch-icon.png|icons/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
