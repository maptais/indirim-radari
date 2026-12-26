/**
 * Tek kaynak beden seçenekleri, normalizasyon ve kategoriye duyarlı eşleştirme yardımcıları.
 * - Ayakkabı: 36'dan 46'ya 0.5 adımlı (21 seçenek); `42,5`, `42 1/2`, `42½` -> `42.5`
 * - Üst Giyim: XS – XXL
 * - Dış Giyim (Kaban, Mont, Ceket): XS – XXL + EU 44–54
 * - Alt Giyim / Pantolon (Jean & Kumaş): XS – XXL + Bel/EU 28–46 (`34/32` -> bel `34` eşleşmesi)
 */

export type ProductSizeBucket = "tops" | "outerwear" | "pants" | "shoes";

export interface CategorizedSizePreferences {
  clothingSizes: string[];
  outerwearSizes: string[];
  pantsSizes: string[];
  shoeSizes: string[];
}

export const TOP_CLOTHING_SIZES = ["XS", "S", "M", "L", "XL", "XXL"] as const;

export const OUTERWEAR_LETTER_SIZES = [
  "XS",
  "S",
  "M",
  "L",
  "XL",
  "XXL",
] as const;

export const OUTERWEAR_EU_SIZES = [
  "44",
  "46",
  "48",
  "50",
  "52",
  "54",
] as const;

export const OUTERWEAR_SIZE_OPTIONS = [
  ...OUTERWEAR_LETTER_SIZES,
  ...OUTERWEAR_EU_SIZES,
] as const;

export const PANTS_LETTER_SIZES = ["XS", "S", "M", "L", "XL", "XXL"] as const;

export const PANTS_WAIST_EU_SIZES = [
  "28",
  "29",
  "30",
  "31",
  "32",
  "33",
  "34",
  "36",
  "38",
  "40",
  "42",
  "44",
  "46",
] as const;

export const PANTS_SIZE_OPTIONS = [
  ...PANTS_LETTER_SIZES,
  ...PANTS_WAIST_EU_SIZES,
] as const;

export const SHOE_SIZE_OPTIONS = [
  "36",
  "36.5",
  "37",
  "37.5",
  "38",
  "38.5",
  "39",
  "39.5",
  "40",
  "40.5",
  "41",
  "41.5",
  "42",
  "42.5",
  "43",
  "43.5",
  "44",
  "44.5",
  "45",
  "45.5",
  "46",
] as const;

const VALID_DENIM_LENGTHS: ReadonlySet<number> = new Set([
  26, 28, 29, 30, 31, 32, 33, 34, 36, 38,
]);

const COMMON_DENIM_LENGTHS = [26, 28, 29, 30, 31, 32, 33, 34, 36, 38] as const;

const LETTER_ALIASES: Readonly<Record<string, string>> = {
  "3XS": "XXXS",
  XXXS: "XXXS",
  "2XS": "XXS",
  XXS: "XXS",
  "XX-S": "XXS",
  XS: "XS",
  "X-S": "XS",
  XSMALL: "XS",
  "X-SMALL": "XS",
  "EXTRA SMALL": "XS",
  S: "S",
  SMALL: "S",
  M: "M",
  MED: "M",
  MEDIUM: "M",
  L: "L",
  LRG: "L",
  LARGE: "L",
  XL: "XL",
  "X-L": "XL",
  XLARGE: "XL",
  "X-LARGE": "XL",
  "EXTRA LARGE": "XL",
  "2XL": "XXL",
  "2X": "XXL",
  XXL: "XXL",
  "XX-L": "XXL",
  XXLARGE: "XXL",
  "XX-LARGE": "XXL",
  "3XL": "3XL",
  XXXL: "3XL",
  "3X": "3XL",
  STD: "ONE SIZE",
  STANDART: "ONE SIZE",
  STANDARD: "ONE SIZE",
  "STANDART BEDEN": "ONE SIZE",
  "TEK BEDEN": "ONE SIZE",
  TEKBEDEN: "ONE SIZE",
  "TEK EBAT": "ONE SIZE",
  TEK: "ONE SIZE",
  ONESIZE: "ONE SIZE",
  "ONE SIZE": "ONE SIZE",
  "ONE-SIZE": "ONE SIZE",
  OS: "ONE SIZE",
  "O/S": "ONE SIZE",
  TU: "ONE SIZE",
  "T.U.": "ONE SIZE",
  "FREE SIZE": "ONE SIZE",
  FREESIZE: "ONE SIZE",
  FREE: "ONE SIZE",
  UNI: "ONE SIZE",
  UNISIZE: "ONE SIZE",
  "NO SIZE": "ONE SIZE",
  NOSIZE: "ONE SIZE",
  "NO-SIZE": "ONE SIZE",
};

const SIZE_PREFIX_RE = /^(?:BEDEN|SIZE|NUMARA|NO)\s*[:\-]?\s*/i;
const SIZE_SUFFIX_RE = /\s*(?:BEDEN|NUMARA)$/i;
const EU_PREFIX_RE = /^(?:EUR|EU|TR|FR)\s*[:\-]?\s*/;
const EU_SUFFIX_RE = /\s*(?:EUR|EU|TR|FR)$/;
const LETTER_WITH_PAREN_RE =
  /^(?:(?:EUR|EU|TR)\s*)?(3XS|2XS|XXXS|XXS|XS|S|M|L|XL|XXL|2XL|3XL|XXXL)\s*\(\s*(?:(?:EUR|EU|TR|US|UK|IT|FR)\s*)?(?:\d{1,2}(?:\s*[-/]\s*\d{1,2})?|3XS|2XS|XXXS|XXS|XS|S|M|L|XL|XXL|2XL|3XL|XXXL)\s*\)$/;
const PREF_SUFF_LETTER_RE =
  /^(?:(?:EUR|EU|TR)\s+)(3XS|2XS|XXXS|XXS|XS|S|M|L|XL|XXL|2XL|3XL|XXXL)$|^(3XS|2XS|XXXS|XXS|XS|S|M|L|XL|XXL|2XL|3XL|XXXL)(?:\s+(?:EUR|EU|TR))$/;

const SHOE_FRACTION_RE = /^(\d{2})\s*[-\s]?\s*([12])\s*\/\s*([23])$/;
const SHOE_DECIMAL_RE = /^(\d{2})(?:[.,](\d{1,2}))?$/;
const SHOE_RANGE_RE = /^(\d{2})\s*[-/]\s*(\d{2})$/;
const SHOE_LIKE_RE =
  /^(?:(?:EUR|EU|TR|FR)\s*[:\-]?\s*)?\d{2}(?:\s*[.,]\s*\d{1,2}|\s*[-\s]?\s*[12]\s*\/\s*[23])(?:\s*(?:EUR|EU|TR|FR))?$/;

const DENIM_EXPLICIT_RE =
  /^W\s*(\d{2})\s*[/\-X\s]\s*L\s*(\d{2})$|^(\d{2})\s*W\s*[/\-X\s]\s*(\d{2})\s*L$/;
const DENIM_WAIST_BOY_RE =
  /^(?:W\s*)?(\d{2})\s*(?:[-/\s]+)\s*BOY\s*[:\-]?\s*(\d{2})$/;
const DENIM_WAIST_ONLY_RE = /^W\s*(\d{2})$|^(\d{2})\s*W$/;
const DENIM_NUMERIC_SLASH_RE = /^(\d{2})\s*[/X]\s*(\d{2})$/;
const DENIM_NUMERIC_DASH_RE = /^(\d{2})\s*-\s*(\d{2})$/;
const CLOTHING_NUMERIC_RANGE_RE =
  /^(?:(?:EUR|EU|TR)\s*[:\-]?\s*)?(\d{2})\s*[-/]\s*(\d{2})(?:\s*(?:EUR|EU|TR))?$/;
const NUMERIC_EU_RE =
  /^(?:(?:EUR|EU|TR|FR)(?:\s*\/\s*(?:EUR|EU|TR|FR))?\s*[:\-]?\s*)?(\d{2})(?:\s*(?:EUR|EU|TR|FR))?(?:\s*\(\s*(?:(?:EUR|EU|TR|US|UK|IT|FR)\s*)?\d{1,2}\s*\))?$/;

function prepareSizeText(raw: string): string {
  const replaced = raw
    .replace(/½/g, " 1/2")
    .replace(/⅓/g, " 1/3")
    .replace(/⅔/g, " 2/3")
    .replace(/[–—]/g, "-")
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();

  if (LETTER_ALIASES[replaced]) {
    return replaced;
  }

  return replaced
    .replace(SIZE_PREFIX_RE, "")
    .replace(SIZE_SUFFIX_RE, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Ayakkabı numarasını standart formata getirir:
 * - `42,5`, `42.50`, `42 1/2`, `42-1/2`, `42½`, `EU 42,5` -> `42.5`
 * - `42,0`, `42.0`, `EU 42`, `TR 42` -> `42`
 * - `42 1/3`, `42,33`, `42⅓` -> `42 1/3`; `42 2/3`, `42,67`, `42⅔` -> `42 2/3`
 */
export function normalizeShoeSizeToken(raw: string): string {
  const upper = prepareSizeText(raw);
  if (!upper) return "";

  if (LETTER_ALIASES[upper]) {
    return LETTER_ALIASES[upper];
  }

  const stripped = upper
    .replace(EU_PREFIX_RE, "")
    .replace(EU_SUFFIX_RE, "")
    .replace(/\s+/g, " ")
    .trim();

  const fracMatch = SHOE_FRACTION_RE.exec(stripped);
  if (fracMatch) {
    const whole = Number.parseInt(fracMatch[1], 10);
    const num = Number.parseInt(fracMatch[2], 10);
    const den = Number.parseInt(fracMatch[3], 10);
    if (whole >= 15 && whole <= 55) {
      if (den === 2 && num === 1) {
        return `${whole}.5`;
      }
      if (den === 3 && (num === 1 || num === 2)) {
        return `${whole} ${num}/3`;
      }
    }
  }

  const decMatch = SHOE_DECIMAL_RE.exec(stripped);
  if (decMatch) {
    const whole = Number.parseInt(decMatch[1], 10);
    const frac = decMatch[2];
    if (whole >= 15 && whole <= 55) {
      if (!frac || frac === "0" || frac === "00") {
        return String(whole);
      }
      if (frac === "5" || frac === "50") {
        return `${whole}.5`;
      }
      if (frac === "33" || frac === "3") {
        return `${whole} 1/3`;
      }
      if (frac === "67" || frac === "66" || frac === "7") {
        return `${whole} 2/3`;
      }
      const trimmedFrac = frac.replace(/0+$/, "");
      return trimmedFrac ? `${whole}.${trimmedFrac}` : String(whole);
    }
  }

  const rangeMatch = SHOE_RANGE_RE.exec(stripped);
  if (rangeMatch) {
    const left = Number.parseInt(rangeMatch[1], 10);
    const right = Number.parseInt(rangeMatch[2], 10);
    if (left >= 15 && left < right && right <= 55) {
      return `${left}-${right}`;
    }
  }

  return upper.slice(0, 32);
}

/**
 * Giyim / dış giyim / pantolon beden etiketini normalize eder:
 * - Harf bedenler: `s`, `M`, `2XL` -> `S`, `M`, `XXL`
 * - EU sayısal: `EU 50`, `TR 48`, `50 EU` -> `50`, `48`
 * - Denim bel/boy: `W34 L32`, `34W/32L`, `34 / 32`, `34x32` -> `34/32`; `W34` -> `W34`
 */
export function normalizeClothingSizeToken(raw: string): string {
  const upper = prepareSizeText(raw);
  if (!upper) return "";

  if (LETTER_ALIASES[upper]) {
    return LETTER_ALIASES[upper];
  }

  const prefSuff = PREF_SUFF_LETTER_RE.exec(upper);
  if (prefSuff) {
    const tok = prefSuff[1] ?? prefSuff[2];
    return LETTER_ALIASES[tok] ?? tok;
  }

  const parenLetter = LETTER_WITH_PAREN_RE.exec(upper);
  if (parenLetter) {
    const tok = parenLetter[1];
    return LETTER_ALIASES[tok] ?? tok;
  }

  const denimExplicit = DENIM_EXPLICIT_RE.exec(upper);
  if (denimExplicit) {
    const waist = Number.parseInt(denimExplicit[1] ?? denimExplicit[3], 10);
    const length = Number.parseInt(denimExplicit[2] ?? denimExplicit[4], 10);
    return `${waist}/${length}`;
  }

  const denimBoy = DENIM_WAIST_BOY_RE.exec(upper);
  if (denimBoy) {
    const waist = Number.parseInt(denimBoy[1], 10);
    const length = Number.parseInt(denimBoy[2], 10);
    if (waist >= 22 && waist <= 54 && VALID_DENIM_LENGTHS.has(length)) {
      return `${waist}/${length}`;
    }
  }

  const denimWaistOnly = DENIM_WAIST_ONLY_RE.exec(upper);
  if (denimWaistOnly) {
    const waist = Number.parseInt(denimWaistOnly[1] ?? denimWaistOnly[2], 10);
    return `W${waist}`;
  }

  const denimSlash = DENIM_NUMERIC_SLASH_RE.exec(upper);
  if (denimSlash) {
    const waist = Number.parseInt(denimSlash[1], 10);
    const length = Number.parseInt(denimSlash[2], 10);
    if (waist >= 22 && waist <= 50 && VALID_DENIM_LENGTHS.has(length)) {
      return `${waist}/${length}`;
    }
  }

  const denimDash = DENIM_NUMERIC_DASH_RE.exec(upper);
  if (denimDash) {
    const a = Number.parseInt(denimDash[1], 10);
    const b = Number.parseInt(denimDash[2], 10);
    if (
      a >= 22 &&
      a <= 48 &&
      VALID_DENIM_LENGTHS.has(b) &&
      (a === b || b < a || (a < 34 && b !== a + 2))
    ) {
      return `${a}/${b}`;
    }
  }

  const numericRange = CLOTHING_NUMERIC_RANGE_RE.exec(upper);
  if (numericRange) {
    const left = Number.parseInt(numericRange[1], 10);
    const right = Number.parseInt(numericRange[2], 10);
    if (left >= 30 && left <= 62 && left < right && right <= 66) {
      return `${left}-${right}`;
    }
  }

  const numericEu = NUMERIC_EU_RE.exec(upper);
  if (numericEu) {
    return String(Number.parseInt(numericEu[1], 10));
  }

  return upper.slice(0, 32);
}

/**
 * Genel veya kategoriye özgü beden token normalizasyonu.
 * Kategori belirtilmediğinde virgüllü (`42,5`) ve kesirli (`42 1/2`, `42½`)
 * ayakkabı numaralarını otomatik olarak `42.5` formatına dönüştürür.
 */
export function normalizeSizeToken(
  raw: string,
  bucket?: ProductSizeBucket
): string {
  const upper = prepareSizeText(raw);
  if (!upper) return "";

  if (bucket === "shoes") {
    return normalizeShoeSizeToken(upper);
  }
  if (bucket === "tops" || bucket === "outerwear" || bucket === "pants") {
    return normalizeClothingSizeToken(upper);
  }

  if (SHOE_LIKE_RE.test(upper)) {
    return normalizeShoeSizeToken(upper);
  }

  return normalizeClothingSizeToken(upper);
}

/**
 * Pantolon / jean beden etiketinden bel numarasını çıkarır:
 * - `34/32` -> `34`
 * - `W34 L32`, `34W/32L`, `W34`, `34W` -> `34`
 * - `34-32`, `34x32` -> `34`
 * - `34` / `EU 34` -> `34`
 * - `32/34` -> `32` (yalnızca bel kısmı)
 */
export function extractPantsWaist(rawSize: string): string | null {
  const normalized = normalizeClothingSizeToken(rawSize);
  if (!normalized) return null;

  const slashMatch = /^(\d{2})\/(\d{2})$/.exec(normalized);
  if (slashMatch) {
    const waist = Number.parseInt(slashMatch[1], 10);
    const length = Number.parseInt(slashMatch[2], 10);
    if (waist >= 22 && waist <= 50 && VALID_DENIM_LENGTHS.has(length)) {
      return String(waist);
    }
  }

  const waistOnly = /^W(\d{2})$/.exec(normalized);
  if (waistOnly) {
    const waist = Number.parseInt(waistOnly[1], 10);
    if (waist >= 22 && waist <= 50) {
      return String(waist);
    }
  }

  if (/^\d{2}$/.test(normalized)) {
    const num = Number.parseInt(normalized, 10);
    if (num >= 24 && num <= 54) {
      return String(num);
    }
  }

  return null;
}

/**
 * Bir ürün beden etiketinin belirli bir kategori kovasında eşleşebileceği
 * normalize anahtarları döner.
 * Örn. pantolon kovasında `34/32` -> `["34/32", "34"]`.
 */
export function extractProductSizeMatchKeys(
  rawSize: string,
  bucket: ProductSizeBucket
): string[] {
  if (bucket === "shoes") {
    const norm = normalizeShoeSizeToken(rawSize);
    return norm ? [norm] : [];
  }

  const norm = normalizeClothingSizeToken(rawSize);
  if (!norm) return [];

  if (bucket === "pants") {
    const waist = extractPantsWaist(norm);
    if (waist && waist !== norm) {
      return [norm, waist];
    }
  }

  return [norm];
}

/**
 * Ürün stok bedenlerinin kullanıcı beden tercihleriyle (belirli kategori kovasında)
 * eşleşip eşleşmediğini kontrol eder.
 */
export function doesProductMatchBucketSizes(
  productSizes: readonly string[] | null | undefined,
  userSizes: readonly string[],
  bucket: ProductSizeBucket
): boolean {
  if (!Array.isArray(productSizes) || productSizes.length === 0) {
    return false;
  }
  if (userSizes.length === 0) {
    return false;
  }

  const targetSet = new Set<string>();
  for (const raw of userSizes) {
    const norm = normalizeSizeToken(raw, bucket);
    if (norm) {
      targetSet.add(norm);
      if (bucket === "pants") {
        const waist = extractPantsWaist(norm);
        if (waist && /^W\d{2}$/.test(norm)) {
          targetSet.add(waist);
        }
      }
    }
  }
  if (targetSet.size === 0) return false;

  for (const rawProdSize of productSizes) {
    const keys = extractProductSizeMatchKeys(rawProdSize, bucket);
    for (const key of keys) {
      if (targetSet.has(key)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Profil veya abonelik tercihlerinden belirli kategori kovası için geçerli beden listesini çözer.
 * Geriye uyumluluk: Eski profillerde yalnızca `clothingSizes` doluysa ve hem
 * `outerwearSizes` hem `pantsSizes` boşsa, dış giyim ve pantolon için `clothingSizes`
 * yedek olarak kullanılır (ayakkabı numaraları asla karışmaz).
 */
export function resolveTargetSizesForBucket(
  prefs: CategorizedSizePreferences,
  bucket: ProductSizeBucket
): string[] {
  if (bucket === "shoes") {
    return prefs.shoeSizes;
  }
  if (bucket === "tops") {
    return prefs.clothingSizes;
  }
  if (bucket === "outerwear") {
    if (prefs.outerwearSizes.length > 0) {
      return prefs.outerwearSizes;
    }
    if (prefs.pantsSizes.length === 0 && prefs.clothingSizes.length > 0) {
      return prefs.clothingSizes;
    }
    return [];
  }
  // pants
  if (prefs.pantsSizes.length > 0) {
    return prefs.pantsSizes;
  }
  if (prefs.outerwearSizes.length === 0 && prefs.clothingSizes.length > 0) {
    return prefs.clothingSizes;
  }
  return [];
}

export function hasAnyCategorizedSizes(
  prefs: Partial<CategorizedSizePreferences> | null | undefined
): boolean {
  if (!prefs) return false;
  return (
    (prefs.clothingSizes?.length ?? 0) > 0 ||
    (prefs.outerwearSizes?.length ?? 0) > 0 ||
    (prefs.pantsSizes?.length ?? 0) > 0 ||
    (prefs.shoeSizes?.length ?? 0) > 0
  );
}

export function mergeCategorizedSizes(
  prefs: CategorizedSizePreferences,
  maxItems = 50
): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const size of [
    ...prefs.clothingSizes,
    ...prefs.outerwearSizes,
    ...prefs.pantsSizes,
    ...prefs.shoeSizes,
  ]) {
    const clean = normalizeSizeToken(size);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      merged.push(clean);
      if (merged.length >= maxItems) break;
    }
  }
  return merged;
}

/**
 * PostgREST `in_stock_sizes && ARRAY[...]` (GIN indeksi) sorguları için
 * normalize edilmiş bedenleri mağaza varyantlarına genişletir:
 * - `42.5` -> `42.5`, `42,5`, `42 1/2`, `42-1/2`, `42½`, `EU 42.5`, `EU 42,5`, `EU 42 1/2`
 * - Pantolon `34` -> `34`, `W34`, `34W`, `34/30`, `34/32`, `34/34`, `W34 L32`, ...
 * - Dış giyim `50` -> `50`, `EU 50`, `TR 50`
 */
export function expandSizeCandidatesForDbOverlap(
  sizes: readonly string[],
  bucket?: ProductSizeBucket
): string[] {
  const out = new Set<string>();

  for (const raw of sizes) {
    const norm = normalizeSizeToken(raw, bucket);
    if (!norm) continue;
    out.add(norm);

    const halfMatch = /^(\d{2})\.5$/.exec(norm);
    if (halfMatch && (bucket === "shoes" || bucket === undefined)) {
      const whole = halfMatch[1];
      out.add(`${whole},5`);
      out.add(`${whole} 1/2`);
      out.add(`${whole}-1/2`);
      out.add(`${whole}½`);
      out.add(`EU ${whole}.5`);
      out.add(`EU ${whole},5`);
      out.add(`EU ${whole} 1/2`);
      out.add(`TR ${whole}.5`);
      out.add(`${whole}.50`);
      out.add(`${whole},50`);
      continue;
    }

    if (/^\d{2}$/.test(norm)) {
      const num = Number.parseInt(norm, 10);
      out.add(`EU ${norm}`);
      out.add(`TR ${norm}`);

      if (bucket === "shoes" || bucket === undefined) {
        if (num >= 35 && num <= 48) {
          out.add(`${norm}.0`);
          out.add(`${norm},0`);
        }
      }

      if (bucket === "pants" || bucket === undefined) {
        if (num >= 26 && num <= 46) {
          out.add(`W${norm}`);
          out.add(`${norm}W`);
          for (const len of COMMON_DENIM_LENGTHS) {
            out.add(`${norm}/${len}`);
          }
          for (const len of [30, 32, 34] as const) {
            out.add(`${norm}-${len}`);
            out.add(`${norm} - BOY ${len}`);
            out.add(`W${norm} L${len}`);
            out.add(`W${norm}/L${len}`);
            out.add(`${norm}W/${len}L`);
            out.add(`${norm}X${len}`);
          }
        }
      }
      continue;
    }

    if (norm === "XXL") {
      out.add("2XL");
    } else if (norm === "3XL") {
      out.add("XXXL");
    }
  }

  return Array.from(out);
}

const LOGICAL_LETTER_RANK: Readonly<Record<string, number>> = {
  XXXS: 0,
  "3XS": 0,
  XXS: 1,
  "2XS": 1,
  XS: 2,
  S: 3,
  M: 4,
  L: 5,
  XL: 6,
  XXL: 7,
  "2XL": 7,
  "3XL": 8,
  XXXL: 8,
  "4XL": 9,
  XXXXL: 9,
  "5XL": 10,
  XXXXXL: 10,
  "ONE SIZE": 11,
  STD: 11,
  OS: 11,
};

function getLogicalSizeKey(size: string): [number, number, number, string] {
  const cleaned = size.trim().toUpperCase();
  if (cleaned in LOGICAL_LETTER_RANK) {
    return [0, LOGICAL_LETTER_RANK[cleaned], 0, cleaned];
  }
  const fracMatch = /^(\d+(?:\.\d+)?)\s+([12])\/([23])$/.exec(cleaned);
  if (fracMatch) {
    const base = Number.parseFloat(fracMatch[1]);
    const frac =
      Number.parseInt(fracMatch[2], 10) / Number.parseInt(fracMatch[3], 10);
    return [1, base + frac, 0, cleaned];
  }
  const pairMatch = /^W?(\d+(?:\.\d+)?)[/\-X](\d+(?:\.\d+)?)$/.exec(cleaned);
  if (pairMatch) {
    return [
      1,
      Number.parseFloat(pairMatch[1]),
      Number.parseFloat(pairMatch[2]),
      cleaned,
    ];
  }
  const numMatch = /^W?(\d+(?:\.\d+)?)$/.exec(cleaned);
  if (numMatch) {
    return [1, Number.parseFloat(numMatch[1]), 0, cleaned];
  }
  return [2, 0, 0, cleaned];
}

/**
 * Kart ve filtre listelerindeki bedenleri alfabetik değil mantıksal sırada sıralar:
 * `XXXS, XXS, XS, S, M, L, XL, XXL, 3XL, ..., ONE SIZE`, ardından sayısal/ayakkabı
 * bedenleri küçükten büyüğe (`28, 30/32, 36, 36.5, 42, 42 1/3, 42.5, 42 2/3, 43`).
 */
export function sortSizesLogically(sizes: readonly string[]): string[] {
  return [...sizes].sort((a, b) => {
    const ka = getLogicalSizeKey(a);
    const kb = getLogicalSizeKey(b);
    if (ka[0] !== kb[0]) return ka[0] - kb[0];
    if (ka[1] !== kb[1]) return ka[1] - kb[1];
    if (ka[2] !== kb[2]) return ka[2] - kb[2];
    return ka[3].localeCompare(kb[3], "en");
  });
}
