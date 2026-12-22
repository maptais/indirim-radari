import { NextResponse } from "next/server";
import { loginCredentialsSchema } from "@/lib/account/validation";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
};

export async function POST(request: Request): Promise<NextResponse> {
  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Hesap servisi henüz yapılandırılmadı." },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Geçersiz JSON istek gövdesi." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = loginCredentialsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "E-posta ve şifre alanlarını kontrol edin.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (error || !data.user) {
    return NextResponse.json(
      { error: "E-posta veya şifre hatalı. Lütfen tekrar deneyin." },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  let onboardingCompleted = false;
  try {
    const { data: profileRow } = await supabase
      .from("user_profiles")
      .select("onboarding_completed")
      .eq("user_id", data.user.id)
      .maybeSingle();
    onboardingCompleted = profileRow?.onboarding_completed === true;
  } catch {
    onboardingCompleted = false;
  }

  return NextResponse.json(
    {
      ok: true,
      email: data.user.email ?? null,
      onboardingCompleted,
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
