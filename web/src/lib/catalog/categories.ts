import type { BrandCategoryType } from "../brands";
import type { ProductSizeBucket } from "../sizes";
import type {
  CatalogCategoryFilter,
  CatalogMainCategory,
  CatalogSubcategoryFilter,
} from "./types";

export interface CategoryFilterRule {
  /** İzin verilen DB `category_type` sütunu değerleri. */
  readonly allowedCategoryTypes: readonly BrandCategoryType[];
  /**
   * `true` ise `category_type === "shoes"` satırları başlıkta anahtar kelime
   * geçmese bile dahil edilir (`mixed` satırlar ise anahtar kelime gerektirir).
   * Hariç tutma anahtar kelimeleri her durumda uygulanır.
   */
  readonly allowPureShoesWithoutKeyword?: boolean;
  /** Başlıkta en az biri geçmesi gereken Türkçe/İngilizce anahtar kelimeler. */
  readonly includeKeywords: readonly string[];
  /** Başlıkta hiçbiri geçmemesi gereken çakışma önleyici anahtar kelimeler. */
  readonly excludeKeywords: readonly string[];
}

/** Giyim sonuçlarına ayakkabıların sızmasını önleyen anahtar kelimeler. */
const SHOE_EXCLUSION_KEYWORDS: readonly string[] = [
  "ayakkabı",
  "ayakkabi",
  "sneaker",
  "çizme",
  "çİzme",
  "cizme",
  "sandalet",
  "terlik",
  "loafer",
  "mokasen",
  "stiletto",
  "topuklu",
  "babet",
  "espadril",
  "krampon",
  "boots",
  "footwear",
  "shoe",
];

/** Üst Giyim sonuçlarına şort, pantolon, etek gibi alt giyimlerin sızmasını önler. */
const BOTTOM_EXCLUSION_KEYWORDS: readonly string[] = [
  "pantolon",
  "trouser",
  "pants",
  "şort",
  "shorts",
  "bermuda",
  " etek",
  "skirt",
  "skort",
  "eşofman alt",
  "esofman alt",
  "jogger",
  "sweatpant",
  "tayt",
  "legging",
  "chino",
  "kapri",
  "capri",
  "şalvar",
  "salvar",
  "palazzo",
  "culotte",
];

/** Alt Giyim sonuçlarına kot ceket, gömlek, trençkot, petek dokulu kazak vb. sızmasını önler. */
const TOP_EXCLUSION_KEYWORDS: readonly string[] = [
  "ceket",
  "jacket",
  "blazer",
  "mont",
  "kaban",
  "parka",
  "trençkot",
  "trenckot",
  "palto",
  "yelek",
  "vest",
  "gilet",
  "gömlek",
  "gomlek",
  "bluz",
  "blouse",
  "tişört",
  "tİşört",
  "tisort",
  "t-shirt",
  "tshirt",
  "sweatshirt",
  "hoodie",
  "kazak",
  "hırka",
  "hirka",
  "sweater",
  "cardigan",
  "eşofman üst",
  "esofman ust",
  "atlet",
  "bodysuit",
  "petek",
];

/** Ayakkabı sonuçlarına giyim ürünlerinin (`mixed` markalar dahil) sızmasını önler. */
const CLOTHING_EXCLUSION_KEYWORDS: readonly string[] = [
  "pantolon",
  "ceket",
  "mont",
  "kaban",
  "parka",
  "trençkot",
  "gömlek",
  "gomlek",
  "tişört",
  "tİşört",
  "tisort",
  "t-shirt",
  "tshirt",
  "sweatshirt",
  "hoodie",
  "kazak",
  "hırka",
  "hirka",
  "şort",
  "shorts",
  " etek",
  "skirt",
  "elbise",
  "dress",
  "yelek",
  "eşofman",
  "esofman",
  "jean",
  "bluz",
  "çanta",
  "canta",
  "bere",
  "şapka",
  "sapka",
];

/** Alt Giyim sonuçlarına elbise / etekli elbise / tulum sızmasını önler. */
const DRESS_EXCLUSION_KEYWORDS: readonly string[] = [
  "elbise",
  "dress",
  "tulum",
  "jumpsuit",
  "etekli",
  "eteklİ",
];

/** Giyim sonuçlarına çanta, bere, atkı, çorap gibi aksesuarların sızmasını önler. */
const ACCESSORY_EXCLUSION_KEYWORDS: readonly string[] = [
  "çanta",
  "canta",
  "cüzdan",
  "cuzdan",
  "bere",
  "şapka",
  "sapka",
  "atkı",
  "atki",
  "boyunluk",
  "eldiven",
  "çorap",
  "corap",
  "gözlük",
  "gozluk",
  "kolye",
  "küpe",
  "kupe",
  "bileklik",
  "yüzük",
  "yuzuk",
  "parfüm",
  "parfum",
  "anahtarlık",
  "anahtarlik",
];

const TOPS_ALL_RULE: CategoryFilterRule = {
  allowedCategoryTypes: ["clothing", "mixed"],
  includeKeywords: [
    "mont",
    "kaban",
    "parka",
    "trençkot",
    "trenckot",
    "trench",
    "palto",
    "pardösü",
    "pardosu",
    "yağmurluk",
    "yagmurluk",
    "anorak",
    "puffer",
    "coat",
    "ceket",
    "blazer",
    "yelek",
    "bomber",
    "jacket",
    "vest",
    "gilet",
    "shacket",
    "sweat",
    "hoodie",
    "kapüşonlu",
    "kapusonlu",
    "kapşonlu",
    "kapsonlu",
    "polar",
    "fleece",
    "crewneck",
    "eşofman üst",
    "esofman ust",
    "kazak",
    "hırka",
    "hirka",
    "triko",
    "süveter",
    "suveter",
    "sweater",
    "cardigan",
    "pullover",
    "jumper",
    "knit",
    "gömlek",
    "gomlek",
    "bluz",
    "blouse",
    "tunik",
    "tunic",
    "shirt",
    "tişört",
    "tİşört",
    "tisort",
    "polo",
    "atlet",
    "bodysuit",
    "büstiyer",
    "bustiyer",
    "crop top",
    "tank top",
  ],
  excludeKeywords: [
    ...BOTTOM_EXCLUSION_KEYWORDS,
    ...SHOE_EXCLUSION_KEYWORDS,
    ...ACCESSORY_EXCLUSION_KEYWORDS,
  ],
};

const BOTTOMS_ALL_RULE: CategoryFilterRule = {
  allowedCategoryTypes: ["clothing", "mixed"],
  includeKeywords: [
    "jean",
    "kot pantolon",
    "denim pantolon",
    "jegging",
    "pantolon",
    "trouser",
    "pants",
    "chino",
    "palazzo",
    "culotte",
    "tayt",
    "legging",
    "kapri",
    "capri",
    "şalvar",
    "salvar",
    "eşofman",
    "esofman",
    "jogger",
    "sweatpant",
    "track pant",
    "şort",
    "shorts",
    "bermuda",
    "boardshort",
    "etek",
    "skirt",
    "skort",
  ],
  excludeKeywords: [
    ...TOP_EXCLUSION_KEYWORDS,
    ...DRESS_EXCLUSION_KEYWORDS,
    ...SHOE_EXCLUSION_KEYWORDS,
    ...ACCESSORY_EXCLUSION_KEYWORDS,
  ],
};

const SHOES_ALL_RULE: CategoryFilterRule = {
  allowedCategoryTypes: ["shoes", "mixed"],
  allowPureShoesWithoutKeyword: true,
  includeKeywords: [
    "ayakkabı",
    "ayakkabi",
    "sneaker",
    "bot",
    "boot",
    "çizme",
    "çİzme",
    "cizme",
    "sandal",
    "terlik",
    "slipper",
    "loafer",
    "mokasen",
    "stiletto",
    "topuklu",
    "babet",
    "espadril",
    "krampon",
    "footwear",
    "shoe",
  ],
  excludeKeywords: [...CLOTHING_EXCLUSION_KEYWORDS],
};

const SUBCATEGORY_RULES: Readonly<
  Record<
    CatalogMainCategory,
    Readonly<Partial<Record<CatalogSubcategoryFilter, CategoryFilterRule>>>
  >
> = {
  tops: {
    all: TOPS_ALL_RULE,
    coats: {
      allowedCategoryTypes: ["clothing", "mixed"],
      includeKeywords: [
        "mont",
        "kaban",
        "parka",
        "trençkot",
        "trenckot",
        "trench",
        "palto",
        "pardösü",
        "pardosu",
        "yağmurluk",
        "yagmurluk",
        "anorak",
        "puffer",
        "şişme",
        "şİşme",
        "sisme",
        "coat",
      ],
      excludeKeywords: [
        ...BOTTOM_EXCLUSION_KEYWORDS,
        ...SHOE_EXCLUSION_KEYWORDS,
        ...ACCESSORY_EXCLUSION_KEYWORDS,
        "yelek",
        "vest",
        "gilet",
        "waistcoat",
        "hırka",
        "hirka",
        "kazak",
        "triko",
        "elbise",
        "dress",
        "tulum",
        "jumpsuit",
      ],
    },
    jackets: {
      allowedCategoryTypes: ["clothing", "mixed"],
      includeKeywords: [
        "ceket",
        "blazer",
        "yelek",
        "bomber",
        "jacket",
        "vest",
        "gilet",
        "harrington",
        "biker",
        "varsity",
        "shacket",
      ],
      excludeKeywords: [
        ...BOTTOM_EXCLUSION_KEYWORDS,
        ...SHOE_EXCLUSION_KEYWORDS,
        ...ACCESSORY_EXCLUSION_KEYWORDS,
        "ceket görünümlü",
        "ceket gorunumlu",
        "ceket yaka",
        "hırka",
        "hirka",
        "kazak",
        "triko",
        "cardigan",
        "sweater",
        "kaban",
        "palto",
        "mont",
        "parka",
        "trençkot",
        "trenckot",
        "elbise",
        "dress",
        "tulum",
        "jumpsuit",
      ],
    },
    sweatshirts: {
      allowedCategoryTypes: ["clothing", "mixed"],
      includeKeywords: [
        "sweatshirt",
        "hoodie",
        "kapüşonlu",
        "kapusonlu",
        "kapşonlu",
        "kapsonlu",
        "polar",
        "fleece",
        "crewneck",
        "eşofman üst",
        "esofman ust",
      ],
      excludeKeywords: [
        ...BOTTOM_EXCLUSION_KEYWORDS,
        ...SHOE_EXCLUSION_KEYWORDS,
        ...ACCESSORY_EXCLUSION_KEYWORDS,
        "mont",
        "kaban",
        "parka",
        "trençkot",
        "trenckot",
        "yağmurluk",
        "yagmurluk",
        "ceket",
        "jacket",
        "blazer",
        "yelek",
        "gömlek",
        "gomlek",
        "elbise",
        "dress",
        "tulum",
        "jumpsuit",
      ],
    },
    knitwear: {
      allowedCategoryTypes: ["clothing", "mixed"],
      includeKeywords: [
        "kazak",
        "hırka",
        "hirka",
        "triko",
        "süveter",
        "suveter",
        "sweater",
        "cardigan",
        "pullover",
        "jumper",
        "knit",
        "boğazlı",
        "bogazli",
        "turtleneck",
      ],
      excludeKeywords: [
        ...BOTTOM_EXCLUSION_KEYWORDS,
        ...SHOE_EXCLUSION_KEYWORDS,
        ...ACCESSORY_EXCLUSION_KEYWORDS,
        "elbise",
        "dress",
        "tulum",
        "jumpsuit",
        "fular",
      ],
    },
    shirts: {
      allowedCategoryTypes: ["clothing", "mixed"],
      includeKeywords: [
        "gömlek",
        "gomlek",
        "bluz",
        "blouse",
        "tunik",
        "tunic",
        "overshirt",
        "shirt",
      ],
      excludeKeywords: [
        ...BOTTOM_EXCLUSION_KEYWORDS,
        ...SHOE_EXCLUSION_KEYWORDS,
        ...ACCESSORY_EXCLUSION_KEYWORDS,
        "gömlek yaka",
        "gomlek yaka",
        "t-shirt",
        "tshirt",
        "t shirt",
        "tişört",
        "tİşört",
        "tisort",
        "sweatshirt",
        "ceket",
        "jacket",
        "blazer",
        "mont",
        "kaban",
        "palto",
        "parka",
        "trençkot",
        "trenckot",
        "yelek",
        "vest",
        "hırka",
        "hirka",
        "kazak",
        "triko",
        "elbise",
        "dress",
        "tulum",
        "jumpsuit",
      ],
    },
    tshirts: {
      allowedCategoryTypes: ["clothing", "mixed"],
      includeKeywords: [
        "tişört",
        "tİşört",
        "tisort",
        "t-shirt",
        "tshirt",
        "t shirt",
        "polo",
        "atlet",
        "tank top",
        "bodysuit",
        "büstiyer",
        "bustiyer",
        "crop top",
        "singlet",
      ],
      excludeKeywords: [
        ...BOTTOM_EXCLUSION_KEYWORDS,
        ...SHOE_EXCLUSION_KEYWORDS,
        ...ACCESSORY_EXCLUSION_KEYWORDS,
        "kazak",
        "triko",
        "hırka",
        "hirka",
        "sweatshirt",
        "hoodie",
        "mont",
        "kaban",
        "palto",
        "parka",
        "ceket",
        "jacket",
        "blazer",
        "yelek",
        "vest",
        "gömlek",
        "gomlek",
        "bluz",
        "elbise",
        "dress",
        "tulum",
        "jumpsuit",
      ],
    },
  },
  bottoms: {
    all: BOTTOMS_ALL_RULE,
    jeans: {
      allowedCategoryTypes: ["clothing", "mixed"],
      includeKeywords: ["jean", "kot pantolon", "denim pantolon", "jegging"],
      excludeKeywords: [
        ...TOP_EXCLUSION_KEYWORDS,
        ...DRESS_EXCLUSION_KEYWORDS,
        ...SHOE_EXCLUSION_KEYWORDS,
        ...ACCESSORY_EXCLUSION_KEYWORDS,
        "şort",
        "shorts",
        "etek",
        "skirt",
      ],
    },
    trousers: {
      allowedCategoryTypes: ["clothing", "mixed"],
      includeKeywords: [
        "pantolon",
        "trouser",
        "pants",
        "chino",
        "palazzo",
        "culotte",
        "tayt",
        "legging",
        "kapri",
        "capri",
        "şalvar",
        "salvar",
      ],
      excludeKeywords: [
        ...TOP_EXCLUSION_KEYWORDS,
        ...DRESS_EXCLUSION_KEYWORDS,
        ...SHOE_EXCLUSION_KEYWORDS,
        ...ACCESSORY_EXCLUSION_KEYWORDS,
        "jean",
        "kot pantolon",
        "denim pantolon",
        "eşofman",
        "esofman",
        "jogger",
        "sweatpant",
      ],
    },
    joggers: {
      allowedCategoryTypes: ["clothing", "mixed"],
      includeKeywords: [
        "eşofman",
        "esofman",
        "jogger",
        "sweatpant",
        "track pant",
        "trackpant",
      ],
      excludeKeywords: [
        ...TOP_EXCLUSION_KEYWORDS,
        ...DRESS_EXCLUSION_KEYWORDS,
        ...SHOE_EXCLUSION_KEYWORDS,
        ...ACCESSORY_EXCLUSION_KEYWORDS,
        "şort",
        "shorts",
      ],
    },
    shorts: {
      allowedCategoryTypes: ["clothing", "mixed"],
      includeKeywords: [
        "şort",
        "shorts",
        "bermuda",
        "boardshort",
        "biker short",
        "deniz sortu",
        "skort",
      ],
      excludeKeywords: [
        ...TOP_EXCLUSION_KEYWORDS,
        ...DRESS_EXCLUSION_KEYWORDS,
        ...SHOE_EXCLUSION_KEYWORDS,
        ...ACCESSORY_EXCLUSION_KEYWORDS,
      ],
    },
    skirts: {
      allowedCategoryTypes: ["clothing", "mixed"],
      includeKeywords: ["etek", "skirt", "skort"],
      excludeKeywords: [
        ...TOP_EXCLUSION_KEYWORDS,
        ...DRESS_EXCLUSION_KEYWORDS,
        ...SHOE_EXCLUSION_KEYWORDS,
        ...ACCESSORY_EXCLUSION_KEYWORDS,
        "etek uc",
        "etek uç",
        "eşofman",
        "esofman",
        "jogger",
        "pantolon",
      ],
    },
  },
  shoes: {
    all: SHOES_ALL_RULE,
    sneakers: {
      allowedCategoryTypes: ["shoes", "mixed"],
      includeKeywords: [
        "sneaker",
        "air force",
        "dunk",
        "samba",
        "gazelle",
        "campus",
        "stan smith",
        "superstar",
        "old skool",
        "chuck",
        "all star",
        "air max",
        "jordan",
        "club c",
        "smash",
        "court",
        "skate",
      ],
      excludeKeywords: [
        ...CLOTHING_EXCLUSION_KEYWORDS,
        "çizme",
        "çİzme",
        "cizme",
        "sandal",
        "terlik",
        "slipper",
        "loafer",
        "stiletto",
        "topuklu",
        "babet",
        "krampon",
        "kar bot",
        "outdoor bot",
      ],
    },
    boots: {
      allowedCategoryTypes: ["shoes", "mixed"],
      includeKeywords: [
        "bot",
        "boot",
        "çizme",
        "çİzme",
        "cizme",
        "postal",
        "chelsea",
        "chukka",
      ],
      excludeKeywords: [
        ...CLOTHING_EXCLUSION_KEYWORDS,
        "botanik",
        "botanical",
        "robot",
      ],
    },
    sports: {
      allowedCategoryTypes: ["shoes", "mixed"],
      includeKeywords: [
        "spor ayakkab",
        "koşu",
        "kosu",
        "running",
        "runner",
        "training",
        "antrenman",
        "fitness",
        "basketbol",
        "basketball",
        "futbol",
        "football",
        "krampon",
        "tenis",
        "tennis",
        "outdoor",
        "trekking",
        "hiking",
        "trail",
        "yürüyüş",
        "yuruyus",
        "walking",
        "halı saha",
        "hali saha",
        "athletic",
        "ultraboost",
        "pegasus",
        "duramo",
      ],
      excludeKeywords: [...CLOTHING_EXCLUSION_KEYWORDS],
    },
    casual: {
      allowedCategoryTypes: ["shoes", "mixed"],
      includeKeywords: [
        "günlük",
        "gunluk",
        "casual",
        "loafer",
        "mokasen",
        "makosen",
        "moccasin",
        "babet",
        "ballet",
        "espadril",
        "oxford",
        "derby",
        "derbi",
        "brogue",
        "sandal",
        "terlik",
        "slipper",
        "slide",
        "mule",
        "klasik ayakkab",
        "classic",
        "lifestyle",
        "slip-on",
        "slip on",
        "kanvas",
        "canvas",
        "topuklu",
        "stiletto",
      ],
      excludeKeywords: [...CLOTHING_EXCLUSION_KEYWORDS],
    },
  },
};

export function getCategoryFilterRule(
  categoryType?: CatalogCategoryFilter,
  subCategory?: CatalogSubcategoryFilter
): CategoryFilterRule | null {
  if (!categoryType || categoryType === "all") {
    return null;
  }

  const group = SUBCATEGORY_RULES[categoryType];
  if (!group) {
    return null;
  }

  const targetSub: CatalogSubcategoryFilter = subCategory ?? "all";
  return group[targetSub] ?? group.all ?? null;
}

const SHOE_EXCLUSION_LOWER: readonly string[] = SHOE_EXCLUSION_KEYWORDS.map(
  (kw) => kw.toLocaleLowerCase("tr-TR")
);

const CLOTHING_EXCLUSION_LOWER: readonly string[] =
  CLOTHING_EXCLUSION_KEYWORDS.map((kw) => kw.toLocaleLowerCase("tr-TR"));

const RULE_LOWER_CACHE = new WeakMap<
  CategoryFilterRule,
  { include: readonly string[]; exclude: readonly string[] }
>();

function getLowercasedRuleKeywords(rule: CategoryFilterRule): {
  include: readonly string[];
  exclude: readonly string[];
} {
  let cached = RULE_LOWER_CACHE.get(rule);
  if (!cached) {
    cached = {
      include: rule.includeKeywords.map((kw) => kw.toLocaleLowerCase("tr-TR")),
      exclude: rule.excludeKeywords.map((kw) => kw.toLocaleLowerCase("tr-TR")),
    };
    RULE_LOWER_CACHE.set(rule, cached);
  }
  return cached;
}

/** Kısa ve alt-dize çakışmasına açık kelimelerde Türkçe kelime sınırı uygular (örn. `etek` != `etekli`/`petek`). */
const WORD_BOUNDARY_KEYWORDS: ReadonlySet<string> = new Set([
  "etek",
  "bot",
  "şort",
  "sort",
]);

const TR_WORD_CHAR_RE = /[a-z0-9çğıöşü]/i;

function matchesKeyword(haystack: string, kw: string): boolean {
  if (!WORD_BOUNDARY_KEYWORDS.has(kw)) {
    return haystack.includes(kw);
  }
  let start = 0;
  while (start <= haystack.length - kw.length) {
    const idx = haystack.indexOf(kw, start);
    if (idx === -1) return false;
    const beforeOk = idx === 0 || !TR_WORD_CHAR_RE.test(haystack[idx - 1]);
    const afterIdx = idx + kw.length;
    const afterOk =
      afterIdx >= haystack.length || !TR_WORD_CHAR_RE.test(haystack[afterIdx]);
    if (beforeOk && afterOk) {
      return true;
    }
    start = idx + 1;
  }
  return false;
}

export function matchesCategoryRuleInMemory(
  row: { title: string; category_type: string },
  categoryType?: CatalogCategoryFilter,
  subCategory?: CatalogSubcategoryFilter,
  precomputedTitleLower?: string
): boolean {
  const rule = getCategoryFilterRule(categoryType, subCategory);
  if (!rule) {
    return true;
  }

  if (
    !rule.allowedCategoryTypes.includes(row.category_type as BrandCategoryType)
  ) {
    return false;
  }

  const titleLower =
    precomputedTitleLower ?? row.title.toLocaleLowerCase("tr-TR");
  const { include, exclude } = getLowercasedRuleKeywords(rule);

  for (const kw of exclude) {
    if (matchesKeyword(titleLower, kw)) {
      return false;
    }
  }

  if (rule.allowPureShoesWithoutKeyword && row.category_type === "shoes") {
    return true;
  }

  // "ceket görünümlü hırka", "gömlek yaka kaban", "etek uçları eşofman", "kloş etekli elbise"
  // gibi niteleyici öbekleri temizleyerek asıl ürün ismine öncelik ver.
  const strippedForInclude = titleLower.replace(
    /(?:^|[^a-z0-9çğıöşü])(?:ceket\s+görünümlü|ceket\s+gorunumlu|ceket\s+yaka(?:lı|li)?|gömlek\s+yaka(?:lı|li)?|gomlek\s+yaka(?:lı|li)?|kazak\s+görünümlü|kazak\s+gorunumlu|etek\s+u[cç](?:u|ları|lari)?|etekli)(?=$|[^a-z0-9çğıöşü])/gi,
    " "
  );

  for (const kw of include) {
    if (matchesKeyword(strippedForInclude, kw)) {
      return true;
    }
  }

  return false;
}

/**
 * PostgREST `.or(...)` ifadesi üretir.
 * - `allowPureShoesWithoutKeyword`: `category_type.eq.shoes,and(category_type.eq.mixed,or(...))`
 * - Diğer tüm kurallar: `title.ilike.%kw1%,title.ilike.%kw2%,...`
 */
export function buildPostgrestCategoryOrFilter(
  rule: CategoryFilterRule
): string {
  const titleClauses = rule.includeKeywords
    .map((kw) => `title.ilike.%${kw}%`)
    .join(",");

  if (rule.allowPureShoesWithoutKeyword) {
    return `category_type.eq.shoes,and(category_type.eq.mixed,or(${titleClauses}))`;
  }

  return titleClauses;
}

/**
 * Bir ürünü kategoriye duyarlı beden eşleştirmesi için 4 temel beden kovasından
 * birine sınıflandırır: `shoes`, `outerwear`, `pants`, `tops`.
 * - `42` pantolon ile `42` ayakkabı veya `M` tişört ile `L` kaban birbirine karışmaz.
 */
export function classifyProductSizeBucket(row: {
  title: string;
  category_type: string;
}): ProductSizeBucket {
  const titleLower = row.title.toLocaleLowerCase("tr-TR");

  if (matchesCategoryRuleInMemory(row, "shoes", "all", titleLower)) {
    return "shoes";
  }

  // Giyim markalarında (ör. Zara) doğrudan ayakkabı başlığı taşıyan ürünler
  const hasShoeKeyword = SHOE_EXCLUSION_LOWER.some((kw) =>
    titleLower.includes(kw)
  );
  const hasClothingKeyword = CLOTHING_EXCLUSION_LOWER.some((kw) =>
    titleLower.includes(kw)
  );
  if (hasShoeKeyword && !hasClothingKeyword) {
    return "shoes";
  }

  if (
    matchesCategoryRuleInMemory(row, "tops", "coats", titleLower) ||
    matchesCategoryRuleInMemory(row, "tops", "jackets", titleLower)
  ) {
    return "outerwear";
  }

  if (matchesCategoryRuleInMemory(row, "bottoms", "all", titleLower)) {
    return "pants";
  }

  if (row.category_type === "shoes") {
    return "shoes";
  }

  return "tops";
}
