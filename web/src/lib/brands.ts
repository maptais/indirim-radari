/**
 * Tek kaynak marka kayıt defteri — config/brands.json (schema_version: 1.0.0)
 * ile birebir eşleşir. 5 grup, 20 marka.
 */

export const BRAND_REGISTRY_VERSION = "1.0.0" as const;

export const ADULT_GENDERS = ["men", "women", "unisex"] as const;
export type AdultGender = (typeof ADULT_GENDERS)[number];

export const CATALOG_GENDER_FILTERS = ["all", "women", "men", "unisex"] as const;
export type CatalogGenderFilter = (typeof CATALOG_GENDER_FILTERS)[number];

export type BrandGroupId =
  | "inditex"
  | "eren"
  | "mango/trendyol"
  | "independent_clothing"
  | "independent_shoes";

export type BrandCategoryType = "clothing" | "shoes" | "mixed";

export const VALID_BRAND_SLUGS = [
  "zara",
  "pullandbear",
  "bershka",
  "lefties",
  "massimodutti",
  "fashfed",
  "mango",
  "mango_outlet",
  "trendyolmilla",
  "trendyolman",
  "defacto",
  "hm",
  "mavi",
  "jackjones",
  "barcin",
  "sportive",
  "instreet",
  "sneaksup",
  "adidas_outlet",
  "puma_outlet",
] as const;

export type BrandSlug = (typeof VALID_BRAND_SLUGS)[number];

export interface BrandGroupMeta {
  readonly id: BrandGroupId;
  readonly label: string;
  readonly brands: readonly BrandSlug[];
}

export interface BrandMeta {
  readonly slug: BrandSlug;
  readonly name: string;
  readonly group: BrandGroupId;
  readonly categoryType: BrandCategoryType;
  readonly enabled: boolean;
}

export const BRAND_GROUPS: readonly BrandGroupMeta[] = [
  {
    id: "inditex",
    label: "Inditex",
    brands: ["zara", "pullandbear", "bershka", "lefties", "massimodutti"],
  },
  {
    id: "eren",
    label: "Eren / FashFed",
    brands: ["fashfed"],
  },
  {
    id: "mango/trendyol",
    label: "Mango & Trendyol",
    brands: ["mango", "mango_outlet", "trendyolmilla", "trendyolman"],
  },
  {
    id: "independent_clothing",
    label: "Bağımsız Giyim",
    brands: ["defacto", "hm", "mavi", "jackjones"],
  },
  {
    id: "independent_shoes",
    label: "Bağımsız Ayakkabı",
    brands: [
      "barcin",
      "sportive",
      "instreet",
      "sneaksup",
      "adidas_outlet",
      "puma_outlet",
    ],
  },
] as const;

export const BRAND_CATALOG: readonly BrandMeta[] = [
  { slug: "zara", name: "Zara", group: "inditex", categoryType: "clothing", enabled: true },
  { slug: "pullandbear", name: "Pull&Bear", group: "inditex", categoryType: "clothing", enabled: true },
  { slug: "bershka", name: "Bershka", group: "inditex", categoryType: "clothing", enabled: true },
  { slug: "lefties", name: "Lefties", group: "inditex", categoryType: "clothing", enabled: true },
  { slug: "massimodutti", name: "Massimo Dutti", group: "inditex", categoryType: "clothing", enabled: true },
  { slug: "fashfed", name: "Eren/FashFed", group: "eren", categoryType: "mixed", enabled: true },
  { slug: "mango", name: "Mango", group: "mango/trendyol", categoryType: "clothing", enabled: false },
  { slug: "mango_outlet", name: "Mango Outlet", group: "mango/trendyol", categoryType: "clothing", enabled: false },
  { slug: "trendyolmilla", name: "TrendyolMilla", group: "mango/trendyol", categoryType: "clothing", enabled: true },
  { slug: "trendyolman", name: "TrendyolMan", group: "mango/trendyol", categoryType: "clothing", enabled: true },
  { slug: "defacto", name: "DeFacto", group: "independent_clothing", categoryType: "clothing", enabled: true },
  { slug: "hm", name: "H&M", group: "independent_clothing", categoryType: "clothing", enabled: true },
  { slug: "mavi", name: "Mavi", group: "independent_clothing", categoryType: "clothing", enabled: true },
  { slug: "jackjones", name: "Jack & Jones", group: "independent_clothing", categoryType: "clothing", enabled: true },
  { slug: "barcin", name: "Barçın", group: "independent_shoes", categoryType: "shoes", enabled: true },
  { slug: "sportive", name: "Sportive", group: "independent_shoes", categoryType: "shoes", enabled: true },
  { slug: "instreet", name: "In Street", group: "independent_shoes", categoryType: "shoes", enabled: false },
  { slug: "sneaksup", name: "SneaksUp", group: "independent_shoes", categoryType: "shoes", enabled: true },
  { slug: "adidas_outlet", name: "Adidas Outlet", group: "independent_shoes", categoryType: "shoes", enabled: false },
  { slug: "puma_outlet", name: "Puma Outlet", group: "independent_shoes", categoryType: "shoes", enabled: true },
] as const;

export const ENABLED_BRAND_CATALOG: readonly BrandMeta[] = BRAND_CATALOG.filter(
  (brand) => brand.enabled
);

export const ENABLED_BRAND_SET: ReadonlySet<string> = new Set(
  ENABLED_BRAND_CATALOG.map((brand) => brand.slug)
);

export const VALID_BRAND_SET: ReadonlySet<string> = new Set(VALID_BRAND_SLUGS);

export const BRAND_BY_SLUG: Readonly<Record<BrandSlug, BrandMeta>> =
  BRAND_CATALOG.reduce(
    (acc, brand) => {
      acc[brand.slug] = brand;
      return acc;
    },
    {} as Record<BrandSlug, BrandMeta>
  );

export const ENABLED_BRAND_GROUPS: readonly BrandGroupMeta[] = BRAND_GROUPS
  .map((group) => ({
    ...group,
    brands: group.brands.filter((slug) => BRAND_BY_SLUG[slug].enabled),
  }))
  .filter((group) => group.brands.length > 0);

export function getBrandDisplayName(slug: string): string {
  if (VALID_BRAND_SET.has(slug)) {
    return BRAND_BY_SLUG[slug as BrandSlug].name;
  }
  return slug;
}

export const GENDER_LABELS: Readonly<Record<CatalogGenderFilter, string>> = {
  all: "Tümü",
  women: "Kadın",
  men: "Erkek",
  unisex: "Unisex",
};

import {
  OUTERWEAR_EU_SIZES,
  OUTERWEAR_LETTER_SIZES,
  OUTERWEAR_SIZE_OPTIONS,
  PANTS_LETTER_SIZES,
  PANTS_SIZE_OPTIONS,
  PANTS_WAIST_EU_SIZES,
  SHOE_SIZE_OPTIONS,
  TOP_CLOTHING_SIZES,
} from "./sizes";

export {
  OUTERWEAR_EU_SIZES,
  OUTERWEAR_LETTER_SIZES,
  OUTERWEAR_SIZE_OPTIONS,
  PANTS_LETTER_SIZES,
  PANTS_SIZE_OPTIONS,
  PANTS_WAIST_EU_SIZES,
  SHOE_SIZE_OPTIONS,
  TOP_CLOTHING_SIZES,
};

export const COMMON_CLOTHING_SIZES = [
  "XXS",
  "XS",
  "S",
  "M",
  "L",
  "XL",
  "XXL",
  "3XL",
] as const;

export const COMMON_SHOE_SIZES = SHOE_SIZE_OPTIONS;
