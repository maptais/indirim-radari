"""Mango & Mango Outlet (Grup 3 — Blok A) ortak API istemcisi ve 2 marka adaptörü.

Desteklenen markalar (`config/brands.json` -> `group == "mango/trendyol"`):
- `mango` (`https://shop.mango.com/tr/`, izinli alan adları: `shop.mango.com`, `st.mngbcn.com`)
- `mango_outlet` (`https://www.mangooutlet.com/tr/`, izinli alan adları: `www.mangooutlet.com`,
  `shop.mango.com`, `st.mngbcn.com`)

Güvenlik ve performans garantileri:
- Tüm HTTP çağrıları yalnız `self.http` (`SafeHttpClient`) üzerinden, markanın `allowed_domains`
  alan adlarına ve `https://` şemasıyla yapılır.
- Yetişkin bölümleri (`men`, `women`, `unisex`) dönüşümlü (round-robin) taranır; çocuk/teen/baby
  ürünleri `is_kids_product()` ile elenir.
- Beden ve stok verileri ortak `normalize_size_stock(..., category_type="clothing")` standardına
  ve Faz 2 `SizeStock` kurallarına göre normalize edilir.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from urllib.parse import quote, urljoin, urlsplit

from scraper.base import BaseScraper
from scraper.config import BrandConfig
from scraper.http_client import SSRFBlockedError, parse_json_response
from scraper.models import ADULT_GENDERS, ProductCandidate, SizeStock
from scraper.normalization import (
    fold_turkish_text,
    is_kids_product,
    normalize_gender,
    normalize_size_stock,
    parse_price,
)

_MANGO_STATUS_MAP: dict[str, str] = {
    "in_stock": "in_stock",
    "instock": "in_stock",
    "available": "in_stock",
    "online": "in_stock",
    "critical": "critical",
    "low_stock": "critical",
    "low_on_stock": "critical",
    "few_units": "critical",
    "last_units": "critical",
    "few_left": "critical",
    "out_of_stock": "out_of_stock",
    "outofstock": "out_of_stock",
    "sold_out": "out_of_stock",
    "unavailable": "out_of_stock",
    "not_available": "out_of_stock",
    "unknown": "unknown",
}


@dataclass(frozen=True)
class MangoBrandSpec:
    """Mango veya Mango Outlet mağaza/API yapılandırması."""

    slug: str
    cdn_host: str = "st.mngbcn.com"
    section_paths: tuple[tuple[str, str], ...] = (
        ("men", "/services/catalog/v1/tr/men"),
        ("women", "/services/catalog/v1/tr/women"),
        ("unisex", "/services/catalog/v1/tr/unisex"),
    )
    detail_path_template: str = "/services/garments/v1/tr/{external_id}"
    currency: str = "TRY"


MANGO_BRAND_SPECS: dict[str, MangoBrandSpec] = {
    "mango": MangoBrandSpec(
        slug="mango",
        cdn_host="st.mngbcn.com",
        section_paths=(
            ("men", "/services/catalog/v1/tr/men"),
            ("women", "/services/catalog/v1/tr/women"),
            ("unisex", "/services/catalog/v1/tr/unisex"),
        ),
        detail_path_template="/services/garments/v1/tr/{external_id}",
    ),
    "mango_outlet": MangoBrandSpec(
        slug="mango_outlet",
        cdn_host="st.mngbcn.com",
        section_paths=(
            ("men", "/services/catalog/v1/tr/outlet/men"),
            ("women", "/services/catalog/v1/tr/outlet/women"),
            ("unisex", "/services/catalog/v1/tr/outlet/unisex"),
        ),
        detail_path_template="/services/garments/v1/tr/outlet/{external_id}",
    ),
}


def parse_mango_size_entry(
    entry: Mapping[str, Any],
    *,
    category_type: str = "clothing",
    critical_threshold: int = 3,
) -> SizeStock | None:
    """Tek bir Mango beden nesnesini Faz 2 uyumlu `SizeStock` kaydına çevirir."""
    raw_label = (
        entry.get("label")
        or entry.get("value")
        or entry.get("size")
        or entry.get("name")
    )
    if not raw_label or not str(raw_label).strip():
        return None

    raw_status = (
        entry.get("status")
        or entry.get("availability")
        or entry.get("stockStatus")
    )
    mapped_status: str | None = None
    if isinstance(raw_status, str) and raw_status.strip():
        key = fold_turkish_text(raw_status).strip().replace("-", "_").replace(" ", "_")
        mapped_status = _MANGO_STATUS_MAP.get(key)
    elif entry.get("lastUnits") is True or entry.get("fewUnits") is True:
        mapped_status = "critical"
    elif isinstance(entry.get("available"), bool):
        mapped_status = "in_stock" if entry["available"] else "out_of_stock"
    elif isinstance(entry.get("inStock"), bool):
        mapped_status = "in_stock" if entry["inStock"] else "out_of_stock"

    raw_qty = entry.get("stock")
    if raw_qty is None:
        raw_qty = entry.get("qty")
    if raw_qty is None:
        raw_qty = entry.get("quantity")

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


class MangoBaseScraper(BaseScraper):
    """Mango ve Mango Outlet için ortak `BaseScraper` adaptörü."""

    BRAND_SLUG: str = ""

    def __init__(
        self,
        brand_config: BrandConfig,
        *,
        spec: MangoBrandSpec | None = None,
        max_pages_per_gender: int = 5,
        **kwargs: Any,
    ) -> None:
        super().__init__(brand_config, **kwargs)
        resolved_spec = spec or MANGO_BRAND_SPECS.get(brand_config.slug)
        if resolved_spec is None:
            raise ValueError(f"Mango marka yapılandırması bulunamadı: {brand_config.slug!r}")
        self.spec: MangoBrandSpec = resolved_spec
        self.max_pages_per_gender: int = max(1, int(max_pages_per_gender))
        parsed_base = urlsplit(brand_config.base_url)
        self._origin: str = f"https://{parsed_base.hostname}"

    def _safe_allowed_url(self, raw_url: str | None, *, fallback_path: str | None = None) -> str:
        if isinstance(raw_url, str) and raw_url.strip():
            candidate = raw_url.strip()
            if candidate.startswith("/"):
                candidate = urljoin(f"{self._origin}/", candidate)
            try:
                return self.http.validate_url(candidate)
            except SSRFBlockedError:
                pass
        if fallback_path:
            fallback = urljoin(f"{self._origin}/", fallback_path.lstrip("/"))
            return self.http.validate_url(fallback)
        return ""

    def _resolve_image_url(self, item: Mapping[str, Any]) -> str | None:
        direct = item.get("imageUrl") or item.get("image_url") or item.get("image")
        if isinstance(direct, str) and direct.strip():
            candidate = direct.strip()
            if candidate.startswith("/"):
                candidate = f"https://{self.spec.cdn_host}{candidate}"
            resolved = self._safe_allowed_url(candidate)
            if resolved:
                return resolved

        for key in ("images", "medias", "photos"):
            media_list = item.get(key)
            if not isinstance(media_list, list):
                continue
            for media in media_list:
                raw_url: str | None = None
                if isinstance(media, str):
                    raw_url = media
                elif isinstance(media, Mapping):
                    val = media.get("url") or media.get("src") or media.get("path")
                    if isinstance(val, str):
                        raw_url = val
                if raw_url and raw_url.strip():
                    candidate = raw_url.strip()
                    if candidate.startswith("/"):
                        candidate = f"https://{self.spec.cdn_host}{candidate}"
                    resolved = self._safe_allowed_url(candidate)
                    if resolved:
                        return resolved
        return None

    def _extract_prices(self, item: Mapping[str, Any]) -> tuple[Decimal | None, Decimal | None]:
        price_obj = item.get("price")
        current_raw: Any = None
        list_raw: Any = None

        if isinstance(price_obj, Mapping):
            current_raw = (
                price_obj.get("salePrice")
                or price_obj.get("price")
                or price_obj.get("current")
            )
            list_raw = (
                price_obj.get("crossedOutPrice")
                or price_obj.get("originalPrice")
                or price_obj.get("listPrice")
                or price_obj.get("oldPrice")
            )
        else:
            current_raw = price_obj

        if current_raw is None:
            current_raw = item.get("salePrice") or item.get("current_price")
        if list_raw is None:
            list_raw = (
                item.get("crossedOutPrice")
                or item.get("originalPrice")
                or item.get("oldPrice")
                or item.get("list_price")
            )
        return parse_price(current_raw), parse_price(list_raw)

    def _extract_sizes(self, item: Mapping[str, Any]) -> list[SizeStock]:
        raw_entries: list[Mapping[str, Any]] = []
        for key in ("sizes", "variants"):
            val = item.get(key)
            if isinstance(val, list):
                raw_entries.extend(e for e in val if isinstance(e, Mapping))

        colors = item.get("colors")
        if isinstance(colors, list):
            for color in colors:
                if isinstance(color, Mapping) and isinstance(color.get("sizes"), list):
                    raw_entries.extend(e for e in color["sizes"] if isinstance(e, Mapping))

        parsed: list[SizeStock] = []
        for entry in raw_entries:
            sz = parse_mango_size_entry(
                entry,
                category_type=self.brand_config.category_type,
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
        raw_id = item.get("garmentId") or item.get("id") or item.get("reference")
        if raw_id is None:
            return None
        external_id = str(raw_id).strip()
        if not external_id:
            return None

        title = str(item.get("name") or item.get("title") or "").strip()
        if not title:
            return None

        current_price, list_price = self._extract_prices(item)
        sizes = self._extract_sizes(item)

        raw_url = item.get("url") or item.get("productUrl") or item.get("product_url")
        product_url = self._safe_allowed_url(
            str(raw_url) if raw_url else None,
            fallback_path=f"/tr/p/{external_id}",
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

        raw_gender = item.get("gender") or item.get("section")
        gender = str(raw_gender).strip() if raw_gender else section_gender

        category = str(item.get("category") or item.get("family") or section_gender).strip()
        tags: list[str] = []
        for field in ("line", "family", "subfamily", "section"):
            v = item.get(field)
            if isinstance(v, str) and v.strip():
                tags.append(v.strip())
        if isinstance(item.get("tags"), list):
            tags.extend(str(t).strip() for t in item["tags"] if t)

        return ProductCandidate(
            brand=self.brand_config.slug,
            external_id=external_id,
            title=title,
            gender=gender,
            category_type=self.brand_config.category_type,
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

        raw = payload.get("garments")
        if not isinstance(raw, list):
            raw = payload.get("products") or payload.get("items")
        items = [p for p in raw if isinstance(p, Mapping)] if isinstance(raw, list) else []

        next_url = payload.get("nextPage") or payload.get("next")
        next_str = str(next_url).strip() if isinstance(next_url, str) and next_url.strip() else None
        return items, next_str

    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        self.http.warmup(self.brand_config.base_url)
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
            response = self.http.request(
                "GET",
                page_url,
                json_mode=True,
                allow_playwright_fallback=True,
            )
            response.raise_for_status()
            payload = parse_json_response(response)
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
        payload = parse_json_response(response)

        detail_node: Mapping[str, Any] | None = None
        if isinstance(payload, Mapping):
            if isinstance(payload.get("garment"), Mapping):
                detail_node = payload["garment"]
            elif isinstance(payload.get("product"), Mapping):
                detail_node = payload["product"]
            else:
                detail_node = payload
        if detail_node is None:
            return candidate

        detail_title = detail_node.get("name") or detail_node.get("title")
        if isinstance(detail_title, str) and detail_title.strip():
            candidate.title = detail_title.strip()

        detail_gender = detail_node.get("gender") or detail_node.get("section")
        if isinstance(detail_gender, str) and detail_gender.strip():
            cleaned_gender = detail_gender.strip()
            if is_kids_product(gender=cleaned_gender) or normalize_gender(cleaned_gender) in ADULT_GENDERS:
                candidate.gender = cleaned_gender

        detail_category = detail_node.get("category") or detail_node.get("family")
        if isinstance(detail_category, str) and detail_category.strip():
            cat_str = detail_category.strip()
            if not candidate.category:
                candidate.category = cat_str
            elif cat_str not in candidate.category:
                candidate.category = f"{candidate.category} / {cat_str}"

        for field in ("line", "family", "subfamily", "section"):
            v = detail_node.get(field)
            if isinstance(v, str) and v.strip() and v.strip() not in candidate.tags:
                candidate.tags.append(v.strip())
        if isinstance(detail_node.get("tags"), list):
            for t in detail_node["tags"]:
                t_str = str(t).strip()
                if t_str and t_str not in candidate.tags:
                    candidate.tags.append(t_str)

        current_price, list_price = self._extract_prices(detail_node)
        if current_price is not None:
            candidate.current_price = current_price
        if list_price is not None:
            candidate.list_price = list_price

        detail_image = self._resolve_image_url(detail_node)
        if detail_image:
            candidate.image_url = detail_image

        detail_sizes = self._extract_sizes(detail_node)
        if detail_sizes:
            candidate.sizes = detail_sizes

        return candidate


class MangoScraper(MangoBaseScraper):
    """Mango Türkiye (`mango`, Grup 3) adaptörü."""

    BRAND_SLUG = "mango"


class MangoOutletScraper(MangoBaseScraper):
    """Mango Outlet Türkiye (`mango_outlet`, Grup 3) adaptörü."""

    BRAND_SLUG = "mango_outlet"


MANGO_ADAPTERS: dict[str, type[BaseScraper]] = {
    "mango": MangoScraper,
    "mango_outlet": MangoOutletScraper,
}
