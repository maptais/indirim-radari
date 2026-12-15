"""İndirim Radarı — Çekirdek Python Scraper Paketi (Faz 3)."""

from scraper.budget import BudgetExhaustedError, SoftBudgetTimer
from scraper.config import BrandConfig, BrandRegistry, GroupConfig, load_brand_registry
from scraper.models import (
    ADULT_GENDERS,
    VALID_CATEGORY_TYPES,
    VALID_EVENT_TYPES,
    VALID_RUN_STATUSES,
    VALID_SIZE_STATUSES,
    ExistingProductState,
    NormalizedProduct,
    ProductCandidate,
    ProductEventRecord,
    ProductUpsertRecord,
    ScrapeExecutionResult,
    ScrapeRunRecord,
    SizeStock,
)

__all__ = [
    "ADULT_GENDERS",
    "VALID_CATEGORY_TYPES",
    "VALID_EVENT_TYPES",
    "VALID_RUN_STATUSES",
    "VALID_SIZE_STATUSES",
    "BrandConfig",
    "BrandRegistry",
    "BudgetExhaustedError",
    "ExistingProductState",
    "GroupConfig",
    "NormalizedProduct",
    "ProductCandidate",
    "ProductEventRecord",
    "ProductUpsertRecord",
    "ScrapeExecutionResult",
    "ScrapeRunRecord",
    "SizeStock",
    "SoftBudgetTimer",
    "load_brand_registry",
]
