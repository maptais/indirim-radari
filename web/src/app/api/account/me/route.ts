import { connection, NextResponse } from "next/server";
import {
  SAVED_PRODUCT_COLUMNS,
  USER_PROFILE_COLUMNS,
  type AccountSessionState,
  type RawUserProfileRow,
} from "@/lib/account/types";
import { sanitizeUserProfileRow } from "@/lib/account/validation";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
  Vary: "Cookie",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(): Promise<NextResponse> {
  await connection();
  const config = getPublicSupabaseConfig();
  if (!config) {
    const payload: AccountSessionState = {
      authenticated: false,
      authConfigured: false,
      user: null,
      profile: null,
      savedProductIds: [],
    };
    return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
  }

  const supabase = await createServerSupabaseClient();
  if (!supabase) {
    const payload: AccountSessionState = {
      authenticated: false,
      authConfigured: false,
      user: null,
      profile: null,
      savedProductIds: [],
    };
    return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
  }

  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) {
    const payload: AccountSessionState = {
      authenticated: false,
      authConfigured: true,
      user: null,
      profile: null,
      savedProductIds: [],
    };
    return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
  }

  const user = authData.user;

  // İki bağımsız kullanıcı sorgusu (profil + kaydedilen ürün kimlikleri) paralel çalıştırılır.
  const [profileRes, savedRes] = await Promise.all([
    supabase
      .from("user_profiles")
      .select(USER_PROFILE_COLUMNS)
      .eq("user_id", user.id)
      .maybeSingle(),
    supabase
      .from("saved_products")
      .select(SAVED_PRODUCT_COLUMNS)
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
  ]);

  const profile = sanitizeUserProfileRow(
    profileRes.data as RawUserProfileRow | null
  );
  const savedProductIds = Array.isArray(savedRes.data)
    ? savedRes.data
        .map((row) => (row as { product_id?: string }).product_id)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];

  const payload: AccountSessionState = {
    authenticated: true,
    authConfigured: true,
    user: {
      id: user.id,
      email: user.email ?? null,
    },
    profile,
    savedProductIds,
  };

  return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
}
