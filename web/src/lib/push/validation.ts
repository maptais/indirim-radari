import net from "node:net";
import { z } from "zod";

// Sıkı üretim CSP (`'unsafe-eval'` yok) altında Zod v4 JIT `new Function` yoklamasını kapat
z.config({ jitless: true });
import {
  normalizeSizeToken as normalizeSharedSizeToken,
  type ProductSizeBucket,
} from "../sizes";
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
const CONTROL_OR_BACKSLASH_RE = /[\u0000-\u001f\u007f\\]/;

/** Yalnızca resmi tarayıcı Web Push sağlayıcı ana bilgisayarlarına izin verilir (SSRF koruması). */
const ALLOWED_EXACT_PUSH_HOSTS: ReadonlySet<string> = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "push.services.mozilla.com",
  "android.googleapis.com",
]);

const ALLOWED_SUFFIX_PUSH_HOSTS = [
  ".push.apple.com",
  ".notify.windows.com",
] as const;

export function isAllowedPushHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (!lower || lower.endsWith(".")) {
    return false;
  }

  // IPv4 / IPv6 literalleri, localhost ve iç alan adları kesinlikle reddedilir
  const stripped =
    lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
  if (
    net.isIP(stripped) !== 0 ||
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return false;
  }

  if (ALLOWED_EXACT_PUSH_HOSTS.has(lower)) {
    return true;
  }

  for (const suffix of ALLOWED_SUFFIX_PUSH_HOSTS) {
    if (lower.endsWith(suffix) && lower.length > suffix.length) {
      const prefix = lower.slice(0, lower.length - suffix.length);
      if (
        prefix.length > 0 &&
        !prefix.startsWith(".") &&
        !prefix.endsWith(".") &&
        !prefix.includes("..") &&
        /^[a-z0-9.-]+$/.test(prefix)
      ) {
        return true;
      }
    }
  }

  return false;
}

function isPrivateOrReservedIpv4Octets(
  a: number,
  b: number,
  c: number,
  d: number
): boolean {
  if (
    !Number.isInteger(a) ||
    !Number.isInteger(b) ||
    !Number.isInteger(c) ||
    !Number.isInteger(d) ||
    a < 0 ||
    a > 255 ||
    b < 0 ||
    b > 255 ||
    c < 0 ||
    c > 255 ||
    d < 0 ||
    d > 255
  ) {
    return true;
  }

  // 0.0.0.0/8 (current network)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC 1918)
  if (a === 10) return true;
  // 100.64.0.0/10 (CGNAT / Shared Address Space)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC 1918)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IETF protocol assignments) & 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  // 192.88.99.0/24 (6to4 relay)
  if (a === 192 && b === 88 && c === 99) return true;
  // 192.168.0.0/16 (RFC 1918)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) return true;
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved / broadcast 255.255.255.255)
  if (a >= 224) return true;

  return false;
}

function expandIpv6ToGroups(rawIp: string): number[] | null {
  const withoutZone = rawIp.split("%")[0].toLowerCase();
  let working = withoutZone;

  // IPv4-embedded IPv6 (ör. ::ffff:127.0.0.1 veya ::ffff:169.254.169.254)
  const lastColon = working.lastIndexOf(":");
  if (lastColon >= 0 && working.slice(lastColon + 1).includes(".")) {
    const ipv4Part = working.slice(lastColon + 1);
    if (net.isIPv4(ipv4Part) === false) {
      return null;
    }
    const octets = ipv4Part.split(".").map((n) => Number.parseInt(n, 10));
    if (octets.length !== 4 || octets.some((n) => Number.isNaN(n))) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = working.split("::");
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSegment = (segment: string): number[] | null => {
    if (!segment) return [];
    const pieces = segment.split(":");
    const nums: number[] = [];
    for (const p of pieces) {
      if (!/^[0-9a-f]{1,4}$/.test(p)) {
        return null;
      }
      nums.push(Number.parseInt(p, 16));
    }
    return nums;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSegment(doubleColonParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSegment(doubleColonParts[0]);
  const right = parseSegment(doubleColonParts[1]);
  if (!left || !right) {
    return null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * DNS çözümleme sonrası dönen IPv4 / IPv6 adreslerinin özel, loopback, link-local,
 * cloud metadata veya rezerve aralıklarda olup olmadığını denetler (SSRF koruması).
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const trimmed = rawIp.trim().replace(/^\[|\]$/g, "");
  const withoutZone = trimmed.split("%")[0];
  const ipVersion = net.isIP(withoutZone);

  if (ipVersion === 4) {
    const parts = withoutZone.split(".").map((n) => Number.parseInt(n, 10));
    if (parts.length !== 4) return true;
    return isPrivateOrReservedIpv4Octets(parts[0], parts[1], parts[2], parts[3]);
  }

  if (ipVersion === 6) {
    const g = expandIpv6ToGroups(withoutZone);
    if (!g) {
      return true;
    }

    const isAllZeroPrefix6 =
      g[0] === 0 &&
      g[1] === 0 &&
      g[2] === 0 &&
      g[3] === 0 &&
      g[4] === 0 &&
      g[5] === 0;

    // ::/128 (unspecified) ve ::1/128 (loopback)
    if (isAllZeroPrefix6 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) {
      return true;
    }

    // ::ffff:0:0/96 (IPv4-mapped IPv6) ve ::ffff:0:0:0/96 (IPv4-translated)
    if (
      g[0] === 0 &&
      g[1] === 0 &&
      g[2] === 0 &&
      g[3] === 0 &&
      g[4] === 0 &&
      g[5] === 0xffff
    ) {
      return isPrivateOrReservedIpv4Octets(
        (g[6] >> 8) & 0xff,
        g[6] & 0xff,
        (g[7] >> 8) & 0xff,
        g[7] & 0xff
      );
    }

    // 64:ff9b::/96 (NAT64 well-known prefix -> gömülü IPv4 kontrolü)
    if (
      g[0] === 0x0064 &&
      g[1] === 0xff9b &&
      g[2] === 0 &&
      g[3] === 0 &&
      g[4] === 0 &&
      g[5] === 0
    ) {
      return true;
    }

    // 100::/64 (discard-only)
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) {
      return true;
    }

    // fc00::/7 (Unique Local Address: fc00..fdff)
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-local: fe80..febf)
    if ((g[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 (Site-local deprecated)
    if ((g[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (Multicast)
    if ((g[0] & 0xff00) === 0xff00) return true;
    // 2001:db8::/32 (Documentation)
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
    // 2001::/32 (Teredo) & 2002::/16 (6to4)
    if (g[0] === 0x2001 && g[1] === 0x0000) return true;
    if (g[0] === 0x2002) return true;

    return false;
  }

  // Tanınmayan veya geçersiz IP adresini güvensiz kabul et
  return true;
}

export function isValidPushEndpoint(raw: string): boolean {
  if (typeof raw !== "string" || CONTROL_OR_BACKSLASH_RE.test(raw)) {
    return false;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /\s/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return false;
    }
    if (parsed.port !== "" && parsed.port !== "443") {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    if (!isAllowedPushHostname(parsed.hostname)) {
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

export function normalizeSizeToken(
  raw: string,
  bucket?: ProductSizeBucket
): string {
  return normalizeSharedSizeToken(raw, bucket);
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

const createSizeListSchema = (
  maxItems: number,
  bucket?: ProductSizeBucket
) =>
  z
    .array(
      z
        .string()
        .trim()
        .min(1, "Beden etiketi boş olamaz.")
        .max(32, "Beden etiketi en fazla 32 karakter olabilir.")
        .transform((val) => normalizeSizeToken(val, bucket))
        .refine((val) => val.length > 0, "Geçersiz beden etiketi.")
    )
    .max(maxItems, `En fazla ${maxItems} beden seçilebilir.`)
    .transform((items) => Array.from(new Set(items)));

const sizeListSchema = createSizeListSchema(50);
const clothingSizeListSchema = createSizeListSchema(20, "tops");
const outerwearSizeListSchema = createSizeListSchema(20, "outerwear");
const pantsSizeListSchema = createSizeListSchema(25, "pants");
const shoeSizeListSchema = createSizeListSchema(25, "shoes");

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
  outerwearSizes?: string[],
  pantsSizes?: string[],
  shoeSizes?: string[]
): string[] | undefined {
  if (
    sizes === undefined &&
    clothingSizes === undefined &&
    outerwearSizes === undefined &&
    pantsSizes === undefined &&
    shoeSizes === undefined
  ) {
    return undefined;
  }
  const merged = [
    ...(sizes ?? []),
    ...(clothingSizes ?? []),
    ...(outerwearSizes ?? []),
    ...(pantsSizes ?? []),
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
    clothing_sizes: clothingSizeListSchema.optional(),
    outerwear_sizes: outerwearSizeListSchema.optional(),
    pants_sizes: pantsSizeListSchema.optional(),
    shoe_sizes: shoeSizeListSchema.optional(),
    brands: brandListSchema.optional(),
    min_discount: minDiscountSchema.optional(),
    notify_price_drop: z.boolean().optional(),
    notify_critical_stock: z.boolean().optional(),
    notify_saved_price_drop: z.boolean().optional(),
    notify_saved_reminder: z.boolean().optional(),
  })
  .strict();

export interface ValidatedCreateSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  genders: AdultGender[];
  sizes: string[];
  clothing_sizes: string[];
  outerwear_sizes: string[];
  pants_sizes: string[];
  shoe_sizes: string[];
  brands: BrandSlug[];
  min_discount: number;
  notify_price_drop: boolean;
  notify_critical_stock: boolean;
  notify_saved_price_drop: boolean;
  notify_saved_reminder: boolean;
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
  const clothingSizes = v.clothing_sizes ?? [];
  const outerwearSizes = v.outerwear_sizes ?? [];
  const pantsSizes = v.pants_sizes ?? [];
  const shoeSizes = v.shoe_sizes ?? [];
  const sizes =
    mergeSizes(
      v.sizes,
      v.clothing_sizes,
      v.outerwear_sizes,
      v.pants_sizes,
      v.shoe_sizes
    ) ?? [];

  return {
    ok: true,
    data: {
      endpoint,
      p256dh,
      auth,
      genders,
      sizes,
      clothing_sizes: clothingSizes,
      outerwear_sizes: outerwearSizes,
      pants_sizes: pantsSizes,
      shoe_sizes: shoeSizes,
      brands: v.brands ?? [],
      min_discount: v.min_discount ?? 0,
      notify_price_drop: v.notify_price_drop ?? v.notify_saved_price_drop ?? true,
      notify_critical_stock: v.notify_critical_stock ?? false,
      notify_saved_price_drop: v.notify_saved_price_drop ?? v.notify_price_drop ?? true,
      notify_saved_reminder: v.notify_saved_reminder ?? true,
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
    clothing_sizes: clothingSizeListSchema.optional(),
    outerwear_sizes: outerwearSizeListSchema.optional(),
    pants_sizes: pantsSizeListSchema.optional(),
    shoe_sizes: shoeSizeListSchema.optional(),
    brands: brandListSchema.optional(),
    min_discount: minDiscountSchema.optional(),
    notify_price_drop: z.boolean().optional(),
    notify_critical_stock: z.boolean().optional(),
    notify_saved_price_drop: z.boolean().optional(),
    notify_saved_reminder: z.boolean().optional(),
  })
  .strict();

export interface ValidatedPatchSubscriptionInput {
  id?: string;
  patch: {
    genders?: AdultGender[];
    sizes?: string[];
    clothing_sizes?: string[];
    outerwear_sizes?: string[];
    pants_sizes?: string[];
    shoe_sizes?: string[];
    brands?: BrandSlug[];
    min_discount?: number;
    notify_price_drop?: boolean;
    notify_critical_stock?: boolean;
    notify_saved_price_drop?: boolean;
    notify_saved_reminder?: boolean;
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
  const sizes = mergeSizes(
    v.sizes,
    v.clothing_sizes,
    v.outerwear_sizes,
    v.pants_sizes,
    v.shoe_sizes
  );

  const patch: ValidatedPatchSubscriptionInput["patch"] = {};
  if (genders !== undefined) patch.genders = genders;
  if (sizes !== undefined) patch.sizes = sizes;
  if (v.clothing_sizes !== undefined) patch.clothing_sizes = v.clothing_sizes;
  if (v.outerwear_sizes !== undefined) {
    patch.outerwear_sizes = v.outerwear_sizes;
  }
  if (v.pants_sizes !== undefined) patch.pants_sizes = v.pants_sizes;
  if (v.shoe_sizes !== undefined) patch.shoe_sizes = v.shoe_sizes;
  if (v.brands !== undefined) patch.brands = v.brands;
  if (v.min_discount !== undefined) patch.min_discount = v.min_discount;
  if (v.notify_price_drop !== undefined) {
    patch.notify_price_drop = v.notify_price_drop;
  }
  if (v.notify_critical_stock !== undefined) {
    patch.notify_critical_stock = v.notify_critical_stock;
  }
  if (v.notify_saved_price_drop !== undefined) {
    patch.notify_saved_price_drop = v.notify_saved_price_drop;
  }
  if (v.notify_saved_reminder !== undefined) {
    patch.notify_saved_reminder = v.notify_saved_reminder;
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
