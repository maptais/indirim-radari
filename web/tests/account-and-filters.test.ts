import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  formatProfileSummaryLabel,
  getCombinedProfileSizes,
  mapProfileGenderToAdultGenders,
  mapProfileGenderToPushChoice,
  SAVED_PRODUCT_COLUMNS,
  USER_PROFILE_COLUMNS,
  type UserProfile,
} from "../src/lib/account/types";
import {
  isValidAccountUuid,
  profileUpdateSchema,
  resolveTrustedSiteOrigin,
  sanitizeInternalNextPath,
  sanitizeUserProfileRow,
  savedProductMutationSchema,
} from "../src/lib/account/validation";
import {
  extractPantsWaist,
  normalizeClothingSizeToken,
  OUTERWEAR_EU_SIZES,
  PANTS_WAIST_EU_SIZES,
  SHOE_SIZE_OPTIONS,
  sortSizesLogically,
} from "../src/lib/sizes";
import {
  classifyProductSizeBucket,
  matchesCategoryRuleInMemory,
} from "../src/lib/catalog/categories";
import { getOptimizedCardImageUrl } from "../src/components/catalog/ProductCard";
import { getHardenedSupabaseCookieOptions } from "../src/lib/supabase/config";
import {
  executeCatalogQuery,
  InMemoryCatalogRepository,
  type SyntheticProductRecord,
} from "../src/lib/catalog/repository";
import {
  BRAND_GROUPS,
  ENABLED_BRAND_CATALOG,
  ENABLED_BRAND_GROUPS,
} from "../src/lib/brands";
import {
  buildCatalogApiUrl,
  buildFeedHref,
  buildPaginationItems,
  FEED_FILTERS_STORAGE_KEY,
  parseFeedStateFromSearchParams,
  readStoredFeedFilters,
  type StorageLike,
} from "../src/lib/catalog/storage";
import { normalizeCatalogQuery } from "../src/lib/catalog/sanitize";
import { DEFAULT_FEED_FILTERS } from "../src/lib/catalog/types";

describe("Kişisel Hesap, Onboarding Doğrulama ve Profil Eşleme", () => {
  it("profil cinsiyet ve bedenlerini katalog ve bildirim kurallarına doğru dönüştürür", () => {
    assert.deepEqual(mapProfileGenderToAdultGenders("men"), ["men", "unisex"]);
    assert.deepEqual(mapProfileGenderToAdultGenders("women"), [
      "women",
      "unisex",
    ]);
    assert.deepEqual(mapProfileGenderToAdultGenders("unisex"), [
      "men",
      "women",
      "unisex",
    ]);

    assert.equal(mapProfileGenderToPushChoice("men"), "men");
    assert.equal(mapProfileGenderToPushChoice("women"), "women");
    assert.equal(mapProfileGenderToPushChoice("unisex"), "all");

    const profile: UserProfile = {
      userId: "00000000-0000-4000-8000-000000000001",
      displayName: "Deniz",
      gender: "men",
      clothingSizes: ["M", "L"],
      outerwearSizes: ["L", "50"],
      pantsSizes: ["34"],
      shoeSizes: ["42", "42.5"],
      favoriteBrands: ["zara", "sneaksup"],
      onboardingCompleted: true,
      updatedAt: "2026-12-22T12:00:00.000Z",
    };

    assert.deepEqual(getCombinedProfileSizes(profile), [
      "M",
      "L",
      "50",
      "34",
      "42",
      "42.5",
    ]);
    assert.equal(formatProfileSummaryLabel(profile), "Erkek · M, L, 50 +3");
    assert.ok(!USER_PROFILE_COLUMNS.includes("*"));
    assert.ok(USER_PROFILE_COLUMNS.includes("outerwear_sizes"));
    assert.ok(USER_PROFILE_COLUMNS.includes("pants_sizes"));
    assert.ok(!SAVED_PRODUCT_COLUMNS.includes("*"));
  });

  it("profil şeması, UUID doğrulama ve open-redirect korumasını sıkı uygular", () => {
    const valid = profileUpdateSchema.safeParse({
      display_name: "  Ayşe  ",
      gender: "women",
      clothing_sizes: [" s ", "M", "s"],
      outerwear_sizes: ["m", "EU 48", "48"],
      pants_sizes: ["s", "34", "EU 40"],
      shoe_sizes: ["38", "42,5", "42 1/2", "42½"],
      favorite_brands: ["ZARA", "mango", "zara"],
      onboarding_completed: true,
    });
    assert.equal(valid.success, true);
    if (valid.success) {
      assert.equal(valid.data.display_name, "Ayşe");
      assert.deepEqual(valid.data.clothing_sizes, ["S", "M"]);
      assert.deepEqual(valid.data.outerwear_sizes, ["M", "48"]);
      assert.deepEqual(valid.data.pants_sizes, ["S", "34", "40"]);
      assert.deepEqual(valid.data.shoe_sizes, ["38", "42.5"]);
      assert.deepEqual(valid.data.favorite_brands, ["zara", "mango"]);
    }

    const badBrand = profileUpdateSchema.safeParse({
      gender: "men",
      favorite_brands: ["bilinmeyen_marka"],
    });
    assert.equal(badBrand.success, false);

    assert.equal(
      isValidAccountUuid("00000000-0000-4000-8000-000000000010"),
      true
    );
    assert.equal(isValidAccountUuid("not-a-uuid"), false);
    assert.equal(
      savedProductMutationSchema.safeParse({
        product_id: "00000000-0000-4000-8000-000000000010",
      }).success,
      true
    );
    assert.equal(
      savedProductMutationSchema.safeParse({ product_id: "123" }).success,
      false
    );

    // Open-redirect koruması
    assert.equal(sanitizeInternalNextPath("/settings"), "/settings");
    assert.equal(sanitizeInternalNextPath("/?view=saved"), "/?view=saved");
    assert.equal(sanitizeInternalNextPath("https://evil.example"), "/");
    assert.equal(sanitizeInternalNextPath("//evil.example/path"), "/");
    assert.equal(sanitizeInternalNextPath("/\\evil.example"), "/");

    const sanitizedRow = sanitizeUserProfileRow({
      user_id: "00000000-0000-4000-8000-000000000002",
      display_name: "  Ali ",
      gender: "invalid_gender",
      clothing_sizes: [" m ", "M"],
      outerwear_sizes: ["L", "EU 50"],
      pants_sizes: ["34", "42"],
      shoe_sizes: ["42,5", "42 1/2"],
      favorite_brands: ["zara", "sahte_marka"],
      onboarding_completed: true,
      updated_at: "2026-12-22T12:00:00.000Z",
    });
    assert.ok(sanitizedRow);
    assert.equal(sanitizedRow.gender, "unisex");
    assert.deepEqual(sanitizedRow.clothingSizes, ["M"]);
    assert.deepEqual(sanitizedRow.outerwearSizes, ["L", "50"]);
    assert.deepEqual(sanitizedRow.pantsSizes, ["34", "42"]);
    assert.deepEqual(sanitizedRow.shoeSizes, ["42.5"]);
    assert.deepEqual(sanitizedRow.favoriteBrands, ["zara"]);
  });

  it("origin sabitleme, Supabase HttpOnly/Secure çerezleri, /api/catalog proxy dışlaması ve e-posta numaralandırma korumasını doğrular", () => {
    // 1. resolveTrustedSiteOrigin: üretimde yalnız doğrulanmış https:// ortam değişkeni, request.url fallback yok
    assert.equal(
      resolveTrustedSiteOrigin("https://evil-host.example/api/auth/register", {
        NODE_ENV: "production",
        NEXT_PUBLIC_SITE_URL: "https://indirimradari.com/subpath",
      }),
      "https://indirimradari.com"
    );
    assert.equal(
      resolveTrustedSiteOrigin("https://evil-host.example/api/auth/register", {
        NODE_ENV: "production",
        APP_URL: "https://app.indirimradari.com",
      }),
      "https://app.indirimradari.com"
    );
    assert.equal(
      resolveTrustedSiteOrigin("https://evil-host.example/api/auth/register", {
        NODE_ENV: "production",
        NEXT_PUBLIC_SITE_URL: "http://insecure.example",
      }),
      null
    );
    assert.equal(
      resolveTrustedSiteOrigin("https://evil-host.example/api/auth/register", {
        NODE_ENV: "production",
      }),
      null
    );
    // Geliştirme/test ortamında güvenli request.url fallback desteklenir
    assert.equal(
      resolveTrustedSiteOrigin("http://localhost:3000/api/auth/register", {
        NODE_ENV: "development",
      }),
      "http://localhost:3000"
    );

    // 2. Supabase Auth çerezleri HttpOnly + SameSite=Lax + üretimde Secure
    assert.deepEqual(getHardenedSupabaseCookieOptions("production"), {
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      path: "/",
    });
    assert.deepEqual(getHardenedSupabaseCookieOptions("development"), {
      httpOnly: true,
      sameSite: "lax",
      secure: false,
      path: "/",
    });

    const webRoot = process.cwd();
    const serverSrc = fs.readFileSync(
      path.join(webRoot, "src/lib/supabase/server.ts"),
      "utf8"
    );
    assert.ok(serverSrc.includes("httpOnly: true"));
    assert.ok(serverSrc.includes('sameSite: "lax"'));
    assert.ok(serverSrc.includes("getHardenedSupabaseCookieOptions"));

    const sessionSrc = fs.readFileSync(
      path.join(webRoot, "src/lib/supabase/session.ts"),
      "utf8"
    );
    assert.ok(sessionSrc.includes("httpOnly: true"));
    assert.ok(sessionSrc.includes('sameSite: "lax"'));
    assert.ok(sessionSrc.includes("shouldSkipSessionRefresh"));
    assert.ok(sessionSrc.includes('Vary", "Cookie"'));

    // 3. proxy.ts /api/catalog yolunu oturum yenilemesinden dışlar
    const proxySrc = fs.readFileSync(path.join(webRoot, "src/proxy.ts"), "utf8");
    assert.ok(proxySrc.includes("api/catalog"));

    // 4. Kayıt ucu kayıtlı e-posta ifşa etmez ve origin için resolveTrustedSiteOrigin kullanır
    const registerSrc = fs.readFileSync(
      path.join(webRoot, "src/app/api/auth/register/route.ts"),
      "utf8"
    );
    assert.ok(!registerSrc.includes("zaten kayıtlı"));
    assert.ok(registerSrc.includes("resolveTrustedSiteOrigin"));
    assert.ok(registerSrc.includes('Vary: "Cookie"'));
    assert.ok(registerSrc.includes("registerIpRateLimiter"));

    // 5. /auth/callback no-store + Vary: Cookie + resolveTrustedSiteOrigin kullanır
    const callbackSrc = fs.readFileSync(
      path.join(webRoot, "src/app/auth/callback/route.ts"),
      "utf8"
    );
    assert.ok(callbackSrc.includes("resolveTrustedSiteOrigin"));
    assert.ok(callbackSrc.includes("PRIVATE_NO_STORE_CACHE_CONTROL"));
    assert.ok(callbackSrc.includes('Vary: "Cookie"'));

    // 6. Logout push user_id bağını koparır ve ir_push_owner çerezini temizler
    const logoutSrc = fs.readFileSync(
      path.join(webRoot, "src/app/api/auth/logout/route.ts"),
      "utf8"
    );
    assert.ok(logoutSrc.includes("unlinkPushSubscriptionForUserByToken"));
    assert.ok(logoutSrc.includes("OWNER_TOKEN_COOKIE_NAME"));
    assert.ok(logoutSrc.includes("maxAge: 0"));
    assert.ok(logoutSrc.includes('Vary: "Cookie"'));

    // 7. Tüm özel API uçları Vary: Cookie başlığı içerir
    for (const relPath of [
      "src/app/api/account/me/route.ts",
      "src/app/api/account/profile/route.ts",
      "src/app/api/auth/login/route.ts",
      "src/app/api/auth/register/route.ts",
      "src/app/api/auth/logout/route.ts",
      "src/app/api/saved/route.ts",
      "src/app/api/saved/[productId]/route.ts",
    ]) {
      const content = fs.readFileSync(path.join(webRoot, relPath), "utf8");
      assert.ok(
        content.includes('Vary: "Cookie"'),
        `${relPath} Vary: Cookie başlığı içermeli`
      );
    }

    // 8. Kritik uçlarda uygulama-düzeyi oran sınırı tanımlı
    const loginSrc = fs.readFileSync(
      path.join(webRoot, "src/app/api/auth/login/route.ts"),
      "utf8"
    );
    assert.ok(loginSrc.includes("loginIpRateLimiter"));

    const profileSrc = fs.readFileSync(
      path.join(webRoot, "src/app/api/account/profile/route.ts"),
      "utf8"
    );
    assert.ok(profileSrc.includes("profileUpdateRateLimiter"));

    const catalogRouteSrc = fs.readFileSync(
      path.join(webRoot, "src/app/api/catalog/route.ts"),
      "utf8"
    );
    assert.ok(catalogRouteSrc.includes("catalogRateLimiter"));
  });
});

describe("Sadeleştirilmiş Ana Ekran — Kategori, Çoklu Cinsiyet ve Çoklu Beden Profil Filtresi", () => {
  it("profil cinsiyet (men+unisex), çoklu beden ve ürün türü (clothing/shoes) filtrelerini sayfalama öncesi uygular", async () => {
    const rows: SyntheticProductRecord[] = [
      {
        id: "00000000-0000-4000-8000-000000000101",
        brand: "zara",
        title: "Erkek Keten Gömlek",
        gender: "men",
        category_type: "clothing",
        product_url: "https://www.zara.com/tr/1",
        image_url: null,
        currency: "TRY",
        list_price: 1500,
        current_price: 900,
        prev_verified_price: 1200,
        discount_rate: 25,
        list_discount_rate: 40,
        in_stock_sizes: ["M", "L"],
        critical_sizes: [],
        has_critical_stock: false,
        updated_at: "2026-12-22T10:00:00.000Z",
        is_active: true,
      },
      {
        id: "00000000-0000-4000-8000-000000000102",
        brand: "mango",
        title: "Kadın İpek Bluz",
        gender: "women",
        category_type: "clothing",
        product_url: "https://shop.mango.com/tr/2",
        image_url: null,
        currency: "TRY",
        list_price: 1600,
        current_price: 1000,
        prev_verified_price: 1400,
        discount_rate: 28.57,
        list_discount_rate: 37.5,
        in_stock_sizes: ["S", "M"],
        critical_sizes: [],
        has_critical_stock: false,
        updated_at: "2026-12-22T10:00:00.000Z",
        is_active: true,
      },
      {
        id: "00000000-0000-4000-8000-000000000103",
        brand: "sneaksup",
        title: "Unisex Koşu Sneaker",
        gender: "unisex",
        category_type: "shoes",
        product_url: "https://www.sneaksup.com/3",
        image_url: null,
        currency: "TRY",
        list_price: 3500,
        current_price: 2500,
        prev_verified_price: 3000,
        discount_rate: 16.67,
        list_discount_rate: 28.57,
        in_stock_sizes: ["42", "44"],
        critical_sizes: ["42"],
        has_critical_stock: true,
        updated_at: "2026-12-22T10:00:00.000Z",
        is_active: true,
      },
    ];

    const repo = new InMemoryCatalogRepository(rows);

    // Profilime Göre Açık: Erkek + Unisex & bedenler [M, 42]
    const profileRes = await executeCatalogQuery(repo, {
      genders: ["men", "unisex"],
      sizes: ["M", "42"],
    });
    assert.equal(profileRes.ok, true);
    assert.equal(profileRes.totalMatched, 2);
    assert.deepEqual(
      profileRes.items.map((item) => item.id).sort(),
      [
        "00000000-0000-4000-8000-000000000101",
        "00000000-0000-4000-8000-000000000103",
      ]
    );

    // Ürün Türü: yalnızca Ayakkabı
    const shoesOnly = await executeCatalogQuery(repo, {
      categoryType: "shoes",
      genders: ["men", "unisex"],
      sizes: ["42"],
    });
    assert.equal(shoesOnly.ok, true);
    assert.equal(shoesOnly.totalMatched, 1);
    assert.equal(
      shoesOnly.items[0]?.id,
      "00000000-0000-4000-8000-000000000103"
    );

    // URL serileştirme
    const url = buildCatalogApiUrl(
      { ...DEFAULT_FEED_FILTERS, categoryType: "shoes", subCategory: "sneakers" },
      1,
      24,
      { genders: ["men", "unisex"], sizes: ["42", "43"] }
    );
    assert.match(url, /categoryType=shoes/);
    assert.match(url, /subCategory=sneakers/);
    assert.match(url, /genders=men%2Cunisex/);
    assert.match(url, /sizes=42%2C43/);
  });

  it("iki kademeli kategori/alt kategori filtreleri çakışmasız çalışır ve eski localStorage değerleri güvenle Tümü'ne düşer", async () => {
    const baseRow: Omit<
      SyntheticProductRecord,
      "id" | "brand" | "title" | "category_type"
    > = {
      gender: "unisex",
      product_url: "https://www.zara.com/tr/item",
      image_url: null,
      currency: "TRY",
      list_price: 2000,
      current_price: 1000,
      prev_verified_price: 1500,
      discount_rate: 33.33,
      list_discount_rate: 50,
      in_stock_sizes: ["M", "42"],
      critical_sizes: [],
      has_critical_stock: false,
      updated_at: "2026-12-22T10:00:00.000Z",
      is_active: true,
    };

    const rows: SyntheticProductRecord[] = [
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000201",
        brand: "bershka",
        title: "Midi Boy Suni Deri Trençkot",
        category_type: "clothing",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000202",
        brand: "fashfed",
        title: "Tommy Hilfiger Boyfriend Denim Ceket",
        category_type: "mixed",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000203",
        brand: "zara",
        title: "Şişme Yelek",
        category_type: "clothing",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000204",
        brand: "hm",
        title: "Oversize Kapüşonlu Sweatshirt",
        category_type: "clothing",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000205",
        brand: "mavi",
        title: "Petek Dokulu Triko Kazak",
        category_type: "clothing",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000206",
        brand: "mango",
        title: "Keten Oversize Gömlek",
        category_type: "clothing",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000207",
        brand: "fashfed",
        title: "Lacoste Classic Fit Polo Tişört",
        category_type: "mixed",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000208",
        brand: "mavi",
        title: "Slim Fit Mavi Jean",
        category_type: "clothing",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000209",
        brand: "bershka",
        title: "Baggy Fit Kargo Pantolon",
        category_type: "clothing",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000210",
        brand: "defacto",
        title: "Regular Fit Eşofman Altı",
        category_type: "clothing",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000211",
        brand: "zara",
        title: "Keten Bermuda Şort",
        category_type: "clothing",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000212",
        brand: "mango",
        title: "Pileli Midi Etek",
        category_type: "clothing",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000213",
        brand: "fashfed",
        title: "Nike Dunk Low Retro Erkek Sneaker",
        category_type: "mixed",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000214",
        brand: "instreet",
        title: "Deri Chelsea Bot",
        category_type: "shoes",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000215",
        brand: "barcin",
        title: "New Balance 530 Koşu Ayakkabısı",
        category_type: "shoes",
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000216",
        brand: "instreet",
        title: "Süet Günlük Loafer Ayakkabı",
        category_type: "shoes",
      },
    ];

    const repo = new InMemoryCatalogRepository(rows);

    // 1. Üst Giyim (Tümü): 201..207 gelmeli; şort, pantolon, jean, etek, ayakkabı asla gelmemeli
    const topsAll = await executeCatalogQuery(repo, { categoryType: "tops" });
    assert.deepEqual(
      topsAll.items.map((i) => i.id).sort(),
      [
        "00000000-0000-4000-8000-000000000201",
        "00000000-0000-4000-8000-000000000202",
        "00000000-0000-4000-8000-000000000203",
        "00000000-0000-4000-8000-000000000204",
        "00000000-0000-4000-8000-000000000205",
        "00000000-0000-4000-8000-000000000206",
        "00000000-0000-4000-8000-000000000207",
      ]
    );

    // Mont & Kaban: Trençkot gelmeli, Şişme Yelek gelmemeli
    const coats = await executeCatalogQuery(repo, {
      categoryType: "tops",
      subCategory: "coats",
    });
    assert.deepEqual(
      coats.items.map((i) => i.id),
      ["00000000-0000-4000-8000-000000000201"]
    );

    // Gömlek: Keten Gömlek gelmeli; Tişört/Sweatshirt gelmemeli
    const shirts = await executeCatalogQuery(repo, {
      categoryType: "tops",
      subCategory: "shirts",
    });
    assert.deepEqual(
      shirts.items.map((i) => i.id),
      ["00000000-0000-4000-8000-000000000206"]
    );

    // 2. Alt Giyim (Tümü): 208..212 gelmeli; Denim Ceket, Trençkot, Petek Kazak gelmemeli
    const bottomsAll = await executeCatalogQuery(repo, {
      categoryType: "bottoms",
    });
    assert.deepEqual(
      bottomsAll.items.map((i) => i.id).sort(),
      [
        "00000000-0000-4000-8000-000000000208",
        "00000000-0000-4000-8000-000000000209",
        "00000000-0000-4000-8000-000000000210",
        "00000000-0000-4000-8000-000000000211",
        "00000000-0000-4000-8000-000000000212",
      ]
    );

    // Etek: yalnızca Pileli Midi Etek (Petek Dokulu Kazak sızmamalı)
    const skirts = await executeCatalogQuery(repo, {
      categoryType: "bottoms",
      subCategory: "skirts",
    });
    assert.deepEqual(
      skirts.items.map((i) => i.id),
      ["00000000-0000-4000-8000-000000000212"]
    );

    // 3. Ayakkabı (Tümü): 213..216 gelmeli; fashfed giyim ürünleri (202, 207) sızmamalı
    const shoesAll = await executeCatalogQuery(repo, {
      categoryType: "shoes",
    });
    assert.deepEqual(
      shoesAll.items.map((i) => i.id).sort(),
      [
        "00000000-0000-4000-8000-000000000213",
        "00000000-0000-4000-8000-000000000214",
        "00000000-0000-4000-8000-000000000215",
        "00000000-0000-4000-8000-000000000216",
      ]
    );

    const boots = await executeCatalogQuery(repo, {
      categoryType: "shoes",
      subCategory: "boots",
    });
    assert.deepEqual(
      boots.items.map((i) => i.id),
      ["00000000-0000-4000-8000-000000000214"]
    );

    // 4. localStorage eski `clothing` / `giyim` değerleri güvenli varsayılana (Tümü) düşer
    const map = new Map<string, string>();
    const fakeStorage: StorageLike = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => map.set(k, v),
      removeItem: (k) => {
        map.delete(k);
      },
    };

    for (const legacyCategory of ["clothing", "giyim", "GIYIM"]) {
      fakeStorage.setItem(
        FEED_FILTERS_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          filters: {
            ...DEFAULT_FEED_FILTERS,
            brand: "zara",
            categoryType: legacyCategory,
            subCategory: "shirts",
          },
        })
      );
      const read = readStoredFeedFilters(fakeStorage);
      assert.equal(read.wasCorrupted, false);
      assert.equal(read.filters.brand, "zara");
      assert.equal(read.filters.categoryType, undefined);
      assert.equal(read.filters.subCategory, undefined);
    }

    // 5. Uyuşmayan ana/alt kategori kombinasyonu URL sorgusunda temizlenir
    const mismatched = normalizeCatalogQuery(
      new URLSearchParams("categoryType=tops&subCategory=sneakers")
    );
    assert.equal(mismatched.categoryType, "tops");
    assert.equal(mismatched.subCategory, undefined);
  });

  it("buçuklu ayakkabı (42,5 / 42 1/2), kaban EU bedeni, 34/32 pantolon bel eşleşmesi ve 42 pantolon / 42 ayakkabı ayrımını doğrular", async () => {
    // 1. Beden seçenek sabitlerinin doğruluğu
    assert.equal(SHOE_SIZE_OPTIONS.length, 21);
    assert.equal(SHOE_SIZE_OPTIONS[0], "36");
    assert.equal(SHOE_SIZE_OPTIONS[1], "36.5");
    assert.equal(SHOE_SIZE_OPTIONS[13], "42.5");
    assert.equal(SHOE_SIZE_OPTIONS[20], "46");
    assert.deepEqual([...OUTERWEAR_EU_SIZES], ["44", "46", "48", "50", "52", "54"]);
    assert.deepEqual(
      [...PANTS_WAIST_EU_SIZES],
      ["28", "29", "30", "31", "32", "33", "34", "36", "38", "40", "42", "44", "46"]
    );

    const baseRow: Omit<
      SyntheticProductRecord,
      "id" | "brand" | "title" | "category_type" | "in_stock_sizes"
    > = {
      gender: "men",
      product_url: "https://www.zara.com/tr/test-item",
      image_url: null,
      currency: "TRY",
      list_price: 2500,
      current_price: 1500,
      prev_verified_price: 2000,
      discount_rate: 25,
      list_discount_rate: 40,
      critical_sizes: [],
      has_critical_stock: false,
      updated_at: "2026-12-24T00:00:00.000Z",
      is_active: true,
    };

    const rows: SyntheticProductRecord[] = [
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000301",
        brand: "zara",
        title: "Pamuklu Bisiklet Yaka Tişört",
        category_type: "clothing",
        in_stock_sizes: ["M"],
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000302",
        brand: "massimodutti",
        title: "Yün Karışımlı Kaşe Kaban",
        category_type: "clothing",
        in_stock_sizes: ["EU 50"],
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000303",
        brand: "massimodutti",
        title: "Kaşe Kaban (Yalnız M)",
        category_type: "clothing",
        in_stock_sizes: ["M"],
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000304",
        brand: "mavi",
        title: "Jake Slim Fit Jean Pantolon",
        category_type: "clothing",
        in_stock_sizes: ["34/32", "36/32"],
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000305",
        brand: "mavi",
        title: "Straight Fit Jean (Bel 32 Boy 34)",
        category_type: "clothing",
        in_stock_sizes: ["32/34"],
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000306",
        brand: "zara",
        title: "Slim Fit Kumaş Pantolon",
        category_type: "clothing",
        in_stock_sizes: ["42"],
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000307",
        brand: "sneaksup",
        title: "Nike Air Force Sneaker (Virgüllü 42,5)",
        category_type: "shoes",
        in_stock_sizes: ["42,5"],
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000308",
        brand: "barcin",
        title: "Adidas Gazelle Sneaker (Kesirli 42 1/2)",
        category_type: "shoes",
        in_stock_sizes: ["42 1/2"],
      },
      {
        ...baseRow,
        id: "00000000-0000-4000-8000-000000000309",
        brand: "barcin",
        title: "New Balance Koşu Ayakkabısı (42 Numara)",
        category_type: "shoes",
        in_stock_sizes: ["42"],
      },
    ];

    const repo = new InMemoryCatalogRepository(rows);

    // 2. Kategoriye duyarlı ana akış profil filtresi:
    //    Üst: M, Dış Giyim: 50, Pantolon: 34 & 42, Ayakkabı: 42.5
    const categorizedRes = await executeCatalogQuery(repo, {
      clothingSizes: ["M"],
      outerwearSizes: ["50"],
      pantsSizes: ["34", "42"],
      shoeSizes: ["42,5"],
    });
    assert.equal(categorizedRes.ok, true);
    assert.deepEqual(
      categorizedRes.items.map((item) => item.id).sort(),
      [
        "00000000-0000-4000-8000-000000000301", // Tişört M (üst giyim)
        "00000000-0000-4000-8000-000000000302", // Kaban EU 50 (dış giyim) — 303 (Kaban M) HARİÇ!
        "00000000-0000-4000-8000-000000000304", // Jean 34/32 -> bel 34 eşleşti! 305 (32/34) HARİÇ!
        "00000000-0000-4000-8000-000000000306", // Kumaş Pantolon 42
        "00000000-0000-4000-8000-000000000307", // Sneaker 42,5 -> 42.5 normalize eşleşti!
        "00000000-0000-4000-8000-000000000308", // Sneaker 42 1/2 -> 42.5 normalize eşleşti!
        // 309 (Ayakkabı 42) HARİÇ — 42 pantolon ile 42 ayakkabı KARIŞMAZ!
      ]
    );

    // 3. Yalnızca pantolon 42 seçildiğinde ayakkabı 42 asla dönmemeli
    const onlyPants42 = await executeCatalogQuery(repo, {
      pantsSizes: ["42"],
    });
    assert.deepEqual(
      onlyPants42.items.map((item) => item.id),
      ["00000000-0000-4000-8000-000000000306"]
    );

    // 4. Tekil beden filtresinde 42 1/2 ve 42,5 -> 42.5 normalize olarak her iki ayakkabıyı bulur
    const halfSizeSearch = await executeCatalogQuery(repo, {
      categoryType: "shoes",
      size: "42 1/2",
    });
    assert.equal(halfSizeSearch.appliedQuery.size, "42.5");
    assert.deepEqual(
      halfSizeSearch.items.map((item) => item.id).sort(),
      [
        "00000000-0000-4000-8000-000000000307",
        "00000000-0000-4000-8000-000000000308",
      ]
    );
    // Ürün kartındaki beden etiketi de 42.5 olarak normalize edilmiştir
    assert.deepEqual(halfSizeSearch.items[0]?.inStockSizes, ["42.5"]);

    // 5. URL serileştirme ve geri okuma (kategori bazlı beden parametreleri)
    const categorizedUrl = buildCatalogApiUrl(DEFAULT_FEED_FILTERS, 1, 24, {
      genders: ["men", "unisex"],
      clothingSizes: ["M"],
      outerwearSizes: ["L", "50"],
      pantsSizes: ["34", "42"],
      shoeSizes: ["42.5"],
    });
    assert.match(categorizedUrl, /clothingSizes=M/);
    assert.match(categorizedUrl, /outerwearSizes=L%2C50/);
    assert.match(categorizedUrl, /pantsSizes=34%2C42/);
    assert.match(categorizedUrl, /shoeSizes=42\.5/);

    const parsedFromUrl = normalizeCatalogQuery(
      new URLSearchParams(categorizedUrl.split("?")[1])
    );
    assert.deepEqual(parsedFromUrl.clothingSizes, ["M"]);
    assert.deepEqual(parsedFromUrl.outerwearSizes, ["L", "50"]);
    assert.deepEqual(parsedFromUrl.pantsSizes, ["34", "42"]);
    assert.deepEqual(parsedFromUrl.shoeSizes, ["42.5"]);
  });

  it("mantıksal beden sıralaması, niteleyici kategori çakışma önleme ve kesin tekil cinsiyet filtresini doğrular", async () => {
    // 1. Mantıksal beden sıralaması (alfabetik L M S XL XS XXL yerine XXS..3XL ve sayısal artan)
    assert.deepEqual(
      sortSizesLogically(["L", "M", "S", "XL", "XS", "XXL", "3XL", "XXS"]),
      ["XXS", "XS", "S", "M", "L", "XL", "XXL", "3XL"]
    );
    assert.deepEqual(
      sortSizesLogically(["43", "42.5", "40", "42 2/3", "42", "42 1/3", "38"]),
      ["38", "40", "42", "42 1/3", "42.5", "42 2/3", "43"]
    );
    assert.deepEqual(
      sortSizesLogically(["34/32", "30/30", "32/34", "32/30", "28"]),
      ["28", "30/30", "32/30", "32/34", "34/32"]
    );

    // 2. Niteleyici kategori çakışma önleme ("ceket görünümlü hırka", "gömlek yaka kaban", "etek uçları eşofman")
    const jacketLookCardigan = {
      title: "Ekru Bisiklet Yaka Ceket Görünümlü Crop Triko Hırka",
      category_type: "clothing",
    };
    assert.equal(matchesCategoryRuleInMemory(jacketLookCardigan, "tops", "jackets"), false);
    assert.equal(matchesCategoryRuleInMemory(jacketLookCardigan, "tops", "knitwear"), true);

    const lapelCoat = {
      title: "YARGICI Regular Ceket Yaka Uzun Kol Palto",
      category_type: "clothing",
    };
    assert.equal(matchesCategoryRuleInMemory(lapelCoat, "tops", "jackets"), false);
    assert.equal(matchesCategoryRuleInMemory(lapelCoat, "tops", "coats"), true);

    const shirtCollarJacket = {
      title: "Erkek Gömlek Yaka Ceket - Colton",
      category_type: "clothing",
    };
    assert.equal(matchesCategoryRuleInMemory(shirtCollarJacket, "tops", "shirts"), false);
    assert.equal(matchesCategoryRuleInMemory(shirtCollarJacket, "tops", "jackets"), true);

    const shirtCollarCoat = {
      title: "Oversize Gömlek Yaka Kaşe Kaban",
      category_type: "clothing",
    };
    assert.equal(matchesCategoryRuleInMemory(shirtCollarCoat, "tops", "shirts"), false);
    assert.equal(matchesCategoryRuleInMemory(shirtCollarCoat, "tops", "coats"), true);

    const poloCollarCoat = {
      title: "Regular Fit Polo Yaka Süet Mont",
      category_type: "clothing",
    };
    assert.equal(matchesCategoryRuleInMemory(poloCollarCoat, "tops", "tshirts"), false);
    assert.equal(matchesCategoryRuleInMemory(poloCollarCoat, "tops", "coats"), true);

    const hemJoggers = {
      title: "Rahat Kalıp Yüksek bel Lastikli etek uçları Eşofman Altı",
      category_type: "clothing",
    };
    assert.equal(matchesCategoryRuleInMemory(hemJoggers, "bottoms", "skirts"), false);
    assert.equal(matchesCategoryRuleInMemory(hemJoggers, "bottoms", "joggers"), true);

    // 3. Web tekil cinsiyet filtresi: Erkek -> yalnızca men, Kadın -> yalnızca women, Unisex -> yalnızca unisex
    const rows: SyntheticProductRecord[] = [
      {
        id: "00000000-0000-4000-8000-000000000401",
        brand: "zara",
        title: "Erkek Deri Ceket",
        gender: "men",
        category_type: "clothing",
        product_url: "https://www.zara.com/tr/erkek-deri-ceket",
        image_url: "https://static.zara.net/p1.jpg",
        currency: "TRY",
        list_price: 2500,
        current_price: 1999,
        prev_verified_price: 2500,
        discount_rate: 20,
        list_discount_rate: 20,
        in_stock_sizes: ["L", "M", "S", "XL", "XS", "XXL"],
        critical_sizes: ["XL", "S"],
        has_critical_stock: true,
        updated_at: "2026-12-25T15:00:00.000Z",
        is_active: true,
      },
      {
        id: "00000000-0000-4000-8000-000000000402",
        brand: "trendyolmilla",
        title: "Kadın Blazer Ceket",
        gender: "women",
        category_type: "clothing",
        product_url: "https://www.trendyol-milla.com/kadin-blazer-ceket",
        image_url: "https://cdn.dsmcdn.com/p2.jpg",
        currency: "TRY",
        list_price: 1500,
        current_price: 1200,
        prev_verified_price: 1500,
        discount_rate: 20,
        list_discount_rate: 20,
        in_stock_sizes: ["M", "S", "XS"],
        critical_sizes: [],
        has_critical_stock: false,
        updated_at: "2026-12-25T15:00:00.000Z",
        is_active: true,
      },
      {
        id: "00000000-0000-4000-8000-000000000403",
        brand: "bershka",
        title: "Unisex Bomber Ceket",
        gender: "unisex",
        category_type: "clothing",
        product_url: "https://www.bershka.com/tr/unisex-bomber-ceket",
        image_url: "https://static.bershka.net/p3.jpg",
        currency: "TRY",
        list_price: 2000,
        current_price: 1600,
        prev_verified_price: 2000,
        discount_rate: 20,
        list_discount_rate: 20,
        in_stock_sizes: ["L", "S", "M"],
        critical_sizes: [],
        has_critical_stock: false,
        updated_at: "2026-12-25T15:00:00.000Z",
        is_active: true,
      },
    ];
    const repo = new InMemoryCatalogRepository(rows);

    const menRes = await executeCatalogQuery(repo, { gender: "men", categoryType: "tops", subCategory: "jackets" });
    assert.deepEqual(menRes.items.map((i) => i.gender), ["men"]);
    // Kart bedenleri mantıksal sırada dönmeli
    assert.deepEqual(menRes.items[0]?.inStockSizes, ["XS", "S", "M", "L", "XL", "XXL"]);
    assert.deepEqual(menRes.items[0]?.criticalSizes, ["S", "XL"]);

    const womenRes = await executeCatalogQuery(repo, { gender: "women", categoryType: "tops", subCategory: "jackets" });
    assert.deepEqual(womenRes.items.map((i) => i.gender), ["women"]);

    const unisexRes = await executeCatalogQuery(repo, { gender: "unisex", categoryType: "tops", subCategory: "jackets" });
    assert.deepEqual(unisexRes.items.map((i) => i.gender), ["unisex"]);
  });

  it("etekli elbise kategori dışlaması, DeFacto beden normalizasyonu ve H&M görsel CDN ölçeklemesini doğrular", () => {
    // 1. "Kloş Etekli ve Boyundan Askılı Elbise" asla Alt Giyim veya Etek içine düşmemeli
    const flaredDress = {
      title: "Kloş Etekli ve Boyundan Askılı Elbise",
      category_type: "clothing",
    };
    assert.equal(matchesCategoryRuleInMemory(flaredDress, "bottoms", "all"), false);
    assert.equal(matchesCategoryRuleInMemory(flaredDress, "bottoms", "skirts"), false);
    assert.equal(classifyProductSizeBucket(flaredDress), "tops");

    // Gerçek etek ürünü hala Alt Giyim > Etek içinde yer almalı
    const realSkirt = {
      title: "Pileli Midi Etek",
      category_type: "clothing",
    };
    assert.equal(matchesCategoryRuleInMemory(realSkirt, "bottoms", "all"), true);
    assert.equal(matchesCategoryRuleInMemory(realSkirt, "bottoms", "skirts"), true);

    // 2. DeFacto ve Zara dağınık bedenleri ("S (US S)", "40 - BOY 32", "39-42", "ONE SIZE", "Standart")
    assert.equal(normalizeClothingSizeToken("S (US S)"), "S");
    assert.equal(normalizeClothingSizeToken("M (US M)"), "M");
    assert.equal(normalizeClothingSizeToken("40 - BOY 32"), "40/32");
    assert.equal(normalizeClothingSizeToken("Beden 34 - Boy 32"), "34/32");
    assert.equal(extractPantsWaist("40 - BOY 32"), "40");
    assert.equal(normalizeClothingSizeToken("39-42"), "39-42");
    assert.equal(normalizeClothingSizeToken("39 - 42"), "39-42");
    assert.equal(normalizeClothingSizeToken("ONE SIZE"), "ONE SIZE");
    assert.equal(normalizeClothingSizeToken("STD"), "ONE SIZE");
    assert.equal(normalizeClothingSizeToken("Standart"), "ONE SIZE");

    // 3. H&M image.hm.com kart görsel ölçekleme
    const rawHm =
      "https://image.hm.com/assets/hm/0e/bb/0ebbe36cfbfbab9efe5deace8ec0edb6fa1637d7.jpg";
    assert.equal(getOptimizedCardImageUrl(rawHm), `${rawHm}?imwidth=768`);
    assert.equal(
      getOptimizedCardImageUrl(`${rawHm}?imwidth=657`),
      `${rawHm}?imwidth=657`
    );
    assert.equal(
      getOptimizedCardImageUrl("https://static.zara.net/photos/p1.jpg"),
      "https://static.zara.net/photos/p1.jpg"
    );
  });

  it("URL senkronizasyonu, fiyat/minimum-indirim/çoklu-beden/çoklu-marka filtreleri, aktif marka listesi ve sayfalama aralığını doğrular", async () => {
    // 1. Aktif marka filtre listesi pasif markaları (mango, mango_outlet, instreet, adidas_outlet) dışlar
    const enabledSlugs = ENABLED_BRAND_GROUPS.flatMap((g) => [...g.brands]);
    assert.equal(enabledSlugs.length, 16);
    assert.equal(ENABLED_BRAND_CATALOG.length, 16);
    for (const disabled of ["mango", "mango_outlet", "instreet", "adidas_outlet"]) {
      assert.ok(
        !enabledSlugs.includes(disabled as never),
        `Pasif marka filtre dropdown listesinde olmamalı: ${disabled}`
      );
    }
    // /status için tam 20 markalık BRAND_GROUPS korunur
    assert.equal(BRAND_GROUPS.flatMap((g) => [...g.brands]).length, 20);

    // 2. URL sorgu senkronizasyonu: yazma -> okuma gidiş-dönüşü ve ters fiyat aralığı düzeltmesi
    const fresh = parseFeedStateFromSearchParams(new URLSearchParams(""));
    assert.equal(fresh.hasUrlParams, false);
    assert.equal(fresh.page, 1);
    assert.deepEqual(fresh.filters, DEFAULT_FEED_FILTERS);

    const sharedHref = buildFeedHref(
      {
        ...DEFAULT_FEED_FILTERS,
        brands: ["zara", "bershka"],
        sizes: ["M", "L"],
        minPrice: 500,
        maxPrice: 1500,
        minDiscount: 30,
        q: "ceket",
        sort: "price_asc",
      },
      4
    );
    assert.match(sharedHref, /^\/\?/);
    assert.match(sharedHref, /brands=zara%2Cbershka/);
    assert.match(sharedHref, /sizes=M%2CL/);
    assert.match(sharedHref, /minPrice=500/);
    assert.match(sharedHref, /maxPrice=1500/);
    assert.match(sharedHref, /minDiscount=30/);
    assert.match(sharedHref, /page=4/);

    const parsedShared = parseFeedStateFromSearchParams(
      new URLSearchParams(sharedHref.slice(2))
    );
    assert.equal(parsedShared.hasUrlParams, true);
    assert.equal(parsedShared.page, 4);
    assert.deepEqual(parsedShared.filters.brands, ["zara", "bershka"]);
    assert.deepEqual(parsedShared.filters.sizes, ["M", "L"]);
    assert.equal(parsedShared.filters.minPrice, 500);
    assert.equal(parsedShared.filters.maxPrice, 1500);
    assert.equal(parsedShared.filters.minDiscount, 30);
    assert.equal(parsedShared.filters.q, "ceket");
    assert.equal(parsedShared.filters.sort, "price_asc");

    // Ters fiyat aralığı (min > max) güvenle takas edilir
    const swappedPrices = parseFeedStateFromSearchParams(
      new URLSearchParams("minPrice=2000&maxPrice=800&minDiscount=200")
    );
    assert.equal(swappedPrices.filters.minPrice, 800);
    assert.equal(swappedPrices.filters.maxPrice, 2000);
    assert.equal(swappedPrices.filters.minDiscount, 95);

    // 3. Yeni depo filtreleri (minPrice, maxPrice, minDiscount, çoklu brands, çoklu sizes)
    const rows: SyntheticProductRecord[] = [
      {
        id: "00000000-0000-4000-8000-000000000501",
        brand: "zara",
        title: "Keten Blazer Ceket",
        gender: "women",
        category_type: "clothing",
        product_url: "https://www.zara.com/tr/501",
        image_url: null,
        currency: "TRY",
        list_price: 2000,
        current_price: 1000,
        prev_verified_price: 1400,
        discount_rate: 28.57,
        list_discount_rate: 50,
        in_stock_sizes: ["S", "M"],
        critical_sizes: ["S"],
        has_critical_stock: true,
        updated_at: "2026-12-26T10:00:00.000Z",
        is_active: true,
      },
      {
        id: "00000000-0000-4000-8000-000000000502",
        brand: "bershka",
        title: "Oversize Denim Ceket",
        gender: "women",
        category_type: "clothing",
        product_url: "https://www.bershka.com/tr/502",
        image_url: null,
        currency: "TRY",
        list_price: 1600,
        current_price: 1200,
        prev_verified_price: null,
        discount_rate: 0,
        list_discount_rate: 25,
        in_stock_sizes: ["L"],
        critical_sizes: [],
        has_critical_stock: false,
        updated_at: "2026-12-26T10:00:00.000Z",
        is_active: true,
      },
      {
        id: "00000000-0000-4000-8000-000000000503",
        brand: "massimodutti",
        title: "Yün Palto",
        gender: "women",
        category_type: "clothing",
        product_url: "https://www.massimodutti.com/tr/503",
        image_url: null,
        currency: "TRY",
        list_price: 6000,
        current_price: 3000,
        prev_verified_price: 4000,
        discount_rate: 25,
        list_discount_rate: 50,
        in_stock_sizes: ["M", "L"],
        critical_sizes: [],
        has_critical_stock: false,
        updated_at: "2026-12-26T10:00:00.000Z",
        is_active: true,
      },
    ];
    const repo = new InMemoryCatalogRepository(rows);

    const priceAndDiscountRes = await executeCatalogQuery(repo, {
      brands: ["zara", "bershka"],
      sizes: ["M", "L"],
      minPrice: 900,
      maxPrice: 1500,
      minDiscount: 30,
    });
    assert.equal(priceAndDiscountRes.ok, true);
    assert.deepEqual(
      priceAndDiscountRes.items.map((item) => item.id),
      ["00000000-0000-4000-8000-000000000501"]
    );

    const multiBrandRes = await executeCatalogQuery(repo, {
      brands: ["zara", "bershka"],
      sizes: ["M", "L"],
      minPrice: 900,
      maxPrice: 1500,
      minDiscount: 20,
    });
    assert.deepEqual(
      multiBrandRes.items.map((item) => item.id).sort(),
      [
        "00000000-0000-4000-8000-000000000501",
        "00000000-0000-4000-8000-000000000502",
      ]
    );

    // 4. Numaralı sayfalama + ellipsis
    assert.deepEqual(buildPaginationItems(1, 5), [1, 2, 3, 4, 5]);
    assert.deepEqual(buildPaginationItems(1, 518), [1, 2, 3, 4, 5, "ellipsis", 518]);
    assert.deepEqual(buildPaginationItems(20, 518), [
      1,
      "ellipsis",
      19,
      20,
      21,
      "ellipsis",
      518,
    ]);
    assert.deepEqual(buildPaginationItems(518, 518), [
      1,
      "ellipsis",
      514,
      515,
      516,
      517,
      518,
    ]);

    // 5. UX ve güvenlik kaynak sözleşmeleri
    const webRoot = process.cwd();
    const filtersBarSrc = fs.readFileSync(
      path.join(webRoot, "src/components/catalog/CatalogFiltersBar.tsx"),
      "utf8"
    );
    assert.ok(filtersBarSrc.includes("ENABLED_BRAND_GROUPS"));
    assert.ok(!/\bBRAND_GROUPS\.map\b/.test(filtersBarSrc));

    const productCardSrc = fs.readFileSync(
      path.join(webRoot, "src/components/catalog/ProductCard.tsx"),
      "utf8"
    );
    assert.ok(productCardSrc.includes("line-clamp-2"));
    assert.equal(
      (productCardSrc.match(/-%\{displayDiscountPercent\}/g) ?? []).length,
      1,
      "ProductCard indirim yüzdesini yalnızca tek yerde göstermelidir"
    );

    const settingsSrc = fs.readFileSync(
      path.join(webRoot, "src/components/settings/SettingsClient.tsx"),
      "utf8"
    );
    assert.ok(settingsSrc.includes("Bildirimleri Etkinleştir"));
    assert.ok(settingsSrc.includes("ThemePreferenceCard"));
    assert.ok(!settingsSrc.includes("Push Bildirimlerini Aç"));

    const resetRouteSrc = fs.readFileSync(
      path.join(webRoot, "src/app/api/auth/reset-password/route.ts"),
      "utf8"
    );
    assert.ok(resetRouteSrc.includes('Vary: "Cookie"'));
    assert.ok(resetRouteSrc.includes("resolveTrustedSiteOrigin"));
    assert.ok(resetRouteSrc.includes("passwordResetIpRateLimiter"));

    const headerActionsSrc = fs.readFileSync(
      path.join(webRoot, "src/components/account/HeaderAccountActions.tsx"),
      "utf8"
    );
    assert.ok(headerActionsSrc.includes('href="/settings"'));
  });
});
