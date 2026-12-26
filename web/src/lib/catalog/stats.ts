import type { CatalogFilteredStats, RawProductRow } from "./types";

/**
 * `/` ve `/status` sayfalarında ortalama indirim ve stok özetinin aynı
 * deterministik örneklem üzerinden hesaplanması için ortak sabitler.
 * `products.id` UUIDv4 olduğundan `id ASC` sıralaması tüm markalar arasında
 * yansız ve deterministik bir örneklem üretir.
 */
export const CATALOG_STATS_COLUMNS =
  "list_discount_rate,discount_rate,has_critical_stock";

export const CATALOG_STATS_SAMPLE_RANGE_END = 999;

export type DiscountRateRow = Pick<
  RawProductRow,
  "list_discount_rate" | "discount_rate"
> & {
  has_critical_stock?: boolean | null;
};

export interface DiscountSampleStats extends CatalogFilteredStats {
  discountedSampleCount: number;
}

export function computeDiscountStatsFromRows(
  rows: ReadonlyArray<DiscountRateRow>
): DiscountSampleStats {
  let discountSum = 0;
  let discountedSampleCount = 0;
  let criticalStockCount = 0;
  let extraPriceDropCount = 0;

  for (const row of rows) {
    const listRate = Number(row.list_discount_rate) || 0;
    const dropRate = Number(row.discount_rate) || 0;
    const effective = listRate > 0 ? listRate : dropRate;
    if (effective > 0) {
      discountSum += effective;
      discountedSampleCount += 1;
    }
    if (dropRate > 0) {
      extraPriceDropCount += 1;
    }
    if (row.has_critical_stock === true) {
      criticalStockCount += 1;
    }
  }

  return {
    averageDiscountPercent:
      discountedSampleCount > 0
        ? Math.round(discountSum / discountedSampleCount)
        : 0,
    criticalStockCount,
    extraPriceDropCount,
    discountedSampleCount,
  };
}
