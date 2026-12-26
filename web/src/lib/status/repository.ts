import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  BRAND_BY_SLUG,
  BRAND_CATALOG,
  BRAND_GROUPS,
  VALID_BRAND_SET,
  type BrandSlug,
} from "../brands";
import {
  CATALOG_STATS_COLUMNS,
  CATALOG_STATS_SAMPLE_RANGE_END,
  computeDiscountStatsFromRows,
  type DiscountRateRow,
} from "../catalog/stats";
import { parseUtcIsoDate } from "./format";
import {
  PUBLIC_SCRAPE_STATUS_COLUMNS,
  STATUS_PRODUCT_COUNT_COLUMN,
  type BrandScrapeStatus,
  type BrandStatusNote,
  type GroupScrapeStatus,
  type RawPublicScrapeStatusRow,
  type ScrapeRunStatus,
  type StatusCatalogSummary,
  type StatusOverviewSummary,
  type SystemStatusResult,
} from "./types";

export interface StatusRepository {
  fetchScrapeStatusRows(): Promise<RawPublicScrapeStatusRow[]>;
  fetchCatalogSummary(): Promise<StatusCatalogSummary>;
}

const SAFE_ERROR_CODE_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

const SAFE_ERROR_CODE_LABELS: Readonly<Record<string, string>> = {
  TIMEOUT: "İstek zaman aşımına uğradı",
  BUDGET_EXHAUSTED: "210 sn tarama bütçesi doldu",
  SOFT_BUDGET_EXHAUSTED: "210 sn tarama bütçesi doldu",
  SCRAPE_TRUNCATED: "Katalog sınırı aktif · Güncel veri korundu",
  NO_ACTIVE_DISCOUNTS: "Aktif indirim bulunamadı · Takip sürüyor",
  EXCESSIVE_DEACTIVATION_DROP: "Ani düşüş koruması aktif · Mevcut veri korundu",
  EMPTY_SCRAPE_RESULT: "Tarama geçerli ürün döndürmedi",
  ANTI_BOT_CHALLENGE: "Kaynak site anti-bot doğrulaması döndürdü",
  JSON_DECODE_ERROR: "Kaynak veri biçimi beklenenden farklı",
  HTTP_403: "Kaynak site geçici erişim kısıtı döndürdü (HTTP 403)",
  HTTP_404: "Kaynak uç nokta bulunamadı (HTTP 404)",
  HTTP_429: "Kaynak site oran sınırı uyguladı (HTTP 429)",
  HTTP_5XX: "Kaynak site geçici sunucu hatası döndürdü",
  NETWORK_ERROR: "Kaynak siteye ağ bağlantısı kurulamadı",
  PARSE_ERROR: "Kaynak veri biçimi beklenenden farklı",
  SCRAPER_ERROR: "Tarama sırasında beklenmeyen hata oluştu",
  EMPTY_RESULT: "Tarama geçerli ürün döndürmedi",
};

function toNonNegativeInt(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return 0;
  }
  return Math.trunc(num);
}

function toOptionalDurationMs(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return null;
  }
  return Math.trunc(num);
}

function normalizeIsoTimestamp(value: unknown): string | null {
  const parsed = parseUtcIsoDate(typeof value === "string" ? value : null);
  return parsed ? parsed.toISOString() : null;
}

function normalizeStatus(
  value: unknown
): Exclude<ScrapeRunStatus, "no_data" | "disabled"> {
  if (value === "complete" || value === "partial" || value === "failed") {
    return value;
  }
  return "failed";
}

/**
 * Yalnızca kısa, güvenli hata kodlarını kabul eder.
 * Çok satırlı içerik, boşluklu mesaj veya stack trace parçaları kesinlikle düşürülür.
 */
export function sanitizeSafeErrorCode(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_ERROR_CODE_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function getSafeErrorCodeLabel(code: string | null): string | null {
  if (!code) {
    return null;
  }
  const upper = code.toUpperCase();
  if (upper in SAFE_ERROR_CODE_LABELS) {
    return SAFE_ERROR_CODE_LABELS[upper];
  }
  if (upper.startsWith("HTTP_5")) {
    return SAFE_ERROR_CODE_LABELS.HTTP_5XX;
  }
  if (upper.includes("TIMEOUT")) {
    return SAFE_ERROR_CODE_LABELS.TIMEOUT;
  }
  if (upper.includes("BUDGET")) {
    return SAFE_ERROR_CODE_LABELS.BUDGET_EXHAUSTED;
  }
  return `Güvenli hata kodu: ${code}`;
}

/**
 * `/status` satırındaki alt bilgi notunun tonunu ve metnini belirler:
 * - `neutral`: pasif markalar ve kasıtlı katalog/sayfa sınırı (`SCRAPE_TRUNCATED`)
 * - `warning`: ürün çekilmiş yumuşak bütçe dolumu (`SOFT_BUDGET_EXHAUSTED`) veya ani düşüş koruması
 * - `error`: yalnızca gerçek hatalar (`status === "failed"`, `HTTP_4xx/5xx`, `EMPTY_SCRAPE_RESULT`,
 *   `ANTI_BOT_CHALLENGE` vb.)
 */
/**
 * Markanın `/status` sunumunda yeşil `Çevrimiçi` olarak gösterilip gösterilmeyeceğini belirler:
 * - `complete` taramalar,
 * - Bilinçli katalog sınırında (`SCRAPE_TRUNCATED`) ürün çekerek hatasız tamamlanan taramalar,
 * - Aktif indirimi bulunmayan ancak hatasız taranan markalar (`NO_ACTIVE_DISCOUNTS`).
 */
export function isHealthyOnlineBrandStatus(
  brand: Pick<
    BrandScrapeStatus,
    "enabled" | "status" | "budgetExhausted" | "errorCode" | "scrapedCount" | "activeProductCount"
  >
): boolean {
  if (!brand.enabled || brand.status === "disabled") {
    return false;
  }
  if (brand.status === "complete") {
    return true;
  }
  if (brand.status !== "partial" || brand.budgetExhausted) {
    return false;
  }
  const upperCode = brand.errorCode ? brand.errorCode.toUpperCase() : "";
  if (
    upperCode === "SCRAPE_TRUNCATED" &&
    (brand.scrapedCount > 0 || brand.activeProductCount > 0)
  ) {
    return true;
  }
  if (upperCode === "NO_ACTIVE_DISCOUNTS") {
    return true;
  }
  return false;
}

export function resolveBrandStatusNote(
  brand: Pick<
    BrandScrapeStatus,
    | "enabled"
    | "status"
    | "budgetExhausted"
    | "errorCode"
    | "errorLabel"
    | "scrapedCount"
    | "activeProductCount"
  >
): BrandStatusNote | null {
  if (!brand.enabled || brand.status === "disabled") {
    return {
      tone: "neutral",
      text: "Tarama kapsamı dışında bırakıldı (pasif)",
      isCode: false,
    };
  }

  const upperCode = brand.errorCode ? brand.errorCode.toUpperCase() : null;
  const hasProducts = brand.scrapedCount > 0 || brand.activeProductCount > 0;

  if (brand.status !== "failed" && upperCode === "SCRAPE_TRUNCATED") {
    return {
      tone: "neutral",
      text: "Katalog sınırı aktif · Güncel veri korundu",
      isCode: false,
    };
  }

  if (brand.status !== "failed" && upperCode === "NO_ACTIVE_DISCOUNTS") {
    if (brand.activeProductCount > 0) {
      return {
        tone: "neutral",
        text: "Son taramada yeni indirim bulunamadı · Mevcut indeks korundu",
        isCode: false,
      };
    }
    return {
      tone: "neutral",
      text: "Aktif indirim bulunamadı · Takip sürüyor",
      isCode: false,
    };
  }

  const isSoftBudget =
    brand.budgetExhausted ||
    upperCode === "SOFT_BUDGET_EXHAUSTED" ||
    upperCode === "BUDGET_EXHAUSTED";

  if (brand.status !== "failed" && isSoftBudget) {
    if (hasProducts) {
      return {
        tone: "warning",
        text: "210 sn tarama bütçesi doldu · Kısmi veri korundu",
        isCode: false,
      };
    }
    return {
      tone: "error",
      text: brand.errorCode
        ? `${brand.errorCode}${brand.errorLabel ? ` · ${brand.errorLabel}` : ""}`
        : "210 sn tarama bütçesi doldu",
      isCode: Boolean(brand.errorCode),
    };
  }

  if (
    brand.status !== "failed" &&
    upperCode === "EXCESSIVE_DEACTIVATION_DROP" &&
    hasProducts
  ) {
    return {
      tone: "warning",
      text: "Ani düşüş koruması aktif · Mevcut veri korundu",
      isCode: false,
    };
  }

  if (brand.errorCode) {
    return {
      tone: "error",
      text: brand.errorLabel
        ? `${brand.errorCode} · ${brand.errorLabel}`
        : brand.errorCode,
      isCode: true,
    };
  }

  if (brand.status === "failed") {
    return {
      tone: "error",
      text: "Tarama başarısız oldu",
      isCode: false,
    };
  }

  return null;
}

function pickLatestIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

/**
 * `public_scrape_status` satırlarını tek kaynak `BRAND_GROUPS` (5 grup) ve
 * `BRAND_CATALOG` (20 marka) sırasıyla gruplar.
 * Henüz tarama kaydı bulunmayan markalar `status: "no_data"` ile güvenli şekilde doldurulur.
 * Ham hata ayrıntıları veya bilinmeyen alanlar kesinlikle çıktıya taşınmaz.
 */
export function buildBrandGroupStatuses(
  rawRows: readonly RawPublicScrapeStatusRow[]
): {
  groups: GroupScrapeStatus[];
  summary: StatusOverviewSummary;
} {
  const rowByBrand = new Map<BrandSlug, RawPublicScrapeStatusRow>();

  for (const row of rawRows) {
    if (!row || typeof row.brand !== "string") {
      continue;
    }
    const slug = row.brand.trim().toLowerCase();
    if (!VALID_BRAND_SET.has(slug)) {
      continue;
    }
    const brandSlug = slug as BrandSlug;
    const existing = rowByBrand.get(brandSlug);
    if (!existing) {
      rowByBrand.set(brandSlug, row);
      continue;
    }
    const existingTs = Date.parse(existing.finished_at ?? "") || 0;
    const nextTs = Date.parse(row.finished_at ?? "") || 0;
    if (nextTs >= existingTs) {
      rowByBrand.set(brandSlug, row);
    }
  }

  let enabledBrands = 0;
  let disabledCount = 0;
  let completeCount = 0;
  let partialCount = 0;
  let onlineCount = 0;
  let warningPartialCount = 0;
  let failedCount = 0;
  let noDataCount = 0;
  let budgetExhaustedCount = 0;
  let latestFinishedAt: string | null = null;

  const groups: GroupScrapeStatus[] = BRAND_GROUPS.map((group) => {
    let groupEnabledBrands = 0;
    let groupDisabled = 0;
    let groupComplete = 0;
    let groupPartial = 0;
    let groupFailed = 0;
    let groupNoData = 0;
    let groupBudgetExhausted = 0;
    let groupActiveProducts = 0;
    let groupLatestFinishedAt: string | null = null;

    const brands: BrandScrapeStatus[] = group.brands.map((slug) => {
      const meta = BRAND_BY_SLUG[slug];
      const row = rowByBrand.get(slug);

      if (!meta.enabled) {
        groupDisabled += 1;
        disabledCount += 1;
        const activeProductCount = row ? toNonNegativeInt(row.active_product_count) : 0;
        groupActiveProducts += activeProductCount;
        return {
          slug: meta.slug,
          name: meta.name,
          group: meta.group,
          categoryType: meta.categoryType,
          enabled: false,
          hasData: Boolean(row),
          runId:
            row && typeof row.run_id === "string" && row.run_id.trim()
              ? row.run_id.trim()
              : null,
          status: "disabled",
          startedAt: row ? normalizeIsoTimestamp(row.started_at) : null,
          finishedAt: row ? normalizeIsoTimestamp(row.finished_at) : null,
          durationMs: row ? toOptionalDurationMs(row.duration_ms) : null,
          scrapedCount: row ? toNonNegativeInt(row.scraped_count) : 0,
          upsertedCount: row ? toNonNegativeInt(row.upserted_count) : 0,
          deactivatedCount: row ? toNonNegativeInt(row.deactivated_count) : 0,
          eventsCreatedCount: row ? toNonNegativeInt(row.events_created_count) : 0,
          budgetExhausted: false,
          errorCode: null,
          errorLabel: null,
          activeProductCount,
        };
      }

      groupEnabledBrands += 1;
      enabledBrands += 1;

      if (!row) {
        groupNoData += 1;
        noDataCount += 1;
        return {
          slug: meta.slug,
          name: meta.name,
          group: meta.group,
          categoryType: meta.categoryType,
          enabled: true,
          hasData: false,
          runId: null,
          status: "no_data",
          startedAt: null,
          finishedAt: null,
          durationMs: null,
          scrapedCount: 0,
          upsertedCount: 0,
          deactivatedCount: 0,
          eventsCreatedCount: 0,
          budgetExhausted: false,
          errorCode: null,
          errorLabel: null,
          activeProductCount: 0,
        };
      }

      const status = normalizeStatus(row.status);
      const startedAt = normalizeIsoTimestamp(row.started_at);
      const finishedAt = normalizeIsoTimestamp(row.finished_at);
      const activeProductCount = toNonNegativeInt(row.active_product_count);
      const budgetExhausted = row.budget_exhausted === true;
      const safeErrorCode = sanitizeSafeErrorCode(row.error_code);

      const scrapedCount = toNonNegativeInt(row.scraped_count);

      if (status === "complete") {
        groupComplete += 1;
        completeCount += 1;
        onlineCount += 1;
      } else if (status === "partial") {
        groupPartial += 1;
        partialCount += 1;
        if (
          isHealthyOnlineBrandStatus({
            enabled: true,
            status,
            budgetExhausted,
            errorCode: safeErrorCode,
            scrapedCount,
            activeProductCount,
          })
        ) {
          onlineCount += 1;
        } else {
          warningPartialCount += 1;
        }
      } else {
        groupFailed += 1;
        failedCount += 1;
      }

      if (budgetExhausted) {
        groupBudgetExhausted += 1;
        budgetExhaustedCount += 1;
      }

      groupActiveProducts += activeProductCount;
      groupLatestFinishedAt = pickLatestIso(groupLatestFinishedAt, finishedAt);
      latestFinishedAt = pickLatestIso(latestFinishedAt, finishedAt);

      return {
        slug: meta.slug,
        name: meta.name,
        group: meta.group,
        categoryType: meta.categoryType,
        enabled: true,
        hasData: true,
        runId: typeof row.run_id === "string" && row.run_id.trim() ? row.run_id.trim() : null,
        status,
        startedAt,
        finishedAt,
        durationMs: toOptionalDurationMs(row.duration_ms),
        scrapedCount,
        upsertedCount: toNonNegativeInt(row.upserted_count),
        deactivatedCount: toNonNegativeInt(row.deactivated_count),
        eventsCreatedCount: toNonNegativeInt(row.events_created_count),
        budgetExhausted,
        errorCode: safeErrorCode,
        errorLabel: getSafeErrorCodeLabel(safeErrorCode),
        activeProductCount,
      };
    });

    return {
      id: group.id,
      label: group.label,
      brands,
      summary: {
        totalBrands: brands.length,
        enabledBrands: groupEnabledBrands,
        disabledCount: groupDisabled,
        completeCount: groupComplete,
        partialCount: groupPartial,
        failedCount: groupFailed,
        noDataCount: groupNoData,
        budgetExhaustedCount: groupBudgetExhausted,
        activeProductCount: groupActiveProducts,
        latestFinishedAt: groupLatestFinishedAt,
      },
    };
  });

  return {
    groups,
    summary: {
      totalGroups: BRAND_GROUPS.length,
      totalBrands: BRAND_CATALOG.length,
      enabledBrands,
      disabledCount,
      completeCount,
      partialCount,
      onlineCount,
      warningPartialCount,
      failedCount,
      noDataCount,
      budgetExhaustedCount,
      latestFinishedAt,
    },
  };
}

/**
 * Supabase `anon` salt-okunur sistem durumu deposu.
 * - Yalnızca güvenli `public_scrape_status` view'ı ve `products` sayım sorgularını okur.
 * - Ham tarama tablosu ve ham hata ayrıntıları asla sorgulanmaz.
 * - `select('*')` kullanılmaz.
 */
export class SupabaseStatusRepository implements StatusRepository {
  private readonly client: SupabaseClient;

  constructor(supabaseUrl: string, supabaseAnonKey: string) {
    this.client = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }

  async fetchScrapeStatusRows(): Promise<RawPublicScrapeStatusRow[]> {
    const { data, error } = await this.client
      .from("public_scrape_status")
      .select(PUBLIC_SCRAPE_STATUS_COLUMNS);

    if (error) {
      throw new Error(`STATUS_VIEW_QUERY_FAILED:${error.code ?? "UNKNOWN"}`);
    }

    return (data ?? []) as unknown as RawPublicScrapeStatusRow[];
  }

  async fetchCatalogSummary(): Promise<StatusCatalogSummary> {
    const [totalRes, verifiedRes, activeDiscountedRes, criticalRes, ratesRes] =
      await Promise.all([
        this.client
          .from("products")
          .select(STATUS_PRODUCT_COUNT_COLUMN, { count: "exact", head: true })
          .eq("is_active", true),
        this.client
          .from("products")
          .select(STATUS_PRODUCT_COUNT_COLUMN, { count: "exact", head: true })
          .eq("is_active", true)
          .gt("discount_rate", 0),
        this.client
          .from("products")
          .select(STATUS_PRODUCT_COUNT_COLUMN, { count: "exact", head: true })
          .eq("is_active", true)
          .or("list_discount_rate.gt.0,discount_rate.gt.0"),
        this.client
          .from("products")
          .select(STATUS_PRODUCT_COUNT_COLUMN, { count: "exact", head: true })
          .eq("is_active", true)
          .eq("has_critical_stock", true),
        this.client
          .from("products")
          .select(CATALOG_STATS_COLUMNS)
          .eq("is_active", true)
          .order("id", { ascending: true })
          .range(0, CATALOG_STATS_SAMPLE_RANGE_END),
      ]);

    if (totalRes.error || verifiedRes.error || criticalRes.error) {
      throw new Error("STATUS_CATALOG_SUMMARY_FAILED");
    }

    const rateRows = (ratesRes.data ?? []) as unknown as DiscountRateRow[];
    const sampleStats = computeDiscountStatsFromRows(rateRows);

    const totalActive = totalRes.count ?? 0;
    const discountedProductCount = activeDiscountedRes.error
      ? totalActive
      : (activeDiscountedRes.count ?? 0);

    return {
      totalActive,
      verifiedDiscountCount: verifiedRes.count ?? 0,
      criticalStockCount: criticalRes.count ?? 0,
      discountedProductCount,
      averageDiscountPercent: sampleStats.averageDiscountPercent,
    };
  }
}

/** Ağsız deterministik testler için bellek içi sistem durumu deposu. */
export class InMemoryStatusRepository implements StatusRepository {
  private readonly rows: readonly RawPublicScrapeStatusRow[];
  private readonly catalogSummary: StatusCatalogSummary;
  public statusCalls = 0;
  public summaryCalls = 0;

  constructor(
    rows: readonly RawPublicScrapeStatusRow[],
    catalogSummary: StatusCatalogSummary = {
      totalActive: 0,
      verifiedDiscountCount: 0,
      criticalStockCount: 0,
    }
  ) {
    this.rows = rows;
    this.catalogSummary = catalogSummary;
  }

  async fetchScrapeStatusRows(): Promise<RawPublicScrapeStatusRow[]> {
    this.statusCalls += 1;
    return [...this.rows];
  }

  async fetchCatalogSummary(): Promise<StatusCatalogSummary> {
    this.summaryCalls += 1;
    return { ...this.catalogSummary };
  }
}

export function createStatusConfigMissingResult(
  now: Date = new Date()
): SystemStatusResult {
  const { groups, summary } = buildBrandGroupStatuses([]);
  return {
    ok: false,
    errorCode: "config_missing",
    errorMessage:
      "Sistem durumu bağlantısı henüz yapılandırılmadı. Ortam değişkenleri tanımlandıktan sonra tekrar deneyebilirsiniz.",
    fetchedAt: now.toISOString(),
    catalog: {
      totalActive: 0,
      verifiedDiscountCount: 0,
      criticalStockCount: 0,
    },
    summary,
    groups,
  };
}

export function createStatusFetchFailedResult(
  now: Date = new Date()
): SystemStatusResult {
  const { groups, summary } = buildBrandGroupStatuses([]);
  return {
    ok: false,
    errorCode: "fetch_failed",
    errorMessage:
      "Sistem durumu verileri şu anda alınamadı. Bağlantınızı kontrol edip tekrar deneyin.",
    fetchedAt: now.toISOString(),
    catalog: {
      totalActive: 0,
      verifiedDiscountCount: 0,
      criticalStockCount: 0,
    },
    summary,
    groups,
  };
}

/**
 * Bağımsız `public_scrape_status` sorgusu ile özet ürün istatistiklerini
 * `Promise.all` ile paralel çalıştırır.
 */
export async function executeStatusQuery(
  repo: StatusRepository,
  now: () => Date = () => new Date()
): Promise<SystemStatusResult> {
  const snapshotDate = now();

  try {
    const [rawRows, catalog] = await Promise.all([
      repo.fetchScrapeStatusRows(),
      repo.fetchCatalogSummary(),
    ]);

    const { groups, summary } = buildBrandGroupStatuses(rawRows);

    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      fetchedAt: snapshotDate.toISOString(),
      catalog,
      summary,
      groups,
    };
  } catch {
    return createStatusFetchFailedResult(snapshotDate);
  }
}
