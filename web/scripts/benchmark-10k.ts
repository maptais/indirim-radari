import os from "node:os";
import { performance } from "node:perf_hooks";
import { ADULT_GENDERS, VALID_BRAND_SLUGS } from "../src/lib/brands";
import {
  executeCatalogQuery,
  InMemoryCatalogRepository,
  type SyntheticProductRecord,
} from "../src/lib/catalog/repository";
import type { CatalogQuery } from "../src/lib/catalog/types";

const ACTIVE_PRODUCT_COUNT = 10_500;
const INACTIVE_PRODUCT_COUNT = 150;
const REPETITIONS = 20;
const TARGET_P95_MS = 500;

interface LatencyStats {
  name: string;
  repetitions: number;
  coldMs: number;
  minMs: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  avgMs: number;
  matchedCount: number;
  returnedCount: number;
  passP95: boolean;
}

function generateSyntheticDataset(
  activeCount: number,
  inactiveCount: number
): SyntheticProductRecord[] {
  const rows: SyntheticProductRecord[] = [];
  const baseTimeMs = Date.parse("2026-12-15T18:00:00.000Z");

  const clothingTitles = [
    "Keten Oversize Blazer Ceket",
    "Pamuklu Poplin Gömlek",
    "Yüksek Bel Straight Jean",
    "Triko Bisiklet Yaka Kazak",
    "Su İtici Trençkot",
  ];
  const shoeTitles = [
    "Retro Koşu Sneaker",
    "Deri Günlük Spor Ayakkabı",
    "Trail Outdoor Koşu Ayakkabısı",
    "Klasik Kort Sneaker",
  ];

  for (let i = 0; i < activeCount; i += 1) {
    const brand = VALID_BRAND_SLUGS[i % VALID_BRAND_SLUGS.length];
    const gender = ADULT_GENDERS[Math.floor(i / 20) % ADULT_GENDERS.length];
    const isShoes = i % 20 >= 14;
    const titlePool = isShoes ? shoeTitles : clothingTitles;
    const title = `${titlePool[i % titlePool.length]} #${i + 1}`;
    const discountRate = i % 2 === 0 ? 10 + (i % 55) : 0;
    const currentPrice = 450 + (i % 2400);
    const prevVerifiedPrice =
      discountRate > 0
        ? Number((currentPrice / (1 - discountRate / 100)).toFixed(2))
        : null;
    const hasCritical = i % 7 === 0;
    const inStockSizes = isShoes
      ? i % 2 === 0
        ? ["40", "41", "42", "43"]
        : ["38", "39", "42", "44"]
      : i % 2 === 0
        ? ["XS", "S", "M", "L"]
        : ["S", "M", "L", "XL"];
    const criticalSizes = hasCritical ? [inStockSizes[0]] : [];

    rows.push({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      brand,
      title,
      gender,
      category_type: isShoes ? "shoes" : "clothing",
      product_url: `https://example.com/${brand}/product-${i + 1}`,
      image_url: `https://cdn.example.com/${brand}/img-${i + 1}.jpg`,
      currency: "TRY",
      list_price: currentPrice + 350,
      current_price: currentPrice,
      prev_verified_price: prevVerifiedPrice,
      discount_rate: discountRate,
      list_discount_rate: 25,
      in_stock_sizes: inStockSizes,
      critical_sizes: criticalSizes,
      has_critical_stock: hasCritical,
      updated_at: new Date(baseTimeMs - (i % 1440) * 60_000).toISOString(),
      is_active: true,
    });
  }

  for (let i = 0; i < inactiveCount; i += 1) {
    rows.push({
      id: `00000000-0000-4000-7000-${String(i + 1).padStart(12, "0")}`,
      brand: "zara",
      title: `Pasif Arşiv Ürünü #${i + 1}`,
      gender: "women",
      category_type: "clothing",
      product_url: `https://example.com/zara/inactive-${i + 1}`,
      image_url: null,
      currency: "TRY",
      list_price: 4000,
      current_price: 200,
      prev_verified_price: 2000,
      discount_rate: 90,
      list_discount_rate: 95,
      in_stock_sizes: ["M", "42"],
      critical_sizes: ["M"],
      has_critical_stock: true,
      updated_at: new Date(baseTimeMs + 60_000).toISOString(),
      is_active: false,
    });
  }

  return rows;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  const bounded = Math.max(0, Math.min(sorted.length - 1, idx));
  return sorted[bounded];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

async function measureScenario(
  name: string,
  repo: InMemoryCatalogRepository,
  query: Partial<CatalogQuery>
): Promise<LatencyStats> {
  const samples: number[] = [];
  let matchedCount = 0;
  let returnedCount = 0;

  for (let i = 0; i < REPETITIONS; i += 1) {
    const start = performance.now();
    const result = await executeCatalogQuery(repo, query);
    const elapsed = performance.now() - start;

    if (!result.ok) {
      throw new Error(`Senaryo başarısız (${name}): ${result.errorCode}`);
    }
    if (result.overview.totalActive !== ACTIVE_PRODUCT_COUNT) {
      throw new Error(
        `Beklenen aktif ürün sayısı ${ACTIVE_PRODUCT_COUNT}, bulunan ${result.overview.totalActive}`
      );
    }
    if (result.items.length > (query.pageSize ?? 24)) {
      throw new Error(`Sayfa boyutu aşıldı (${name})`);
    }

    samples.push(elapsed);
    matchedCount = result.totalMatched;
    returnedCount = result.items.length;
  }

  const coldMs = samples[0];
  const sorted = [...samples].sort((a, b) => a - b);
  const avgMs = samples.reduce((acc, v) => acc + v, 0) / samples.length;
  const p95Ms = percentile(sorted, 95);

  return {
    name,
    repetitions: REPETITIONS,
    coldMs: round2(coldMs),
    minMs: round2(sorted[0]),
    medianMs: round2(percentile(sorted, 50)),
    p95Ms: round2(p95Ms),
    maxMs: round2(sorted[sorted.length - 1]),
    avgMs: round2(avgMs),
    matchedCount,
    returnedCount,
    passP95: p95Ms <= TARGET_P95_MS,
  };
}

async function main(): Promise<void> {
  const genStart = performance.now();
  const dataset = generateSyntheticDataset(
    ACTIVE_PRODUCT_COUNT,
    INACTIVE_PRODUCT_COUNT
  );
  const genMs = round2(performance.now() - genStart);

  const repo = new InMemoryCatalogRepository(dataset);

  const scenarios: Array<{ name: string; query: Partial<CatalogQuery> }> = [
    {
      name: "Filtreli 1. Sayfa (Marka+Cinsiyet+Beden+İndirim)",
      query: {
        brand: "zara",
        gender: "women",
        size: "M",
        onlyDiscounted: true,
        sort: "discount_desc",
        page: 1,
        pageSize: 24,
      },
    },
    {
      name: "Arama + Ayakkabı Bedeni + Kritik Stok Sıralı",
      query: {
        q: "Sneaker",
        size: "42",
        sort: "critical_first",
        page: 1,
        pageSize: 24,
      },
    },
    {
      name: "Varsayılan 1. Sayfa (10.500 Aktif Ürün, İndirim Azalan)",
      query: {
        sort: "discount_desc",
        page: 1,
        pageSize: 24,
      },
    },
    {
      name: "Erkek + Yalnızca Kritik Stok + En Yeni Sıralı",
      query: {
        gender: "men",
        onlyCritical: true,
        sort: "newest",
        page: 1,
        pageSize: 24,
      },
    },
  ];

  const results: LatencyStats[] = [];
  for (const scenario of scenarios) {
    results.push(await measureScenario(scenario.name, repo, scenario.query));
  }

  const report = {
    environment: {
      platform: `${os.platform()} ${os.release()} (${os.arch()})`,
      cpu: os.cpus()[0]?.model ?? "unknown",
      cores: os.cpus().length,
      totalMemoryGB: round2(os.totalmem() / 1024 / 1024 / 1024),
      nodeVersion: process.version,
      cacheCondition:
        "Bellek içi soğuk ilk koşum + 20 tekrar (ağsız, 10.500 aktif + 150 pasif ürün)",
    },
    dataset: {
      activeProducts: ACTIVE_PRODUCT_COUNT,
      inactiveProducts: INACTIVE_PRODUCT_COUNT,
      totalRecords: dataset.length,
      generationMs: genMs,
    },
    targetP95Ms: TARGET_P95_MS,
    results,
    allPassed: results.every((r) => r.passP95),
  };

  console.log(JSON.stringify(report, null, 2));

  if (!report.allPassed) {
    process.exitCode = 1;
  }
}

void main();
