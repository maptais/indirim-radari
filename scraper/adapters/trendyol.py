"""TrendyolMilla & TrendyolMan (Grup 3 — Blok A) ortak API istemcisi ve 2 marka adaptörü.

Desteklenen markalar (`config/brands.json` -> `group == "mango/trendyol"`):
- `trendyolmilla` (`https://www.trendyol.com/trendyolmilla`)
- `trendyolman` (`https://www.trendyol.com/trendyol-man`)
İzinli alan adları: `www.trendyol.com`, `public.trendyol.com`, `apigw.trendyol.com`, `cdn.dsmcdn.com`.

Güvenlik ve performans garantileri:
- Tüm HTTP çağrıları yalnızca `self.http` (`SafeHttpClient`) üzerinden, izinli alan adlarına ve
  `https://` şemasıyla yapılır.
- Yetişkin cinsiyetleri dönüşümlü taranır; `Trendyol Kids` / çocuk ürünleri elenir.
- Varyant beden/stokları ortak `normalize_size_stock(..., category_type="clothing")` standardıyla
  Faz 2 `SizeStock` kurallarına dönüştürülür.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from urllib.parse import quote, urljoin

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

_TRENDYOL_STATUS_MAP: dict[str, str] = {
    "in_stock": "in_stock",
    "instock": "in_stock",
    "available": "in_stock",
    "sellable": "in_stock",
    "critical": "critical",
    "low_stock": "critical",
    "low_on_stock": "critical",
    "rush_delivery_low_stock": "critical",
    "few_left": "critical",
    "out_of_stock": "out_of_stock",
    "outofstock": "out_of_stock",
    "sold_out": "out_of_stock",
    "unavailable": "out_of_stock",
    "unknown": "unknown",
}


@dataclass(frozen=True)
class TrendyolBrandSpec:
    """TrendyolMilla veya TrendyolMan API yapılandırması."""

    slug: str
    api_host: str = "public.trendyol.com"
    web_host: str = "www.trendyol.com"
    cdn_host: str = "cdn.dsmcdn.com"
    section_paths: tuple[tuple[str, str], ...] = ()
    detail_path_template: str = "/discovery-web-productgw-service/api/productDetail/{external_id}"
    currency: str = "TRY"


TRENDYOL_BRAND_SPECS: dict[str, TrendyolBrandSpec] = {
    "trendyolmilla": TrendyolBrandSpec(
        slug="trendyolmilla",
        section_paths=(
            ("women", "/discovery-web-searchgw-service/v2/api/infinite-scroll/trendyolmilla-kadin-x-b101476-g1?pi=1"),
            ("unisex", "/discovery-web-searchgw-service/v2/api/infinite-scroll/trendyolmilla-unisex-x-b101476?pi=1"),
            ("men", "/discovery-web-searchgw-service/v2/api/infinite-scroll/trendyolmilla-erkek-x-b101476-g2?pi=1"),
        ),
    ),
    "trendyolman": TrendyolBrandSpec(
        slug="trendyolman",
        section_paths=(
            ("men", "/discovery-web-searchgw-service/v2/api/infinite-scroll/trendyol-man-erkek-x-b104725-g2?pi=1"),
            ("unisex", "/discovery-web-searchgw-service/v2/api/infinite-scroll/trendyol-man-unisex-x-b104725?pi=1"),
            ("women", "/discovery-web-searchgw-service/v2/api/infinite-scroll/trendyol-man-kadin-x-b104725-g1?pi=1"),
        ),
    ),
}


def parse_trendyol_variant_entry(
    entry: Mapping[str, Any],
    *,
    category_type: str = "clothing",
    critical_threshold: int = 3,
) -> SizeStock | None:
    """Tek bir Trendyol varyant nesnesini Faz 2 uyumlu `SizeStock` kaydına dönüştürür."""
    raw_label = (
        entry.get("attributeValue")
        or entry.get("value")
        or entry.get("size")
        or entry.get("label")
    )
    if not raw_label or not str(raw_label).strip():
        return None

    raw_status = (
        entry.get("status")
        or entry.get("stockStatus")
        or entry.get("availability")
    )
    mapped_status: str | None = None
    if isinstance(raw_status, str) and raw_status.strip():
        key = fold_turkish_text(raw_status).strip().replace("-", "_").replace(" ", "_")
        mapped_status = _TRENDYOL_STATUS_MAP.get(key)
    elif entry.get("lowStock") is True:
        mapped_status = "critical"
    elif isinstance(entry.get("inStock"), bool):
        mapped_status = "in_stock" if entry["inStock"] else "out_of_stock"
    elif isinstance(entry.get("sellable"), bool):
        mapped_status = "in_stock" if entry["sellable"] else "out_of_stock"

    raw_qty = entry.get("quantity")
    if raw_qty is None:
        raw_qty = entry.get("stock")
    if raw_qty is None:
        raw_qty = entry.get("stockCount")
    if raw_qty is None:
        raw_qty = entry.get("qty")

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


class TrendyolBaseScraper(BaseScraper):
    """TrendyolMilla ve TrendyolMan için ortak `BaseScraper` adaptörü."""

    BRAND_SLUG: str = ""

    def __init__(
        self,
        brand_config: BrandConfig,
        *,
        spec: TrendyolBrandSpec | None = None,
        max_pages_per_gender: int = 5,
        **kwargs: Any,
    ) -> None:
        super().__init__(brand_config, **kwargs)
        resolved_spec = spec or TRENDYOL_BRAND_SPECS.get(brand_config.slug)
        if resolved_spec is None:
            raise ValueError(f"Trendyol marka yapılandırması bulunamadı: {brand_config.slug!r}")
        self.spec: TrendyolBrandSpec = resolved_spec
        self.max_pages_per_gender: int = max(1, int(max_pages_per_gender))
        self._api_origin: str = f"https://{self.spec.api_host}"
        self._web_origin: str = f"https://{self.spec.web_host}"
        self._cdn_origin: str = f"https://{self.spec.cdn_host}"

    def _safe_allowed_url(
        self,
        raw_url: str | None,
        *,
        base_origin: str,
        fallback_path: str | None = None,
    ) -> str:
        if isinstance(raw_url, str) and raw_url.strip():
            candidate = raw_url.strip()
            if candidate.startswith("/"):
                candidate = urljoin(f"{base_origin}/", candidate)
            try:
                return self.http.validate_url(candidate)
            except SSRFBlockedError:
                pass
        if fallback_path:
            fallback = urljoin(f"{base_origin}/", fallback_path.lstrip("/"))
            return self.http.validate_url(fallback)
        return ""

    def _resolve_image_url(self, item: Mapping[str, Any]) -> str | None:
        direct = item.get("imageUrl") or item.get("image_url") or item.get("image")
        if isinstance(direct, str) and direct.strip():
            resolved = self._safe_allowed_url(direct, base_origin=self._cdn_origin)
            if resolved:
                return resolved

        images = item.get("images")
        if isinstance(images, list):
            for img in images:
                if isinstance(img, str) and img.strip():
                    resolved = self._safe_allowed_url(img, base_origin=self._cdn_origin)
                    if resolved:
                        return resolved
                elif isinstance(img, Mapping):
                    url = img.get("url") or img.get("src")
                    if isinstance(url, str) and url.strip():
                        resolved = self._safe_allowed_url(url, base_origin=self._cdn_origin)
                        if resolved:
                            return resolved
        return None

    def _extract_prices(self, item: Mapping[str, Any]) -> tuple[Decimal | None, Decimal | None]:
        price_obj = item.get("price")
        current_raw: Any = None
        list_raw: Any = None

        if isinstance(price_obj, Mapping):
            current_raw = (
                price_obj.get("discountedPrice")
                or price_obj.get("sellingPrice")
                or price_obj.get("current")
                or price_obj.get("value")
            )
            list_raw = (
                price_obj.get("originalPrice")
                or price_obj.get("marketPrice")
                or price_obj.get("listPrice")
            )
        else:
            current_raw = price_obj

        if current_raw is None:
            current_raw = item.get("discountedPrice") or item.get("sellingPrice")
        if list_raw is None:
            list_raw = item.get("originalPrice") or item.get("listPrice")
        return parse_price(current_raw), parse_price(list_raw)

    def _extract_sizes(self, item: Mapping[str, Any]) -> list[SizeStock]:
        raw_variants: list[Mapping[str, Any]] = []
        for key in ("allVariants", "variants", "sizes"):
            val = item.get(key)
            if isinstance(val, list):
                raw_variants.extend(v for v in val if isinstance(v, Mapping))

        parsed: list[SizeStock] = []
        for variant in raw_variants:
            sz = parse_trendyol_variant_entry(
                variant,
                category_type=self.brand_config.category_type,
                critical_threshold=self.critical_stock_threshold,
            )
            if sz is not None:
                parsed.append(sz)
        return parsed

    def build_detail_url(self, external_id: str) -> str:
        safe_id = quote(str(external_id).strip(), safe="")
        path = self.spec.detail_path_template.format(external_id=safe_id)
        return f"{self._api_origin}{path}"

    def _build_candidate(
        self,
        item: Mapping[str, Any],
        *,
        section_gender: str,
    ) -> ProductCandidate | None:
        raw_id = item.get("id") or item.get("contentId") or item.get("productCode")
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

        raw_url = item.get("url") or item.get("productUrl")
        product_url = self._safe_allowed_url(
            str(raw_url) if raw_url else None,
            base_origin=self._web_origin,
            fallback_path=f"/{self.brand_config.slug}/urun-p-{external_id}",
        )
        image_url = self._resolve_image_url(item)

        raw_detail = item.get("detailUrl") or item.get("detail_url")
        if isinstance(raw_detail, str) and raw_detail.strip():
            cleaned = raw_detail.strip()
            detail_url = (
                urljoin(f"{self._api_origin}/", cleaned) if cleaned.startswith("/") else cleaned
            )
        else:
            detail_url = self.build_detail_url(external_id)

        raw_gender = item.get("gender")
        if isinstance(raw_gender, Mapping):
            raw_gender = raw_gender.get("name")
        gender = str(raw_gender).strip() if raw_gender else section_gender

        category = str(
            item.get("categoryHierarchy") or item.get("categoryName") or section_gender
        ).strip()
        tags: list[str] = []
        for field in ("categoryName", "brand", "productGroupId"):
            val = item.get(field)
            if isinstance(val, Mapping):
                val = val.get("name")
            if isinstance(val, str) and val.strip():
                tags.append(val.strip())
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

        container: Mapping[str, Any] = payload
        if isinstance(payload.get("result"), Mapping):
            container = payload["result"]

        raw_products = container.get("products")
        if not isinstance(raw_products, list):
            raw_products = payload.get("products") or payload.get("items")
        items = [p for p in raw_products if isinstance(p, Mapping)] if isinstance(raw_products, list) else []

        next_url = container.get("nextPage") or payload.get("nextPage") or payload.get("next")
        next_str = str(next_url).strip() if isinstance(next_url, str) and next_url.strip() else None
        return items, next_str

    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        queue: deque[tuple[str, str, int]] = deque(
            (gender, urljoin(f"{self._api_origin}/", path.lstrip("/")), 1)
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
                resolved_next = self._safe_allowed_url(next_url, base_origin=self._api_origin)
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

        detail_node: Mapping[str, Any] | None = None
        if isinstance(payload, Mapping):
            if isinstance(payload.get("result"), Mapping):
                detail_node = payload["result"]
            elif isinstance(payload.get("product"), Mapping):
                detail_node = payload["product"]
            else:
                detail_node = payload
        if detail_node is None:
            return candidate

        detail_title = detail_node.get("name") or detail_node.get("title")
        if isinstance(detail_title, str) and detail_title.strip():
            candidate.title = detail_title.strip()

        raw_gender = detail_node.get("gender")
        if isinstance(raw_gender, Mapping):
            raw_gender = raw_gender.get("name")
        if isinstance(raw_gender, str) and raw_gender.strip():
            cleaned_gender = raw_gender.strip()
            if is_kids_product(gender=cleaned_gender) or normalize_gender(cleaned_gender) in ADULT_GENDERS:
                candidate.gender = cleaned_gender

        detail_category = detail_node.get("categoryHierarchy") or detail_node.get("categoryName")
        if isinstance(detail_category, str) and detail_category.strip():
            cat_str = detail_category.strip()
            if not candidate.category:
                candidate.category = cat_str
            elif cat_str not in candidate.category:
                candidate.category = f"{candidate.category} / {cat_str}"

        for field in ("categoryName", "brand", "productGroupId"):
            val = detail_node.get(field)
            if isinstance(val, Mapping):
                val = val.get("name")
            if isinstance(val, str) and val.strip() and val.strip() not in candidate.tags:
                candidate.tags.append(val.strip())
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


class TrendyolMillaScraper(TrendyolBaseScraper):
    """TrendyolMilla (`trendyolmilla`, Grup 3) adaptörü."""

    BRAND_SLUG = "trendyolmilla"


class TrendyolManScraper(TrendyolBaseScraper):
    """TrendyolMan (`trendyolman`, Grup 3) adaptörü."""

    BRAND_SLUG = "trendyolman"


TRENDYOL_ADAPTERS: dict[str, type[BaseScraper]] = {
    "trendyolmilla": TrendyolMillaScraper,
    "trendyolman": TrendyolManScraper,
}
