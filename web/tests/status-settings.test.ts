import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  BRAND_CATALOG,
  BRAND_GROUPS,
  VALID_BRAND_SLUGS,
} from "../src/lib/brands";
import { computeDiscountStatsFromRows } from "../src/lib/catalog/stats";
import { FEED_FILTERS_STORAGE_KEY } from "../src/lib/catalog/storage";
import {
  arePushPreferencesEqual,
  buildPreferencesApiPayload,
  createPushSubscription,
  DEFAULT_PUSH_PREFERENCES,
  deletePushSubscription,
  deriveGenderChoiceFromGenders,
  detectPushEnvironment,
  fetchCurrentSubscription,
  IOS_PWA_INSTALL_STEPS,
  mapGenderChoiceToGenders,
  normalizePushPreferencesForm,
  PUSH_GENDER_EXPLANATION,
  sendTestPushNotification,
  shouldFetchPushSubscription,
  subscriptionToFormState,
  updatePushSubscriptionPreferences,
  urlBase64ToUint8Array,
  type ClientSubscriptionSummary,
  type FetchLike,
} from "../src/lib/push/client";
import {
  formatStatusDurationMs,
  formatStatusNumber,
  formatStatusTimeOnly,
  formatStatusTimestamp,
  parseUtcIsoDate,
  STATUS_LOCALE,
  STATUS_TIME_ZONE,
} from "../src/lib/status/format";
import {
  buildBrandGroupStatuses,
  createStatusConfigMissingResult,
  executeStatusQuery,
  InMemoryStatusRepository,
  isHealthyOnlineBrandStatus,
  resolveBrandStatusNote,
  sanitizeSafeErrorCode,
  type StatusRepository,
} from "../src/lib/status/repository";
import {
  PUBLIC_SCRAPE_STATUS_COLUMNS,
  type RawPublicScrapeStatusRow,
} from "../src/lib/status/types";

function collectFilesRecursively(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursively(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe("Faz 10 — Sistem Durumu (/status) Veri Katmanı ve Güvenlik", () => {
  it("5 grup ve 20 markayı brands.ts sırasıyla eksiksiz gruplar, eksik markaları güvenli boş durumla doldurur ve error_detail sızdırmaz", async () => {
    const sampleRows: RawPublicScrapeStatusRow[] = [
      {
        run_id: "00000000-0000-4000-8000-000000000001",
        group_name: "inditex",
        brand: "zara",
        status: "complete",
        started_at: "2026-12-15T15:00:00.000Z",
        finished_at: "2026-12-15T15:02:10.000Z",
        duration_ms: 130_000,
        scraped_count: 840,
        upserted_count: 820,
        deactivated_count: 14,
        events_created_count: 42,
        budget_exhausted: false,
        error_code: null,
        active_product_count: 820,
      },
      {
        run_id: "00000000-0000-4000-8000-000000000002",
        group_name: "inditex",
        brand: "pullandbear",
        status: "partial",
        started_at: "2026-12-15T15:00:00.000Z",
        finished_at: "2026-12-15T15:03:30.000Z",
        duration_ms: 210_000,
        scraped_count: 410,
        upserted_count: 400,
        deactivated_count: 0,
        events_created_count: 15,
        budget_exhausted: true,
        error_code: "BUDGET_EXHAUSTED",
        active_product_count: 400,
      },
      {
        // Ham stack trace / error_detail sızıntı denemesi simülasyonu
        run_id: "00000000-0000-4000-8000-000000000003",
        group_name: "independent_shoes",
        brand: "sneaksup",
        status: "failed",
        started_at: "2026-12-15T15:01:00.000Z",
        finished_at: "2026-12-15T15:01:12.000Z",
        duration_ms: 12_000,
        scraped_count: 0,
        upserted_count: 0,
        deactivated_count: 0,
        events_created_count: 0,
        budget_exhausted: false,
        error_code: "HTTP_429",
        active_product_count: 315,
        ...({
          error_detail:
            "Traceback (most recent call last): secret_token=abc123",
        } as Record<string, unknown>),
      },
      {
        // Bilinmeyen marka yok sayılmalı
        run_id: "00000000-0000-4000-8000-000000000099",
        group_name: "unknown",
        brand: "sahte_marka",
        status: "failed",
        started_at: null,
        finished_at: null,
        duration_ms: null,
        scraped_count: 0,
        upserted_count: 0,
        deactivated_count: 0,
        events_created_count: 0,
        budget_exhausted: false,
        error_code: "Traceback\nLine 1: secret",
        active_product_count: 999,
      },
    ];

    const repo = new InMemoryStatusRepository(sampleRows, {
      totalActive: 1_535,
      verifiedDiscountCount: 412,
      criticalStockCount: 89,
    });

    const fixedNow = () => new Date("2026-12-15T16:00:00.000Z");
    const result = await executeStatusQuery(repo, fixedNow);

    assert.equal(result.ok, true);
    assert.equal(result.errorCode, null);
    assert.equal(result.fetchedAt, "2026-12-15T16:00:00.000Z");
    assert.deepEqual(result.catalog, {
      totalActive: 1_535,
      verifiedDiscountCount: 412,
      criticalStockCount: 89,
    });

    // 5 grup ve 20 marka eksiksiz ve birebir brands.ts sırasıyla
    assert.equal(result.groups.length, 5);
    assert.deepEqual(
      result.groups.map((g) => g.id),
      BRAND_GROUPS.map((g) => g.id)
    );
    const flattenedSlugs = result.groups.flatMap((g) =>
      g.brands.map((b) => b.slug)
    );
    assert.equal(flattenedSlugs.length, 20);
    assert.deepEqual(flattenedSlugs, [...VALID_BRAND_SLUGS]);

    assert.equal(result.summary.totalGroups, 5);
    assert.equal(result.summary.totalBrands, 20);
    assert.equal(result.summary.enabledBrands, 16);
    assert.equal(result.summary.disabledCount, 4);
    assert.equal(result.summary.completeCount, 1);
    assert.equal(result.summary.partialCount, 1);
    assert.equal(result.summary.failedCount, 1);
    assert.equal(result.summary.noDataCount, 13);
    assert.equal(result.summary.budgetExhaustedCount, 1);

    // Eksik taramalı marka (ör. bershka) güvenli varsayılanla gelir
    const inditex = result.groups[0];
    const bershka = inditex.brands.find((b) => b.slug === "bershka");
    assert.ok(bershka);
    assert.equal(bershka.hasData, false);
    assert.equal(bershka.status, "no_data");
    assert.equal(bershka.activeProductCount, 0);
    assert.equal(bershka.durationMs, null);

    // Ham error_detail kesinlikle çıktıya taşınmaz
    const serialized = JSON.stringify(result);
    assert.ok(!serialized.includes("error_detail"));
    assert.ok(!serialized.includes("Traceback"));
    assert.ok(!serialized.includes("secret_token"));

    // Güvenli hata kodu filtresi çok satırlı/boşluklu mesajları reddeder
    assert.equal(sanitizeSafeErrorCode("HTTP_429"), "HTTP_429");
    assert.equal(sanitizeSafeErrorCode("BUDGET_EXHAUSTED"), "BUDGET_EXHAUSTED");
    assert.equal(sanitizeSafeErrorCode("Error: stack\nat line 1"), null);
    assert.equal(sanitizeSafeErrorCode("SELECT * FROM scrape_runs"), null);

    // Sütun sabiti error_detail ve * içermez
    assert.ok(!PUBLIC_SCRAPE_STATUS_COLUMNS.includes("*"));
    assert.ok(!PUBLIC_SCRAPE_STATUS_COLUMNS.includes("error_detail"));
  });

  it("public_scrape_status ve katalog özetini Promise.all ile paralel çalıştırır ve hatalarda çökmeden Türkçe hata döner", async () => {
    let activeConcurrent = 0;
    let maxConcurrent = 0;

    const concurrentRepo: StatusRepository = {
      async fetchScrapeStatusRows() {
        activeConcurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, activeConcurrent);
        await new Promise((resolve) => setTimeout(resolve, 15));
        activeConcurrent -= 1;
        return [];
      },
      async fetchCatalogSummary() {
        activeConcurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, activeConcurrent);
        await new Promise((resolve) => setTimeout(resolve, 15));
        activeConcurrent -= 1;
        return {
          totalActive: 0,
          verifiedDiscountCount: 0,
          criticalStockCount: 0,
        };
      },
    };

    const okResult = await executeStatusQuery(concurrentRepo);
    assert.equal(okResult.ok, true);
    assert.equal(
      maxConcurrent,
      2,
      "fetchScrapeStatusRows ve fetchCatalogSummary paralel çalışmalı"
    );

    const failingRepo: StatusRepository = {
      async fetchScrapeStatusRows() {
        throw new Error("DB_CONNECTION_REFUSED: postgres://secret@host");
      },
      async fetchCatalogSummary() {
        return {
          totalActive: 0,
          verifiedDiscountCount: 0,
          criticalStockCount: 0,
        };
      },
    };

    const errResult = await executeStatusQuery(failingRepo);
    assert.equal(errResult.ok, false);
    assert.equal(errResult.errorCode, "fetch_failed");
    assert.ok(errResult.errorMessage && errResult.errorMessage.length > 10);
    assert.ok(!errResult.errorMessage.includes("postgres://"));
    assert.equal(errResult.groups.length, 5);
    assert.equal(
      errResult.groups.reduce((acc, g) => acc + g.brands.length, 0),
      20
    );

    const missingConfig = createStatusConfigMissingResult();
    assert.equal(missingConfig.ok, false);
    assert.equal(missingConfig.errorCode, "config_missing");
    assert.equal(missingConfig.groups.length, 5);

    // Boş veri gruplama doğrulaması (16 aktif + 4 pasif marka)
    const emptyBuilt = buildBrandGroupStatuses([]);
    assert.equal(emptyBuilt.summary.totalBrands, BRAND_CATALOG.length);
    assert.equal(emptyBuilt.summary.enabledBrands, 16);
    assert.equal(emptyBuilt.summary.disabledCount, 4);
    assert.equal(emptyBuilt.summary.noDataCount, 16);
  });

  it("config/brands.json enabled=false markaları (mango, mango_outlet, instreet, adidas_outlet) Başarısız saymaz ve Devre Dışı olarak ayırır", () => {
    const brandsJson = JSON.parse(
      fs.readFileSync(
        path.resolve(process.cwd(), "..", "config", "brands.json"),
        "utf8"
      )
    ) as { brands: Array<{ slug: string; enabled: boolean }> };

    const jsonEnabledMap = new Map(
      brandsJson.brands.map((b) => [b.slug, b.enabled])
    );
    for (const meta of BRAND_CATALOG) {
      assert.equal(
        meta.enabled,
        jsonEnabledMap.get(meta.slug),
        `brands.ts enabled bayrağı config/brands.json ile eşleşmeli: ${meta.slug}`
      );
    }

    // Devre dışı markalarda geçmiş failed kayıtları olsa bile kırmızı failedCount artmamalı
    const rows: RawPublicScrapeStatusRow[] = [
      {
        run_id: "00000000-0000-4000-8000-000000000010",
        group_name: "mango/trendyol",
        brand: "mango",
        status: "failed",
        started_at: "2026-12-25T12:45:00.000Z",
        finished_at: "2026-12-25T12:45:02.000Z",
        duration_ms: 2_000,
        scraped_count: 0,
        upserted_count: 0,
        deactivated_count: 0,
        events_created_count: 0,
        budget_exhausted: false,
        error_code: "ANTI_BOT_CHALLENGE",
        active_product_count: 0,
      },
      {
        run_id: "00000000-0000-4000-8000-000000000011",
        group_name: "independent_shoes",
        brand: "adidas_outlet",
        status: "failed",
        started_at: "2026-12-25T12:45:00.000Z",
        finished_at: "2026-12-25T12:45:02.000Z",
        duration_ms: 2_000,
        scraped_count: 0,
        upserted_count: 0,
        deactivated_count: 0,
        events_created_count: 0,
        budget_exhausted: false,
        error_code: "HTTP_403",
        active_product_count: 0,
      },
    ];

    const built = buildBrandGroupStatuses(rows);
    assert.equal(built.summary.enabledBrands, 16);
    assert.equal(built.summary.disabledCount, 4);
    assert.equal(built.summary.failedCount, 0);

    const mangoGroup = built.groups.find((g) => g.id === "mango/trendyol");
    assert.ok(mangoGroup);
    assert.equal(mangoGroup.summary.enabledBrands, 2);
    assert.equal(mangoGroup.summary.disabledCount, 2);
    assert.equal(mangoGroup.summary.failedCount, 0);

    const mango = mangoGroup.brands.find((b) => b.slug === "mango");
    assert.ok(mango);
    assert.equal(mango.enabled, false);
    assert.equal(mango.status, "disabled");
    assert.equal(mango.errorCode, null);

    const shoesGroup = built.groups.find((g) => g.id === "independent_shoes");
    assert.ok(shoesGroup);
    assert.equal(shoesGroup.summary.enabledBrands, 4);
    assert.equal(shoesGroup.summary.disabledCount, 2);
    assert.equal(shoesGroup.summary.failedCount, 0);
  });

  it("/status bilgi notu tonları: SCRAPE_TRUNCATED nötr, ürünlü SOFT_BUDGET_EXHAUSTED uyarı, yalnızca gerçek hatalar kırmızı", () => {
    // 1. SCRAPE_TRUNCATED -> nötr bilgi notu, ham teknik kod gösterilmez
    const truncatedNote = resolveBrandStatusNote({
      enabled: true,
      status: "partial",
      budgetExhausted: false,
      errorCode: "SCRAPE_TRUNCATED",
      errorLabel: "Katalog sınırı aktif · Güncel veri korundu",
      scrapedCount: 420,
      activeProductCount: 420,
    });
    assert.ok(truncatedNote);
    assert.equal(truncatedNote.tone, "neutral");
    assert.equal(truncatedNote.isCode, false);
    assert.ok(!truncatedNote.text.includes("SCRAPE_TRUNCATED"));
    assert.equal(
      isHealthyOnlineBrandStatus({
        enabled: true,
        status: "partial",
        budgetExhausted: false,
        errorCode: "SCRAPE_TRUNCATED",
        scrapedCount: 420,
        activeProductCount: 420,
      }),
      true
    );
    assert.equal(
      isHealthyOnlineBrandStatus({
        enabled: true,
        status: "partial",
        budgetExhausted: true,
        errorCode: "SOFT_BUDGET_EXHAUSTED",
        scrapedCount: 150,
        activeProductCount: 150,
      }),
      false
    );

    // 2. SOFT_BUDGET_EXHAUSTED (ürün çekildiyse) -> kehribar/sarı yumuşak uyarı
    const softBudgetWarning = resolveBrandStatusNote({
      enabled: true,
      status: "partial",
      budgetExhausted: true,
      errorCode: "SOFT_BUDGET_EXHAUSTED",
      errorLabel: "210 sn tarama bütçesi doldu",
      scrapedCount: 150,
      activeProductCount: 150,
    });
    assert.ok(softBudgetWarning);
    assert.equal(softBudgetWarning.tone, "warning");
    assert.equal(softBudgetWarning.isCode, false);
    assert.ok(!softBudgetWarning.text.includes("SOFT_BUDGET_EXHAUSTED"));

    // 3. SOFT_BUDGET_EXHAUSTED (0 ürün) -> kırmızı hata
    const softBudgetZero = resolveBrandStatusNote({
      enabled: true,
      status: "partial",
      budgetExhausted: true,
      errorCode: "SOFT_BUDGET_EXHAUSTED",
      errorLabel: "210 sn tarama bütçesi doldu",
      scrapedCount: 0,
      activeProductCount: 0,
    });
    assert.ok(softBudgetZero);
    assert.equal(softBudgetZero.tone, "error");

    // 4. Gerçek hatalar -> kırmızı hata
    for (const [status, code] of [
      ["failed", "HTTP_429"],
      ["failed", "HTTP_503"],
      ["partial", "EMPTY_SCRAPE_RESULT"],
      ["failed", "ANTI_BOT_CHALLENGE"],
    ] as const) {
      const errNote = resolveBrandStatusNote({
        enabled: true,
        status,
        budgetExhausted: false,
        errorCode: code,
        errorLabel: "Hata açıklaması",
        scrapedCount: 0,
        activeProductCount: 0,
      });
      assert.ok(errNote, `${code} için hata notu üretilmeli`);
      assert.equal(errNote.tone, "error", `${code} kırmızı error tonunda olmalı`);
      assert.ok(errNote.text.includes(code));
    }

    // 5. Sağlıklı complete satır -> alt not yok
    const okNote = resolveBrandStatusNote({
      enabled: true,
      status: "complete",
      budgetExhausted: false,
      errorCode: null,
      errorLabel: null,
      scrapedCount: 300,
      activeProductCount: 300,
    });
    assert.equal(okNote, null);

    // 6. NO_ACTIVE_DISCOUNTS: mevcut aktif ürünü olan markada (ör. Lefties 591 ürün)
    // "Aktif indirim bulunamadı" çelişkisi yerine mevcut indeksin korunduğunu açıklar
    const leftiesNote = resolveBrandStatusNote({
      enabled: true,
      status: "partial",
      budgetExhausted: false,
      errorCode: "NO_ACTIVE_DISCOUNTS",
      errorLabel: "Aktif indirim bulunamadı · Takip sürüyor",
      scrapedCount: 0,
      activeProductCount: 591,
    });
    assert.ok(leftiesNote);
    assert.equal(leftiesNote.tone, "neutral");
    assert.equal(leftiesNote.isCode, false);
    assert.match(leftiesNote.text, /Mevcut indeks korundu/);
    assert.ok(!leftiesNote.text.startsWith("Aktif indirim bulunamadı"));

    const trulyEmptyNote = resolveBrandStatusNote({
      enabled: true,
      status: "partial",
      budgetExhausted: false,
      errorCode: "NO_ACTIVE_DISCOUNTS",
      errorLabel: "Aktif indirim bulunamadı · Takip sürüyor",
      scrapedCount: 0,
      activeProductCount: 0,
    });
    assert.ok(trulyEmptyNote);
    assert.equal(trulyEmptyNote.tone, "neutral");
    assert.equal(trulyEmptyNote.text, "Aktif indirim bulunamadı · Takip sürüyor");
  });

  it("zaman dilimi kilitli biçimlendiriciler (Europe/Istanbul + tr-TR) UTC/TRT ortamlarında birebir aynı çıktıyı üretir", () => {
    assert.equal(STATUS_LOCALE, "tr-TR");
    assert.equal(STATUS_TIME_ZONE, "Europe/Istanbul");

    const originalTz = process.env.TZ;
    try {
      const resultsByTz: Record<string, string[]> = {};
      for (const tz of ["UTC", "Europe/Istanbul", "America/New_York"]) {
        process.env.TZ = tz;
        resultsByTz[tz] = [
          formatStatusTimeOnly("2026-12-26T19:18:00.000Z"),
          formatStatusTimestamp("2026-12-26T19:18:00.000Z"),
          formatStatusTimeOnly("2026-12-26T21:05:00.000Z"),
          formatStatusTimestamp("2026-12-26T21:05:00.000Z"),
          // Zaman dilimi eki olmayan ISO dizeleri de yerel saate düşmeden UTC olarak yorumlanır
          formatStatusTimeOnly("2026-12-26T19:18:00"),
          formatStatusTimestamp("2026-12-26 19:18:00"),
          formatStatusNumber(12424),
          formatStatusDurationMs(75_000),
        ];
      }

      assert.deepEqual(resultsByTz.UTC, [
        "22:18",
        "26 Ara 22:18",
        "00:05",
        "27 Ara 00:05",
        "22:18",
        "26 Ara 22:18",
        "12.424",
        "1 dk 15 sn",
      ]);
      assert.deepEqual(resultsByTz["Europe/Istanbul"], resultsByTz.UTC);
      assert.deepEqual(resultsByTz["America/New_York"], resultsByTz.UTC);
      assert.equal(parseUtcIsoDate("invalid-date"), null);
      assert.equal(formatStatusTimeOnly(null), "—");
      assert.equal(formatStatusTimestamp(null), "Henüz tarama yok");
    } finally {
      if (originalTz === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = originalTz;
      }
    }
  });

  it("/ ve /status ortalama indirim istatistiği aynı ortak hesaplama ve deterministik sorguyu paylaşır; StatusView iç DB view adını sızdırmaz", () => {
    const sampleRows = [
      { list_discount_rate: 40, discount_rate: 15, has_critical_stock: true },
      { list_discount_rate: 0, discount_rate: 20, has_critical_stock: false },
      { list_discount_rate: 24, discount_rate: 0, has_critical_stock: true },
      { list_discount_rate: 0, discount_rate: 0, has_critical_stock: false },
    ];
    const stats = computeDiscountStatsFromRows(sampleRows);
    // (40 + 20 + 24) / 3 = 28
    assert.equal(stats.averageDiscountPercent, 28);
    assert.equal(stats.discountedSampleCount, 3);
    assert.equal(stats.criticalStockCount, 2);
    assert.equal(stats.extraPriceDropCount, 2);

    const statusViewSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/status/StatusView.tsx"),
      "utf8"
    );
    assert.ok(
      !statusViewSrc.includes("public_scrape_status"),
      "StatusView kullanıcı arayüzünde iç DB view adını göstermemelidir"
    );
    assert.ok(statusViewSrc.includes('from "@/lib/status/format"'));

    const statusRepoSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/status/repository.ts"),
      "utf8"
    );
    const catalogRepoSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/catalog/repository.ts"),
      "utf8"
    );
    assert.ok(statusRepoSrc.includes("computeDiscountStatsFromRows"));
    assert.ok(catalogRepoSrc.includes("computeDiscountStatsFromRows"));
    assert.ok(statusRepoSrc.includes("CATALOG_STATS_SAMPLE_RANGE_END"));
    assert.ok(catalogRepoSrc.includes("CATALOG_STATS_SAMPLE_RANGE_END"));
  });
});

describe("Faz 10 — Ayarlar (/settings) Web Push İstemci Mantığı ve no-store Politikası", () => {
  it("urlBase64ToUint8Array dönüşümünü doğru yapar ve geçersiz VAPID anahtarını reddeder", () => {
    // "Hello-World" -> base64url: SGVsbG8tV29ybGQ
    const bytes = urlBase64ToUint8Array("SGVsbG8tV29ybGQ");
    assert.equal(bytes instanceof Uint8Array, true);
    assert.equal(Buffer.from(bytes).toString("utf8"), "Hello-World");

    // URL-safe karakterler (`-` ve `_`) ve dolgusuz base64url
    const sampleRaw = Uint8Array.from([0x04, 0xfb, 0xff, 0x10, 0x20, 0xfe]);
    const base64url = Buffer.from(sampleRaw)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const decoded = urlBase64ToUint8Array(base64url);
    assert.deepEqual(Array.from(decoded), Array.from(sampleRaw));

    assert.throws(() => urlBase64ToUint8Array(""), /VAPID/);
    assert.throws(() => urlBase64ToUint8Array("geçersiz anahtar!"), /VAPID/);
  });

  it("iOS Safari tarayıcı, iOS standalone, desteklenmeyen tarayıcı ve masaüstü ortamlarını doğru tespit eder", () => {
    // 1. iPhone Safari tarayıcı sekmesi (standalone değil) -> 4 adımlı rehbere yönlendirir
    const iosBrowser = detectPushEnvironment({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
      maxTouchPoints: 5,
      isStandalone: false,
      isSecureContext: true,
      hasServiceWorker: true,
      hasPushManager: false,
      hasNotificationApi: false,
    });
    assert.equal(iosBrowser.isIos, true);
    assert.equal(iosBrowser.isIosSafari, true);
    assert.equal(iosBrowser.isStandalone, false);
    assert.equal(iosBrowser.supportState, "ios_requires_home_screen");
    assert.ok(iosBrowser.reason && iosBrowser.reason.includes("Ana Ekrana Ekle"));

    // 2. iPhone Ana Ekrana Eklendikten Sonra (standalone) -> ready
    const iosStandalone = detectPushEnvironment({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
      maxTouchPoints: 5,
      isStandalone: true,
      isSecureContext: true,
      hasServiceWorker: true,
      hasPushManager: true,
      hasNotificationApi: true,
      notificationPermission: "default",
    });
    assert.equal(iosStandalone.isIos, true);
    assert.equal(iosStandalone.isStandalone, true);
    assert.equal(iosStandalone.supportState, "ready");

    // 3. iPadOS masaüstü UA + touchPoints > 1, standalone değil
    const iPadBrowser = detectPushEnvironment({
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
      maxTouchPoints: 5,
      isStandalone: false,
      isSecureContext: true,
      hasServiceWorker: true,
      hasPushManager: false,
      hasNotificationApi: false,
    });
    assert.equal(iPadBrowser.isIos, true);
    assert.equal(iPadBrowser.supportState, "ios_requires_home_screen");

    // 4. Güvensiz HTTP bağlamı
    const insecure = detectPushEnvironment({
      userAgent: "Mozilla/5.0 Chrome/130.0.0.0",
      isStandalone: false,
      isSecureContext: false,
      hasServiceWorker: true,
      hasPushManager: true,
      hasNotificationApi: true,
    });
    assert.equal(insecure.supportState, "insecure_context");

    // 5. PushManager desteklemeyen eski tarayıcı
    const unsupported = detectPushEnvironment({
      userAgent: "Mozilla/5.0 OldBrowser/1.0",
      isStandalone: false,
      isSecureContext: true,
      hasServiceWorker: false,
      hasPushManager: false,
      hasNotificationApi: false,
    });
    assert.equal(unsupported.supportState, "unsupported");
  });

  it("tercih normalizasyonu, cinsiyet eşlemesi ve değişiklik karşılaştırmasını doğru uygular", () => {
    assert.deepEqual(mapGenderChoiceToGenders("all"), [
      "men",
      "women",
      "unisex",
    ]);
    assert.deepEqual(mapGenderChoiceToGenders("women"), ["women", "unisex"]);
    assert.deepEqual(mapGenderChoiceToGenders("men"), ["men", "unisex"]);

    assert.equal(deriveGenderChoiceFromGenders(["women", "unisex"]), "women");
    assert.equal(deriveGenderChoiceFromGenders(["men", "unisex"]), "men");
    assert.equal(
      deriveGenderChoiceFromGenders(["men", "women", "unisex"]),
      "all"
    );

    const normalized = normalizePushPreferencesForm({
      genderFilter: "women",
      clothingSizes: [" m ", "M", "xs"],
      outerwearSizes: ["L", "EU 48"],
      pantsSizes: ["34", "42"],
      shoeSizes: ["42,5", "42 1/2"],
      brands: ["zara", "sahte_marka" as never, "zara", "sneaksup"],
      minDiscount: 150,
      notifyPriceDrop: true,
      notifyCriticalStock: false,
    });
    assert.deepEqual(normalized, {
      genderFilter: "women",
      sizes: ["M", "XS", "L", "48", "34", "42", "42.5"],
      clothingSizes: ["M", "XS"],
      outerwearSizes: ["L", "48"],
      pantsSizes: ["34", "42"],
      shoeSizes: ["42.5"],
      brands: ["zara", "sneaksup"],
      minDiscount: 90,
      notifyPriceDrop: true,
      notifyCriticalStock: false,
      notifySavedPriceDrop: true,
      notifySavedReminder: true,
    });

    const apiPayload = buildPreferencesApiPayload(normalized);
    assert.deepEqual(apiPayload, {
      genders: ["women", "unisex"],
      sizes: ["M", "XS", "L", "48", "34", "42", "42.5"],
      clothing_sizes: ["M", "XS"],
      outerwear_sizes: ["L", "48"],
      pants_sizes: ["34", "42"],
      shoe_sizes: ["42.5"],
      brands: ["zara", "sneaksup"],
      min_discount: 90,
      notify_price_drop: true,
      notify_critical_stock: false,
      notify_saved_price_drop: true,
      notify_saved_reminder: true,
    });

    const sub: ClientSubscriptionSummary = {
      id: "00000000-0000-4000-8000-000000000111",
      genders: ["women", "unisex"],
      sizes: ["XS", "42", "M", "L", "48", "34", "42.5"],
      clothing_sizes: ["XS", "M"],
      outerwear_sizes: ["48", "L"],
      pants_sizes: ["42", "34"],
      shoe_sizes: ["42.5"],
      brands: ["sneaksup", "zara"],
      min_discount: 90,
      notify_price_drop: true,
      notify_critical_stock: false,
      is_active: true,
      last_test_push_at: null,
      created_at: "2026-12-15T10:00:00.000Z",
      updated_at: "2026-12-15T10:00:00.000Z",
    };
    const fromSub = subscriptionToFormState(sub);
    assert.equal(arePushPreferencesEqual(normalized, fromSub), true);
  });

  it("tüm /api/push/* istemci istekleri no-store + same-origin kullanır; 401/404, 429 Retry-After, 410 ve ağ hatasını işler", async () => {
    const recordedCalls: Array<{
      url: string;
      method: string | undefined;
      cache: RequestCache | undefined;
      credentials: RequestCredentials | undefined;
    }> = [];

    const mockFetchFactory = (
      handler: (url: string, init?: RequestInit) => Promise<Response> | Response
    ): FetchLike => {
      return async (input, init) => {
        const url = String(input);
        recordedCalls.push({
          url,
          method: init?.method,
          cache: init?.cache,
          credentials: init?.credentials,
        });
        return handler(url, init);
      };
    };

    // 1. GET /api/push/subscriptions -> 401 (henüz abonelik yok, hata fırlatmaz)
    const unsubscribed = await fetchCurrentSubscription(
      mockFetchFactory(
        () => new Response(JSON.stringify({ error: "yok" }), { status: 401 })
      )
    );
    assert.equal(unsubscribed.ok, true);
    assert.equal(unsubscribed.data.subscription, null);

    // 2. POST /api/push/subscriptions -> 201
    const sampleSub: ClientSubscriptionSummary = {
      id: "00000000-0000-4000-8000-000000000222",
      genders: ["men", "women", "unisex"],
      sizes: ["M"],
      brands: ["zara"],
      min_discount: 20,
      notify_price_drop: true,
      notify_critical_stock: true,
      is_active: true,
      last_test_push_at: null,
      created_at: "2026-12-15T10:00:00.000Z",
      updated_at: "2026-12-15T10:00:00.000Z",
    };
    const created = await createPushSubscription(
      {
        endpoint: "https://fcm.googleapis.com/fcm/send/example",
        keys: { p256dh: "p256dh-val", auth: "auth-val" },
      },
      DEFAULT_PUSH_PREFERENCES,
      mockFetchFactory(
        () =>
          new Response(JSON.stringify({ subscription: sampleSub }), {
            status: 201,
          })
      )
    );
    assert.equal(created.ok, true);
    assert.equal(created.data.subscription.id, sampleSub.id);

    // 3. PATCH /api/push/subscriptions/[id] -> 200
    const updated = await updatePushSubscriptionPreferences(
      sampleSub.id,
      { ...DEFAULT_PUSH_PREFERENCES, minDiscount: 30 },
      mockFetchFactory(
        () =>
          new Response(
            JSON.stringify({
              subscription: { ...sampleSub, min_discount: 30 },
            }),
            { status: 200 }
          )
      )
    );
    assert.equal(updated.ok, true);
    assert.equal(updated.data.subscription.min_discount, 30);

    // 4. POST /api/push/test -> 429 Retry-After
    const rateLimited = await sendTestPushNotification(
      sampleSub.id,
      mockFetchFactory(
        () =>
          new Response(
            JSON.stringify({
              error: "Çok fazla istek",
              retry_after_seconds: 47,
            }),
            {
              status: 429,
              headers: { "Retry-After": "47" },
            }
          )
      )
    );
    assert.equal(rateLimited.ok, false);
    assert.equal(rateLimited.code, "rate_limited");
    assert.equal(rateLimited.retryAfterSeconds, 47);
    assert.match(rateLimited.message, /47/);

    // 5. POST /api/push/test -> 410 süresi dolmuş / pasifleştirilmiş
    const expired = await sendTestPushNotification(
      sampleSub.id,
      mockFetchFactory(
        () =>
          new Response(
            JSON.stringify({
              error: "Abonelik pasifleştirildi",
              deactivated: true,
            }),
            { status: 410 }
          )
      )
    );
    assert.equal(expired.ok, false);
    assert.equal(expired.code, "expired");
    assert.equal(expired.deactivated, true);

    // 6. DELETE /api/push/subscriptions/[id] -> 200
    const deleted = await deletePushSubscription(
      sampleSub.id,
      mockFetchFactory(
        () =>
          new Response(
            JSON.stringify({ ok: true, id: sampleSub.id, is_active: false }),
            { status: 200 }
          )
      )
    );
    assert.equal(deleted.ok, true);

    // 7. Ağ hatası -> network_error Türkçe mesaj
    const netErr = await sendTestPushNotification(
      sampleSub.id,
      mockFetchFactory(() => {
        throw new TypeError("Failed to fetch");
      })
    );
    assert.equal(netErr.ok, false);
    assert.equal(netErr.code, "network_error");
    assert.match(netErr.message, /ağ hatası/i);

    // Tüm çağrıların no-store ve same-origin ile yapıldığını doğrula
    assert.equal(recordedCalls.length, 7);
    for (const call of recordedCalls) {
      assert.equal(call.cache, "no-store", `${call.url} no-store olmalı`);
      assert.equal(
        call.credentials,
        "same-origin",
        `${call.url} same-origin olmalı`
      );
    }
  });

  it("/settings yalnızca oturumu doğrulanmış kullanıcılar için /api/push/subscriptions sorgular (çıkış yapılmış 401 önlenir)", () => {
    assert.equal(
      shouldFetchPushSubscription({ isLoading: true, authenticated: false }),
      false
    );
    assert.equal(
      shouldFetchPushSubscription({ isLoading: true, authenticated: true }),
      false
    );
    assert.equal(
      shouldFetchPushSubscription({ isLoading: false, authenticated: false }),
      false
    );
    assert.equal(
      shouldFetchPushSubscription({ isLoading: false, authenticated: true }),
      true
    );

    const settingsClientSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/settings/SettingsClient.tsx"),
      "utf8"
    );
    assert.ok(settingsClientSrc.includes("shouldFetchPushSubscription"));
    assert.ok(settingsClientSrc.includes("isAccountLoading"));
    assert.ok(
      settingsClientSrc.includes("[isAccountLoading, session.authenticated]"),
      "Push abonelik sorgusu oturum durumuna bağlı olmalıdır"
    );
  });

  it("Üretim runtime sağlamlığı: / dinamik tazelik, Zod jitless + client ayrımı ve PWA <head> / SW temizliği", () => {
    // 1. Ana sayfa (/) build-time eski PRERENDER anlık görüntüsü dondurmamak için connection() kullanır
    const homePageSrc = fs.readFileSync(
      path.join(process.cwd(), "src/app/page.tsx"),
      "utf8"
    );
    assert.ok(homePageSrc.includes("await connection()"));
    assert.ok(homePageSrc.includes("<Suspense"));

    // 2. /login ve /register istemci bileşeni Zod paketlemez; Zod şemaları jitless: true kullanır
    const authFormSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/account/AuthFormClient.tsx"),
      "utf8"
    );
    assert.ok(!authFormSrc.includes("@/lib/account/validation"));
    assert.ok(authFormSrc.includes("@/lib/account/redirect"));

    for (const rel of [
      "src/lib/account/validation.ts",
      "src/lib/push/validation.ts",
    ]) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
      assert.ok(
        content.includes("z.config({ jitless: true })"),
        `${rel} sıkı CSP uyumu için z.config({ jitless: true }) içermelidir`
      );
    }

    // 3. layout.tsx çift mobile-web-app-capable meta etiketi üretmez ve ServiceWorkerRegistrar bağlar
    const layoutSrc = fs.readFileSync(
      path.join(process.cwd(), "src/app/layout.tsx"),
      "utf8"
    );
    assert.ok(!layoutSrc.includes('"mobile-web-app-capable"'));
    assert.ok(layoutSrc.includes("ServiceWorkerRegistrar"));

    const swRegistrarSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/pwa/ServiceWorkerRegistrar.tsx"),
      "utf8"
    );
    assert.ok(swRegistrarSrc.includes("registerAppServiceWorker"));
    assert.ok(!swRegistrarSrc.includes("requestPermission"));
  });
});

describe("Faz 10 — UX Rehberi, /settings ↔ / Ayrımı ve Kaynak Kod Güvenlik Denetimi", () => {
  it("4 adımlı iOS Safari 16.4+ rehberini, cinsiyet açıklama metnini, localStorage ayrımını ve güvenlik kurallarını doğrular", () => {
    // 4 adımlı iOS rehberi sırası ve başlıkları
    assert.equal(IOS_PWA_INSTALL_STEPS.length, 4);
    assert.deepEqual(
      IOS_PWA_INSTALL_STEPS.map((s) => s.title),
      [
        "Paylaş",
        "Ana Ekrana Ekle",
        "Ana ekrandaki uygulama ikonundan aç",
        "Bildirimleri Etkinleştir",
      ]
    );

    // Cinsiyet seçiminin kataloğu gizlemediğini ve yalnızca notifier.py bildirimlerini filtrelediğini açıklar
    assert.match(PUSH_GENDER_EXPLANATION.heading, /Kataloğu Gizlemez/i);
    assert.match(PUSH_GENDER_EXPLANATION.body, /notifier\.py/i);
    assert.match(PUSH_GENDER_EXPLANATION.body, /bağımsız/i);

    // /status sunucu önbellekleme ("use cache" + cacheLife + cacheTag)
    const statusServerSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/status/server.ts"),
      "utf8"
    );
    assert.ok(statusServerSrc.includes('"use cache"'));
    assert.ok(statusServerSrc.includes("cacheLife("));
    assert.ok(statusServerSrc.includes('cacheTag("scrape-status")'));

    // /status veri katmanı asla ham scrape_runs tablosunu veya error_detail sütununu sorgulamaz
    const statusRepoSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/status/repository.ts"),
      "utf8"
    );
    assert.ok(statusRepoSrc.includes('.from("public_scrape_status")'));
    assert.ok(!statusRepoSrc.includes('.from("scrape_runs")'));
    assert.ok(!statusRepoSrc.includes("error_detail"));

    // /settings bileşenleri ve push/client.ts:
    // - `/` localStorage anahtarına (`indirim_radari_feed_filters_v1`) asla dokunmaz
    // - Sayfa açılışında useEffect içinde Notification.requestPermission() çağırmaz
    const settingsFiles = [
      "src/lib/push/client.ts",
      "src/components/settings/SettingsClient.tsx",
      "src/components/settings/IosPwaGuideCard.tsx",
      "src/app/settings/page.tsx",
    ];
    for (const rel of settingsFiles) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
      assert.ok(
        !content.includes(FEED_FILTERS_STORAGE_KEY),
        `/settings modülü / akış localStorage anahtarına dokunmamalı: ${rel}`
      );
      assert.ok(
        !content.includes("localStorage"),
        `/settings modülü localStorage kullanmamalı: ${rel}`
      );
    }

    const settingsClientSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/settings/SettingsClient.tsx"),
      "utf8"
    );
    // requestPermission yalnız bilinçli kullanıcı tıklama işleyicisinde bulunmalı
    const effectMatch = settingsClientSrc.match(
      /useEffect\(\(\)\s*=>\s*\{[\s\S]*?\},\s*\[\]\);/
    );
    assert.ok(effectMatch, "Mount useEffect bloğu bulunmalı");
    assert.ok(
      !effectMatch[0].includes("requestPermission"),
      "Sayfa açılışında otomatik Notification.requestPermission() çağrılmamalı"
    );
    assert.ok(
      settingsClientSrc.includes("Notification.requestPermission()"),
      "Kullanıcı tıklamasıyla bildirim izni isteme akışı bulunmalı"
    );

    // Tüm web/src dosyalarında güvenlik & performans denetimi
    const srcDir = path.join(process.cwd(), "src");
    const sourceFiles = collectFilesRecursively(srcDir);
    for (const filePath of sourceFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      assert.ok(
        !/\.select\(\s*['"]\*['"]\s*\)/.test(content),
        `select('*') tespit edildi: ${filePath}`
      );
      assert.ok(
        !content.includes("dangerouslySetInnerHTML"),
        `dangerouslySetInnerHTML tespit edildi: ${filePath}`
      );

      const normalizedPath = filePath.replace(/\\/g, "/");
      if (
        normalizedPath.includes("/src/lib/status/") ||
        normalizedPath.endsWith("/src/lib/push/client.ts") ||
        normalizedPath.includes("/src/components/status/") ||
        normalizedPath.includes("/src/components/settings/") ||
        normalizedPath.includes("/src/app/status/") ||
        normalizedPath.includes("/src/app/settings/")
      ) {
        assert.ok(
          !content.includes("SUPABASE_SERVICE_ROLE_KEY"),
          `SUPABASE_SERVICE_ROLE_KEY sızıntısı: ${filePath}`
        );
        assert.ok(
          !content.includes("VAPID_PRIVATE_KEY"),
          `VAPID_PRIVATE_KEY sızıntısı: ${filePath}`
        );
      }
    }
  });
});
