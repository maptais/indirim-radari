import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  doesProductMatchBucketSizes,
  expandSizeCandidatesForDbOverlap,
  hasAnyCategorizedSizes,
  resolveTargetSizesForBucket,
  type CategorizedSizePreferences,
  type ProductSizeBucket,
} from "../sizes";
import {
  buildPostgrestCategoryOrFilter,
  classifyProductSizeBucket,
  getCategoryFilterRule,
  matchesCategoryRuleInMemory,
} from "./categories";
import {
  escapeIlikePattern,
  normalizeCatalogQuery,
  sanitizeCatalogProduct,
} from "./sanitize";
import {
  CATALOG_STATS_COLUMNS,
  CATALOG_STATS_SAMPLE_RANGE_END,
  computeDiscountStatsFromRows,
} from "./stats";
import {
  PRODUCT_CARD_COLUMNS,
  PRODUCT_COUNT_COLUMN,
  type CatalogFilteredStats,
  type CatalogOverview,
  type CatalogPageResult,
  type CatalogProduct,
  type CatalogQuery,
  type CatalogSortOption,
  type RawProductRow,
} from "./types";

export interface CatalogPageSlice {
  rows: RawProductRow[];
  totalMatched: number;
  filteredStats?: CatalogFilteredStats;
}

function computeFilteredStatsFromRows(
  rows: ReadonlyArray<
    Pick<RawProductRow, "list_discount_rate" | "discount_rate" | "has_critical_stock">
  >
): CatalogFilteredStats {
  const {
    averageDiscountPercent,
    criticalStockCount,
    extraPriceDropCount,
  } = computeDiscountStatsFromRows(rows);
  return {
    averageDiscountPercent,
    criticalStockCount,
    extraPriceDropCount,
  };
}

export interface CatalogRepository {
  fetchPage(query: CatalogQuery): Promise<CatalogPageSlice>;
  fetchOverview(): Promise<CatalogOverview>;
}

function getCategorizedPrefsFromQuery(
  query: CatalogQuery
): CategorizedSizePreferences {
  return {
    clothingSizes: query.clothingSizes ?? [],
    outerwearSizes: query.outerwearSizes ?? [],
    pantsSizes: query.pantsSizes ?? [],
    shoeSizes: query.shoeSizes ?? [],
  };
}

function getExplicitSingleBucket(
  query: CatalogQuery
): ProductSizeBucket | null {
  if (query.categoryType === "shoes") return "shoes";
  if (query.categoryType === "bottoms") return "pants";
  if (query.categoryType === "tops") {
    if (query.subCategory === "coats" || query.subCategory === "jackets") {
      return "outerwear";
    }
    if (query.subCategory && query.subCategory !== "all") {
      return "tops";
    }
  }
  return null;
}

export function matchesCatalogSizeFilters(
  row: Pick<RawProductRow, "title" | "category_type" | "in_stock_sizes">,
  query: CatalogQuery
): boolean {
  const hasSingleSize = query.size !== "";
  const hasExplicitMultiSizes =
    !hasSingleSize && Boolean(query.sizes && query.sizes.length > 0);
  const categorizedPrefs = getCategorizedPrefsFromQuery(query);
  const hasCategorized =
    !hasSingleSize &&
    !hasExplicitMultiSizes &&
    hasAnyCategorizedSizes(categorizedPrefs);

  if (!hasSingleSize && !hasExplicitMultiSizes && !hasCategorized) {
    return true;
  }

  const bucket = classifyProductSizeBucket(row);

  if (hasSingleSize) {
    return doesProductMatchBucketSizes(row.in_stock_sizes, [query.size], bucket);
  }

  if (hasExplicitMultiSizes) {
    return doesProductMatchBucketSizes(
      row.in_stock_sizes,
      query.sizes ?? [],
      bucket
    );
  }

  const targetSizes = resolveTargetSizesForBucket(categorizedPrefs, bucket);
  if (targetSizes.length === 0) {
    return false;
  }
  return doesProductMatchBucketSizes(row.in_stock_sizes, targetSizes, bucket);
}

/**
 * Supabase `anon` salt-okunur katalog deposu.
 * - Yalnızca halka açık `anon` anahtarı kullanılır (RLS: `is_active = true`).
 * - `select('*')` asla kullanılmaz (`PRODUCT_CARD_COLUMNS` ve `PRODUCT_COUNT_COLUMN`).
 * - Tüm filtreler ve kararlı sıralama (`.order(..., { ascending: ... })`)
 *   sayfalama (`.range(from, to)`) öncesinde tüm katalog üzerinde uygulanır.
 */
export class SupabaseCatalogRepository implements CatalogRepository {
  private readonly client: SupabaseClient;

  constructor(supabaseUrl: string, supabaseAnonKey: string) {
    this.client = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }

  private buildFilteredSelectQuery(
    columns: string,
    query: CatalogQuery,
    options?: { count?: "exact"; head?: boolean }
  ) {
    let builder = this.client
      .from("products")
      .select(columns, options)
      .eq("is_active", true);

    if (query.gender !== "all") {
      builder = builder.eq("gender", query.gender);
    } else if (
      query.genders &&
      query.genders.length > 0 &&
      query.genders.length < 3
    ) {
      builder = builder.in("gender", query.genders);
    }

    if (query.brand !== "") {
      builder = builder.eq("brand", query.brand);
    } else if (query.brands && query.brands.length > 0) {
      builder = builder.in("brand", query.brands);
    }

    const categoryRule = getCategoryFilterRule(
      query.categoryType,
      query.subCategory
    );
    if (categoryRule) {
      builder = builder.in("category_type", [
        ...categoryRule.allowedCategoryTypes,
      ]);
      const orExpr = buildPostgrestCategoryOrFilter(categoryRule);
      if (orExpr) {
        builder = builder.or(orExpr);
      }
      for (const excludeKw of categoryRule.excludeKeywords) {
        builder = builder.not("title", "ilike", `%${excludeKw}%`);
      }
    }

    if (query.onlyDiscounted) {
      builder = builder.gt("discount_rate", 0);
    }

    if (query.minDiscount !== undefined) {
      builder = builder.or(
        `list_discount_rate.gte.${query.minDiscount},discount_rate.gte.${query.minDiscount}`
      );
    }

    if (query.minPrice !== undefined) {
      builder = builder.gte("current_price", query.minPrice);
    }

    if (query.maxPrice !== undefined) {
      builder = builder.lte("current_price", query.maxPrice);
    }

    if (query.onlyCritical) {
      builder = builder.eq("has_critical_stock", true);
    }

    if (query.q !== "") {
      const escaped = escapeIlikePattern(query.q);
      builder = builder.ilike("title", `%${escaped}%`);
    }

    return builder;
  }

  private buildBaseQuery(query: CatalogQuery) {
    let builder = this.buildFilteredSelectQuery(PRODUCT_CARD_COLUMNS, query, {
      count: "exact",
    });

    // Kararlı sıralama (her zaman `id ASC` eşitlik bozucusuyla biter)
    switch (query.sort) {
      case "newest":
        builder = builder
          .order("updated_at", { ascending: false })
          .order("list_discount_rate", { ascending: false })
          .order("discount_rate", { ascending: false })
          .order("id", { ascending: true });
        break;
      case "critical_first":
        builder = builder
          .order("has_critical_stock", { ascending: false })
          .order("list_discount_rate", { ascending: false })
          .order("discount_rate", { ascending: false })
          .order("updated_at", { ascending: false })
          .order("id", { ascending: true });
        break;
      case "price_asc":
        builder = builder
          .order("current_price", { ascending: true })
          .order("list_discount_rate", { ascending: false })
          .order("discount_rate", { ascending: false })
          .order("id", { ascending: true });
        break;
      case "price_desc":
        builder = builder
          .order("current_price", { ascending: false })
          .order("list_discount_rate", { ascending: false })
          .order("discount_rate", { ascending: false })
          .order("id", { ascending: true });
        break;
      case "discount_desc":
      default:
        builder = builder
          .order("list_discount_rate", { ascending: false })
          .order("discount_rate", { ascending: false })
          .order("updated_at", { ascending: false })
          .order("id", { ascending: true });
        break;
    }

    return builder;
  }

  private async fetchFilteredStatsForSingleQuery(
    query: CatalogQuery,
    sizeOverlapCandidates: string[] | null
  ): Promise<CatalogFilteredStats> {
    const buildFilteredBase = (columns: string, head: boolean) => {
      let q = this.buildFilteredSelectQuery(
        columns,
        query,
        head ? { count: "exact", head: true } : undefined
      );
      if (sizeOverlapCandidates && sizeOverlapCandidates.length > 0) {
        q = q.overlaps("in_stock_sizes", sizeOverlapCandidates);
      }
      return q;
    };

    const [criticalRes, extraDropRes, ratesRes] = await Promise.all([
      buildFilteredBase(PRODUCT_COUNT_COLUMN, true).eq("has_critical_stock", true),
      buildFilteredBase(PRODUCT_COUNT_COLUMN, true).gt("discount_rate", 0),
      buildFilteredBase(CATALOG_STATS_COLUMNS, false)
        .order("id", { ascending: true })
        .range(0, CATALOG_STATS_SAMPLE_RANGE_END),
    ]);

    const rateRows = (ratesRes.data ?? []) as unknown as Array<
      Pick<RawProductRow, "list_discount_rate" | "discount_rate" | "has_critical_stock">
    >;
    const sampleStats = computeFilteredStatsFromRows(rateRows);

    return {
      averageDiscountPercent: sampleStats.averageDiscountPercent,
      criticalStockCount: criticalRes.error
        ? sampleStats.criticalStockCount
        : (criticalRes.count ?? 0),
      extraPriceDropCount: extraDropRes.error
        ? sampleStats.extraPriceDropCount
        : (extraDropRes.count ?? 0),
    };
  }

  async fetchPage(query: CatalogQuery): Promise<CatalogPageSlice> {
    const explicitBucket = getExplicitSingleBucket(query);
    const categorizedPrefs = getCategorizedPrefsFromQuery(query);
    const hasExplicitMultiSizes =
      query.size === "" && Boolean(query.sizes && query.sizes.length > 0);
    const useCategorized =
      query.size === "" &&
      !hasExplicitMultiSizes &&
      hasAnyCategorizedSizes(categorizedPrefs);

    // Tek kova aktifken veya tek beden / eski düz liste filtresi varken doğrudan tek SQL sorgusu
    if (!useCategorized || explicitBucket !== null) {
      let builder = this.buildBaseQuery(query);
      let overlapCandidates: string[] | null = null;

      if (query.size !== "") {
        overlapCandidates = expandSizeCandidatesForDbOverlap(
          [query.size],
          explicitBucket ?? undefined
        );
        builder = builder.overlaps("in_stock_sizes", overlapCandidates);
      } else if (useCategorized && explicitBucket !== null) {
        const targetSizes = resolveTargetSizesForBucket(
          categorizedPrefs,
          explicitBucket
        );
        if (targetSizes.length === 0) {
          return {
            rows: [],
            totalMatched: 0,
            filteredStats: {
              averageDiscountPercent: 0,
              criticalStockCount: 0,
              extraPriceDropCount: 0,
            },
          };
        }
        overlapCandidates = expandSizeCandidatesForDbOverlap(
          targetSizes,
          explicitBucket
        );
        builder = builder.overlaps("in_stock_sizes", overlapCandidates);
      } else if (query.sizes && query.sizes.length > 0) {
        overlapCandidates = expandSizeCandidatesForDbOverlap(
          query.sizes,
          explicitBucket ?? undefined
        );
        builder = builder.overlaps("in_stock_sizes", overlapCandidates);
      }

      const from = (query.page - 1) * query.pageSize;
      const to = from + query.pageSize - 1;
      const [pageRes, filteredStats] = await Promise.all([
        builder.range(from, to),
        this.fetchFilteredStatsForSingleQuery(query, overlapCandidates),
      ]);
      const { data, count, error } = pageRes;

      if (error) {
        throw new Error(`CATALOG_QUERY_FAILED:${error.code ?? "UNKNOWN"}`);
      }

      return {
        rows: (data ?? []) as unknown as RawProductRow[],
        totalMatched: count ?? 0,
        filteredStats,
      };
    }

    // Kategoriye duyarlı çoklu beden sorgusu (Tümü veya Üst Giyim -> Hepsi):
    // 1) Veritabanında category_type + GIN overlaps ile geniş çaplı daraltma yap
    //    (ör. yalnızca pantolon bedeni varsa saf ayakkabı satırları hiç çekilmez).
    // 2) Kalan giyim/dış giyim/pantolon/mixed ayrımını kesin kova kurallarıyla uygula.
    const topsTarget = resolveTargetSizesForBucket(categorizedPrefs, "tops");
    const outerTarget = resolveTargetSizesForBucket(
      categorizedPrefs,
      "outerwear"
    );
    const pantsTarget = resolveTargetSizesForBucket(categorizedPrefs, "pants");
    const shoeTarget = resolveTargetSizesForBucket(categorizedPrefs, "shoes");

    const clothingCandidates = Array.from(
      new Set([
        ...expandSizeCandidatesForDbOverlap(topsTarget, "tops"),
        ...expandSizeCandidatesForDbOverlap(outerTarget, "outerwear"),
        ...expandSizeCandidatesForDbOverlap(pantsTarget, "pants"),
      ])
    );
    const shoeCandidates = expandSizeCandidatesForDbOverlap(
      shoeTarget,
      "shoes"
    );

    if (clothingCandidates.length === 0 && shoeCandidates.length === 0) {
      return { rows: [], totalMatched: 0 };
    }

    const CHUNK_SIZE = 200;
    const MAX_SCANNED_ROWS = 2000;
    const targetFrom = (query.page - 1) * query.pageSize;
    const matchedRows: RawProductRow[] = [];
    let offset = 0;

    while (offset < MAX_SCANNED_ROWS) {
      let builder = this.buildBaseQuery(query);

      if (shoeCandidates.length === 0) {
        builder = builder
          .in("category_type", ["clothing", "mixed"])
          .overlaps("in_stock_sizes", clothingCandidates);
      } else if (clothingCandidates.length === 0) {
        builder = builder
          .in("category_type", ["shoes", "mixed"])
          .overlaps("in_stock_sizes", shoeCandidates);
      } else {
        builder = builder.overlaps(
          "in_stock_sizes",
          Array.from(new Set([...clothingCandidates, ...shoeCandidates]))
        );
      }

      const { data, error } = await builder.range(
        offset,
        offset + CHUNK_SIZE - 1
      );
      if (error) {
        throw new Error(`CATALOG_QUERY_FAILED:${error.code ?? "UNKNOWN"}`);
      }

      const batch = (data ?? []) as unknown as RawProductRow[];
      for (const row of batch) {
        if (matchesCatalogSizeFilters(row, query)) {
          matchedRows.push(row);
        }
      }

      if (batch.length < CHUNK_SIZE) {
        break;
      }
      offset += CHUNK_SIZE;
    }

    return {
      rows: matchedRows.slice(targetFrom, targetFrom + query.pageSize),
      totalMatched: matchedRows.length,
      filteredStats: computeFilteredStatsFromRows(matchedRows),
    };
  }

  async fetchOverview(): Promise<CatalogOverview> {
    // 3 bağımsız sayım sorgusu `Promise.all` ile paralelleştirilir (satır aktarımı yok: head=true)
    const [totalRes, discountedRes, criticalRes] = await Promise.all([
      this.client
        .from("products")
        .select(PRODUCT_COUNT_COLUMN, { count: "exact", head: true })
        .eq("is_active", true),
      this.client
        .from("products")
        .select(PRODUCT_COUNT_COLUMN, { count: "exact", head: true })
        .eq("is_active", true)
        .gt("discount_rate", 0),
      this.client
        .from("products")
        .select(PRODUCT_COUNT_COLUMN, { count: "exact", head: true })
        .eq("is_active", true)
        .eq("has_critical_stock", true),
    ]);

    if (totalRes.error || discountedRes.error || criticalRes.error) {
      throw new Error("CATALOG_OVERVIEW_FAILED");
    }

    return {
      totalActive: totalRes.count ?? 0,
      verifiedDiscountCount: discountedRes.count ?? 0,
      criticalStockCount: criticalRes.count ?? 0,
    };
  }
}

export interface SyntheticProductRecord extends RawProductRow {
  is_active?: boolean;
}

function compareRows(
  a: RawProductRow,
  b: RawProductRow,
  sort: CatalogSortOption
): number {
  const aListDiscount = Number(a.list_discount_rate) || 0;
  const bListDiscount = Number(b.list_discount_rate) || 0;
  const aDiscount = Number(a.discount_rate) || 0;
  const bDiscount = Number(b.discount_rate) || 0;
  const aPrice = Number(a.current_price) || 0;
  const bPrice = Number(b.current_price) || 0;
  const aUpdated = Date.parse(a.updated_at) || 0;
  const bUpdated = Date.parse(b.updated_at) || 0;
  const aCritical = a.has_critical_stock ? 1 : 0;
  const bCritical = b.has_critical_stock ? 1 : 0;

  switch (sort) {
    case "newest": {
      if (bUpdated !== aUpdated) return bUpdated - aUpdated;
      if (bListDiscount !== aListDiscount) return bListDiscount - aListDiscount;
      if (bDiscount !== aDiscount) return bDiscount - aDiscount;
      return a.id.localeCompare(b.id, "en");
    }
    case "critical_first": {
      if (bCritical !== aCritical) return bCritical - aCritical;
      if (bListDiscount !== aListDiscount) return bListDiscount - aListDiscount;
      if (bDiscount !== aDiscount) return bDiscount - aDiscount;
      if (bUpdated !== aUpdated) return bUpdated - aUpdated;
      return a.id.localeCompare(b.id, "en");
    }
    case "price_asc": {
      if (aPrice !== bPrice) return aPrice - bPrice;
      if (bListDiscount !== aListDiscount) return bListDiscount - aListDiscount;
      if (bDiscount !== aDiscount) return bDiscount - aDiscount;
      return a.id.localeCompare(b.id, "en");
    }
    case "price_desc": {
      if (bPrice !== aPrice) return bPrice - aPrice;
      if (bListDiscount !== aListDiscount) return bListDiscount - aListDiscount;
      if (bDiscount !== aDiscount) return bDiscount - aDiscount;
      return a.id.localeCompare(b.id, "en");
    }
    case "discount_desc":
    default: {
      if (bListDiscount !== aListDiscount) return bListDiscount - aListDiscount;
      if (bDiscount !== aDiscount) return bDiscount - aDiscount;
      if (bUpdated !== aUpdated) return bUpdated - aUpdated;
      return a.id.localeCompare(b.id, "en");
    }
  }
}

/**
 * Ağsız deterministik testler (10.000+ ürün ölçeği dahil) için bellek içi depo.
 * PostgreSQL sorgu sırası ile birebir aynıdır:
 * 1) `is_active = true` ve tüm kullanıcı filtreleri tüm katalog üzerinde uygulanır
 * 2) Kararlı çok sütunlu sıralama uygulanır (`id ASC` eşitlik bozucusu dahil)
 * 3) Sayfalama dilimi (`.slice(from, to)`) en son uygulanır.
 */
export class InMemoryCatalogRepository implements CatalogRepository {
  private readonly rows: readonly SyntheticProductRecord[];
  public fetchPageCalls = 0;
  public fetchOverviewCalls = 0;

  constructor(rows: readonly SyntheticProductRecord[]) {
    this.rows = rows;
  }

  async fetchPage(query: CatalogQuery): Promise<CatalogPageSlice> {
    this.fetchPageCalls += 1;

    const normalizedQ = query.q.toLocaleLowerCase("tr-TR");
    const filtered = this.rows.filter((row) => {
      if (row.is_active === false) return false;
      if (query.gender !== "all") {
        if (row.gender !== query.gender) return false;
      } else if (
        query.genders &&
        query.genders.length > 0 &&
        query.genders.length < 3
      ) {
        if (!query.genders.includes(row.gender as never)) return false;
      }
      if (query.brand !== "") {
        if (row.brand !== query.brand) return false;
      } else if (query.brands && query.brands.length > 0) {
        if (!query.brands.includes(row.brand as never)) return false;
      }
      if (
        !matchesCategoryRuleInMemory(
          row,
          query.categoryType,
          query.subCategory
        )
      ) {
        return false;
      }
      if (!matchesCatalogSizeFilters(row, query)) {
        return false;
      }
      if (query.onlyDiscounted && !(Number(row.discount_rate) > 0)) {
        return false;
      }
      if (query.minDiscount !== undefined) {
        const effectiveRate = Math.max(
          Number(row.list_discount_rate) || 0,
          Number(row.discount_rate) || 0
        );
        if (effectiveRate < query.minDiscount) return false;
      }
      if (
        query.minPrice !== undefined &&
        Number(row.current_price) < query.minPrice
      ) {
        return false;
      }
      if (
        query.maxPrice !== undefined &&
        Number(row.current_price) > query.maxPrice
      ) {
        return false;
      }
      if (query.onlyCritical && row.has_critical_stock !== true) {
        return false;
      }
      if (normalizedQ !== "") {
        const titleLower = row.title.toLocaleLowerCase("tr-TR");
        if (!titleLower.includes(normalizedQ)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => compareRows(a, b, query.sort));

    const from = (query.page - 1) * query.pageSize;
    const pageRows = filtered.slice(from, from + query.pageSize);

    return {
      rows: pageRows,
      totalMatched: filtered.length,
      filteredStats: computeFilteredStatsFromRows(filtered),
    };
  }

  async fetchOverview(): Promise<CatalogOverview> {
    this.fetchOverviewCalls += 1;

    let totalActive = 0;
    let verifiedDiscountCount = 0;
    let criticalStockCount = 0;

    for (const row of this.rows) {
      if (row.is_active === false) continue;
      totalActive += 1;
      if (Number(row.discount_rate) > 0) verifiedDiscountCount += 1;
      if (row.has_critical_stock === true) criticalStockCount += 1;
    }

    return {
      totalActive,
      verifiedDiscountCount,
      criticalStockCount,
    };
  }
}

export function createConfigMissingResult(
  query: CatalogQuery
): CatalogPageResult {
  return {
    ok: false,
    errorCode: "config_missing",
    errorMessage:
      "Katalog bağlantısı henüz yapılandırılmadı. Ortam değişkenleri tanımlandıktan sonra tekrar deneyebilirsiniz.",
    items: [],
    totalMatched: 0,
    page: query.page,
    pageSize: query.pageSize,
    totalPages: 0,
    overview: {
      totalActive: 0,
      verifiedDiscountCount: 0,
      criticalStockCount: 0,
    },
    filteredStats: {
      averageDiscountPercent: 0,
      criticalStockCount: 0,
      extraPriceDropCount: 0,
    },
    appliedQuery: query,
  };
}

export function createFetchFailedResult(
  query: CatalogQuery
): CatalogPageResult {
  return {
    ok: false,
    errorCode: "fetch_failed",
    errorMessage:
      "Katalog verileri şu anda alınamadı. Bağlantınızı kontrol edip tekrar deneyin.",
    items: [],
    totalMatched: 0,
    page: query.page,
    pageSize: query.pageSize,
    totalPages: 0,
    overview: {
      totalActive: 0,
      verifiedDiscountCount: 0,
      criticalStockCount: 0,
    },
    filteredStats: {
      averageDiscountPercent: 0,
      criticalStockCount: 0,
      extraPriceDropCount: 0,
    },
    appliedQuery: query,
  };
}

/**
 * Bağımsız sayfa sorgusu ile genel katalog özetini `Promise.all` ile
 * paralel çalıştırır ve tüm satırları güvenlik/doğrulama katmanından geçirir.
 */
export async function executeCatalogQuery(
  repo: CatalogRepository,
  rawQuery?: Partial<CatalogQuery> | Record<string, unknown> | URLSearchParams
): Promise<CatalogPageResult> {
  const query = normalizeCatalogQuery(rawQuery);

  try {
    const [pageSlice, overview] = await Promise.all([
      repo.fetchPage(query),
      repo.fetchOverview(),
    ]);

    const items: CatalogProduct[] = [];
    for (const row of pageSlice.rows) {
      const sanitized = sanitizeCatalogProduct(row);
      if (sanitized) {
        items.push(sanitized);
      }
    }

    const totalPages =
      pageSlice.totalMatched === 0
        ? 0
        : Math.ceil(pageSlice.totalMatched / query.pageSize);

    const filteredStats =
      pageSlice.filteredStats ?? computeFilteredStatsFromRows(pageSlice.rows);

    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      items,
      totalMatched: pageSlice.totalMatched,
      page: query.page,
      pageSize: query.pageSize,
      totalPages,
      overview,
      filteredStats,
      appliedQuery: query,
    };
  } catch {
    return createFetchFailedResult(query);
  }
}
