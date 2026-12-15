"""İndirim Radarı marka adaptörleri paketi (Faz 4 + Faz 5: 5 grup, 20 marka)."""

from scraper.adapters.fashfed import (
    DEFAULT_FASHFED_SECTION_PATHS,
    FashFedScraper,
    infer_fashfed_category_type,
    parse_fashfed_size_entry,
)
from scraper.adapters.independent_shoes import (
    INDEPENDENT_SHOES_ADAPTERS,
    INDEPENDENT_SHOES_SPECS,
    AdidasOutletScraper,
    BarcinScraper,
    InStreetScraper,
    IndependentShoesBaseScraper,
    PumaOutletScraper,
    ShoeBrandSpec,
    SneaksUpScraper,
    SportiveScraper,
    parse_shoe_size_entry,
)
from scraper.adapters.inditex import (
    INDITEX_ADAPTERS,
    INDITEX_BRAND_SPECS,
    BershkaScraper,
    InditexBaseScraper,
    InditexBrandSpec,
    InditexCategoryTarget,
    LeftiesScraper,
    MassimoDuttiScraper,
    PullAndBearScraper,
    ZaraScraper,
    extract_adult_categories,
    parse_inditex_price,
    parse_inditex_size_entry,
)
from scraper.adapters.independent_clothing import (
    INDEPENDENT_CLOTHING_ADAPTERS,
    INDEPENDENT_CLOTHING_SPECS,
    ClothingBrandSpec,
    DeFactoScraper,
    HMScraper,
    IndependentClothingBaseScraper,
    JackJonesScraper,
    MaviScraper,
    parse_clothing_size_entry,
)
from scraper.adapters.mango import (
    MANGO_ADAPTERS,
    MANGO_BRAND_SPECS,
    MangoBaseScraper,
    MangoBrandSpec,
    MangoOutletScraper,
    MangoScraper,
    parse_mango_size_entry,
)
from scraper.adapters.trendyol import (
    TRENDYOL_ADAPTERS,
    TRENDYOL_BRAND_SPECS,
    TrendyolBaseScraper,
    TrendyolBrandSpec,
    TrendyolManScraper,
    TrendyolMillaScraper,
    parse_trendyol_variant_entry,
)
from scraper.base import BaseScraper

FAZ4_ADAPTER_REGISTRY: dict[str, type[BaseScraper]] = {
    **INDITEX_ADAPTERS,
    "fashfed": FashFedScraper,
}

BLOCK_A_ADAPTERS: dict[str, type[BaseScraper]] = {
    **MANGO_ADAPTERS,
    **TRENDYOL_ADAPTERS,
}

BLOCK_B_ADAPTERS: dict[str, type[BaseScraper]] = {
    **INDEPENDENT_CLOTHING_ADAPTERS,
}

BLOCK_C_ADAPTERS: dict[str, type[BaseScraper]] = {
    **INDEPENDENT_SHOES_ADAPTERS,
}

FAZ5_ADAPTER_REGISTRY: dict[str, type[BaseScraper]] = {
    **BLOCK_A_ADAPTERS,
    **BLOCK_B_ADAPTERS,
    **BLOCK_C_ADAPTERS,
}

ALL_ADAPTER_REGISTRY: dict[str, type[BaseScraper]] = {
    **FAZ4_ADAPTER_REGISTRY,
    **FAZ5_ADAPTER_REGISTRY,
}

__all__ = [
    "ALL_ADAPTER_REGISTRY",
    "AdidasOutletScraper",
    "BLOCK_A_ADAPTERS",
    "BLOCK_B_ADAPTERS",
    "BLOCK_C_ADAPTERS",
    "BarcinScraper",
    "BershkaScraper",
    "ClothingBrandSpec",
    "DEFAULT_FASHFED_SECTION_PATHS",
    "DeFactoScraper",
    "FAZ4_ADAPTER_REGISTRY",
    "FAZ5_ADAPTER_REGISTRY",
    "FashFedScraper",
    "HMScraper",
    "INDEPENDENT_CLOTHING_ADAPTERS",
    "INDEPENDENT_CLOTHING_SPECS",
    "INDEPENDENT_SHOES_ADAPTERS",
    "INDEPENDENT_SHOES_SPECS",
    "INDITEX_ADAPTERS",
    "INDITEX_BRAND_SPECS",
    "InStreetScraper",
    "IndependentClothingBaseScraper",
    "IndependentShoesBaseScraper",
    "InditexBaseScraper",
    "InditexBrandSpec",
    "InditexCategoryTarget",
    "JackJonesScraper",
    "LeftiesScraper",
    "MANGO_ADAPTERS",
    "MANGO_BRAND_SPECS",
    "MangoBaseScraper",
    "MangoBrandSpec",
    "MangoOutletScraper",
    "MangoScraper",
    "MassimoDuttiScraper",
    "MaviScraper",
    "PullAndBearScraper",
    "PumaOutletScraper",
    "ShoeBrandSpec",
    "SneaksUpScraper",
    "SportiveScraper",
    "TRENDYOL_ADAPTERS",
    "TRENDYOL_BRAND_SPECS",
    "TrendyolBaseScraper",
    "TrendyolBrandSpec",
    "TrendyolManScraper",
    "TrendyolMillaScraper",
    "ZaraScraper",
    "extract_adult_categories",
    "infer_fashfed_category_type",
    "parse_clothing_size_entry",
    "parse_fashfed_size_entry",
    "parse_inditex_price",
    "parse_inditex_size_entry",
    "parse_mango_size_entry",
    "parse_shoe_size_entry",
    "parse_trendyol_variant_entry",
]
