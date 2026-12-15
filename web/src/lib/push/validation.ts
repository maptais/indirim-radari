import net from "node:net";
import { z } from "zod";
import {
  ADULT_GENDERS,
  GENDER_FILTER_OPTIONS,
  VALID_BRAND_SET,
  type AdultGender,
  type BrandSlug,
  type GenderFilterOption,
} from "./constants";

const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, "");
  if (
    !lower ||
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }

  // IPv4 / IPv6 doğrudan kullanımını push endpoint olarak engelle (SSRF koruması)
  const stripped = lower.startsWith("[") && lower.endsWith("]")
    ? lower.slice(1, -1)
    : lower;
  if (net.isIP(stripped) !== 0) {
    return true;
  }

  // En az bir nokta içeren geçerli genel alan adı olmalı
  if (!lower.includes(".")) {
    return true;
  }
  return false;
}

export function isValidPushEndpoint(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /\s/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    if (isBlockedHostname(parsed.hostname)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function isValidBase64Key(raw: string, minBytes: number, maxBytes: number): boolean {
  const trimmed = raw.trim();
  if (!BASE64URL_RE.test(trimmed) || trimmed.length > 512) {
    return false;
  }
  try {
    const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
    const padLength = (4 - (normalized.length % 4)) % 4;
    const decoded = Buffer.from(normalized + "=".repeat(padLength), "base64");
    return decoded.length >= minBytes && decoded.length <= maxBytes;
  } catch {
    return false;
  }
}

export function normalizeSizeToken(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();
}

export function isValidUuid(value: string): boolean {
  return UUID_RE.test(value.trim());
}

const uuidSchema = z
  .string()
  .trim()
  .refine(isValidUuid, "Geçersiz abonelik kimliği (UUID bekleniyor).");

const endpointSchema = z
  .string()
  .trim()
  .refine(
    isValidPushEndpoint,
    "Push endpoint yalnızca geçerli bir https:// genel alan adı olmalıdır."
  );

const p256dhSchema = z
  .string()
  .trim()
  .refine(
    (val) => isValidBase64Key(val, 32, 128),
    "Geçersiz p256dh Web Push genel anahtarı."
  );

const authKeySchema = z
  .string()
  .trim()
  .refine(
    (val) => isValidBase64Key(val, 12, 64),
    "Geçersiz auth Web Push doğrulama anahtarı."
  );

const gendersSchema = z
  .array(z.enum(ADULT_GENDERS))
  .min(1, "En az bir yetişkin cinsiyeti seçilmelidir.")
  .max(3)
  .transform((items): AdultGender[] => Array.from(new Set(items)));

const genderFilterSchema = z.enum(GENDER_FILTER_OPTIONS);

const brandListSchema = z
  .array(
    z
      .string()
      .trim()
      .toLowerCase()
      .refine(
        (slug): slug is BrandSlug => VALID_BRAND_SET.has(slug),
        "Geçersiz marka slug değeri."
      )
  )
  .max(20)
  .transform((items): BrandSlug[] => Array.from(new Set(items)));

const sizeListSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, "Beden etiketi boş olamaz.")
      .max(32, "Beden etiketi en fazla 32 karakter olabilir.")
      .transform(normalizeSizeToken)
  )
  .max(50, "En fazla 50 beden seçilebilir.")
  .transform((items) => Array.from(new Set(items)));

const minDiscountSchema = z
  .number()
  .int("min_discount tam sayı olmalıdır.")
  .min(0, "min_discount en az 0 olabilir.")
  .max(100, "min_discount en fazla 100 olabilir.");

export function mapGenderFilterToGenders(
  filter: GenderFilterOption
): AdultGender[] {
  if (filter === "men") {
    return ["men", "unisex"];
  }
  if (filter === "women") {
    return ["women", "unisex"];
  }
  return ["men", "women", "unisex"];
}

function resolveGenders(
  genders?: AdultGender[],
  genderFilter?: GenderFilterOption
): AdultGender[] | undefined {
  if (genders !== undefined) {
    return genders;
  }
  if (genderFilter !== undefined) {
    return mapGenderFilterToGenders(genderFilter);
  }
  return undefined;
}

function mergeSizes(
  sizes?: string[],
  clothingSizes?: string[],
  shoeSizes?: string[]
): string[] | undefined {
  if (
    sizes === undefined &&
    clothingSizes === undefined &&
    shoeSizes === undefined
  ) {
    return undefined;
  }
  const merged = [
    ...(sizes ?? []),
    ...(clothingSizes ?? []),
    ...(shoeSizes ?? []),
  ];
  return Array.from(new Set(merged)).slice(0, 50);
}

const rawCreateSchema = z
  .object({
    endpoint: endpointSchema.optional(),
    keys: z
      .object({
        p256dh: p256dhSchema,
        auth: authKeySchema,
      })
      .strict()
      .optional(),
    p256dh: p256dhSchema.optional(),
    auth: authKeySchema.optional(),
    subscription: z
      .object({
        endpoint: endpointSchema,
        keys: z
          .object({
            p256dh: p256dhSchema,
            auth: authKeySchema,
          })
          .strict(),
      })
      .strict()
      .optional(),
    genders: gendersSchema.optional(),
    gender_filter: genderFilterSchema.optional(),
    sizes: sizeListSchema.optional(),
    clothing_sizes: sizeListSchema.optional(),
    shoe_sizes: sizeListSchema.optional(),
    brands: brandListSchema.optional(),
    min_discount: minDiscountSchema.optional(),
    notify_price_drop: z.boolean().optional(),
    notify_critical_stock: z.boolean().optional(),
  })
  .strict();

export interface ValidatedCreateSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  genders: AdultGender[];
  sizes: string[];
  brands: BrandSlug[];
  min_discount: number;
  notify_price_drop: boolean;
  notify_critical_stock: boolean;
}

export function parseCreateSubscriptionPayload(
  payload: unknown
):
  | { ok: true; data: ValidatedCreateSubscriptionInput }
  | { ok: false; error: string } {
  const parsed = rawCreateSchema.safeParse(payload);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      ok: false,
      error: first?.message ?? "Geçersiz abonelik isteği.",
    };
  }

  const v = parsed.data;
  const endpoint = v.subscription?.endpoint ?? v.endpoint;
  const p256dh = v.subscription?.keys.p256dh ?? v.keys?.p256dh ?? v.p256dh;
  const auth = v.subscription?.keys.auth ?? v.keys?.auth ?? v.auth;

  if (!endpoint || !p256dh || !auth) {
    return {
      ok: false,
      error: "endpoint, p256dh ve auth alanları zorunludur.",
    };
  }

  const genders = resolveGenders(v.genders, v.gender_filter) ?? [
    "men",
    "women",
    "unisex",
  ];
  const sizes = mergeSizes(v.sizes, v.clothing_sizes, v.shoe_sizes) ?? [];

  return {
    ok: true,
    data: {
      endpoint,
      p256dh,
      auth,
      genders,
      sizes,
      brands: v.brands ?? [],
      min_discount: v.min_discount ?? 0,
      notify_price_drop: v.notify_price_drop ?? true,
      notify_critical_stock: v.notify_critical_stock ?? true,
    },
  };
}

const rawPatchSchema = z
  .object({
    id: uuidSchema.optional(),
    subscription_id: uuidSchema.optional(),
    genders: gendersSchema.optional(),
    gender_filter: genderFilterSchema.optional(),
    sizes: sizeListSchema.optional(),
    clothing_sizes: sizeListSchema.optional(),
    shoe_sizes: sizeListSchema.optional(),
    brands: brandListSchema.optional(),
    min_discount: minDiscountSchema.optional(),
    notify_price_drop: z.boolean().optional(),
    notify_critical_stock: z.boolean().optional(),
  })
  .strict();

export interface ValidatedPatchSubscriptionInput {
  id?: string;
  patch: {
    genders?: AdultGender[];
    sizes?: string[];
    brands?: BrandSlug[];
    min_discount?: number;
    notify_price_drop?: boolean;
    notify_critical_stock?: boolean;
  };
}

export function parsePatchSubscriptionPayload(
  payload: unknown
):
  | { ok: true; data: ValidatedPatchSubscriptionInput }
  | { ok: false; error: string } {
  const parsed = rawPatchSchema.safeParse(payload);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      ok: false,
      error: first?.message ?? "Geçersiz güncelleme isteği.",
    };
  }

  const v = parsed.data;
  const genders = resolveGenders(v.genders, v.gender_filter);
  const sizes = mergeSizes(v.sizes, v.clothing_sizes, v.shoe_sizes);

  const patch: ValidatedPatchSubscriptionInput["patch"] = {};
  if (genders !== undefined) patch.genders = genders;
  if (sizes !== undefined) patch.sizes = sizes;
  if (v.brands !== undefined) patch.brands = v.brands;
  if (v.min_discount !== undefined) patch.min_discount = v.min_discount;
  if (v.notify_price_drop !== undefined) {
    patch.notify_price_drop = v.notify_price_drop;
  }
  if (v.notify_critical_stock !== undefined) {
    patch.notify_critical_stock = v.notify_critical_stock;
  }

  if (Object.keys(patch).length === 0) {
    return {
      ok: false,
      error: "Güncellenecek en az bir tercih alanı gönderilmelidir.",
    };
  }

  return {
    ok: true,
    data: {
      id: v.id ?? v.subscription_id,
      patch,
    },
  };
}

const rawIdOnlySchema = z
  .object({
    id: uuidSchema.optional(),
    subscription_id: uuidSchema.optional(),
  })
  .strict();

export function parseOptionalSubscriptionIdPayload(
  payload: unknown
): { ok: true; id?: string } | { ok: false; error: string } {
  if (payload === undefined || payload === null) {
    return { ok: true };
  }
  const parsed = rawIdOnlySchema.safeParse(payload);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      ok: false,
      error: first?.message ?? "Geçersiz abonelik kimliği.",
    };
  }
  return {
    ok: true,
    id: parsed.data.id ?? parsed.data.subscription_id,
  };
}
