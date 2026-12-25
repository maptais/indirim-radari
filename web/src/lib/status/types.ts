import type {
  BrandCategoryType,
  BrandGroupId,
  BrandSlug,
} from "../brands";

export const STATUS_REVALIDATE_SECONDS = 60;
export const STATUS_EXPIRE_SECONDS = 300;

/**
 * `public.public_scrape_status` view'ından yalnızca güvenli özet sütunları seçilir.
 * Ham `scrape_runs` tablosu ve `error_detail` sütunu kesinlikle seçilmez;
 * `select('*')` kullanılmaz.
 */
export const PUBLIC_SCRAPE_STATUS_COLUMNS =
  "run_id,group_name,brand,status,started_at,finished_at,duration_ms,scraped_count,upserted_count,deactivated_count,events_created_count,budget_exhausted,error_code,active_product_count";

export const STATUS_PRODUCT_COUNT_COLUMN = "id";

export type ScrapeRunStatus =
  | "complete"
  | "partial"
  | "failed"
  | "no_data"
  | "disabled";

export type BrandStatusNoteTone = "neutral" | "warning" | "error";

export interface BrandStatusNote {
  tone: BrandStatusNoteTone;
  text: string;
  isCode: boolean;
}

export interface RawPublicScrapeStatusRow {
  run_id: string | null;
  group_name: string | null;
  brand: string;
  status: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  scraped_count: number | null;
  upserted_count: number | null;
  deactivated_count: number | null;
  events_created_count: number | null;
  budget_exhausted: boolean | null;
  error_code: string | null;
  active_product_count: number | string | null;
}

export interface BrandScrapeStatus {
  slug: BrandSlug;
  name: string;
  group: BrandGroupId;
  categoryType: BrandCategoryType;
  enabled: boolean;
  hasData: boolean;
  runId: string | null;
  status: ScrapeRunStatus;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  scrapedCount: number;
  upsertedCount: number;
  deactivatedCount: number;
  eventsCreatedCount: number;
  budgetExhausted: boolean;
  errorCode: string | null;
  errorLabel: string | null;
  activeProductCount: number;
}

export interface GroupScrapeStatusSummary {
  totalBrands: number;
  enabledBrands: number;
  disabledCount: number;
  completeCount: number;
  partialCount: number;
  failedCount: number;
  noDataCount: number;
  budgetExhaustedCount: number;
  activeProductCount: number;
  latestFinishedAt: string | null;
}

export interface GroupScrapeStatus {
  id: BrandGroupId;
  label: string;
  brands: BrandScrapeStatus[];
  summary: GroupScrapeStatusSummary;
}

export interface StatusCatalogSummary {
  totalActive: number;
  verifiedDiscountCount: number;
  criticalStockCount: number;
  discountedProductCount?: number;
  averageDiscountPercent?: number;
}

export interface StatusOverviewSummary {
  totalGroups: number;
  totalBrands: number;
  enabledBrands: number;
  disabledCount: number;
  completeCount: number;
  partialCount: number;
  onlineCount?: number;
  warningPartialCount?: number;
  failedCount: number;
  noDataCount: number;
  budgetExhaustedCount: number;
  latestFinishedAt: string | null;
}

export type SystemStatusErrorCode = "config_missing" | "fetch_failed";

export interface SystemStatusResult {
  ok: boolean;
  errorCode: SystemStatusErrorCode | null;
  errorMessage: string | null;
  fetchedAt: string;
  catalog: StatusCatalogSummary;
  summary: StatusOverviewSummary;
  groups: GroupScrapeStatus[];
}
