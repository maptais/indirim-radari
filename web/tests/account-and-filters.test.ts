import assert from "node:assert/strict";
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
  sanitizeInternalNextPath,
  sanitizeUserProfileRow,
  savedProductMutationSchema,
} from "../src/lib/account/validation";
import {
  executeCatalogQuery,
  InMemoryCatalogRepository,
  type SyntheticProductRecord,
} from "../src/lib/catalog/repository";
import { buildCatalogApiUrl } from "../src/lib/catalog/storage";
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
      shoeSizes: ["42", "43"],
      favoriteBrands: ["zara", "sneaksup"],
      onboardingCompleted: true,
      updatedAt: "2026-12-22T12:00:00.000Z",
    };

    assert.deepEqual(getCombinedProfileSizes(profile), ["M", "L", "42", "43"]);
    assert.equal(formatProfileSummaryLabel(profile), "Erkek · M, L, 42 +1");
    assert.ok(!USER_PROFILE_COLUMNS.includes("*"));
    assert.ok(!SAVED_PRODUCT_COLUMNS.includes("*"));
  });

  it("profil şeması, UUID doğrulama ve open-redirect korumasını sıkı uygular", () => {
    const valid = profileUpdateSchema.safeParse({
      display_name: "  Ayşe  ",
      gender: "women",
      clothing_sizes: [" s ", "M", "s"],
      shoe_sizes: ["38", "39"],
      favorite_brands: ["ZARA", "mango", "zara"],
      onboarding_completed: true,
    });
    assert.equal(valid.success, true);
    if (valid.success) {
      assert.equal(valid.data.display_name, "Ayşe");
      assert.deepEqual(valid.data.clothing_sizes, ["S", "M"]);
      assert.deepEqual(valid.data.shoe_sizes, ["38", "39"]);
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
      shoe_sizes: ["42"],
      favorite_brands: ["zara", "sahte_marka"],
      onboarding_completed: true,
      updated_at: "2026-12-22T12:00:00.000Z",
    });
    assert.ok(sanitizedRow);
    assert.equal(sanitizedRow.gender, "unisex");
    assert.deepEqual(sanitizedRow.clothingSizes, ["M"]);
    assert.deepEqual(sanitizedRow.favoriteBrands, ["zara"]);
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
      { ...DEFAULT_FEED_FILTERS, categoryType: "shoes" },
      1,
      24,
      { genders: ["men", "unisex"], sizes: ["42", "43"] }
    );
    assert.match(url, /categoryType=shoes/);
    assert.match(url, /genders=men%2Cunisex/);
    assert.match(url, /sizes=42%2C43/);
  });
});
