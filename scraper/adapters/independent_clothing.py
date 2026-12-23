"""Bağımsız Giyim (Grup 4 — Blok B) 4 marka adaptörü: DeFacto, H&M, Mavi, Jack & Jones.

Desteklenen markalar (`config/brands.json` -> `group == "independent_clothing"`):
- `defacto` (`www.defacto.com.tr`, `dfcdn.defacto.com.tr`)
- `hm` (`www2.hm.com`, `api.hm.com`, `image.hm.com`, `lp2.hm.com`)
- `mavi` (`www.mavi.com`, `sky-static.mavi.com`)
- `jackjones` (`www.jackjones.com.tr`, `www.jackjones.com`)

Güvenlik ve performans garantileri:
- Tüm HTTP istekleri yalnız `self.http` (`SafeHttpClient`) üzerinden, markanın `allowed_domains`
  alan adlarına ve `https://` şemasıyla yapılır.
- Yetişkin bölümleri dönüşümlü (round-robin) taranır; çocuk ürünleri `is_kids_product()` ile elenir.
- Harf bedenleri (`XXXS`–`XXXXL`), `ONE SIZE`, TR/EU sayısal bedenler ve denim bel/boy (`32/32`)
  etiketleri ortak `normalize_size_stock(..., category_type="clothing")` standardıyla işlenir.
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

_CLOTHING_STATUS_MAP: dict[str, str] = {
    "in_stock": "in_stock",
    "instock": "in_stock",
    "available": "in_stock",
    "active": "in_stock",
    "critical": "critical",
    "low": "critical",
    "low_stock": "critical",
    "low_on_stock": "critical",
    "few_piece_left": "critical",
    "few_left": "critical",
    "last_items": "critical",
    "out_of_stock": "out_of_stock",
    "outofstock": "out_of_stock",
    "sold_out": "out_of_stock",
    "soldout": "out_of_stock",
    "unavailable": "out_of_stock",
    "unknown": "unknown",
}


@dataclass(frozen=True)
class ClothingBrandSpec:
    """Bağımsız giyim markaları için mağaza/API yapılandırması."""

    slug: str
    cdn_host: str
    section_paths: tuple[tuple[str, str], ...]
    detail_path_template: str
    currency: str = "TRY"


INDEPENDENT_CLOTHING_SPECS: dict[str, ClothingBrandSpec] = {
    "defacto": ClothingBrandSpec(
        slug="defacto",
        cdn_host="dfcdn.defacto.com.tr",
        section_paths=(
            ("men", "/api/catalog/erkek?page=1"),
            ("women", "/api/catalog/kadin?page=1"),
            ("unisex", "/api/catalog/unisex?page=1"),
        ),
        detail_path_template="/api/product/{external_id}",
    ),
    "hm": ClothingBrandSpec(
        slug="hm",
        cdn_host="lp2.hm.com",
        section_paths=(
            ("men", "/tr_tr/erkek/_jcr_content/main/productlisting.display.json"),
            ("women", "/tr_tr/kadin/_jcr_content/main/productlisting.display.json"),
            ("unisex", "/tr_tr/unisex/_jcr_content/main/productlisting.display.json"),
        ),
        detail_path_template="/hmwebservices/service/product/tr/availability/{external_id}.json",
    ),
    "mavi": ClothingBrandSpec(
        slug="mavi",
        cdn_host="sky-static.mavi.com",
        section_paths=(
            ("men", "/api/v1/products/search?gender=erkek&page=1"),
            ("women", "/api/v1/products/search?gender=kadin&page=1"),
            ("unisex", "/api/v1/products/search?gender=unisex&page=1"),
        ),
        detail_path_template="/api/v1/products/{external_id}",
    ),
    "jackjones": ClothingBrandSpec(
        slug="jackjones",
        cdn_host="www.jackjones.com.tr",
        section_paths=(
            ("men", "/api/catalog/men?page=1"),
            ("women", "/api/catalog/women?page=1"),
            ("unisex", "/api/catalog/unisex?page=1"),
        ),
        detail_path_template="/api/products/{external_id}",
    ),
}


def parse_clothing_size_entry(
    entry: Mapping[str, Any],
    *,
    category_type: str = "clothing",
    critical_threshold: int = 3,
) -> SizeStock | None:
    """Bağımsız giyim markalarının ham beden sözlüğünü Faz 2 uyumlu `SizeStock`'a çevirir."""
    raw_label = (
        entry.get("size")
        or entry.get("sizeName")
        or entry.get("SizeName")
        or entry.get("label")
        or entry.get("name")
        or entry.get("value")
    )
    if not raw_label or not str(raw_label).strip():
        return None

    raw_status = (
        entry.get("status")
        or entry.get("stockStatus")
        or entry.get("availability")
        or entry.get("Availability")
    )
    mapped_status: str | None = None
    if isinstance(raw_status, str) and raw_status.strip():
        key = fold_turkish_text(raw_status).strip().replace("-", "_").replace(" ", "_")
        mapped_status = _CLOTHING_STATUS_MAP.get(key)
    elif entry.get("fewPieceLeft") is True or entry.get("lowStock") is True:
        mapped_status = "critical"
    else:
        for bool_key in ("inStock", "in_stock", "isAvailable", "available", "IsInStock"):
            if isinstance(entry.get(bool_key), bool):
                mapped_status = "in_stock" if entry[bool_key] else "out_of_stock"
                break

    raw_qty: Any = None
    for qty_key in ("qty", "stock", "Stock", "quantity", "Quantity", "inventoryCount"):
        if entry.get(qty_key) is not None:
            raw_qty = entry[qty_key]
            break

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


class IndependentClothingBaseScraper(BaseScraper):
    """Bağımsız giyim markaları (Grup 4) için ortak `BaseScraper` tabanı."""

    BRAND_SLUG: str = ""

    def __init__(
        self,
        brand_config: BrandConfig,
        *,
        spec: ClothingBrandSpec | None = None,
        max_pages_per_gender: int = 5,
        **kwargs: Any,
    ) -> None:
        super().__init__(brand_config, **kwargs)
        resolved_spec = spec or INDEPENDENT_CLOTHING_SPECS.get(brand_config.slug)
        if resolved_spec is None:
            raise ValueError(f"Bağımsız giyim yapılandırması bulunamadı: {brand_config.slug!r}")
        self.spec: ClothingBrandSpec = resolved_spec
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
        for key in ("imageUrl", "image_url", "image", "PicturePath", "thumbnail"):
            val = item.get(key)
            if isinstance(val, str) and val.strip():
                resolved = self._safe_allowed_url(val, base_origin=self._cdn_origin)
                if resolved:
                    return resolved
            elif isinstance(val, list):
                for sub in val:
                    url = sub.get("src") or sub.get("url") if isinstance(sub, Mapping) else sub
                    if isinstance(url, str) and url.strip():
                        resolved = self._safe_allowed_url(url, base_origin=self._cdn_origin)
                        if resolved:
                            return resolved
        images = item.get("images") or item.get("pictures")
        if isinstance(images, list):
            for img in images:
                url = img.get("url") or img.get("src") if isinstance(img, Mapping) else img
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
                price_obj.get("discountedValue")
                or price_obj.get("salePrice")
                or price_obj.get("value")
                or price_obj.get("current")
            )
            list_raw = (
                price_obj.get("originalValue")
                or price_obj.get("originalPrice")
                or price_obj.get("listPrice")
            )
        else:
            current_raw = (
                item.get("redPrice")
                or item.get("salePrice")
                or item.get("discountedPrice")
                or item.get("ProductPriceInclTax")
                or price_obj
            )

        if current_raw is None:
            current_raw = item.get("current_price") or item.get("price")
        if list_raw is None:
            list_raw = (
                item.get("originalPrice")
                or item.get("oldPrice")
                or item.get("ProductOldPriceInclTax")
                or item.get("list_price")
            )
            if isinstance(list_raw, Mapping):
                list_raw = list_raw.get("value") or list_raw.get("formattedValue")
            # H&M redPrice (indirimli) + price (liste fiyatı) durumu
            if list_raw is None and item.get("redPrice") and item.get("price"):
                list_raw = item.get("price")

        return parse_price(current_raw), parse_price(list_raw)

    def _extract_sizes(self, item: Mapping[str, Any]) -> list[SizeStock]:
        raw_entries: list[Mapping[str, Any]] = []
        for key in ("sizes", "variants", "ProductSizes", "sizeList"):
            val = item.get(key)
            if isinstance(val, list):
                raw_entries.extend(e for e in val if isinstance(e, Mapping))

        parsed: list[SizeStock] = []
        for entry in raw_entries:
            sz = parse_clothing_size_entry(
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
        raw_id = (
            item.get("articleCode")
            or item.get("ProductId")
            or item.get("code")
            or item.get("sku")
            or item.get("id")
        )
        if raw_id is None:
            return None
        external_id = str(raw_id).strip()
        if not external_id:
            return None

        title = str(
            item.get("title") or item.get("name") or item.get("ProductName") or ""
        ).strip()
        if not title:
            return None

        current_price, list_price = self._extract_prices(item)
        sizes = self._extract_sizes(item)

        raw_url = (
            item.get("link")
            or item.get("url")
            or item.get("productUrl")
            or item.get("ProductSeoName")
        )
        product_url = self._safe_allowed_url(
            str(raw_url) if raw_url else None,
            fallback_path=f"/p/{external_id}",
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

        raw_gender = item.get("gender") or item.get("Gender") or item.get("section")
        gender = str(raw_gender).strip() if raw_gender else section_gender

        category = str(
            item.get("category") or item.get("categoryName") or item.get("CategoryName") or section_gender
        ).strip()
        tags: list[str] = []
        for field in ("categoryName", "department", "fit", "productType"):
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

        raw_items: Any = None
        if isinstance(payload.get("Data"), Mapping):
            sr = payload["Data"].get("SearchResponse")
            if isinstance(sr, Mapping) and isinstance(sr.get("Documents"), list):
                raw_items = sr["Documents"]

        if not isinstance(raw_items, list):
            for key in ("products", "results", "items", "Documents"):
                if isinstance(payload.get(key), list):
                    raw_items = payload[key]
                    break

        items = [p for p in raw_items if isinstance(p, Mapping)] if isinstance(raw_items, list) else []
        next_url = payload.get("nextPage") or payload.get("next") or payload.get("next_page_url")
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

    def _apply_detail_metadata(
        self,
        candidate: ProductCandidate,
        node: Mapping[str, Any],
    ) -> None:
        detail_title = node.get("title") or node.get("name") or node.get("ProductName")
        if isinstance(detail_title, str) and detail_title.strip():
            candidate.title = detail_title.strip()

        detail_gender = node.get("gender") or node.get("Gender") or node.get("section")
        if isinstance(detail_gender, str) and detail_gender.strip():
            cleaned_gender = detail_gender.strip()
            if is_kids_product(gender=cleaned_gender) or normalize_gender(cleaned_gender) in ADULT_GENDERS:
                candidate.gender = cleaned_gender

        detail_category = (
            node.get("category") or node.get("categoryName") or node.get("CategoryName")
        )
        if isinstance(detail_category, str) and detail_category.strip():
            cat_str = detail_category.strip()
            if not candidate.category:
                candidate.category = cat_str
            elif cat_str not in candidate.category:
                candidate.category = f"{candidate.category} / {cat_str}"

        for field in ("categoryName", "department", "fit", "productType"):
            val = node.get(field)
            if isinstance(val, str) and val.strip() and val.strip() not in candidate.tags:
                candidate.tags.append(val.strip())
        if isinstance(node.get("tags"), list):
            for t in node["tags"]:
                t_str = str(t).strip()
                if t_str and t_str not in candidate.tags:
                    candidate.tags.append(t_str)

    def _apply_detail_payload(
        self,
        candidate: ProductCandidate,
        payload: Any,
    ) -> ProductCandidate:
        if not isinstance(payload, Mapping):
            return candidate
        node = payload.get("product") if isinstance(payload.get("product"), Mapping) else payload

        self._apply_detail_metadata(candidate, node)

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

    def enrich_product_detail(self, candidate: ProductCandidate) -> ProductCandidate:
        detail_url = candidate.detail_url or self.build_detail_url(candidate.external_id)
        response = self.http.get(detail_url)
        if response.status_code == 404:
            return candidate
        response.raise_for_status()
        return self._apply_detail_payload(candidate, response.json())


class DeFactoScraper(IndependentClothingBaseScraper):
    """DeFacto Türkiye (`defacto`, Grup 4) adaptörü."""

    BRAND_SLUG = "defacto"


class HMScraper(IndependentClothingBaseScraper):
    """H&M Türkiye (`hm`, Grup 4) adaptörü (`availability` + `fewPieceLeft` desteği)."""

    BRAND_SLUG = "hm"

    def _apply_detail_payload(
        self,
        candidate: ProductCandidate,
        payload: Any,
    ) -> ProductCandidate:
        if not isinstance(payload, Mapping):
            return candidate

        # H&M availability uç noktası: {"availability": [...], "fewPieceLeft": [...], "sizes": [...]}
        if "availability" in payload or "fewPieceLeft" in payload:
            self._apply_detail_metadata(candidate, payload)
            avail_codes = {
                str(code).strip()
                for code in (payload.get("availability") or [])
                if str(code).strip()
            }
            few_codes = {
                str(code).strip()
                for code in (payload.get("fewPieceLeft") or [])
                if str(code).strip()
            }
            raw_sizes = payload.get("sizes")
            if isinstance(raw_sizes, list):
                parsed_sizes: list[SizeStock] = []
                for entry in raw_sizes:
                    if not isinstance(entry, Mapping):
                        continue
                    label = entry.get("name") or entry.get("size") or entry.get("label")
                    if not label or not str(label).strip():
                        continue
                    size_code = str(entry.get("sizeCode") or "").strip()
                    explicit_status = entry.get("status")
                    if isinstance(explicit_status, str) and explicit_status.strip().lower() == "unknown":
                        status_val: str | None = "unknown"
                        qty_val = None
                    elif size_code and size_code in few_codes:
                        status_val = "critical"
                        qty_val = entry.get("qty")
                    elif size_code and size_code in avail_codes:
                        status_val = "in_stock"
                        qty_val = entry.get("qty")
                    elif size_code:
                        status_val = "out_of_stock"
                        qty_val = 0
                    else:
                        sz_fallback = parse_clothing_size_entry(
                            entry,
                            category_type=self.brand_config.category_type,
                            critical_threshold=self.critical_stock_threshold,
                        )
                        if sz_fallback is not None:
                            parsed_sizes.append(sz_fallback)
                        continue
                    parsed_sizes.append(
                        normalize_size_stock(
                            str(label),
                            status=status_val,
                            qty=qty_val,
                            critical_threshold=self.critical_stock_threshold,
                            category_type=self.brand_config.category_type,
                        )
                    )
                if parsed_sizes:
                    candidate.sizes = parsed_sizes
                current_price, list_price = self._extract_prices(payload)
                if current_price is not None:
                    candidate.current_price = current_price
                if list_price is not None:
                    candidate.list_price = list_price
                return candidate

        return super()._apply_detail_payload(candidate, payload)


class MaviScraper(IndependentClothingBaseScraper):
    """Mavi Türkiye (`mavi`, Grup 4) adaptörü (denim bel/boy ve giyim bedenleri)."""

    BRAND_SLUG = "mavi"


class JackJonesScraper(IndependentClothingBaseScraper):
    """Jack & Jones Türkiye (`jackjones`, Grup 4) adaptörü."""

    BRAND_SLUG = "jackjones"


INDEPENDENT_CLOTHING_ADAPTERS: dict[str, type[BaseScraper]] = {
    "defacto": DeFactoScraper,
    "hm": HMScraper,
    "mavi": MaviScraper,
    "jackjones": JackJonesScraper,
}
