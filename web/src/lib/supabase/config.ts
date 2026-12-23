export interface PublicSupabaseConfig {
  url: string;
  anonKey: string;
}

/**
 * Yalnızca istemciye açık (`NEXT_PUBLIC_*`) Supabase yapılandırmasını okur.
 * Eksik veya geçersiz ortam değişkenlerinde çökmez, `null` döner.
 */
export function getPublicSupabaseConfig(): PublicSupabaseConfig | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";

  if (!url || !anonKey) {
    return null;
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
  } catch {
    return null;
  }

  return { url, anonKey };
}

export interface HardenedSupabaseCookieOptions {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
}

/**
 * Tüm Supabase Auth oturum çerezleri sunucu üzerinden yönetilir; `document.cookie`
 * erişimini kapatmak için `HttpOnly`, CSRF koruması için `SameSite=Lax` ve
 * üretimde `Secure` zorlanır.
 */
export function getHardenedSupabaseCookieOptions(
  nodeEnv: string | undefined = process.env.NODE_ENV
): HardenedSupabaseCookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: nodeEnv === "production",
    path: "/",
  };
}
