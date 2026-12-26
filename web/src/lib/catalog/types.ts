import type {
  AdultGender,
  BrandCategoryType,
  BrandSlug,
  CatalogGenderFilter,
} from "../brands";

/**
 * 02-performans-ve-hiz.mdc: `select('*')` kesinlikle yasaktır.
 * Ürün kartı için gereken minimum 17 sütun.
 */
export const PRODUCT_CARD_COLUMNS =
  "id,brand,title,gender,category_type,product_url,image_url,currency,list_price,current_price,prev_verified_price,discount_rate,list_discount_rate,in_stock_sizes,critical_sizes,has_critical_stock,updated_at";

/** Yalnızca toplam sayı (`head: true`) sorgularında kullanılan tek sütun. */
export const PRODUCT_COUNT_COLUMN = "id";

/** Katalog önbellek tazelik süresi (saniye). Push abonelikleri ayrıdır (no-store). */
export const CATALOG_REVALIDATE_SECONDS = 60;
export const CATALOG_EXPIRE_SECONDS = 300;

export const DEFAULT_PAGE_SIZE = 24;
export const MAX_PAGE_SIZE = 48;
export const MAX_SEARCH_LENGTH = 80;
export const MAX_SIZE_LENGTH = 32;
export const MAX_CATALOG_PRICE = 1_000_000;
export const MAX_CATALOG_MIN_DISCOUNT = 95;
export const CATALOG_MIN_DISCOUNT_PRESETS = [20, 30, 50, 70] as const;

export const CATALOG_SORT_OPTIONS = [
  "discount_desc",
  "newest",
  "critical_first",
  "price_asc",
  "price_desc",
] as const;

export type CatalogSortOption = (typeof CATALOG_SORT_OPTIONS)[number];

export const CATALOG_SORT_LABELS: Readonly<Record<CatalogSortOption, string>> = {
  discount_desc: "En Yüksek İndirim",
  newest: "En Yeni Güncellenen",
  critical_first: "Kritik Stok Öncelikli",
  price_asc: "En Düşük Fiyat",
  price_desc: "En Yüksek Fiyat",
};

export const CATALOG_CATEGORY_FILTERS = [
  "all",
  "tops",
  "bottoms",
  "shoes",
] as const;
export type CatalogCategoryFilter = (typeof CATALOG_CATEGORY_FILTERS)[number];
export type CatalogMainCategory = Exclude<CatalogCategoryFilter, "all">;

export const CATALOG_CATEGORY_LABELS: Readonly<
  Record<CatalogCategoryFilter, string>
> = {
  all: "Tümü",
  tops: "Üst Giyim",
  bottoms: "Alt Giyim",
  shoes: "Ayakkabı",
};

export const CATALOG_SUBCATEGORY_OPTIONS = {
  tops: [
    "all",
    "coats",
    "jackets",
    "sweatshirts",
    "knitwear",
    "shirts",
    "tshirts",
  ],
  bottoms: ["all", "jeans", "trousers", "joggers", "shorts", "skirts"],
  shoes: ["all", "sneakers", "boots", "sports", "casual"],
} as const satisfies Record<CatalogMainCategory, readonly string[]>;

export type CatalogSubcategoryFilter =
  (typeof CATALOG_SUBCATEGORY_OPTIONS)[CatalogMainCategory][number];

export const CATALOG_SUBCATEGORY_LABELS: Readonly<
  Record<CatalogSubcategoryFilter, string>
> = {
  all: "Tümü",
  // Üst Giyim
  coats: "Mont & Kaban",
  jackets: "Ceket & Yelek",
  sweatshirts: "Sweatshirt",
  knitwear: "Kazak & Hırka",
  shirts: "Gömlek",
  tshirts: "Tişört",
  // Alt Giyim
  jeans: "Jean & Kot",
  trousers: "Pantolon",
  joggers: "Eşofman",
  shorts: "Şort",
  skirts: "Etek",
  // Ayakkabı
  sneakers: "Sneaker",
  boots: "Bot & Çizme",
  sports: "Spor & Koşu",
  casual: "Günlük",
};

export interface FeedFilters {
  gender: CatalogGenderFilter;
  brand: BrandSlug | "";
  brands?: BrandSlug[];
  categoryType?: CatalogCategoryFilter;
  subCategory?: CatalogSubcategoryFilter;
  size: string;
  sizes?: string[];
  minPrice?: number;
  maxPrice?: number;
  minDiscount?: number;
  q: string;
  onlyDiscounted: boolean;
  onlyCritical: boolean;
  sort: CatalogSortOption;
}

export const DEFAULT_FEED_FILTERS: Readonly<FeedFilters> = Object.freeze({
  gender: "all",
  brand: "",
  size: "",
  q: "",
  onlyDiscounted: false,
  onlyCritical: false,
  sort: "discount_desc",
});

export interface ProfileFilterOverrides {
  genders?: AdultGender[];
  sizes?: string[];
  clothingSizes?: string[];
  outerwearSizes?: string[];
  pantsSizes?: string[];
  shoeSizes?: string[];
  brands?: BrandSlug[];
}

export interface CatalogQuery extends FeedFilters {
  genders?: AdultGender[];
  sizes?: string[];
  clothingSizes?: string[];
  outerwearSizes?: string[];
  pantsSizes?: string[];
  shoeSizes?: string[];
  brands?: BrandSlug[];
  page: number;
  pageSize: number;
}

export const DEFAULT_CATALOG_QUERY: Readonly<CatalogQuery> = Object.freeze({
  ...DEFAULT_FEED_FILTERS,
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE,
});

export interface RawProductRow {
  id: string;
  brand: string;
  title: string;
  gender: string;
  category_type: string;
  product_url: string;
  image_url: string | null;
  currency: string;
  list_price: number | string | null;
  current_price: number | string;
  prev_verified_price: number | string | null;
  discount_rate: number | string;
  list_discount_rate: number | string;
  in_stock_sizes: string[] | null;
  critical_sizes: string[] | null;
  has_critical_stock: boolean;
  updated_at: string;
}

export interface CatalogProduct {
  id: string;
  brand: BrandSlug;
  brandName: string;
  title: string;
  gender: AdultGender;
  categoryType: BrandCategoryType;
  productUrl: string | null;
  imageUrl: string | null;
  currency: string;
  listPrice: number | null;
  currentPrice: number;
  prevVerifiedPrice: number | null;
  discountRate: number;
  listDiscountRate: number;
  effectiveDiscountPercent: number;
  compareAtPrice: number | null;
  hasStoreDiscount: boolean;
  hasVerifiedDiscount: boolean;
  inStockSizes: string[];
  criticalSizes: string[];
  hasCriticalStock: boolean;
  updatedAt: string;
}

export interface CatalogOverview {
  totalActive: number;
  verifiedDiscountCount: number;
  criticalStockCount: number;
}

export interface CatalogFilteredStats {
  averageDiscountPercent: number;
  criticalStockCount: number;
  extraPriceDropCount: number;
}

export type CatalogErrorCode = "config_missing" | "fetch_failed";

export interface CatalogPageResult {
  ok: boolean;
  errorCode: CatalogErrorCode | null;
  errorMessage: string | null;
  items: CatalogProduct[];
  totalMatched: number;
  page: number;
  pageSize: number;
  totalPages: number;
  overview: CatalogOverview;
  filteredStats: CatalogFilteredStats;
  appliedQuery: CatalogQuery;
}
