import { connection, NextResponse } from "next/server";
import {
  getCombinedProfileSizes,
  mapProfileGenderToAdultGenders,
  USER_PROFILE_COLUMNS,
  type RawUserProfileRow,
} from "@/lib/account/types";
import {
  profileUpdateSchema,
  sanitizeUserProfileRow,
} from "@/lib/account/validation";
import { syncLinkedPushSubscriptionsForUser } from "@/lib/push/repository";
import { extractClientIp, profileUpdateRateLimiter } from "@/lib/rate-limit";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
  Vary: "Cookie",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(): Promise<NextResponse> {
  await connection();
  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Hesap servisi yapılandırılmadı." },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return NextResponse.json(
      { error: "Profil bilgilerine erişmek için giriş yapmalısınız." },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const { data, error } = await supabase
    .from("user_profiles")
    .select(USER_PROFILE_COLUMNS)
    .eq("user_id", authData.user.id)
    .maybeSingle();

  if (error) {
    return NextResponse.json(
      { error: "Profil bilgileri okunamadı." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }

  return NextResponse.json(
    {
      profile: sanitizeUserProfileRow(data as RawUserProfileRow | null),
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}

export async function PUT(request: Request): Promise<NextResponse> {
  const clientIp = extractClientIp(request.headers);
  const ipDecision = profileUpdateRateLimiter.checkAndConsume(`ip:${clientIp}`);
  if (!ipDecision.allowed) {
    return NextResponse.json(
      {
        error:
          "Çok fazla profil güncelleme isteği gönderildi. Lütfen kısa süre sonra tekrar deneyin.",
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
      { error: "Hesap servisi yapılandırılmadı." },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    return NextResponse.json(
      { error: "Profilinizi güncellemek için giriş yapmalısınız." },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const userDecision = profileUpdateRateLimiter.checkAndConsume(
    `user:${authData.user.id}`
  );
  if (!userDecision.allowed) {
    return NextResponse.json(
      {
        error:
          "Çok fazla profil güncelleme isteği gönderildi. Lütfen kısa süre sonra tekrar deneyin.",
        retry_after_seconds: userDecision.retryAfterSeconds,
      },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          "Retry-After": String(userDecision.retryAfterSeconds),
        },
      }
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

  const parsed = profileUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ?? "Geçersiz profil tercih verisi.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const input = parsed.data;
  const upsertPayload: Record<string, unknown> = {
    user_id: authData.user.id,
    display_name: input.display_name,
    gender: input.gender,
    clothing_sizes: input.clothing_sizes,
    outerwear_sizes: input.outerwear_sizes,
    pants_sizes: input.pants_sizes,
    shoe_sizes: input.shoe_sizes,
    favorite_brands: input.favorite_brands,
  };
  if (input.onboarding_completed !== undefined) {
    upsertPayload.onboarding_completed = input.onboarding_completed;
  }

  const { data, error } = await supabase
    .from("user_profiles")
    .upsert(upsertPayload, { onConflict: "user_id" })
    .select(USER_PROFILE_COLUMNS)
    .single();

  if (error || !data) {
    return NextResponse.json(
      { error: "Profil tercihleri kaydedilemedi. Lütfen tekrar deneyin." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }

  const profile = sanitizeUserProfileRow(data as RawUserProfileRow);
  let pushSynced = false;

  if (profile && input.sync_push_preferences !== false) {
    const mergedSizes = getCombinedProfileSizes(profile);
    pushSynced = await syncLinkedPushSubscriptionsForUser(authData.user.id, {
      genders: mapProfileGenderToAdultGenders(profile.gender),
      sizes: mergedSizes,
      clothing_sizes: profile.clothingSizes,
      outerwear_sizes: profile.outerwearSizes,
      pants_sizes: profile.pantsSizes,
      shoe_sizes: profile.shoeSizes,
      brands: profile.favoriteBrands,
    });
  }

  return NextResponse.json(
    {
      ok: true,
      profile,
      pushSynced,
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
