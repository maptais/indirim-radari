import { NextResponse, type NextRequest } from "next/server";
import { sanitizeInternalNextPath } from "@/lib/account/validation";
import { createServerSupabaseClient } from "@/lib/supabase/server";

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
      return NextResponse.redirect(new URL(target, request.url));
    }
  }

  return NextResponse.redirect(new URL("/login", request.url));
}
