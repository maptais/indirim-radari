import { NextResponse } from "next/server";
import { registerCredentialsSchema } from "@/lib/account/validation";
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

  const parsed = registerCredentialsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Kayıt bilgilerini kontrol edip tekrar deneyin.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const origin = new URL(request.url).origin;
  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      emailRedirectTo: `${origin}/auth/callback?next=/onboarding`,
      data: parsed.data.display_name
        ? { display_name: parsed.data.display_name }
        : undefined,
    },
  });

  if (error) {
    const lower = error.message.toLowerCase();
    const message = lower.includes("already registered")
      ? "Bu e-posta adresi ile zaten kayıtlı bir hesap bulunuyor."
      : "Hesap oluşturulamadı. Bilgilerinizi kontrol edip tekrar deneyin.";
    return NextResponse.json(
      { error: message },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const hasSession = Boolean(data.session && data.user);

  if (hasSession && data.user) {
    await supabase.from("user_profiles").upsert(
      {
        user_id: data.user.id,
        display_name: parsed.data.display_name || "",
        gender: "unisex",
        clothing_sizes: [],
        shoe_sizes: [],
        favorite_brands: [],
        onboarding_completed: false,
      },
      { onConflict: "user_id" }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      requiresEmailConfirmation: !hasSession,
      onboardingCompleted: false,
    },
    { status: 201, headers: NO_STORE_HEADERS }
  );
}
