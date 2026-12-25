/**
 * Tek kaynak sabitler — config/brands.json (schema_version 1.0.0) ve
 * supabase/migrations/20261215000100_create_core_tables.sql ile birebir eşleşir.
 */

export const ADULT_GENDERS = ["men", "women", "unisex"] as const;
export type AdultGender = (typeof ADULT_GENDERS)[number];

export const GENDER_FILTER_OPTIONS = ["all", "men", "women"] as const;
export type GenderFilterOption = (typeof GENDER_FILTER_OPTIONS)[number];

export const VALID_BRAND_SLUGS = [
  "zara",
  "pullandbear",
  "bershka",
  "lefties",
  "massimodutti",
  "fashfed",
  "mango",
  "mango_outlet",
  "trendyolmilla",
  "trendyolman",
  "defacto",
  "hm",
  "mavi",
  "jackjones",
  "barcin",
  "sportive",
  "instreet",
  "sneaksup",
  "adidas_outlet",
  "puma_outlet",
] as const;

export type BrandSlug = (typeof VALID_BRAND_SLUGS)[number];

export const VALID_BRAND_SET: ReadonlySet<string> = new Set(VALID_BRAND_SLUGS);

export const OWNER_TOKEN_COOKIE_NAME = "ir_push_owner";
export const OWNER_TOKEN_HEADER_NAME = "x-push-owner-token";

export const NO_STORE_HEADERS: Readonly<Record<string, string>> = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
  Vary: "Cookie, X-Push-Owner-Token",
  "X-Content-Type-Options": "nosniff",
};

/** `02-performans-ve-hiz.mdc` gereği asla `select('*')` kullanılmaz. */
export const SUBSCRIPTION_PUBLIC_COLUMNS =
  "id,genders,sizes,clothing_sizes,outerwear_sizes,pants_sizes,shoe_sizes,brands,min_discount,notify_price_drop,notify_critical_stock,notify_saved_price_drop,notify_saved_reminder,is_active,last_test_push_at,created_at,updated_at";

export const SUBSCRIPTION_AUTH_COLUMNS =
  "id,owner_token_hash,user_id,genders,sizes,clothing_sizes,outerwear_sizes,pants_sizes,shoe_sizes,brands,min_discount,notify_price_drop,notify_critical_stock,notify_saved_price_drop,notify_saved_reminder,is_active,last_test_push_at,created_at,updated_at";

export const SUBSCRIPTION_DELIVERY_COLUMNS =
  "id,endpoint,p256dh,auth,owner_token_hash,user_id,is_active,last_test_push_at";
