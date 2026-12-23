import { NextResponse } from "next/server";
import {
  registerCredentialsSchema,
  resolveTrustedSiteOrigin,
} from "@/lib/account/validation";
import {
  extractClientIp,
  registerAccountRateLimiter,
  registerIpRateLimiter,
} from "@/lib/rate-limit";
import { PRIVATE_NO_STORE_CACHE_CONTROL } from "@/lib/security-headers";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const NO_STORE_HEADERS = {
  "Cache-Control": PRIVATE_NO_STORE_CACHE_CONTROL,
  Pragma: "no-cache",
  Vary: "Cookie",
  "X-Content-Type-Options": "nosniff",
};

export async function POST(request: Request): Promise<NextResponse> {
  const clientIp = extractClientIp(request.headers);
  const ipDecision = registerIpRateLimiter.checkAndConsume(clientIp);
  if (!ipDecision.allowed) {
    return NextResponse.json(
      {
        error: "Çok fazla kayıt denemesi yapıldı. Lütfen kısa süre sonra tekrar deneyin.",
        retry_after_seconds: ipDecision.retryAfterSeconds,
      },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          "Retry-After": String(ipDecision.retryAfterSeconds),
        },
      }
    );
  }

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

  const normalizedEmail = parsed.data.email.toLowerCase();
  const accountDecision = registerAccountRateLimiter.checkAndConsume(
    `${clientIp}:${normalizedEmail}`
  );
  if (!accountDecision.allowed) {
    return NextResponse.json(
      {
        error: "Çok fazla kayıt denemesi yapıldı. Lütfen kısa süre sonra tekrar deneyin.",
        retry_after_seconds: accountDecision.retryAfterSeconds,
      },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          "Retry-After": String(accountDecision.retryAfterSeconds),
        },
      }
    );
  }

  const trustedOrigin = resolveTrustedSiteOrigin(request.url);
  const signUpOptions: {
    emailRedirectTo?: string;
    data?: { display_name: string };
  } = {};
  if (trustedOrigin) {
    signUpOptions.emailRedirectTo = `${trustedOrigin}/auth/callback?next=/onboarding`;
  }
  if (parsed.data.display_name) {
    signUpOptions.data = { display_name: parsed.data.display_name };
  }

  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: signUpOptions,
  });

  if (error) {
    const lower = error.message.toLowerCase();
    // E-posta numaralandırmasını (account enumeration) önlemek için kayıtlı e-postalarda
    // yeni kayıtla ayırt edilemeyen genel yanıt dönülür.
    if (
      lower.includes("already registered") ||
      lower.includes("already exists") ||
      lower.includes("user already")
    ) {
      return NextResponse.json(
        {
          ok: true,
          requiresEmailConfirmation: true,
          onboardingCompleted: false,
        },
        { status: 201, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        error:
          "Hesap oluşturulamadı. Bilgilerinizi kontrol edip tekrar deneyin.",
      },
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
        outerwear_sizes: [],
        pants_sizes: [],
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
