import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import {
  getHardenedSupabaseCookieOptions,
  getPublicSupabaseConfig,
} from "./config";

/**
 * Next.js Server Component ve Route Handler'lar için `@supabase/ssr` istemcisi.
 * Yalnızca halka açık `anon` anahtarıyla kullanıcı oturum çerezlerini kullanır (RLS etkin).
 * Tüm Auth çerezleri `HttpOnly; SameSite=Lax` ve üretimde `Secure` ile yazılır.
 */
export async function createServerSupabaseClient(): Promise<SupabaseClient | null> {
  const config = getPublicSupabaseConfig();
  if (!config) {
    return null;
  }

  const cookieStore = await cookies();
  const hardenedCookieOptions = getHardenedSupabaseCookieOptions();

  return createServerClient(config.url, config.anonKey, {
    cookieOptions: hardenedCookieOptions,
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, {
              ...options,
              httpOnly: true,
              sameSite: "lax",
              secure: hardenedCookieOptions.secure,
            });
          }
        } catch {
          // Server Component render sırasında çerez yazımı proxy.ts üzerinden yenilenir.
        }
      },
    },
  });
}

/**
 * Mevcut oturumdaki doğrulanmış Supabase kullanıcısını güvenle döner.
 * Yapılandırma eksikse veya misafir oturumdaysa hata fırlatmaz, `null` döner.
 */
export async function getAuthenticatedUser(): Promise<User | null> {
  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return null;
  }

  try {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) {
      return null;
    }
    return data.user;
  } catch {
    return null;
  }
}
