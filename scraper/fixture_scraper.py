"""Faz 3 `--fixture` desteği: dış ağa ve Faz 4 adaptörlerine bağımlı olmadan uçtan uca tarama."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
import json
from pathlib import Path
from typing import Any

from scraper.base import BaseScraper
from scraper.config import BrandConfig
from scraper.models import ProductCandidate


@dataclass(frozen=True)
class LoadedFixture:
    """JSON fixture dosyasının ayrıştırılmış ürün ve opsiyonel mevcut durum verileri."""

    brands: dict[str, list[dict[str, Any]]]
    existing_state: dict[str, list[dict[str, Any]]]


def load_fixture_file(path: str | Path) -> LoadedFixture:
    """Fixture JSON dosyasını okur.

    Desteklenen şemalar:
    - `{"brands": {"zara": [...], "fashfed": [...]}, "existing_state": {"zara": [...]}}`
    - `{"products": [{"brand": "zara", ...}, ...], "existing_state": [...]}`
    """
    fixture_path = Path(path)
    with fixture_path.open("r", encoding="utf-8") as fh:
        raw = json.load(fh)

    if not isinstance(raw, Mapping):
        raise ValueError("Fixture dosyası JSON nesnesi olmalıdır.")

    brands: dict[str, list[dict[str, Any]]] = {}
    if isinstance(raw.get("brands"), Mapping):
        for slug, items in raw["brands"].items():
            if not isinstance(items, list):
                raise ValueError(f"Fixture brands[{slug!r}] liste olmalıdır.")
            brands[str(slug).strip().lower()] = [dict(item) for item in items]
    elif isinstance(raw.get("products"), list):
        for item in raw["products"]:
            if not isinstance(item, Mapping) or not item.get("brand"):
                raise ValueError("Fixture products öğesi geçerli bir 'brand' alanı içermelidir.")
            slug = str(item["brand"]).strip().lower()
            brands.setdefault(slug, []).append(dict(item))
    else:
        raise ValueError("Fixture dosyasında 'brands' veya 'products' anahtarı bulunmalıdır.")

    existing_state: dict[str, list[dict[str, Any]]] = {}
    raw_existing = raw.get("existing_state")
    if isinstance(raw_existing, Mapping):
        for slug, items in raw_existing.items():
            if isinstance(items, list):
                existing_state[str(slug).strip().lower()] = [dict(item) for item in items]
    elif isinstance(raw_existing, list):
        for item in raw_existing:
            if isinstance(item, Mapping) and item.get("brand"):
                slug = str(item["brand"]).strip().lower()
                existing_state.setdefault(slug, []).append(dict(item))

    return LoadedFixture(brands=brands, existing_state=existing_state)


class FixtureScraper(BaseScraper):
    """JSON fixture verisini `BaseScraper` hattından geçiren deterministik tarayıcı."""

    def __init__(
        self,
        brand_config: BrandConfig,
        raw_items: Iterable[Mapping[str, Any]],
        **kwargs: Any,
    ) -> None:
        super().__init__(brand_config, **kwargs)
        self._raw_items: list[dict[str, Any]] = [dict(item) for item in raw_items]

    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        for item in self._raw_items:
            yield ProductCandidate(
                brand=str(item.get("brand") or self.brand_config.slug).strip().lower(),
                external_id=str(item.get("external_id", "")).strip(),
                title=str(item.get("title", "")).strip(),
                gender=item.get("gender"),
                category_type=item.get("category_type") or self.brand_config.category_type,
                product_url=str(item.get("product_url", "")).strip(),
                image_url=item.get("image_url"),
                currency=str(item.get("currency") or "TRY"),
                list_price=item.get("list_price"),
                current_price=item.get("current_price"),
                sizes=list(item.get("sizes") or []),
                category=item.get("category"),
                tags=list(item.get("tags") or []),
                detail_url=item.get("detail_url"),
                metadata=dict(item.get("metadata") or {}),
            )
