"""Eren / FashFed (Grup 2) karma kategori (`clothing` + `shoes`) adaptörü.

`config/brands.json` sözleşmesi:
- `slug`: `"fashfed"`, `group`: `"eren"`, `category_type`: `"mixed"`
- `base_url`: `"https://www.fashfed.com/"`
- `allowed_domains`: `["www.fashfed.com", "fashfed.com", "89e768-fashfed.akinoncloudcdn.com"]`
- `soft_budget_seconds`: `210`

Güvenlik ve performans garantileri:
- Tüm HTTP istekleri yalnızca `self.http` (`SafeHttpClient`) üzerinden, `config/brands.json`
  izinli alan adlarına ve `https://` şemasıyla yapılır.
- Yetişkin uç noktaları (`erkek`, `kadin`, `ayakkabi`) dönüşümlü (round-robin) sayfalama ile
  taranır; çocuk/junior ürünleri `BaseScraper` -> `is_kids_product()` katmanında elenir.
- Giyim (XS–XXL / STD) ve ayakkabı (EU numara) bedenleri ürün bazında `category_type`
  çıkarımıyla Faz 2 `SizeStock` sözleşmesine normalize edilir.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Iterable, Mapping, Sequence
import json
import re
from typing import Any
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit

import httpx

from scraper.base import BaseScraper
from scraper.config import BrandConfig
from scraper.http_client import SSRFBlockedError, parse_json_response
from scraper.models import ADULT_GENDERS, ProductCandidate, SizeStock
from scraper.normalization import (
    fold_turkish_text,
    infer_brand_locked_gender,
    infer_explicit_title_gender,
    is_kids_product,
    normalize_gender,
    normalize_size_stock,
    parse_price,
)

DEFAULT_FASHFED_SECTION_PATHS: tuple[tuple[str, str], ...] = (
    ("men", "/erkek/?format=json"),
    ("women", "/kadin/?format=json"),
    ("unisex", "/ayakkabi/?format=json"),
)

LIVE_FASHFED_SALE_PATHS: tuple[tuple[str, str], ...] = (
    ("unisex", "/flash-indirim/?format=json"),
    ("unisex", "/lacoste-indirim/?format=json"),
    ("men", "/erkek/?format=json"),
    ("women", "/kadin/?format=json"),
    ("unisex", "/ayakkabi/?format=json"),
)

_SHOE_KEYWORDS_RE = re.compile(
    r"\b(?:"
    r"ayakkabi|sneaker|sneakers|bot|cizme|terlik|sandalet|loafer|espadril|krampon|"
    r"kosu\s+ayakkabisi|spor\s+ayakkabi|gunluk\s+ayakkabi|"
    r"shoe|shoes|footwear|boot|boots|trainer|trainers|slipper|sandal|runner"
    r")\b"
)

_CLOTHING_KEYWORDS_RE = re.compile(
    r"\b(?:"
    r"tisort|t-shirt|tshirt|gomlek|ceket|pantolon|sweatshirt|hoodie|mont|kaban|parka|"
    r"elbise|etek|kazak|triko|hirka|sort|jean|denim|esofman|yelek|bluz|polar|giyim|"
    r"clothing|apparel|jacket|coat|shirt|pants|trousers|dress|skirt|knitwear|sweater|polo"
    r")\b"
)

_EU_SHOE_SIZE_RE = re.compile(
    r"^(?:(?:EUR|EU|TR)\s*)?(3[5-9]|4[0-9])(?:[.,][05]|(?:\s*[- ]\s*[12]/[23])|[½⅓⅔])?(?:\s*(?:EUR|EU|TR))?$",
    re.IGNORECASE,
)
_LETTER_CLOTHING_SIZE_RE = re.compile(
    r"^(?:3XS|2XS|XXXS|XXS|XS|S|M|L|XL|XXL|2XL|3XL|XXXL|4XL|STD|OS|ONE\s*SIZE|STANDART|TEK\s*BEDEN)$",
    re.IGNORECASE,
)

_FASHFED_STATUS_MAP: dict[str, str] = {
    "in_stock": "in_stock",
    "instock": "in_stock",
    "available": "in_stock",
    "active": "in_stock",
    "critical": "critical",
    "low": "critical",
    "low_stock": "critical",
    "low_on_stock": "critical",
    "few_left": "critical",
    "last_items": "critical",
    "out_of_stock": "out_of_stock",
    "outofstock": "out_of_stock",
    "sold_out": "out_of_stock",
    "soldout": "out_of_stock",
    "unavailable": "out_of_stock",
    "out": "out_of_stock",
    "unknown": "unknown",
}

_SIZE_ATTR_KEYS: tuple[str, ...] = (
    "filterable_size",
    "filterable_beden",
    "integration_beden",
    "integration_size",
    "size",
    "beden",
)

_GENDER_ATTR_KEYS: tuple[str, ...] = (
    "integration_cinsiyet",
    "integration_gender",
    "integration_erp_cinsiyet",
    "gender",
    "cinsiyet",
)


def infer_fashfed_category_type(
    title: str = "",
    *,
    category: str | None = None,
    url: str | None = None,
    tags: Sequence[str] = (),
    size_labels: Sequence[str] = (),
    default: str = "mixed",
) -> str:
    """Karma (`mixed`) FashFed kataloğunda ürünün giyim mi ayakkabı mı olduğunu belirler."""
    text = fold_turkish_text(" ".join(part for part in (title, category or "", url or "", *tags) if part))
    has_shoe_kw = bool(_SHOE_KEYWORDS_RE.search(text))
    has_clothing_kw = bool(_CLOTHING_KEYWORDS_RE.search(text))

    if has_shoe_kw and not has_clothing_kw:
        return "shoes"
    if has_clothing_kw and not has_shoe_kw:
        return "clothing"

    shoe_size_hits = sum(1 for lbl in size_labels if _EU_SHOE_SIZE_RE.match(lbl.strip()))
    clothing_size_hits = sum(1 for lbl in size_labels if _LETTER_CLOTHING_SIZE_RE.match(lbl.strip()))

    if shoe_size_hits > 0 and clothing_size_hits == 0:
        return "shoes"
    if clothing_size_hits > 0 and shoe_size_hits == 0:
        return "clothing"

    if has_shoe_kw:
        return "shoes"
    if has_clothing_kw:
        return "clothing"
    return default


def _ensure_json_format_url(url: str) -> str:
    """FashFed/Akinon URL'sine `format=json` sorgu parametresini güvenli biçimde ekler."""
    parts = urlsplit(url)
    query_items = dict(parse_qsl(parts.query, keep_blank_values=True))
    query_items.setdefault("format", "json")
    return urlunsplit(
        (parts.scheme, parts.netloc, parts.path, urlencode(query_items), "")
    )


def _set_query_page(url: str, page_num: int) -> str:
    parts = urlsplit(url)
    query_items = dict(parse_qsl(parts.query, keep_blank_values=True))
    query_items["page"] = str(page_num)
    return urlunsplit(
        (parts.scheme, parts.netloc, parts.path, urlencode(query_items), "")
    )


def extract_akinon_rsc_sizes(html: str) -> list[dict[str, Any]]:
    """Akinon Next.js App Router detay HTML içindeki `variants` RSC JSON bloğundan bedenleri çıkarır."""
    if not html:
        return []
    dec = json.JSONDecoder()
    results: list[dict[str, Any]] = []
    seen_labels: set[str] = set()

    for needle, unescape in (('\\"variants\\":[', True), ('"variants":[', False)):
        pos = 0
        while True:
            idx = html.find(needle, pos)
            if idx == -1:
                break
            pos = idx + len(needle)
            chunk = html[idx + len(needle) - 1 : idx + 60000]
            if unescape:
                chunk = chunk.replace('\\"', '"').replace("\\\\", "\\")
            try:
                variants_arr, _ = dec.raw_decode(chunk)
            except json.JSONDecodeError:
                continue
            if not isinstance(variants_arr, list):
                continue
            for group in variants_arr:
                if not isinstance(group, Mapping):
                    continue
                attr_key = str(group.get("attribute_key") or "").lower()
                if not any(tok in attr_key for tok in ("size", "beden")):
                    continue
                options = group.get("options")
                if not isinstance(options, list):
                    continue
                for opt in options:
                    if not isinstance(opt, Mapping):
                        continue
                    label = opt.get("label") or opt.get("value")
                    if not label or not str(label).strip():
                        continue
                    label_str = str(label).strip()
                    if label_str in seen_labels:
                        continue
                    seen_labels.add(label_str)
                    prod = opt.get("product") if isinstance(opt.get("product"), Mapping) else {}
                    in_stock = opt.get("in_stock")
                    if in_stock is None and isinstance(prod, Mapping):
                        in_stock = prod.get("in_stock")
                    stock_qty = prod.get("stock") if isinstance(prod, Mapping) else None
                    results.append(
                        {
                            "size": label_str,
                            "in_stock": bool(in_stock) if isinstance(in_stock, bool) else None,
                            "stock": stock_qty,
                        }
                    )
            if results:
                return results
    return results


def parse_fashfed_size_entry(
    entry: Mapping[str, Any],
    *,
    category_type: str = "mixed",
    critical_threshold: int = 3,
) -> SizeStock | None:
    """Tek bir FashFed varyant/beden nesnesini Faz 2 uyumlu `SizeStock` kaydına çevirir."""
    raw_label = (
        entry.get("size")
        or entry.get("value")
        or entry.get("label")
        or entry.get("name")
    )
    if not raw_label and isinstance(entry.get("attributes"), Mapping):
        for k in _SIZE_ATTR_KEYS:
            val = entry["attributes"].get(k)
            if val:
                raw_label = val
                break
    if not raw_label or not str(raw_label).strip():
        return None

    raw_status = (
        entry.get("status")
        or entry.get("availability")
        or entry.get("stock_status")
    )
    mapped_status: str | None = None
    if isinstance(raw_status, str) and raw_status.strip():
        key = fold_turkish_text(raw_status).strip().replace("-", "_").replace(" ", "_")
        mapped_status = _FASHFED_STATUS_MAP.get(key)
    else:
        for bool_key in ("in_stock", "is_available", "is_sellable"):
            if isinstance(entry.get(bool_key), bool):
                mapped_status = "in_stock" if entry[bool_key] else "out_of_stock"
                break

    raw_qty = entry.get("stock")
    if raw_qty is None:
        raw_qty = entry.get("qty")
    if raw_qty is None:
        raw_qty = entry.get("quantity")
    if raw_qty is None:
        raw_qty = entry.get("inventory")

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


class FashFedScraper(BaseScraper):
    """Eren / FashFed (`fashfed`, Grup 2) adaptörü."""

    BRAND_SLUG = "fashfed"

    def __init__(
        self,
        brand_config: BrandConfig,
        *,
        section_paths: Sequence[tuple[str, str]] = DEFAULT_FASHFED_SECTION_PATHS,
        max_pages_per_gender: int = 8,
        live_detail_cap: int = 12,
        **kwargs: Any,
    ) -> None:
        super().__init__(brand_config, **kwargs)
        self.section_paths: tuple[tuple[str, str], ...] = tuple(
            (g, p) for g, p in section_paths if g in ADULT_GENDERS
        )
        self.max_pages_per_gender: int = max(1, int(max_pages_per_gender))
        self._live_detail_cap: int = max(0, int(live_detail_cap))
        self._live_detail_fetched: int = 0
        parsed_base = urlsplit(brand_config.base_url)
        self._origin: str = f"https://{parsed_base.hostname}"

    def _safe_allowed_url(self, raw_url: str | None, *, fallback_path: str | None = None) -> str:
        if isinstance(raw_url, str) and raw_url.strip():
            candidate = raw_url.strip()
            if candidate.startswith("//"):
                candidate = f"https:{candidate}"
            elif candidate.startswith("/"):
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
        direct_keys = ("image_url", "image", "main_image")
        for key in direct_keys:
            val = item.get(key)
            if isinstance(val, str) and val.strip():
                resolved = self._safe_allowed_url(val)
                if resolved:
                    return resolved

        image_set = item.get("productimage_set") or item.get("images")
        if isinstance(image_set, list):
            for img in image_set:
                if isinstance(img, str) and img.strip():
                    resolved = self._safe_allowed_url(img)
                    if resolved:
                        return resolved
                elif isinstance(img, Mapping):
                    url = img.get("image") or img.get("url") or img.get("src")
                    if isinstance(url, str) and url.strip():
                        resolved = self._safe_allowed_url(url)
                        if resolved:
                            return resolved
        return None

    def _extract_raw_variant_dicts(self, node: Mapping[str, Any]) -> list[Mapping[str, Any]]:
        collected: list[Mapping[str, Any]] = []
        for key in ("variants", "sizes", "product_variants", "sku_list"):
            raw = node.get(key)
            if isinstance(raw, list):
                collected.extend(entry for entry in raw if isinstance(entry, Mapping))

        # Canlı Akinon liste yanıtlarında tekil beden `attributes` içinde gelir.
        if not collected and isinstance(node.get("attributes"), Mapping):
            attrs = node["attributes"]
            for sz_key in _SIZE_ATTR_KEYS:
                sz_val = attrs.get(sz_key)
                if isinstance(sz_val, str) and sz_val.strip():
                    collected.append(
                        {
                            "size": sz_val.strip(),
                            "in_stock": node.get("in_stock"),
                            "stock": node.get("stock"),
                        }
                    )
                    break
        return collected

    def _extract_category_and_tags(self, item: Mapping[str, Any], default_gender: str) -> tuple[str, list[str]]:
        tags: list[str] = []
        category_parts: list[str] = []

        raw_cat = item.get("category")
        if isinstance(raw_cat, str) and raw_cat.strip():
            category_parts.append(raw_cat.strip())
        elif isinstance(raw_cat, Mapping):
            cat_name = raw_cat.get("name") or raw_cat.get("title")
            if isinstance(cat_name, str) and cat_name.strip():
                category_parts.append(cat_name.strip())

        attrs = item.get("attributes")
        if isinstance(attrs, Mapping):
            for attr_key in (
                "category",
                "product_type",
                "gender",
                "brand",
                "sub_category",
                "integration_tanim",
                "integration_cinsiyet",
                "integration_alt_marka",
            ):
                val = attrs.get(attr_key)
                if isinstance(val, str) and val.strip():
                    tags.append(val.strip())

        if isinstance(item.get("tags"), list):
            tags.extend(str(t).strip() for t in item["tags"] if t)

        category_label = " / ".join(category_parts) if category_parts else default_gender
        return category_label, tags

    def _extract_product_url_and_detail_url(
        self,
        item: Mapping[str, Any],
        external_id: str,
    ) -> tuple[str, str]:
        raw_abs = item.get("absolute_url") or item.get("product_url") or item.get("url")
        product_url = self._safe_allowed_url(
            str(raw_abs) if raw_abs else None,
            fallback_path=f"/urun/{external_id}/",
        )

        raw_detail = item.get("detail_url")
        if isinstance(raw_detail, str) and raw_detail.strip():
            cleaned = raw_detail.strip()
            detail_url = (
                urljoin(f"{self._origin}/", cleaned)
                if cleaned.startswith("/")
                else cleaned
            )
        else:
            detail_url = _ensure_json_format_url(product_url)

        return product_url, detail_url

    def _build_candidate_from_raw(
        self,
        item: Mapping[str, Any],
        *,
        section_gender: str,
    ) -> ProductCandidate | None:
        raw_id = item.get("pk") or item.get("sku") or item.get("base_code") or item.get("id")
        if raw_id is None:
            return None
        external_id = str(raw_id).strip()
        if not external_id:
            return None

        title = str(item.get("name") or item.get("title") or "").strip()
        if not title:
            return None

        category_label, tags = self._extract_category_and_tags(item, section_gender)
        product_url, detail_url = self._extract_product_url_and_detail_url(item, external_id)
        image_url = self._resolve_image_url(item)

        current_price = parse_price(
            item.get("price") or item.get("sale_price") or item.get("discounted_price")
        )
        list_price = parse_price(
            item.get("retail_price")
            or item.get("old_price")
            or item.get("list_price")
            or item.get("compare_at_price")
        )

        raw_variants = self._extract_raw_variant_dicts(item)
        raw_labels = [
            str(v.get("size") or v.get("value") or v.get("label") or v.get("name") or "").strip()
            for v in raw_variants
            if v.get("size") or v.get("value") or v.get("label") or v.get("name")
        ]
        inferred_cat_type = infer_fashfed_category_type(
            title,
            category=category_label,
            url=product_url,
            tags=tags,
            size_labels=raw_labels,
            default=self.brand_config.category_type,
        )

        sizes: list[SizeStock] = []
        for variant in raw_variants:
            parsed = parse_fashfed_size_entry(
                variant,
                category_type=inferred_cat_type,
                critical_threshold=self.critical_stock_threshold,
            )
            if parsed is not None:
                sizes.append(parsed)

        raw_gender = item.get("gender")
        brand_hint = ""
        if isinstance(item.get("attributes"), Mapping):
            attrs = item["attributes"]
            if not raw_gender:
                for gk in _GENDER_ATTR_KEYS:
                    if attrs.get(gk):
                        raw_gender = attrs[gk]
                        break
            brand_hint = " ".join(
                str(attrs.get(bk) or "").strip()
                for bk in ("brand", "integration_alt_marka", "integration_brand_link")
                if attrs.get(bk)
            )
        raw_gender_str = str(raw_gender).strip() if raw_gender else ""
        brand_locked_gender = infer_brand_locked_gender(
            title,
            url=product_url,
            tags=tags,
            brand_hint=brand_hint,
        )
        explicit_gender = infer_explicit_title_gender(title, url=product_url)
        if raw_gender_str and is_kids_product(gender=raw_gender_str):
            gender = raw_gender_str
        elif brand_locked_gender:
            gender = brand_locked_gender
        elif explicit_gender:
            gender = explicit_gender
        else:
            gender = raw_gender_str or section_gender

        currency = str(item.get("currency") or "TRY").strip().upper()

        return ProductCandidate(
            brand=self.brand_config.slug,
            external_id=external_id,
            title=title,
            gender=gender,
            category_type=inferred_cat_type,
            product_url=product_url,
            image_url=image_url,
            currency=currency,
            list_price=list_price,
            current_price=current_price,
            sizes=sizes,
            category=category_label,
            tags=tags,
            detail_url=detail_url,
            metadata={"section_gender": section_gender},
        )

    def _extract_listing_products(
        self,
        payload: Any,
        *,
        current_url: str,
    ) -> tuple[list[Mapping[str, Any]], str | None]:
        if isinstance(payload, list):
            return [p for p in payload if isinstance(p, Mapping)], None
        if not isinstance(payload, Mapping):
            return [], None

        raw_products = payload.get("products")
        if not isinstance(raw_products, list):
            raw_products = payload.get("results")
        if not isinstance(raw_products, list):
            raw_products = payload.get("items")
        products = [p for p in raw_products if isinstance(p, Mapping)] if isinstance(raw_products, list) else []

        next_url = payload.get("next") or payload.get("next_page_url")
        next_str = str(next_url).strip() if isinstance(next_url, str) and next_url.strip() else None

        if next_str is None and isinstance(payload.get("pagination"), Mapping):
            pag = payload["pagination"]
            cur_p = pag.get("current_page")
            num_p = pag.get("num_pages")
            if isinstance(cur_p, int) and isinstance(num_p, int) and cur_p < num_p:
                next_str = _set_query_page(current_url, cur_p + 1)

        return products, next_str

    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        """Yetişkin indirim/kampanya ve kategori sayfalarını dönüşümlü (round-robin) tarar."""
        self.http.warmup(self.brand_config.base_url)
        self._live_detail_fetched = 0
        is_live = self.http._transport is None
        active_paths = (
            LIVE_FASHFED_SALE_PATHS
            if (is_live and self.section_paths == DEFAULT_FASHFED_SECTION_PATHS)
            else self.section_paths
        )

        queue: deque[tuple[str, str, int]] = deque(
            (gender, urljoin(f"{self._origin}/", path.lstrip("/")), 1)
            for gender, path in active_paths
        )
        seen_ids: set[str] = set()
        visited_urls: set[str] = set()
        succeeded_pages = 0
        yielded_count = 0
        last_404_exc: httpx.HTTPStatusError | None = None

        while queue:
            gender, page_url, page_num = queue.popleft()
            if page_url in visited_urls:
                continue
            visited_urls.add(page_url)

            self.budget.ensure_budget()
            response = self.http.request("GET", page_url, json_mode=True)
            if response.status_code == 404:
                last_404_exc = httpx.HTTPStatusError(
                    f"404 Not Found: {page_url}",
                    request=response.request,
                    response=response,
                )
                continue
            response.raise_for_status()
            payload = parse_json_response(response)
            succeeded_pages += 1

            raw_items, next_url = self._extract_listing_products(payload, current_url=page_url)

            for raw_item in raw_items:
                candidate = self._build_candidate_from_raw(raw_item, section_gender=gender)
                if candidate is None:
                    continue
                if candidate.external_id in seen_ids:
                    continue
                seen_ids.add(candidate.external_id)
                if is_live and not self.is_qualifying_discounted_candidate(candidate):
                    continue
                yielded_count += 1
                yield candidate

            if next_url:
                resolved_next = self._safe_allowed_url(next_url)
                if resolved_next and resolved_next not in visited_urls:
                    if page_num < self.max_pages_per_gender:
                        queue.append((gender, resolved_next, page_num + 1))
                    else:
                        self.mark_truncated("max_pages_per_gender")

        if succeeded_pages == 0 and last_404_exc is not None:
            raise last_404_exc
        if is_live and yielded_count == 0 and succeeded_pages > 0:
            self.mark_no_active_discounts()

    def enrich_product_detail(self, candidate: ProductCandidate) -> ProductCandidate:
        """Ürün detayından (JSON veya Akinon RSC HTML) giyim/ayakkabı beden ve stok bilgisini zenginleştirir."""
        is_live = self.http._transport is None
        if is_live and self._live_detail_fetched >= self._live_detail_cap and candidate.sizes:
            return candidate

        detail_url = candidate.detail_url or _ensure_json_format_url(candidate.product_url)
        response = self.http.get(detail_url)
        if is_live:
            self._live_detail_fetched += 1
        if response.status_code == 404:
            return candidate
        response.raise_for_status()

        content_type = response.headers.get("content-type", "").lower()
        body_text = response.text or ""

        # Canlı Akinon detay sayfaları HTML (Next.js RSC) döndürür; JSON olmayan yanıtta RSC'den beden çıkar.
        if "json" not in content_type and not body_text.lstrip().startswith(("{", "[")):
            rsc_variants = extract_akinon_rsc_sizes(body_text)
            if rsc_variants:
                inferred_cat_type = infer_fashfed_category_type(
                    candidate.title,
                    category=candidate.category,
                    url=candidate.product_url,
                    tags=candidate.tags,
                    size_labels=[str(v.get("size") or "") for v in rsc_variants],
                    default=candidate.category_type or self.brand_config.category_type,
                )
                candidate.category_type = inferred_cat_type
                parsed_sizes = [
                    sz
                    for v in rsc_variants
                    if (
                        sz := parse_fashfed_size_entry(
                            v,
                            category_type=inferred_cat_type,
                            critical_threshold=self.critical_stock_threshold,
                        )
                    )
                    is not None
                ]
                if parsed_sizes:
                    candidate.sizes = parsed_sizes
            return candidate

        payload = parse_json_response(response)
        detail_node: Mapping[str, Any] | None = None
        if isinstance(payload, Mapping):
            if isinstance(payload.get("product"), Mapping):
                detail_node = payload["product"]
            else:
                detail_node = payload
        if detail_node is None:
            return candidate

        detail_title = detail_node.get("name") or detail_node.get("title")
        if isinstance(detail_title, str) and detail_title.strip():
            candidate.title = detail_title.strip()

        detail_gender = detail_node.get("gender")
        detail_brand_hint = ""
        if isinstance(detail_node.get("attributes"), Mapping):
            d_attrs = detail_node["attributes"]
            if not detail_gender:
                for gk in _GENDER_ATTR_KEYS:
                    if d_attrs.get(gk):
                        detail_gender = d_attrs[gk]
                        break
            detail_brand_hint = " ".join(
                str(d_attrs.get(bk) or "").strip()
                for bk in ("brand", "integration_alt_marka", "integration_brand_link")
                if d_attrs.get(bk)
            )
        brand_locked_gender = infer_brand_locked_gender(
            candidate.title,
            url=candidate.product_url,
            tags=candidate.tags,
            brand_hint=detail_brand_hint,
        )
        if isinstance(detail_gender, str) and detail_gender.strip():
            cleaned_gender = detail_gender.strip()
            explicit_gender = infer_explicit_title_gender(candidate.title, url=candidate.product_url)
            if is_kids_product(gender=cleaned_gender):
                candidate.gender = cleaned_gender
            elif brand_locked_gender:
                candidate.gender = brand_locked_gender
            elif explicit_gender:
                candidate.gender = explicit_gender
            elif normalize_gender(cleaned_gender) in ADULT_GENDERS:
                candidate.gender = cleaned_gender
        elif brand_locked_gender:
            candidate.gender = brand_locked_gender

        detail_price = parse_price(
            detail_node.get("price")
            or detail_node.get("sale_price")
            or detail_node.get("discounted_price")
        )
        if detail_price is not None:
            candidate.current_price = detail_price

        detail_list_price = parse_price(
            detail_node.get("retail_price")
            or detail_node.get("old_price")
            or detail_node.get("list_price")
        )
        if detail_list_price is not None:
            candidate.list_price = detail_list_price

        detail_image = self._resolve_image_url(detail_node)
        if detail_image:
            candidate.image_url = detail_image

        extra_cat, extra_tags = self._extract_category_and_tags(
            detail_node,
            candidate.gender or "unisex",
        )
        if extra_cat and extra_cat not in (candidate.category or ""):
            candidate.category = (
                f"{candidate.category} / {extra_cat}" if candidate.category else extra_cat
            )
        if extra_tags:
            for tag in extra_tags:
                if tag not in candidate.tags:
                    candidate.tags.append(tag)

        raw_variants = self._extract_raw_variant_dicts(detail_node)
        raw_labels = [
            str(v.get("size") or v.get("value") or v.get("label") or v.get("name") or "").strip()
            for v in raw_variants
            if v.get("size") or v.get("value") or v.get("label") or v.get("name")
        ]
        inferred_cat_type = infer_fashfed_category_type(
            candidate.title,
            category=candidate.category,
            url=candidate.product_url,
            tags=candidate.tags,
            size_labels=raw_labels,
            default=candidate.category_type or self.brand_config.category_type,
        )
        candidate.category_type = inferred_cat_type

        if raw_variants:
            parsed_sizes = []
            for variant in raw_variants:
                parsed = parse_fashfed_size_entry(
                    variant,
                    category_type=inferred_cat_type,
                    critical_threshold=self.critical_stock_threshold,
                )
                if parsed is not None:
                    parsed_sizes.append(parsed)
            if parsed_sizes:
                candidate.sizes = parsed_sizes

        return candidate
