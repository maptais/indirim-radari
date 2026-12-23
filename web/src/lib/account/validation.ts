import { z } from "zod";
import { VALID_BRAND_SET, type BrandSlug } from "../brands";
import { normalizeSizeToken, type ProductSizeBucket } from "../sizes";
import {
  PROFILE_GENDERS,
  type ProfileGender,
  type RawUserProfileRow,
  type UserProfile,
} from "./types";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const PROFILE_GENDER_SET: ReadonlySet<string> = new Set(PROFILE_GENDERS);

export function isValidAccountUuid(value: string): boolean {
  return UUID_RE.test(value.trim());
}

/**
 * Açık yönlendirme (open redirect) saldırılarını önlemek için yalnızca
 * güvenli uygulama içi yol (`/path`) kabul edilir.
 */
export function sanitizeInternalNextPath(
  raw: string | null | undefined,
  fallback = "/"
): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return fallback;
  }
  if (/[\u0000-\u001f\\]/.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

function parseTrustedOriginCandidate(
  raw: string | undefined,
  allowHttp: boolean
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\s\\]/.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    const allowedProtocol =
      parsed.protocol === "https:" || (allowHttp && parsed.protocol === "http:");
    if (!allowedProtocol) {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function parseTrustedVercelHost(rawHost: string | undefined): string | null {
  if (!rawHost) return null;
  const trimmed = rawHost.trim();
  if (
    !trimmed ||
    trimmed.includes("/") ||
    trimmed.includes("@") ||
    /[\u0000-\u001f\u007f\s\\]/.test(trimmed)
  ) {
    return null;
  }
  return parseTrustedOriginCandidate(`https://${trimmed}`, false);
}

/**
 * `emailRedirectTo` ve `/auth/callback` yönlendirmeleri için doğrulanmış site origin'ini döner.
 * Öncelik: `NEXT_PUBLIC_SITE_URL` -> `APP_URL` -> Vercel ortam değişkenleri.
 * `request.url` fallback'i YALNIZCA geliştirme/test ortamında (`NODE_ENV !== "production"`) kullanılır.
 */
export function resolveTrustedSiteOrigin(
  requestUrl?: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): string | null {
  const isProduction = env.NODE_ENV === "production";

  const configured =
    parseTrustedOriginCandidate(env.NEXT_PUBLIC_SITE_URL, !isProduction) ??
    parseTrustedOriginCandidate(env.APP_URL, !isProduction) ??
    parseTrustedVercelHost(env.VERCEL_PROJECT_PRODUCTION_URL) ??
    parseTrustedVercelHost(env.VERCEL_URL);

  if (configured) {
    return configured;
  }

  if (!isProduction && requestUrl) {
    return parseTrustedOriginCandidate(requestUrl, true);
  }

  return null;
}

const displayNameSchema = z
  .string()
  .trim()
  .max(80, "Görünen ad en fazla 80 karakter olabilir.")
  .optional()
  .default("");

const sizeArraySchema = (maxItems: number, bucket: ProductSizeBucket) =>
  z
    .array(
      z
        .string()
        .trim()
        .min(1, "Beden değeri boş olamaz.")
        .max(16, "Beden etiketi en fazla 16 karakter olabilir.")
        .transform((value) => normalizeSizeToken(value, bucket))
        .refine((value) => value.length > 0, "Geçersiz beden etiketi.")
    )
    .max(maxItems)
    .transform((items) => Array.from(new Set(items)));

const favoriteBrandsSchema = z
  .array(
    z
      .string()
      .trim()
      .toLowerCase()
      .refine(
        (slug): slug is BrandSlug => VALID_BRAND_SET.has(slug),
        "Geçersiz marka seçimi."
      )
  )
  .max(20)
  .transform((items): BrandSlug[] => Array.from(new Set(items)));

export const profileUpdateSchema = z
  .object({
    display_name: displayNameSchema,
    gender: z.enum(PROFILE_GENDERS),
    clothing_sizes: sizeArraySchema(20, "tops").optional().default([]),
    outerwear_sizes: sizeArraySchema(20, "outerwear").optional().default([]),
    pants_sizes: sizeArraySchema(25, "pants").optional().default([]),
    shoe_sizes: sizeArraySchema(25, "shoes").optional().default([]),
    favorite_brands: favoriteBrandsSchema.optional().default([]),
    onboarding_completed: z.boolean().optional(),
    sync_push_preferences: z.boolean().optional().default(true),
  })
  .strict();

export type ValidatedProfileUpdate = z.infer<typeof profileUpdateSchema>;

export const loginCredentialsSchema = z
  .object({
    email: z
      .string()
      .trim()
      .email("Geçerli bir e-posta adresi girin.")
      .max(160, "E-posta adresi çok uzun."),
    password: z
      .string()
      .min(6, "Şifre en az 6 karakter olmalıdır.")
      .max(128, "Şifre en fazla 128 karakter olabilir."),
  })
  .strict();

export const registerCredentialsSchema = z
  .object({
    email: z
      .string()
      .trim()
      .email("Geçerli bir e-posta adresi girin.")
      .max(160, "E-posta adresi çok uzun."),
    password: z
      .string()
      .min(8, "Şifre en az 8 karakter olmalıdır.")
      .max(128, "Şifre en fazla 128 karakter olabilir."),
    display_name: displayNameSchema,
  })
  .strict();

export const savedProductMutationSchema = z
  .object({
    product_id: z
      .string()
      .trim()
      .refine(isValidAccountUuid, "Geçersiz ürün kimliği (UUID bekleniyor)."),
  })
  .strict();

export function sanitizeUserProfileRow(
  row: RawUserProfileRow | null | undefined
): UserProfile | null {
  if (!row || typeof row.user_id !== "string" || !row.user_id.trim()) {
    return null;
  }

  const gender: ProfileGender = PROFILE_GENDER_SET.has(row.gender)
    ? (row.gender as ProfileGender)
    : "unisex";

  const cleanSizes = (
    list: string[] | null | undefined,
    max: number,
    bucket: ProductSizeBucket
  ) => {
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of list) {
      if (typeof item !== "string") continue;
      const normalized = normalizeSizeToken(item, bucket);
      if (normalized && normalized.length <= 16 && !seen.has(normalized)) {
        seen.add(normalized);
        out.push(normalized);
        if (out.length >= max) break;
      }
    }
    return out;
  };

  const favoriteBrands: BrandSlug[] = [];
  const seenBrands = new Set<string>();
  if (Array.isArray(row.favorite_brands)) {
    for (const rawSlug of row.favorite_brands) {
      if (typeof rawSlug !== "string") continue;
      const slug = rawSlug.trim().toLowerCase();
      if (VALID_BRAND_SET.has(slug) && !seenBrands.has(slug)) {
        seenBrands.add(slug);
        favoriteBrands.push(slug as BrandSlug);
      }
    }
  }

  return {
    userId: row.user_id,
    displayName:
      typeof row.display_name === "string"
        ? row.display_name.trim().slice(0, 80)
        : "",
    gender,
    clothingSizes: cleanSizes(row.clothing_sizes, 20, "tops"),
    outerwearSizes: cleanSizes(row.outerwear_sizes, 20, "outerwear"),
    pantsSizes: cleanSizes(row.pants_sizes, 25, "pants"),
    shoeSizes: cleanSizes(row.shoe_sizes, 25, "shoes"),
    favoriteBrands,
    onboardingCompleted: row.onboarding_completed === true,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : "",
  };
}
