import { parsePositiveInt, sanitizeFeedFilters } from "./sanitize";
import {
  DEFAULT_FEED_FILTERS,
  DEFAULT_PAGE_SIZE,
  type FeedFilters,
  type ProfileFilterOverrides,
} from "./types";

/**
 * 03-kullanici-deneyimi-ux.mdc:
 * İndirim Akışı (`/`) kişisel görünüm filtreleri ayrı ve sürümlü bir
 * `localStorage` anahtarında saklanır. `/settings` Web Push tercihleri,
 * `ir_push_owner` çerezi ve `/api/push/*` uç noktaları ile kesinlikle ayrıdır.
 */
export const FEED_FILTERS_STORAGE_KEY = "indirim_radari_feed_filters_v1" as const;
export const FEED_FILTERS_STORAGE_VERSION = 1 as const;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface StoredFeedFilterEnvelope {
  version: number;
  filters: FeedFilters;
}

export interface ReadStoredFiltersResult {
  filters: FeedFilters;
  wasCorrupted: boolean;
  found: boolean;
}

function resolveBrowserStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) {
    return storage;
  }
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Kaydedilmiş akış filtrelerini güvenli biçimde okur.
 * Bozuk JSON, desteklenmeyen sürüm, bilinmeyen marka veya geçersiz tiplerde
 * asla çökmez ve güvenli varsayılanlara (`DEFAULT_FEED_FILTERS`) döner.
 */
export function readStoredFeedFilters(
  storage?: StorageLike | null
): ReadStoredFiltersResult {
  const target = resolveBrowserStorage(storage);
  if (!target) {
    return {
      filters: { ...DEFAULT_FEED_FILTERS },
      wasCorrupted: false,
      found: false,
    };
  }

  let raw: string | null = null;
  try {
    raw = target.getItem(FEED_FILTERS_STORAGE_KEY);
  } catch {
    return {
      filters: { ...DEFAULT_FEED_FILTERS },
      wasCorrupted: false,
      found: false,
    };
  }

  if (raw === null) {
    return {
      filters: { ...DEFAULT_FEED_FILTERS },
      wasCorrupted: false,
      found: false,
    };
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        filters: { ...DEFAULT_FEED_FILTERS },
        wasCorrupted: true,
        found: true,
      };
    }

    const envelope = parsed as Partial<StoredFeedFilterEnvelope>;
    if (
      envelope.version !== FEED_FILTERS_STORAGE_VERSION ||
      !envelope.filters ||
      typeof envelope.filters !== "object" ||
      Array.isArray(envelope.filters)
    ) {
      return {
        filters: { ...DEFAULT_FEED_FILTERS },
        wasCorrupted: true,
        found: true,
      };
    }

    return {
      filters: sanitizeFeedFilters(envelope.filters),
      wasCorrupted: false,
      found: true,
    };
  } catch {
    return {
      filters: { ...DEFAULT_FEED_FILTERS },
      wasCorrupted: true,
      found: true,
    };
  }
}

/**
 * Kişisel akış filtrelerini yalnızca kendi sürümlü anahtarına yazar.
 * Depolama kapalıysa veya kota doluysa sessizce `false` döner.
 */
export function writeStoredFeedFilters(
  filters: FeedFilters,
  storage?: StorageLike | null
): boolean {
  const target = resolveBrowserStorage(storage);
  if (!target) return false;

  const envelope: StoredFeedFilterEnvelope = {
    version: FEED_FILTERS_STORAGE_VERSION,
    filters: sanitizeFeedFilters(filters),
  };

  try {
    target.setItem(FEED_FILTERS_STORAGE_KEY, JSON.stringify(envelope));
    return true;
  } catch {
    return false;
  }
}

/**
 * Yalnızca yerel akış filtresi anahtarını (`indirim_radari_feed_filters_v1`)
 * siler ve güvenli varsayılan filtreleri döner.
 * `localStorage.clear()` asla çağrılmaz; `/settings` push tercihlerine,
 * diğer anahtarlara, çerezlere veya push API'sine dokunmaz.
 */
export function resetStoredFeedFilters(
  storage?: StorageLike | null
): FeedFilters {
  const target = resolveBrowserStorage(storage);
  if (target) {
    try {
      target.removeItem(FEED_FILTERS_STORAGE_KEY);
    } catch {
      // Depolama erişilemez olsa bile sıfırlama işlemi güvenli varsayılanla devam eder.
    }
  }
  return { ...DEFAULT_FEED_FILTERS };
}

function areOptionalListsEqual(
  a?: readonly string[],
  b?: readonly string[]
): boolean {
  const listA = a ?? [];
  const listB = b ?? [];
  if (listA.length !== listB.length) return false;
  for (let i = 0; i < listA.length; i += 1) {
    if (listA[i] !== listB[i]) return false;
  }
  return true;
}

export function areFeedFiltersEqual(a: FeedFilters, b: FeedFilters): boolean {
  return (
    a.gender === b.gender &&
    a.brand === b.brand &&
    areOptionalListsEqual(a.brands, b.brands) &&
    (a.categoryType ?? "all") === (b.categoryType ?? "all") &&
    (a.subCategory ?? "all") === (b.subCategory ?? "all") &&
    a.size === b.size &&
    areOptionalListsEqual(a.sizes, b.sizes) &&
    a.minPrice === b.minPrice &&
    a.maxPrice === b.maxPrice &&
    a.minDiscount === b.minDiscount &&
    a.q === b.q &&
    a.onlyDiscounted === b.onlyDiscounted &&
    a.onlyCritical === b.onlyCritical &&
    a.sort === b.sort
  );
}

const FEED_URL_PARAM_KEYS = [
  "gender",
  "brand",
  "brands",
  "categoryType",
  "subCategory",
  "subcategory",
  "size",
  "sizes",
  "minPrice",
  "maxPrice",
  "minDiscount",
  "q",
  "onlyDiscounted",
  "onlyCritical",
  "sort",
  "page",
] as const;

export interface SearchParamsReadable {
  get(name: string): string | null;
}

export function parseFeedStateFromSearchParams(
  input:
    | SearchParamsReadable
    | Record<string, string | string[] | undefined>
    | null
    | undefined
): { filters: FeedFilters; page: number; hasUrlParams: boolean } {
  if (!input) {
    return {
      filters: { ...DEFAULT_FEED_FILTERS },
      page: 1,
      hasUrlParams: false,
    };
  }

  const readParam = (key: string): string | undefined => {
    if (typeof (input as SearchParamsReadable).get === "function") {
      const value = (input as SearchParamsReadable).get(key);
      return value === null ? undefined : value;
    }
    const raw = (input as Record<string, string | string[] | undefined>)[key];
    if (Array.isArray(raw)) return raw[0];
    return typeof raw === "string" ? raw : undefined;
  };

  let hasUrlParams = false;
  const rawObj: Record<string, string | undefined> = {};
  for (const key of FEED_URL_PARAM_KEYS) {
    const value = readParam(key);
    if (value !== undefined) {
      hasUrlParams = true;
      rawObj[key] = value;
    }
  }

  if (rawObj.subCategory === undefined && rawObj.subcategory !== undefined) {
    rawObj.subCategory = rawObj.subcategory;
  }

  const filters = sanitizeFeedFilters(rawObj);
  const page = parsePositiveInt(rawObj.page, 1, 10_000);

  return { filters, page, hasUrlParams };
}

export function buildFeedUrlSearchParams(
  filters: FeedFilters,
  page: number
): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.gender !== "all") {
    params.set("gender", filters.gender);
  }
  if (filters.brand !== "") {
    params.set("brand", filters.brand);
  } else if (filters.brands && filters.brands.length > 0) {
    params.set("brands", filters.brands.join(","));
  }
  if (filters.categoryType && filters.categoryType !== "all") {
    params.set("categoryType", filters.categoryType);
    if (filters.subCategory && filters.subCategory !== "all") {
      params.set("subCategory", filters.subCategory);
    }
  }
  if (filters.size !== "") {
    params.set("size", filters.size);
  } else if (filters.sizes && filters.sizes.length > 0) {
    params.set("sizes", filters.sizes.join(","));
  }
  if (filters.minPrice !== undefined) {
    params.set("minPrice", String(filters.minPrice));
  }
  if (filters.maxPrice !== undefined) {
    params.set("maxPrice", String(filters.maxPrice));
  }
  if (filters.minDiscount !== undefined) {
    params.set("minDiscount", String(filters.minDiscount));
  }
  if (filters.q !== "") {
    params.set("q", filters.q);
  }
  if (filters.onlyDiscounted) {
    params.set("onlyDiscounted", "1");
  }
  if (filters.onlyCritical) {
    params.set("onlyCritical", "1");
  }
  if (filters.sort !== "discount_desc") {
    params.set("sort", filters.sort);
  }
  if (page > 1) {
    params.set("page", String(page));
  }
  return params;
}

export function buildFeedHref(filters: FeedFilters, page: number): string {
  const query = buildFeedUrlSearchParams(filters, page).toString();
  return query ? `/?${query}` : "/";
}

export type PaginationItem = number | "ellipsis";

/**
 * Sayfa numaraları + üç nokta ("ellipsis") listesini deterministik olarak üretir.
 * Örn: (1, 518) -> [1, 2, 3, 4, "ellipsis", 518]
 *      (5, 518) -> [1, "ellipsis", 4, 5, 6, "ellipsis", 518]
 */
export function buildPaginationItems(
  currentPage: number,
  totalPages: number,
  siblingCount = 1
): PaginationItem[] {
  if (totalPages <= 1) return totalPages === 1 ? [1] : [];
  const safeCurrent = Math.max(1, Math.min(currentPage, totalPages));

  const maxVisibleWithoutEllipsis = siblingCount * 2 + 5;
  if (totalPages <= maxVisibleWithoutEllipsis) {
    return Array.from({ length: totalPages }, (_, idx) => idx + 1);
  }

  const leftSibling = Math.max(safeCurrent - siblingCount, 1);
  const rightSibling = Math.min(safeCurrent + siblingCount, totalPages);

  const showLeftEllipsis = leftSibling > 3;
  const showRightEllipsis = rightSibling < totalPages - 2;

  if (!showLeftEllipsis && showRightEllipsis) {
    const leftCount = 3 + siblingCount * 2;
    const leftRange = Array.from({ length: leftCount }, (_, idx) => idx + 1);
    return [...leftRange, "ellipsis", totalPages];
  }

  if (showLeftEllipsis && !showRightEllipsis) {
    const rightCount = 3 + siblingCount * 2;
    const start = totalPages - rightCount + 1;
    const rightRange = Array.from(
      { length: rightCount },
      (_, idx) => start + idx
    );
    return [1, "ellipsis", ...rightRange];
  }

  const middleRange = Array.from(
    { length: rightSibling - leftSibling + 1 },
    (_, idx) => leftSibling + idx
  );
  return [1, "ellipsis", ...middleRange, "ellipsis", totalPages];
}

export function buildCatalogApiUrl(
  filters: FeedFilters,
  page: number,
  pageSize: number = DEFAULT_PAGE_SIZE,
  profileOverrides?: ProfileFilterOverrides | null
): string {
  const params = new URLSearchParams();
  if (filters.gender !== "all") {
    params.set("gender", filters.gender);
  } else if (
    profileOverrides?.genders &&
    profileOverrides.genders.length > 0 &&
    profileOverrides.genders.length < 3
  ) {
    params.set("genders", profileOverrides.genders.join(","));
  }

  if (filters.brand !== "") {
    params.set("brand", filters.brand);
  } else if (filters.brands && filters.brands.length > 0) {
    params.set("brands", filters.brands.join(","));
  } else if (profileOverrides?.brands && profileOverrides.brands.length > 0) {
    params.set("brands", profileOverrides.brands.join(","));
  }

  if (filters.categoryType && filters.categoryType !== "all") {
    params.set("categoryType", filters.categoryType);
    if (filters.subCategory && filters.subCategory !== "all") {
      params.set("subCategory", filters.subCategory);
    }
  }

  if (filters.size !== "") {
    params.set("size", filters.size);
  } else if (filters.sizes && filters.sizes.length > 0) {
    params.set("sizes", filters.sizes.join(","));
  } else if (profileOverrides) {
    const hasCategorized =
      (profileOverrides.clothingSizes?.length ?? 0) > 0 ||
      (profileOverrides.outerwearSizes?.length ?? 0) > 0 ||
      (profileOverrides.pantsSizes?.length ?? 0) > 0 ||
      (profileOverrides.shoeSizes?.length ?? 0) > 0;

    if (hasCategorized) {
      if (profileOverrides.clothingSizes?.length) {
        params.set("clothingSizes", profileOverrides.clothingSizes.join(","));
      }
      if (profileOverrides.outerwearSizes?.length) {
        params.set("outerwearSizes", profileOverrides.outerwearSizes.join(","));
      }
      if (profileOverrides.pantsSizes?.length) {
        params.set("pantsSizes", profileOverrides.pantsSizes.join(","));
      }
      if (profileOverrides.shoeSizes?.length) {
        params.set("shoeSizes", profileOverrides.shoeSizes.join(","));
      }
    } else if (profileOverrides.sizes && profileOverrides.sizes.length > 0) {
      params.set("sizes", profileOverrides.sizes.join(","));
    }
  }

  if (filters.minPrice !== undefined) {
    params.set("minPrice", String(filters.minPrice));
  }
  if (filters.maxPrice !== undefined) {
    params.set("maxPrice", String(filters.maxPrice));
  }
  if (filters.minDiscount !== undefined) {
    params.set("minDiscount", String(filters.minDiscount));
  }

  if (filters.q !== "") params.set("q", filters.q);
  if (filters.onlyDiscounted) params.set("onlyDiscounted", "1");
  if (filters.onlyCritical) params.set("onlyCritical", "1");
  if (filters.sort !== "discount_desc") params.set("sort", filters.sort);
  if (page > 1) params.set("page", String(page));
  if (pageSize !== DEFAULT_PAGE_SIZE) params.set("pageSize", String(pageSize));

  const query = params.toString();
  return query ? `/api/catalog?${query}` : "/api/catalog";
}
