import { sanitizeFeedFilters } from "./sanitize";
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

export function areFeedFiltersEqual(a: FeedFilters, b: FeedFilters): boolean {
  return (
    a.gender === b.gender &&
    a.brand === b.brand &&
    (a.categoryType ?? "all") === (b.categoryType ?? "all") &&
    (a.subCategory ?? "all") === (b.subCategory ?? "all") &&
    a.size === b.size &&
    a.q === b.q &&
    a.onlyDiscounted === b.onlyDiscounted &&
    a.onlyCritical === b.onlyCritical &&
    a.sort === b.sort
  );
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

  if (filters.q !== "") params.set("q", filters.q);
  if (filters.onlyDiscounted) params.set("onlyDiscounted", "1");
  if (filters.onlyCritical) params.set("onlyCritical", "1");
  if (filters.sort !== "discount_desc") params.set("sort", filters.sort);
  if (page > 1) params.set("page", String(page));
  if (pageSize !== DEFAULT_PAGE_SIZE) params.set("pageSize", String(pageSize));

  const query = params.toString();
  return query ? `/api/catalog?${query}` : "/api/catalog";
}
