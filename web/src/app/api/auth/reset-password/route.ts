import { NextResponse } from "next/server";
import {
  resetPasswordSchema,
  resolveTrustedSiteOrigin,
} from "@/lib/account/validation";
import {
  extractClientIp,
  passwordResetAccountRateLimiter,
  passwordResetIpRateLimiter,
} from "@/lib/rate-limit";
import { PRIVATE_NO_STORE_CACHE_CONTROL } from "@/lib/security-headers";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const NO_STORE_HEADERS = {
  "Cache-Control": PRIVATE_NO_STORE_CACHE_CONTROL,
  Pragma: "no-cache",
  Vary: "Cookie",
  "X-Content-Type-Options": "nosniff",
};

const GENERIC_SUCCESS_MESSAGE =
  "E-posta adresiniz sistemde kayıtlıysa şifre sıfırlama bağlantısı gönderildi. Gelen kutunuzu ve spam klasörünüzü kontrol edin.";

export async function POST(request: Request): Promise<NextResponse> {
  const clientIp = extractClientIp(request.headers);
  const ipDecision = passwordResetIpRateLimiter.checkAndConsume(clientIp);
  if (!ipDecision.allowed) {
    return NextResponse.json(
      {
        error:
          "Çok fazla şifre sıfırlama isteği gönderildi. Lütfen kısa süre sonra tekrar deneyin.",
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

  const parsed = resetPasswordSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Geçerli bir e-posta adresi girin.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const normalizedEmail = parsed.data.email.toLowerCase();
  const accountDecision = passwordResetAccountRateLimiter.checkAndConsume(
    `${clientIp}:${normalizedEmail}`
  );
  if (!accountDecision.allowed) {
    return NextResponse.json(
      {
        error:
          "Bu e-posta için kısa süre içinde çok fazla istek yapıldı. Lütfen birkaç dakika sonra tekrar deneyin.",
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
  const options = trustedOrigin
    ? { redirectTo: `${trustedOrigin}/auth/callback?next=/settings` }
    : undefined;

  try {
    await supabase.auth.resetPasswordForEmail(parsed.data.email, options);
  } catch {
    // Hesap numaralandırmasını önlemek için genel başarı mesajı döner
  }

  return NextResponse.json(
    {
      ok: true,
      message: GENERIC_SUCCESS_MESSAGE,
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
