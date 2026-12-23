"""Bağımsız Ayakkabı (Grup 5 — Blok C) 6 marka adaptörü.

Desteklenen markalar (`config/brands.json` -> `group == "independent_shoes"`):
- `barcin` (`www.barcin.com`)
- `sportive` (`www.sportive.com.tr`)
- `instreet` (`www.instreet.com.tr`)
- `sneaksup` (`www.sneaksup.com`)
- `adidas_outlet` (`www.adidas.com.tr`, `assets.adidas.com`)
- `puma_outlet` (`tr.puma.com`, `images.puma.com`)

Güvenlik ve performans garantileri:
- Tüm HTTP istekleri yalnız `self.http` (`SafeHttpClient`) üzerinden, markanın `allowed_domains`
  alan adlarına ve `https://` şemasıyla yapılır.
- Yetişkin bölümleri (`men`, `women`, `unisex`) dönüşümlü taranır; `(GS)`/`(PS)`/`(TD)`/çocuk/junior
  ayakkabıları `is_kids_product()` ile elenir.
- EU numara etiketleri (`EU 42`, `42,5`, `42½`, `42 2/3`, `43 1/3`, `42-43`) ortak
  `normalize_size_stock(..., category_type="shoes")` standardıyla Faz 2 `SizeStock`'a çevrilir.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from urllib.parse import quote, urljoin, urlsplit

from scraper.base import BaseScraper
from scraper.config import BrandConfig
from scraper.http_client import SSRFBlockedError
from scraper.models import ADULT_GENDERS, ProductCandidate, SizeStock
from scraper.normalization import (
    fold_turkish_text,
    is_kids_product,
    normalize_gender,
    normalize_size_stock,
    parse_price,
)

_SHOE_STATUS_MAP: dict[str, str] = {
    "in_stock": "in_stock",
    "instock": "in_stock",
    "available": "in_stock",
    "orderable": "in_stock",
    "critical": "critical",
    "low": "critical",
    "low_stock": "critical",
    "low_on_stock": "critical",
    "few_left": "critical",
    "last_items": "critical",
    "out_of_stock": "out_of_stock",
    "outofstock": "out_of_stock",
    "not_available": "out_of_stock",
    "sold_out": "out_of_stock",
    "soldout": "out_of_stock",
    "unavailable": "out_of_stock",
    "preview": "out_of_stock",
    "unknown": "unknown",
}


@dataclass(frozen=True)
class ShoeBrandSpec:
    """Bağımsız ayakkabı markaları için mağaza/API yapılandırması."""

    slug: str
    cdn_host: str
    section_paths: tuple[tuple[str, str], ...]
    detail_path_template: str
    currency: str = "TRY"


INDEPENDENT_SHOES_SPECS: dict[str, ShoeBrandSpec] = {
    "barcin": ShoeBrandSpec(
        slug="barcin",
        cdn_host="www.barcin.com",
        section_paths=(
            ("men", "/erkek-ayakkabi/?format=json"),
            ("women", "/kadin-ayakkabi/?format=json"),
            ("unisex", "/unisex-ayakkabi/?format=json"),
        ),
        detail_path_template="/urun/{external_id}/?format=json",
    ),
    "sportive": ShoeBrandSpec(
        slug="sportive",
        cdn_host="www.sportive.com.tr",
        section_paths=(
            ("men", "/api/catalog/erkek-ayakkabi?page=1"),
            ("women", "/api/catalog/kadin-ayakkabi?page=1"),
            ("unisex", "/api/catalog/unisex-ayakkabi?page=1"),
        ),
        detail_path_template="/api/products/{external_id}",
    ),
    "instreet": ShoeBrandSpec(
        slug="instreet",
        cdn_host="www.instreet.com.tr",
        section_paths=(
            ("men", "/api/v1/catalog/erkek-ayakkabi?page=1"),
            ("women", "/api/v1/catalog/kadin-ayakkabi?page=1"),
            ("unisex", "/api/v1/catalog/unisex-ayakkabi?page=1"),
        ),
        detail_path_template="/api/v1/products/{external_id}",
    ),
    "sneaksup": ShoeBrandSpec(
        slug="sneaksup",
        cdn_host="www.sneaksup.com",
        section_paths=(
            ("men", "/api/catalog/erkek-sneaker?page=1"),
            ("women", "/api/catalog/kadin-sneaker?page=1"),
            ("unisex", "/api/catalog/unisex-sneaker?page=1"),
        ),
        detail_path_template="/api/product/{external_id}",
    ),
    "adidas_outlet": ShoeBrandSpec(
        slug="adidas_outlet",
        cdn_host="assets.adidas.com",
        section_paths=(
            ("men", "/api/plp/content-engine?sitePath=tr&query=erkek-outlet-ayakkabi"),
            ("women", "/api/plp/content-engine?sitePath=tr&query=kadin-outlet-ayakkabi"),
            ("unisex", "/api/plp/content-engine?sitePath=tr&query=unisex-outlet-ayakkabi"),
        ),
        detail_path_template="/api/products/{external_id}/availability",
    ),
    "puma_outlet": ShoeBrandSpec(
        slug="puma_outlet",
        cdn_host="images.puma.com",
        section_paths=(
            ("men", "/api/outlet/erkek-ayakkabi?page=1"),
            ("women", "/api/outlet/kadin-ayakkabi?page=1"),
            ("unisex", "/api/outlet/unisex-ayakkabi?page=1"),
        ),
        detail_path_template="/api/products/{external_id}/variants",
    ),
}


def parse_shoe_size_entry(
    entry: Mapping[str, Any],
    *,
    category_type: str = "shoes",
    critical_threshold: int = 3,
) -> SizeStock | None:
    """Tek bir ayakkabı varyant/numara nesnesini Faz 2 uyumlu `SizeStock`'a dönüştürür."""
    raw_label = (
        entry.get("size")
        or entry.get("euSize")
        or entry.get("displaySize")
        or entry.get("sizeLabel")
        or entry.get("numara")
        or entry.get("label")
        or entry.get("value")
        or entry.get("name")
    )
    if not raw_label or not str(raw_label).strip():
        return None

    raw_status: Any = (
        entry.get("availability_status")
        or entry.get("status")
        or entry.get("stockStatus")
    )
    # Adidas `availability` alanı sayısal stok adedidir; metinse durum olarak değerlendirilir.
    if raw_status is None and isinstance(entry.get("availability"), str):
        raw_status = entry.get("availability")

    mapped_status: str | None = None
    if isinstance(raw_status, str) and raw_status.strip():
        key = fold_turkish_text(raw_status).strip().replace("-", "_").replace(" ", "_")
        mapped_status = _SHOE_STATUS_MAP.get(key)
    else:
        for bool_key in ("inStock", "in_stock", "orderable", "isAvailable", "available"):
            if isinstance(entry.get(bool_key), bool):
                mapped_status = "in_stock" if entry[bool_key] else "out_of_stock"
                break

    raw_qty: Any = None
    for qty_key in ("qty", "stock", "quantity", "ats", "stockLevel", "inventory"):
        if entry.get(qty_key) is not None:
            raw_qty = entry[qty_key]
            break
    if raw_qty is None and isinstance(entry.get("availability"), int) and not isinstance(
        entry.get("availability"), bool
    ):
        raw_qty = entry["availability"]

    try:
        return normalize_size_stock(
            str(raw_label),
            status=mapped_status,
            qty=raw_qty,
            critical_threshold=critical_threshold,
            category_type=category_type,
        )
    except ValueError:
        return None


class IndependentShoesBaseScraper(BaseScraper):
    """Bağımsız ayakkabı markaları (Grup 5) için ortak `BaseScraper` tabanı."""

    BRAND_SLUG: str = ""

    def __init__(
        self,
        brand_config: BrandConfig,
        *,
        spec: ShoeBrandSpec | None = None,
        max_pages_per_gender: int = 5,
        **kwargs: Any,
    ) -> None:
        super().__init__(brand_config, **kwargs)
        resolved_spec = spec or INDEPENDENT_SHOES_SPECS.get(brand_config.slug)
        if resolved_spec is None:
            raise ValueError(f"Bağımsız ayakkabı yapılandırması bulunamadı: {brand_config.slug!r}")
        self.spec: ShoeBrandSpec = resolved_spec
        self.max_pages_per_gender: int = max(1, int(max_pages_per_gender))
        parsed_base = urlsplit(brand_config.base_url)
        self._origin: str = f"https://{parsed_base.hostname}"
        self._cdn_origin: str = f"https://{self.spec.cdn_host}"

    def _safe_allowed_url(
        self,
        raw_url: str | None,
        *,
        base_origin: str | None = None,
        fallback_path: str | None = None,
    ) -> str:
        origin = base_origin or self._origin
        if isinstance(raw_url, str) and raw_url.strip():
            candidate = raw_url.strip()
            if candidate.startswith("//"):
                candidate = f"https:{candidate}"
            elif candidate.startswith("/"):
                candidate = urljoin(f"{origin}/", candidate)
            try:
                return self.http.validate_url(candidate)
            except SSRFBlockedError:
                pass
        if fallback_path:
            fallback = urljoin(f"{origin}/", fallback_path.lstrip("/"))
            return self.http.validate_url(fallback)
        return ""

    def _resolve_image_url(self, item: Mapping[str, Any]) -> str | None:
        for key in ("imageUrl", "image_url", "image", "mainImage"):
            val = item.get(key)
            if isinstance(val, str) and val.strip():
                resolved = self._safe_allowed_url(val, base_origin=self._cdn_origin)
                if resolved:
                    return resolved
            elif isinstance(val, Mapping):
                url = val.get("src") or val.get("url")
                if isinstance(url, str) and url.strip():
                    resolved = self._safe_allowed_url(url, base_origin=self._cdn_origin)
                    if resolved:
                        return resolved

        for list_key in ("images", "productimage_set"):
            imgs = item.get(list_key)
            if isinstance(imgs, list):
                for img in imgs:
                    url = (
                        img.get("image") or img.get("url") or img.get("src")
                        if isinstance(img, Mapping)
                        else img
                    )
                    if isinstance(url, str) and url.strip():
                        resolved = self._safe_allowed_url(url, base_origin=self._cdn_origin)
                        if resolved:
                            return resolved
        return None

    def _extract_prices(self, item: Mapping[str, Any]) -> tuple[Decimal | None, Decimal | None]:
        current_raw: Any = None
        list_raw: Any = None

        price_obj = item.get("price")
        if isinstance(price_obj, Mapping):
            current_raw = (
                price_obj.get("salePrice")
                or price_obj.get("discountedPrice")
                or price_obj.get("current")
                or price_obj.get("value")
            )
            list_raw = (
                price_obj.get("standardPrice")
                or price_obj.get("originalPrice")
                or price_obj.get("listPrice")
                or price_obj.get("oldPrice")
            )
        else:
            current_raw = (
                item.get("salePrice")
                or item.get("sale_price")
                or item.get("discounted_price")
                or price_obj
            )

        if current_raw is None:
            current_raw = item.get("current_price") or item.get("price")
        if list_raw is None:
            list_raw = (
                item.get("standardPrice")
                or item.get("retail_price")
                or item.get("originalPrice")
                or item.get("old_price")
                or item.get("list_price")
            )
        return parse_price(current_raw), parse_price(list_raw)

    def _extract_sizes(self, item: Mapping[str, Any]) -> list[SizeStock]:
        raw_entries: list[Mapping[str, Any]] = []
        for key in ("variation_list", "variants", "sizes", "sizeOptions", "skus"):
            val = item.get(key)
            if isinstance(val, list):
                raw_entries.extend(e for e in val if isinstance(e, Mapping))

        parsed: list[SizeStock] = []
        for entry in raw_entries:
            sz = parse_shoe_size_entry(
                entry,
                category_type="shoes",
                critical_threshold=self.critical_stock_threshold,
            )
            if sz is not None:
                parsed.append(sz)
        return parsed

    def build_detail_url(self, external_id: str) -> str:
        safe_id = quote(str(external_id).strip(), safe="")
        path = self.spec.detail_path_template.format(external_id=safe_id)
        return f"{self._origin}{path}"

    def _build_candidate(
        self,
        item: Mapping[str, Any],
        *,
        section_gender: str,
    ) -> ProductCandidate | None:
        raw_id = (
            item.get("productId")
            or item.get("modelId")
            or item.get("pk")
            or item.get("sku")
            or item.get("id")
        )
        if raw_id is None:
            return None
        external_id = str(raw_id).strip()
        if not external_id:
            return None

        title = str(
            item.get("displayName") or item.get("name") or item.get("title") or ""
        ).strip()
        if not title:
            return None

        current_price, list_price = self._extract_prices(item)
        sizes = self._extract_sizes(item)

        raw_url = (
            item.get("link")
            or item.get("absolute_url")
            or item.get("product_url")
            or item.get("url")
        )
        product_url = self._safe_allowed_url(
            str(raw_url) if raw_url else None,
            fallback_path=f"/urun/{external_id}",
        )
        image_url = self._resolve_image_url(item)

        raw_detail = item.get("detailUrl") or item.get("detail_url")
        if isinstance(raw_detail, str) and raw_detail.strip():
            cleaned = raw_detail.strip()
            detail_url = (
                urljoin(f"{self._origin}/", cleaned) if cleaned.startswith("/") else cleaned
            )
        else:
            detail_url = self.build_detail_url(external_id)

        raw_gender = item.get("gender")
        if not raw_gender and isinstance(item.get("attributes"), Mapping):
            raw_gender = item["attributes"].get("gender")
        gender = str(raw_gender).strip() if raw_gender else section_gender

        category = str(item.get("category") or item.get("division") or section_gender).strip()
        tags: list[str] = []
        for field in ("division", "sport", "productType", "brand"):
            val = item.get(field)
            if isinstance(val, str) and val.strip():
                tags.append(val.strip())
        if isinstance(item.get("tags"), list):
            tags.extend(str(t).strip() for t in item["tags"] if t)

        return ProductCandidate(
            brand=self.brand_config.slug,
            external_id=external_id,
            title=title,
            gender=gender,
            category_type="shoes",
            product_url=product_url,
            image_url=image_url,
            currency=str(item.get("currency") or self.spec.currency).strip().upper(),
            list_price=list_price,
            current_price=current_price,
            sizes=sizes,
            category=category,
            tags=tags,
            detail_url=detail_url,
            metadata={"section_gender": section_gender},
        )

    def _extract_listing_items(self, payload: Any) -> tuple[list[Mapping[str, Any]], str | None]:
        if isinstance(payload, list):
            return [p for p in payload if isinstance(p, Mapping)], None
        if not isinstance(payload, Mapping):
            return [], None

        # Adidas PLP `raw.itemList.items` desteği
        raw_items: Any = None
        if isinstance(payload.get("raw"), Mapping):
            item_list = payload["raw"].get("itemList")
            if isinstance(item_list, Mapping) and isinstance(item_list.get("items"), list):
                raw_items = item_list["items"]

        if not isinstance(raw_items, list):
            for key in ("products", "items", "results"):
                if isinstance(payload.get(key), list):
                    raw_items = payload[key]
                    break

        items = [p for p in raw_items if isinstance(p, Mapping)] if isinstance(raw_items, list) else []
        next_url = payload.get("next") or payload.get("nextPage") or payload.get("next_page_url")
        next_str = str(next_url).strip() if isinstance(next_url, str) and next_url.strip() else None
        return items, next_str

    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        queue: deque[tuple[str, str, int]] = deque(
            (gender, urljoin(f"{self._origin}/", path.lstrip("/")), 1)
            for gender, path in self.spec.section_paths
            if gender in ADULT_GENDERS
        )
        seen_ids: set[str] = set()
        visited_urls: set[str] = set()

        while queue:
            gender, page_url, page_num = queue.popleft()
            if page_url in visited_urls:
                continue
            visited_urls.add(page_url)

            self.budget.ensure_budget()
            payload = self.http.get_json(page_url)
            raw_items, next_url = self._extract_listing_items(payload)

            for raw_item in raw_items:
                candidate = self._build_candidate(raw_item, section_gender=gender)
                if candidate is None or candidate.external_id in seen_ids:
                    continue
                seen_ids.add(candidate.external_id)
                yield candidate

            if next_url:
                resolved_next = self._safe_allowed_url(next_url)
                if resolved_next and resolved_next not in visited_urls:
                    if page_num < self.max_pages_per_gender:
                        queue.append((gender, resolved_next, page_num + 1))
                    else:
                        self.mark_truncated("max_pages_per_gender")

    def enrich_product_detail(self, candidate: ProductCandidate) -> ProductCandidate:
        detail_url = candidate.detail_url or self.build_detail_url(candidate.external_id)
        response = self.http.get(detail_url)
        if response.status_code == 404:
            return candidate
        response.raise_for_status()
        payload = response.json()

        if not isinstance(payload, Mapping):
            return candidate
        node = payload.get("product") if isinstance(payload.get("product"), Mapping) else payload

        detail_title = node.get("displayName") or node.get("name") or node.get("title")
        if isinstance(detail_title, str) and detail_title.strip():
            candidate.title = detail_title.strip()

        detail_gender = node.get("gender")
        if not detail_gender and isinstance(node.get("attributes"), Mapping):
            detail_gender = node["attributes"].get("gender")
        if isinstance(detail_gender, str) and detail_gender.strip():
            cleaned_gender = detail_gender.strip()
            if is_kids_product(gender=cleaned_gender) or normalize_gender(cleaned_gender) in ADULT_GENDERS:
                candidate.gender = cleaned_gender

        detail_category = node.get("category") or node.get("division")
        if isinstance(detail_category, str) and detail_category.strip():
            cat_str = detail_category.strip()
            if not candidate.category:
                candidate.category = cat_str
            elif cat_str not in candidate.category:
                candidate.category = f"{candidate.category} / {cat_str}"

        for field in ("division", "sport", "productType", "brand"):
            val = node.get(field)
            if isinstance(val, str) and val.strip() and val.strip() not in candidate.tags:
                candidate.tags.append(val.strip())
        if isinstance(node.get("tags"), list):
            for t in node["tags"]:
                t_str = str(t).strip()
                if t_str and t_str not in candidate.tags:
                    candidate.tags.append(t_str)

        current_price, list_price = self._extract_prices(node)
        if current_price is not None:
            candidate.current_price = current_price
        if list_price is not None:
            candidate.list_price = list_price

        detail_image = self._resolve_image_url(node)
        if detail_image:
            candidate.image_url = detail_image

        detail_sizes = self._extract_sizes(node)
        if detail_sizes:
            candidate.sizes = detail_sizes

        return candidate


class BarcinScraper(IndependentShoesBaseScraper):
    """Barçın (`barcin`, Grup 5) adaptörü."""

    BRAND_SLUG = "barcin"


class SportiveScraper(IndependentShoesBaseScraper):
    """Sportive (`sportive`, Grup 5) adaptörü."""

    BRAND_SLUG = "sportive"


class InStreetScraper(IndependentShoesBaseScraper):
    """In Street (`instreet`, Grup 5) adaptörü."""

    BRAND_SLUG = "instreet"


class SneaksUpScraper(IndependentShoesBaseScraper):
    """SneaksUp (`sneaksup`, Grup 5) adaptörü."""

    BRAND_SLUG = "sneaksup"


class AdidasOutletScraper(IndependentShoesBaseScraper):
    """Adidas Outlet Türkiye (`adidas_outlet`, Grup 5) adaptörü."""

    BRAND_SLUG = "adidas_outlet"


class PumaOutletScraper(IndependentShoesBaseScraper):
    """Puma Outlet Türkiye (`puma_outlet`, Grup 5) adaptörü."""

    BRAND_SLUG = "puma_outlet"


INDEPENDENT_SHOES_ADAPTERS: dict[str, type[BaseScraper]] = {
    "barcin": BarcinScraper,
    "sportive": SportiveScraper,
    "instreet": InStreetScraper,
    "sneaksup": SneaksUpScraper,
    "adidas_outlet": AdidasOutletScraper,
    "puma_outlet": PumaOutletScraper,
}
