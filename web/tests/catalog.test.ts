import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  ADULT_GENDERS,
  BRAND_CATALOG,
  BRAND_GROUPS,
  VALID_BRAND_SLUGS,
} from "../src/lib/brands";
import {
  executeCatalogQuery,
  InMemoryCatalogRepository,
  type CatalogRepository,
  type SyntheticProductRecord,
} from "../src/lib/catalog/repository";
import {
  normalizeCatalogQuery,
  sanitizeCatalogProduct,
  sanitizeHttpsUrl,
} from "../src/lib/catalog/sanitize";
import {
  buildCatalogApiUrl,
  FEED_FILTERS_STORAGE_KEY,
  readStoredFeedFilters,
  resetStoredFeedFilters,
  writeStoredFeedFilters,
  type StorageLike,
} from "../src/lib/catalog/storage";
import {
  DEFAULT_FEED_FILTERS,
  PRODUCT_CARD_COLUMNS,
  type FeedFilters,
  type RawProductRow,
} from "../src/lib/catalog/types";

class MemoryStorage implements StorageLike {
  public readonly map = new Map<string, string>();
  public clearCalled = false;

  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.clearCalled = true;
    this.map.clear();
  }
}

function createSyntheticCatalog(totalActive = 10_500): {
  rows: SyntheticProductRecord[];
  secondPageTargetId: string;
  deepCatalogTargetId: string;
} {
  const rows: SyntheticProductRecord[] = [];
  const baseTimeMs = Date.parse("2026-12-15T12:00:00.000Z");

  // 1) İlk 30 ürün yüksek indirimli (%50) -> 24'lük 1. sayfayı tamamen doldurur.
  for (let i = 0; i < 30; i += 1) {
    const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`;
    const isTargetOnPage2 = i === 27; // Sayfa 2 (indeks 27, 24'lük sayfalamada 2. sayfa 4. sırası)
    rows.push({
      id,
      brand: isTargetOnPage2 ? "zara" : VALID_BRAND_SLUGS[i % VALID_BRAND_SLUGS.length],
      title: isTargetOnPage2
        ? "Keten Oversize Blazer Ceket Özel Seri"
        : `Yüksek İndirimli Ürün #${i + 1}`,
      gender: isTargetOnPage2 ? "women" : ADULT_GENDERS[i % ADULT_GENDERS.length],
      category_type: "clothing",
      product_url: `https://www.zara.com/tr/product-${i + 1}`,
      image_url: `https://static.zara.net/photos/product-${i + 1}.jpg`,
      currency: "TRY",
      list_price: 2400,
      current_price: 1000,
      prev_verified_price: 2000,
      discount_rate: 50,
      list_discount_rate: 58.33,
      in_stock_sizes: isTargetOnPage2 ? ["XS", "M"] : ["S", "L"],
      critical_sizes: isTargetOnPage2 ? ["XS"] : [],
      has_critical_stock: isTargetOnPage2,
      updated_at: new Date(baseTimeMs - i * 1000).toISOString(),
      is_active: true,
    });
  }

  // 2) Kalan 10.470 aktif ürün (%0 - %40 arası indirimlerle)
  const deepCatalogTargetId = "00000000-0000-4000-9999-000000008888";
  for (let i = 30; i < totalActive; i += 1) {
    const isDeepTarget = i === 8_888;
    const id = isDeepTarget
      ? deepCatalogTargetId
      : `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`;
    const brand = isDeepTarget
      ? "sneaksup"
      : VALID_BRAND_SLUGS[i % VALID_BRAND_SLUGS.length];
    const gender = isDeepTarget
      ? "unisex"
      : ADULT_GENDERS[i % ADULT_GENDERS.length];
    const discountRate = isDeepTarget ? 22 : i % 41;
    const currentPrice = 500 + (i % 1500);
    const prevVerifiedPrice =
      discountRate > 0
        ? Number((currentPrice / (1 - discountRate / 100)).toFixed(2))
        : null;

    rows.push({
      id,
      brand,
      title: isDeepTarget
        ? "Retro Koşu Sneaker Sınırlı Koleksiyon"
        : `Katalog Ürünü ${brand} #${i + 1}`,
      gender,
      category_type: brand === "sneaksup" ? "shoes" : "clothing",
      product_url: `https://www.sneaksup.com/urun-${i + 1}`,
      image_url: `https://www.sneaksup.com/img-${i + 1}.jpg`,
      currency: "TRY",
      list_price: currentPrice + 300,
      current_price: currentPrice,
      prev_verified_price: prevVerifiedPrice,
      discount_rate: discountRate,
      list_discount_rate: 20,
      in_stock_sizes: isDeepTarget ? ["42", "45"] : ["M", "L", "41"],
      critical_sizes: isDeepTarget ? ["45"] : [],
      has_critical_stock: isDeepTarget,
      // Aynı zaman damgasını paylaşan satırlar üretip `id ASC` kararlı sıralamasını da test et
      updated_at: new Date(baseTimeMs - Math.floor(i / 5) * 60_000).toISOString(),
      is_active: true,
    });
  }

  // 3) Pasif ürünler (`is_active = false`) — sorgulara asla girmemeli
  for (let i = 0; i < 150; i += 1) {
    rows.push({
      id: `00000000-0000-4000-7000-${String(i + 1).padStart(12, "0")}`,
      brand: "zara",
      title: `Pasif Arşiv Ürünü #${i + 1}`,
      gender: "women",
      category_type: "clothing",
      product_url: `https://www.zara.com/tr/inactive-${i + 1}`,
      image_url: null,
      currency: "TRY",
      list_price: 5000,
      current_price: 100,
      prev_verified_price: 1000,
      discount_rate: 90,
      list_discount_rate: 98,
      in_stock_sizes: ["XS", "M", "45"],
      critical_sizes: ["XS"],
      has_critical_stock: true,
      updated_at: new Date(baseTimeMs + 999_000).toISOString(),
      is_active: false,
    });
  }

  return {
    rows,
    secondPageTargetId: "00000000-0000-4000-8000-000000000028",
    deepCatalogTargetId,
  };
}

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

describe("Faz 9 — 10.000+ Ölçek Katalog Sorgusu ve Sayfalama Öncesi Filtreleme", () => {
  it("10.500 sentetik üründe 2. sayfadaki (ve daha gerideki) ürün filtrelendiğinde 1. sayfanın 1. sonucu olarak döner", async () => {
    const { rows, secondPageTargetId, deepCatalogTargetId } =
      createSyntheticCatalog(10_500);
    const repo = new InMemoryCatalogRepository(rows);

    // 1. Filtresiz 1. sayfa (24 ürün): pasif ürünler hariç, hedef ürünler 1. sayfada değil
    const page1 = await executeCatalogQuery(repo, { page: 1, pageSize: 24 });
    assert.equal(page1.ok, true);
    assert.equal(page1.overview.totalActive, 10_500);
    assert.equal(page1.totalMatched, 10_500);
    assert.equal(page1.items.length, 24);
    assert.ok(!page1.items.some((item) => item.id === secondPageTargetId));
    assert.ok(!page1.items.some((item) => item.id === deepCatalogTargetId));

    // 2. Filtresiz 2. sayfada `secondPageTargetId` gerçekten 2. sayfada yer alır
    const page2 = await executeCatalogQuery(repo, { page: 2, pageSize: 24 });
    assert.equal(page2.ok, true);
    assert.ok(page2.items.some((item) => item.id === secondPageTargetId));

    // 3. Filtre uygulandığında (sayfalama öncesinde) 2. sayfadaki ürün 1. sayfanın 1. sonucu olur
    const filteredPage2Target = await executeCatalogQuery(repo, {
      brand: "zara",
      gender: "women",
      size: "xs",
      q: "Keten Oversize Blazer",
      onlyDiscounted: true,
      onlyCritical: true,
      page: 1,
      pageSize: 24,
    });
    assert.equal(filteredPage2Target.ok, true);
    assert.equal(filteredPage2Target.totalMatched, 1);
    assert.equal(filteredPage2Target.items.length, 1);
    assert.equal(filteredPage2Target.items[0].id, secondPageTargetId);

    // 4. 8.888. sıradaki derin katalog ürünü de filtreyle 1. sayfanın 1. sonucu olur
    const filteredDeepTarget = await executeCatalogQuery(repo, {
      brand: "sneaksup",
      gender: "unisex",
      size: "45",
      q: "Retro Koşu Sneaker",
      onlyCritical: true,
      page: 1,
      pageSize: 24,
    });
    assert.equal(filteredDeepTarget.ok, true);
    assert.equal(filteredDeepTarget.totalMatched, 1);
    assert.equal(filteredDeepTarget.items[0].id, deepCatalogTargetId);
    // Sayaç tutarlılığı: filtreli istatistikler tüm katalog değil yalnız eşleşen 1 ürüne göre hesaplanır
    assert.equal(filteredDeepTarget.filteredStats.criticalStockCount, 1);
    assert.ok(filteredDeepTarget.filteredStats.averageDiscountPercent > 0);
    assert.ok(filteredDeepTarget.items[0].compareAtPrice !== null);
    assert.ok(filteredDeepTarget.items[0].effectiveDiscountPercent > 0);

    // 5. Kararlı sıralama: Sayfa 1, 2 ve 3 arasında mükerrer veya atlanan kayıt yok
    const page3 = await executeCatalogQuery(repo, { page: 3, pageSize: 24 });
    const combined = [...page1.items, ...page2.items, ...page3.items];
    const uniqueIds = new Set(combined.map((item) => item.id));
    assert.equal(uniqueIds.size, 72);

    for (let i = 1; i < combined.length; i += 1) {
      const prev = combined[i - 1];
      const curr = combined[i];
      if (prev.discountRate !== curr.discountRate) {
        assert.ok(prev.discountRate > curr.discountRate);
      } else if (prev.updatedAt !== curr.updatedAt) {
        assert.ok(Date.parse(prev.updatedAt) >= Date.parse(curr.updatedAt));
      } else {
        assert.ok(prev.id.localeCompare(curr.id, "en") < 0);
      }
    }
  });

  it("bağımsız sorguları (sayfa + katalog özeti) Promise.all ile paralel çalıştırır ve hatalarda çökmez", async () => {
    let activeConcurrent = 0;
    let maxConcurrent = 0;

    const concurrentRepo: CatalogRepository = {
      async fetchPage() {
        activeConcurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, activeConcurrent);
        await new Promise((resolve) => setTimeout(resolve, 15));
        activeConcurrent -= 1;
        return { rows: [], totalMatched: 0 };
      },
      async fetchOverview() {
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

    const okResult = await executeCatalogQuery(concurrentRepo, { page: 1 });
    assert.equal(okResult.ok, true);
    assert.equal(maxConcurrent, 2, "fetchPage ve fetchOverview paralel çalışmalı");

    // Veritabanı erişim hatasında çökmeden Türkçe hata nesnesi döner
    const failingRepo: CatalogRepository = {
      async fetchPage() {
        throw new Error("ECONNREFUSED");
      },
      async fetchOverview() {
        return {
          totalActive: 0,
          verifiedDiscountCount: 0,
          criticalStockCount: 0,
        };
      },
    };
    const errResult = await executeCatalogQuery(failingRepo, { page: 1 });
    assert.equal(errResult.ok, false);
    assert.equal(errResult.errorCode, "fetch_failed");
    assert.ok(errResult.errorMessage && errResult.errorMessage.length > 10);
  });
});

describe("Faz 9 — localStorage Ayrımı ve Bozuk Veri Dayanıklılığı", () => {
  it("bozuk JSON, geçersiz sürüm, bilinmeyen marka ve çocuk cinsiyetinde çökmeden varsayılana döner", () => {
    const storage = new MemoryStorage();

    // 1. Bozuk JSON
    storage.setItem(FEED_FILTERS_STORAGE_KEY, "{bozuk-json");
    const broken = readStoredFeedFilters(storage);
    assert.equal(broken.wasCorrupted, true);
    assert.deepEqual(broken.filters, DEFAULT_FEED_FILTERS);

    // 2. Yanlış kök tip (dizi)
    storage.setItem(FEED_FILTERS_STORAGE_KEY, JSON.stringify(["invalid"]));
    const arrayRoot = readStoredFeedFilters(storage);
    assert.equal(arrayRoot.wasCorrupted, true);
    assert.deepEqual(arrayRoot.filters, DEFAULT_FEED_FILTERS);

    // 3. Desteklenmeyen sürüm
    storage.setItem(
      FEED_FILTERS_STORAGE_KEY,
      JSON.stringify({ version: 99, filters: { brand: "zara" } })
    );
    const badVersion = readStoredFeedFilters(storage);
    assert.equal(badVersion.wasCorrupted, true);
    assert.deepEqual(badVersion.filters, DEFAULT_FEED_FILTERS);

    // 4. Geçerli sürüm ama geçersiz alan değerleri (bilinmeyen marka, kids cinsiyet, kötü sort)
    storage.setItem(
      FEED_FILTERS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        filters: {
          gender: "kids",
          brand: "sahte_marka",
          size: "  m  ",
          q: "  ceket  ",
          onlyDiscounted: "true",
          onlyCritical: 123,
          sort: "hacked_sort",
        },
      })
    );
    const sanitized = readStoredFeedFilters(storage);
    assert.equal(sanitized.wasCorrupted, false);
    assert.deepEqual(sanitized.filters, {
      gender: "all",
      brand: "",
      size: "M",
      q: "ceket",
      onlyDiscounted: true,
      onlyCritical: false,
      sort: "discount_desc",
    });
  });

  it("filtre kaydetme ve sıfırlama yalnızca kendi anahtarını yönetir; diğer /settings anahtarlarına asla dokunmaz", () => {
    const storage = new MemoryStorage();
    // /settings veya diğer modüllere ait harici anahtarları simüle et
    storage.setItem("ir_settings_push_hint_v1", '{"enabled":true}');
    storage.setItem("unrelated_user_pref", "keep-me");

    const customFilters: FeedFilters = {
      gender: "men",
      brand: "mavi",
      size: "L",
      q: "jean",
      onlyDiscounted: true,
      onlyCritical: false,
      sort: "price_asc",
    };

    assert.equal(writeStoredFeedFilters(customFilters, storage), true);
    const loaded = readStoredFeedFilters(storage);
    assert.equal(loaded.wasCorrupted, false);
    assert.deepEqual(loaded.filters, customFilters);

    const apiUrl = buildCatalogApiUrl(customFilters, 2, 24);
    assert.match(apiUrl, /gender=men/);
    assert.match(apiUrl, /brand=mavi/);
    assert.match(apiUrl, /size=L/);
    assert.match(apiUrl, /page=2/);

    // Filtre sıfırlama: yalnızca akış anahtarı silinir, clear() çağrılmaz, diğer anahtarlar korunur
    const resetResult = resetStoredFeedFilters(storage);
    assert.deepEqual(resetResult, DEFAULT_FEED_FILTERS);
    assert.equal(storage.clearCalled, false);
    assert.equal(storage.getItem(FEED_FILTERS_STORAGE_KEY), null);
    assert.equal(
      storage.getItem("ir_settings_push_hint_v1"),
      '{"enabled":true}'
    );
    assert.equal(storage.getItem("unrelated_user_pref"), "keep-me");

    // Hata fırlatan storage (gizli sekme / kota aşımı) uygulamayı çökertmez
    const throwingStorage: StorageLike = {
      getItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("QuotaExceededError");
      },
      removeItem() {
        throw new Error("SecurityError");
      },
    };
    assert.deepEqual(
      readStoredFeedFilters(throwingStorage).filters,
      DEFAULT_FEED_FILTERS
    );
    assert.equal(writeStoredFeedFilters(customFilters, throwingStorage), false);
    assert.deepEqual(
      resetStoredFeedFilters(throwingStorage),
      DEFAULT_FEED_FILTERS
    );
  });
});

describe("Faz 9 — Güvenlik, URL Doğrulama, UX Kuralları ve Performans Denetimi", () => {
  it("yalnızca https:// URL kabul eder; gerçek indirim ile liste indirimini ve bilinmeyen stoku ayırır", () => {
    assert.equal(
      sanitizeHttpsUrl("https://www.zara.com/tr/urun-1"),
      "https://www.zara.com/tr/urun-1"
    );
    assert.equal(sanitizeHttpsUrl("http://www.zara.com/tr/urun-1"), null);
    assert.equal(sanitizeHttpsUrl("javascript:alert(1)"), null);
    assert.equal(sanitizeHttpsUrl("data:text/html,<script>1</script>"), null);
    assert.equal(sanitizeHttpsUrl("https://user:pass@www.zara.com/tr/1"), null);
    assert.equal(sanitizeHttpsUrl("   "), null);

    // Mağaza liste fiyatı yüksek olsa bile discount_rate=0 ise gerçek indirim sayılmaz;
    // has_critical_stock=true ama critical_sizes=[] ise sahte aciliyet gösterilmez.
    const row: RawProductRow = {
      id: "00000000-0000-4000-8000-111111111111",
      brand: "mango",
      title: "Pamuklu Gömlek",
      gender: "women",
      category_type: "clothing",
      product_url: "http://insecure.mango.com/item",
      image_url: "javascript:alert(1)",
      currency: "TRY",
      list_price: 2000,
      current_price: 1200,
      prev_verified_price: null,
      discount_rate: 0,
      list_discount_rate: 40,
      in_stock_sizes: [],
      critical_sizes: [],
      has_critical_stock: true,
      updated_at: "2026-12-15T10:00:00.000Z",
    };

    const sanitized = sanitizeCatalogProduct(row);
    assert.ok(sanitized);
    assert.equal(sanitized.productUrl, null);
    assert.equal(sanitized.imageUrl, null);
    assert.equal(sanitized.hasVerifiedDiscount, false);
    assert.equal(sanitized.discountRate, 0);
    assert.equal(sanitized.hasCriticalStock, false);

    // Query parametre doğrulaması
    const parsedQuery = normalizeCatalogQuery(
      new URLSearchParams("gender=invalid&brand=fake&page=-5&pageSize=999")
    );
    assert.equal(parsedQuery.gender, "all");
    assert.equal(parsedQuery.brand, "");
    assert.equal(parsedQuery.page, 1);
    assert.equal(parsedQuery.pageSize, 48);
  });

  it("brands.ts ile config/brands.json %100 uyumludur; select('*') ve dangerouslySetInnerHTML sıfırdır", () => {
    const repoRoot = path.resolve(process.cwd(), "..");
    const brandsJson = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "config", "brands.json"), "utf8")
    ) as {
      groups: Array<{ id: string; label: string; brands: string[] }>;
      brands: Array<{
        slug: string;
        name: string;
        group: string;
        category_type: string;
      }>;
    };

    assert.equal(BRAND_GROUPS.length, 5);
    assert.equal(BRAND_CATALOG.length, 20);
    assert.deepEqual(
      BRAND_GROUPS.map((g) => ({
        id: g.id,
        label: g.label,
        brands: [...g.brands],
      })),
      brandsJson.groups
    );
    assert.deepEqual(
      BRAND_CATALOG.map((b) => ({
        slug: b.slug,
        name: b.name,
        group: b.group,
        category_type: b.categoryType,
      })),
      brandsJson.brands.map((b) => ({
        slug: b.slug,
        name: b.name,
        group: b.group,
        category_type: b.category_type,
      }))
    );

    // Minimum sütun kontrolü
    assert.ok(!PRODUCT_CARD_COLUMNS.includes("*"));

    // Tüm web/src kaynak dosyalarında güvenlik ve performans denetimi
    const srcDir = path.join(process.cwd(), "src");
    const sourceFiles = collectFilesRecursively(srcDir);
    assert.ok(sourceFiles.length > 0);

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

      // İstemci/katalog katmanında gizli anahtar sızıntısı olmamalı
      const normalizedPath = filePath.replace(/\\/g, "/");
      if (
        normalizedPath.includes("/src/components/") ||
        normalizedPath.includes("/src/lib/catalog/") ||
        normalizedPath.endsWith("/src/app/page.tsx")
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

    // 3 rota için loading.tsx ve <Suspense> kontrolü
    const requiredRoutes = [
      "src/app/loading.tsx",
      "src/app/status/loading.tsx",
      "src/app/settings/loading.tsx",
    ];
    for (const relPath of requiredRoutes) {
      assert.ok(
        fs.existsSync(path.join(process.cwd(), relPath)),
        `Eksik loading.tsx: ${relPath}`
      );
    }

    for (const pageRel of [
      "src/app/page.tsx",
      "src/app/status/page.tsx",
      "src/app/settings/page.tsx",
    ]) {
      const content = fs.readFileSync(path.join(process.cwd(), pageRel), "utf8");
      assert.ok(
        content.includes("<Suspense"),
        `Eksik <Suspense> sınırı: ${pageRel}`
      );
    }

    // BottomNav erişilebilirlik & iOS safe-area kontrolü
    const bottomNavSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/BottomNav.tsx"),
      "utf8"
    );
    assert.ok(bottomNavSrc.includes('aria-current={active ? "page" : undefined}'));
    assert.ok(bottomNavSrc.includes('href: "/"'));
    assert.ok(bottomNavSrc.includes('href: "/status"'));
    assert.ok(bottomNavSrc.includes('href: "/settings"'));
    assert.ok(bottomNavSrc.includes("min-h-[48px]"));
    assert.ok(bottomNavSrc.includes("min-w-[44px]"));

    const globalsCss = fs.readFileSync(
      path.join(process.cwd(), "src/app/globals.css"),
      "utf8"
    );
    assert.ok(globalsCss.includes("env(safe-area-inset-bottom"));

    // Katalog önbellek revalidate TTL & push no-store ayrımı
    const catalogServerSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/catalog/server.ts"),
      "utf8"
    );
    assert.ok(catalogServerSrc.includes('"use cache"'));
    assert.ok(catalogServerSrc.includes("cacheLife("));
    assert.ok(catalogServerSrc.includes("revalidate:"));

    const pushConstantsSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/push/constants.ts"),
      "utf8"
    );
    assert.ok(pushConstantsSrc.includes("no-store"));
  });
});
