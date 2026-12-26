import {
  ADULT_GENDERS,
  CATALOG_GENDER_FILTERS,
  getBrandDisplayName,
  VALID_BRAND_SET,
  type AdultGender,
  type BrandCategoryType,
  type BrandSlug,
  type CatalogGenderFilter,
} from "../brands";
import {
  normalizeSizeToken,
  sortSizesLogically,
  type ProductSizeBucket,
} from "../sizes";
import { classifyProductSizeBucket } from "./categories";
import {
  CATALOG_CATEGORY_FILTERS,
  CATALOG_SORT_OPTIONS,
  CATALOG_SUBCATEGORY_OPTIONS,
  DEFAULT_CATALOG_QUERY,
  DEFAULT_FEED_FILTERS,
  DEFAULT_PAGE_SIZE,
  MAX_CATALOG_MIN_DISCOUNT,
  MAX_CATALOG_PRICE,
  MAX_PAGE_SIZE,
  MAX_SEARCH_LENGTH,
  MAX_SIZE_LENGTH,
  type CatalogCategoryFilter,
  type CatalogMainCategory,
  type CatalogProduct,
  type CatalogQuery,
  type CatalogSortOption,
  type CatalogSubcategoryFilter,
  type FeedFilters,
  type RawProductRow,
} from "./types";

const ADULT_GENDER_SET: ReadonlySet<string> = new Set(ADULT_GENDERS);
const GENDER_FILTER_SET: ReadonlySet<string> = new Set(CATALOG_GENDER_FILTERS);
const CATEGORY_FILTER_SET: ReadonlySet<string> = new Set(
  CATALOG_CATEGORY_FILTERS
);
const SUBCATEGORY_FILTER_SETS: Readonly<
  Record<CatalogMainCategory, ReadonlySet<string>>
> = {
  tops: new Set(CATALOG_SUBCATEGORY_OPTIONS.tops),
  bottoms: new Set(CATALOG_SUBCATEGORY_OPTIONS.bottoms),
  shoes: new Set(CATALOG_SUBCATEGORY_OPTIONS.shoes),
};
const SORT_OPTION_SET: ReadonlySet<string> = new Set(CATALOG_SORT_OPTIONS);
const CATEGORY_TYPE_SET: ReadonlySet<string> = new Set([
  "clothing",
  "shoes",
  "mixed",
]);

/**
 * 01-guvenlik.mdc: Yalnızca geçerli `https://` ürün ve görsel URL'leri kabul edilir.
 * `http:`, `javascript:`, `data:`, kimlik bilgili URL'ler ve boşluk içeren dizeler reddedilir.
 */
export function sanitizeHttpsUrl(
  raw: string | null | undefined
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\u0000-\u001f]/.test(trimmed)) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function normalizeSizeInput(
  raw: unknown,
  bucket?: ProductSizeBucket
): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_SIZE_LENGTH) return "";
  const cleaned = normalizeSizeToken(trimmed, bucket);
  if (!cleaned || cleaned.length > MAX_SIZE_LENGTH) return "";
  return cleaned;
}

export function normalizeSearchQuery(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/\s+/g, " ");
  if (!cleaned) return "";
  return cleaned.slice(0, MAX_SEARCH_LENGTH);
}

/** PostgREST `ilike` deseni için özel joker karakterleri kaçışlar. */
export function escapeIlikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export function parseBooleanParam(raw: unknown): boolean {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    return normalized === "true" || normalized === "1";
  }
  return false;
}

export function parsePositiveInt(
  raw: unknown,
  fallback: number,
  max: number
): number {
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && /^\d+$/.test(raw.trim())
        ? Number.parseInt(raw.trim(), 10)
        : Number.NaN;

  if (!Number.isFinite(num) || num < 1) return fallback;
  return Math.min(Math.trunc(num), max);
}

export function parseOptionalPrice(raw: unknown): number | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && /^\d+(?:[.,]\d{1,2})?$/.test(raw.trim())
        ? Number(raw.trim().replace(",", "."))
        : Number.NaN;

  if (!Number.isFinite(num) || num <= 0) return undefined;
  return Math.min(Math.round(num), MAX_CATALOG_PRICE);
}

export function parseOptionalMinDiscount(raw: unknown): number | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && /^\d+$/.test(raw.trim())
        ? Number.parseInt(raw.trim(), 10)
        : Number.NaN;

  if (!Number.isFinite(num) || num < 1) return undefined;
  return Math.min(Math.trunc(num), MAX_CATALOG_MIN_DISCOUNT);
}

export function sanitizeFeedFilters(input: unknown): FeedFilters {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ...DEFAULT_FEED_FILTERS };
  }

  const record = input as Record<string, unknown>;

  const rawGender =
    typeof record.gender === "string" ? record.gender.trim().toLowerCase() : "";
  const gender: CatalogGenderFilter = GENDER_FILTER_SET.has(rawGender)
    ? (rawGender as CatalogGenderFilter)
    : DEFAULT_FEED_FILTERS.gender;

  const rawBrand =
    typeof record.brand === "string" ? record.brand.trim().toLowerCase() : "";
  let brand: BrandSlug | "" = VALID_BRAND_SET.has(rawBrand)
    ? (rawBrand as BrandSlug)
    : "";

  const parsedBrands = sanitizeBrandListParam(record.brands);
  let brands: BrandSlug[] | undefined;
  if (parsedBrands && parsedBrands.length > 0) {
    if (brand && !parsedBrands.includes(brand)) {
      brands = [brand, ...parsedBrands].slice(0, 20);
      brand = "";
    } else if (parsedBrands.length === 1) {
      brand = parsedBrands[0];
    } else {
      brand = "";
      brands = parsedBrands;
    }
  }

  // Eski `clothing` / `giyim` veya geçersiz değerler güvenle `all` (Tümü) varsayılanına düşer.
  const rawCategory =
    typeof record.categoryType === "string"
      ? record.categoryType.trim().toLowerCase()
      : "";
  const categoryType: CatalogCategoryFilter = CATEGORY_FILTER_SET.has(
    rawCategory
  )
    ? (rawCategory as CatalogCategoryFilter)
    : "all";

  const rawSubCategory =
    typeof record.subCategory === "string"
      ? record.subCategory.trim().toLowerCase()
      : "";
  const subCategory: CatalogSubcategoryFilter =
    categoryType !== "all" &&
    SUBCATEGORY_FILTER_SETS[categoryType].has(rawSubCategory)
      ? (rawSubCategory as CatalogSubcategoryFilter)
      : "all";

  let size = normalizeSizeInput(record.size);
  const parsedSizes = sanitizeSizeListParam(record.sizes);
  let sizes: string[] | undefined;
  if (parsedSizes && parsedSizes.length > 0) {
    if (size && !parsedSizes.includes(size)) {
      sizes = [size, ...parsedSizes].slice(0, 30);
      size = "";
    } else if (parsedSizes.length === 1) {
      size = parsedSizes[0];
    } else {
      size = "";
      sizes = parsedSizes;
    }
  }

  let minPrice = parseOptionalPrice(record.minPrice);
  let maxPrice = parseOptionalPrice(record.maxPrice);
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
    [minPrice, maxPrice] = [maxPrice, minPrice];
  }
  const minDiscount = parseOptionalMinDiscount(record.minDiscount);

  const q = normalizeSearchQuery(record.q);
  const onlyDiscounted = parseBooleanParam(record.onlyDiscounted);
  const onlyCritical = parseBooleanParam(record.onlyCritical);

  const rawSort =
    typeof record.sort === "string" ? record.sort.trim().toLowerCase() : "";
  const sort: CatalogSortOption = SORT_OPTION_SET.has(rawSort)
    ? (rawSort as CatalogSortOption)
    : DEFAULT_FEED_FILTERS.sort;

  const base: FeedFilters = {
    gender,
    brand,
    size,
    q,
    onlyDiscounted,
    onlyCritical,
    sort,
  };

  if (brands && brands.length > 0) {
    base.brands = brands;
  }
  if (sizes && sizes.length > 0) {
    base.sizes = sizes;
  }
  if (minPrice !== undefined) {
    base.minPrice = minPrice;
  }
  if (maxPrice !== undefined) {
    base.maxPrice = maxPrice;
  }
  if (minDiscount !== undefined) {
    base.minDiscount = minDiscount;
  }

  if (categoryType !== "all") {
    base.categoryType = categoryType;
    if (subCategory !== "all") {
      base.subCategory = subCategory;
    }
  }

  return base;
}

function parseListParam(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === "string");
  }
  if (typeof raw === "string" && raw.trim()) {
    return raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function sanitizeGenderList(raw: unknown): AdultGender[] | undefined {
  const items = parseListParam(raw);
  if (items.length === 0) return undefined;
  const seen = new Set<string>();
  const out: AdultGender[] = [];
  for (const item of items) {
    const clean = item.trim().toLowerCase();
    if (ADULT_GENDER_SET.has(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean as AdultGender);
    }
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeSizeListParam(
  raw: unknown,
  bucket?: ProductSizeBucket
): string[] | undefined {
  const items = parseListParam(raw);
  if (items.length === 0) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const clean = normalizeSizeInput(item, bucket);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
      if (out.length >= 30) break;
    }
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeBrandListParam(raw: unknown): BrandSlug[] | undefined {
  const items = parseListParam(raw);
  if (items.length === 0) return undefined;
  const seen = new Set<string>();
  const out: BrandSlug[] = [];
  for (const item of items) {
    const clean = item.trim().toLowerCase();
    if (VALID_BRAND_SET.has(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean as BrandSlug);
      if (out.length >= 20) break;
    }
  }
  return out.length > 0 ? out : undefined;
}

export function normalizeCatalogQuery(
  input?: Partial<CatalogQuery> | Record<string, unknown> | URLSearchParams
): CatalogQuery {
  if (!input) {
    return { ...DEFAULT_CATALOG_QUERY };
  }

  const rawObj: Record<string, unknown> =
    input instanceof URLSearchParams
      ? {
          gender: input.get("gender") ?? undefined,
          genders: input.get("genders") ?? undefined,
          brand: input.get("brand") ?? undefined,
          brands: input.get("brands") ?? undefined,
          categoryType: input.get("categoryType") ?? undefined,
          subCategory:
            input.get("subCategory") ?? input.get("subcategory") ?? undefined,
          size: input.get("size") ?? undefined,
          sizes: input.get("sizes") ?? undefined,
          clothingSizes: input.get("clothingSizes") ?? undefined,
          outerwearSizes: input.get("outerwearSizes") ?? undefined,
          pantsSizes: input.get("pantsSizes") ?? undefined,
          shoeSizes: input.get("shoeSizes") ?? undefined,
          minPrice: input.get("minPrice") ?? undefined,
          maxPrice: input.get("maxPrice") ?? undefined,
          minDiscount: input.get("minDiscount") ?? undefined,
          q: input.get("q") ?? undefined,
          onlyDiscounted: input.get("onlyDiscounted") ?? undefined,
          onlyCritical: input.get("onlyCritical") ?? undefined,
          sort: input.get("sort") ?? undefined,
          page: input.get("page") ?? undefined,
          pageSize: input.get("pageSize") ?? undefined,
        }
      : (input as Record<string, unknown>);

  const filters = sanitizeFeedFilters(rawObj);
  const genders = sanitizeGenderList(rawObj.genders);
  const sizes = filters.sizes ?? sanitizeSizeListParam(rawObj.sizes);
  const clothingSizes = sanitizeSizeListParam(rawObj.clothingSizes, "tops");
  const outerwearSizes = sanitizeSizeListParam(
    rawObj.outerwearSizes,
    "outerwear"
  );
  const pantsSizes = sanitizeSizeListParam(rawObj.pantsSizes, "pants");
  const shoeSizes = sanitizeSizeListParam(rawObj.shoeSizes, "shoes");
  const brands = filters.brands ?? sanitizeBrandListParam(rawObj.brands);
  const page = parsePositiveInt(rawObj.page, 1, 10_000);
  const pageSize = parsePositiveInt(
    rawObj.pageSize,
    DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE
  );

  const normalized: CatalogQuery = {
    ...filters,
    page,
    pageSize,
  };
  if (genders) normalized.genders = genders;
  if (sizes && sizes.length > 0 && filters.size === "") {
    normalized.sizes = sizes;
  }
  if (clothingSizes) normalized.clothingSizes = clothingSizes;
  if (outerwearSizes) normalized.outerwearSizes = outerwearSizes;
  if (pantsSizes) normalized.pantsSizes = pantsSizes;
  if (shoeSizes) normalized.shoeSizes = shoeSizes;
  if (brands && brands.length > 0 && filters.brand === "") {
    normalized.brands = brands;
  }

  return normalized;
}

export function hasActiveFilters(filters: FeedFilters): boolean {
  return (
    filters.gender !== DEFAULT_FEED_FILTERS.gender ||
    filters.brand !== DEFAULT_FEED_FILTERS.brand ||
    (filters.brands?.length ?? 0) > 0 ||
    (filters.categoryType ?? "all") !== "all" ||
    (filters.subCategory ?? "all") !== "all" ||
    filters.size !== DEFAULT_FEED_FILTERS.size ||
    (filters.sizes?.length ?? 0) > 0 ||
    filters.minPrice !== undefined ||
    filters.maxPrice !== undefined ||
    filters.minDiscount !== undefined ||
    filters.q !== DEFAULT_FEED_FILTERS.q ||
    filters.onlyDiscounted !== DEFAULT_FEED_FILTERS.onlyDiscounted ||
    filters.onlyCritical !== DEFAULT_FEED_FILTERS.onlyCritical ||
    filters.sort !== DEFAULT_FEED_FILTERS.sort
  );
}

export function countActiveFilters(filters: FeedFilters): number {
  let count = 0;
  if (filters.gender !== "all") count += 1;
  if (filters.brand !== "" || (filters.brands?.length ?? 0) > 0) count += 1;
  if ((filters.categoryType ?? "all") !== "all") count += 1;
  if ((filters.subCategory ?? "all") !== "all") count += 1;
  if (filters.size !== "" || (filters.sizes?.length ?? 0) > 0) count += 1;
  if (filters.minPrice !== undefined || filters.maxPrice !== undefined) {
    count += 1;
  }
  if (filters.minDiscount !== undefined) count += 1;
  if (filters.q !== "") count += 1;
  if (filters.onlyDiscounted) count += 1;
  if (filters.onlyCritical) count += 1;
  return count;
}

function toFiniteNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function sanitizeSizeArray(
  values: string[] | null | undefined,
  bucket?: ProductSizeBucket
): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of values) {
    const normalized = normalizeSizeInput(item, bucket);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return sortSizesLogically(result);
}

/**
 * Ham veritabanı satırını güvenli ürün kartı modeline dönüştürür:
 * - Yalnızca `https://` ürün/görsel URL'leri kabul edilir.
 * - Gerçek indirim (`hasVerifiedDiscount`) yalnızca `discount_rate > 0` ve
 *   `prev_verified_price > current_price` olduğunda true olur; liste fiyatı
 *   indirimi asla gerçek indirim olarak sunulmaz.
 * - Kritik stok (`hasCriticalStock`) yalnızca `has_critical_stock === true` ve
 *   `critical_sizes.length > 0` olduğunda true olur; bilinmeyen stok sahte aciliyet olmaz.
 */
export function sanitizeCatalogProduct(
  row: RawProductRow
): CatalogProduct | null {
  if (!row || typeof row.id !== "string" || !row.id.trim()) return null;
  if (!VALID_BRAND_SET.has(row.brand)) return null;
  if (!ADULT_GENDER_SET.has(row.gender)) return null;

  const currentPrice = toFiniteNumber(row.current_price);
  if (currentPrice === null || currentPrice <= 0) return null;

  const listPriceRaw = toFiniteNumber(row.list_price);
  const listPrice =
    listPriceRaw !== null && listPriceRaw > 0 ? listPriceRaw : null;

  const prevPriceRaw = toFiniteNumber(row.prev_verified_price);
  const prevVerifiedPrice =
    prevPriceRaw !== null && prevPriceRaw > 0 ? prevPriceRaw : null;

  const rawDiscountRate = toFiniteNumber(row.discount_rate) ?? 0;
  const discountRate = Math.max(0, Math.min(100, rawDiscountRate));

  const rawListDiscountRate = toFiniteNumber(row.list_discount_rate) ?? 0;
  const listDiscountRate = Math.max(0, Math.min(100, rawListDiscountRate));

  const hasVerifiedDiscount =
    discountRate > 0 &&
    prevVerifiedPrice !== null &&
    prevVerifiedPrice > currentPrice;

  const computedListDiscount =
    listPrice !== null && listPrice > currentPrice
      ? listDiscountRate > 0
        ? listDiscountRate
        : Math.min(
            100,
            Math.max(
              0,
              Math.round(((listPrice - currentPrice) / listPrice) * 10000) / 100
            )
          )
      : 0;

  const hasStoreDiscount =
    listPrice !== null && listPrice > currentPrice && computedListDiscount > 0;

  const effectiveDiscountPercent = hasStoreDiscount
    ? computedListDiscount
    : hasVerifiedDiscount
      ? discountRate
      : 0;

  const compareAtPrice = hasStoreDiscount
    ? listPrice
    : hasVerifiedDiscount
      ? prevVerifiedPrice
      : null;

  const productBucket = classifyProductSizeBucket({
    title: typeof row.title === "string" ? row.title : "",
    category_type: row.category_type,
  });
  const inStockSizes = sanitizeSizeArray(row.in_stock_sizes, productBucket);
  const criticalSizes = sanitizeSizeArray(row.critical_sizes, productBucket);
  const hasCriticalStock =
    row.has_critical_stock === true && criticalSizes.length > 0;

  const brand = row.brand as BrandSlug;
  const categoryType: BrandCategoryType = CATEGORY_TYPE_SET.has(
    row.category_type
  )
    ? (row.category_type as BrandCategoryType)
    : "clothing";

  const currency =
    typeof row.currency === "string" && /^[A-Z]{3}$/.test(row.currency)
      ? row.currency
      : "TRY";

  return {
    id: row.id,
    brand,
    brandName: getBrandDisplayName(brand),
    title: typeof row.title === "string" ? row.title.trim() : "",
    gender: row.gender as AdultGender,
    categoryType,
    productUrl: sanitizeHttpsUrl(row.product_url),
    imageUrl: sanitizeHttpsUrl(row.image_url),
    currency,
    listPrice,
    currentPrice,
    prevVerifiedPrice: hasVerifiedDiscount ? prevVerifiedPrice : null,
    discountRate: hasVerifiedDiscount ? discountRate : 0,
    listDiscountRate: computedListDiscount,
    effectiveDiscountPercent,
    compareAtPrice,
    hasStoreDiscount,
    hasVerifiedDiscount,
    inStockSizes,
    criticalSizes,
    hasCriticalStock,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : "",
  };
}
