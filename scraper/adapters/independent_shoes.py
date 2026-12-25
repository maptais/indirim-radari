"""Bağımsız Ayakkabı (Grup 5 — Blok C) 6 marka adaptörü.

Desteklenen markalar (`config/brands.json` -> `group == "independent_shoes"`):
- `barcin` (`www.barcin.com`, `9b6e8d-barcin.akinoncloudcdn.com`)
- `sportive` (`www.sportive.com.tr`, `0990b9-sportive.akinoncloudcdn.com`)
- `instreet` (`www.instreet.com.tr`, `floimages.mncdn.com`)
- `sneaksup` (`www.sneaksup.com`, `img-phantomsneaksup.sm.mncdn.com`)
- `adidas_outlet` (`www.adidas.com.tr`, `assets.adidas.com`)
- `puma_outlet` (`tr.puma.com`, `images.puma.com`)

Güvenlik ve performans garantileri:
- Tüm HTTP istekleri yalnız `self.http` (`SafeHttpClient`) üzerinden, markanın `allowed_domains`
  alan adlarına ve `https://` şemasıyla yapılır.
- Yetişkin bölümleri dönüşümlü taranır; `(GS)`/`(PS)`/`(TD)`/çocuk/junior ayakkabıları
  `is_kids_product()` ile elenir.
- EU numara etiketleri (`EU 42`, `42,5`, `42½`, `42 2/3`, `43 1/3`, `42-43`) ortak
  `normalize_size_stock(..., category_type="shoes")` standardıyla Faz 2 `SizeStock`'a çevrilir.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from decimal import Decimal
import json
import re
from typing import Any
from urllib.parse import parse_qsl, quote, urlencode, urljoin, urlsplit, urlunsplit

from bs4 import BeautifulSoup
import httpx

from scraper.adapters.fashfed import extract_akinon_rsc_sizes
from scraper.base import BaseScraper
from scraper.config import BrandConfig
from scraper.http_client import SSRFBlockedError, parse_json_response
from scraper.models import ADULT_GENDERS, ProductCandidate, SizeStock
from scraper.normalization import (
    fold_turkish_text,
    infer_explicit_title_gender,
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
    "https://schema.org/instock": "in_stock",
    "http://schema.org/instock": "in_stock",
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
    "https://schema.org/outofstock": "out_of_stock",
    "unknown": "unknown",
}

_AKINON_SIZE_KEYS: tuple[str, ...] = (
    "filterable_beden",
    "integration_size",
    "filterable_size",
    "integration_beden",
    "size",
)

_AKINON_GENDER_KEYS: tuple[str, ...] = (
    "integration_gender",
    "integration_cinsiyet",
    "gender",
)


@dataclass(frozen=True)
class ShoeBrandSpec:
    """Bağımsız ayakkabı markaları için mağaza/API yapılandırması."""

    slug: str
    cdn_host: str
    section_paths: tuple[tuple[str, str], ...]
    detail_path_template: str
    listing_mode: str = "json"  # "json" | "instreet_html" | "sneaksup_next" | "puma_html"
    currency: str = "TRY"


INDEPENDENT_SHOES_SPECS: dict[str, ShoeBrandSpec] = {
    "barcin": ShoeBrandSpec(
        slug="barcin",
        cdn_host="9b6e8d-barcin.akinoncloudcdn.com",
        section_paths=(
            ("men", "/erkek-ayakkabi/?format=json&sorter=indirim-oranina-gore"),
            ("women", "/kadin-ayakkabi/?format=json&sorter=indirim-oranina-gore"),
            ("unisex", "/ayakkabi/?format=json&sorter=indirim-oranina-gore"),
        ),
        detail_path_template="/urun/{external_id}/?format=json",
        listing_mode="json",
    ),
    "sportive": ShoeBrandSpec(
        slug="sportive",
        cdn_host="0990b9-sportive.akinoncloudcdn.com",
        section_paths=(
            ("men", "/outlet/?format=json&attributes_integration_urun_grup=1&category_ids=45"),
            ("women", "/outlet/?format=json&attributes_integration_urun_grup=1&category_ids=2"),
            ("unisex", "/outlet/?format=json&attributes_integration_urun_grup=1"),
            ("men", "/erkek-spor-ayakkabi/?format=json&sorter=smart-indirim"),
            ("women", "/kadin-spor-ayakkabi/?format=json&sorter=smart-indirim"),
        ),
        detail_path_template="/urun/{external_id}/?format=json",
        listing_mode="json",
    ),
    "instreet": ShoeBrandSpec(
        slug="instreet",
        cdn_host="floimages.mncdn.com",
        section_paths=(
            ("men", "/ayakkabi?cinsiyet=erkek&sayfa=1"),
            ("women", "/ayakkabi?cinsiyet=kadin&sayfa=1"),
            ("unisex", "/ayakkabi?cinsiyet=unisex&sayfa=1"),
        ),
        detail_path_template="/urun/{external_id}",
        listing_mode="instreet_html",
    ),
    "sneaksup": ShoeBrandSpec(
        slug="sneaksup",
        cdn_host="img-phantomsneaksup.sm.mncdn.com",
        section_paths=(
            ("men", "/sezon-sonu-indirimi-erkek"),
            ("women", "/sezon-sonu-indirimi-kadin"),
            ("unisex", "/unisex-ayakkabi"),
            ("men", "/erkek-ayakkabi"),
            ("women", "/kadin-ayakkabi"),
        ),
        detail_path_template="/{external_id}",
        listing_mode="sneaksup_next",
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
        listing_mode="json",
    ),
    "puma_outlet": ShoeBrandSpec(
        slug="puma_outlet",
        cdn_host="images.puma.com",
        section_paths=(
            ("men", "/outlet/erkek/ayakkabi.html"),
            ("women", "/outlet/kadin/ayakkabi.html"),
            ("unisex", "/outlet.html"),
        ),
        detail_path_template="/{external_id}.html",
        listing_mode="puma_html",
    ),
}


def _set_query_param(url: str, key: str, value: str) -> str:
    parts = urlsplit(url)
    query_items = dict(parse_qsl(parts.query, keep_blank_values=True))
    query_items[key] = value
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query_items), ""))


_INSTREET_PRICE_RE = re.compile(r"\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?\s*(?:TL|₺|TRY)", re.IGNORECASE)


def _extract_instreet_rsc_products(html: str) -> list[dict[str, Any]]:
    """In Street Next.js RSC akışı içindeki gömülü `products` dizisini çıkarır."""
    if not html:
        return []
    dec = json.JSONDecoder()
    items: list[dict[str, Any]] = []
    seen_skus: set[str] = set()

    for needle, unescape in (('\\"products\\":[', True), ('"products":[', False)):
        pos = 0
        while True:
            idx = html.find(needle, pos)
            if idx == -1:
                break
            pos = idx + len(needle)
            chunk = html[idx + len(needle) - 1 : idx + 250000]
            if unescape:
                chunk = chunk.replace('\\"', '"').replace("\\\\", "\\")
            try:
                arr, _ = dec.raw_decode(chunk)
            except json.JSONDecodeError:
                continue
            if not isinstance(arr, list) or not arr:
                continue
            for prod in arr:
                if not isinstance(prod, Mapping):
                    continue
                sku = str(prod.get("sku") or prod.get("productId") or "").strip()
                name = str(prod.get("name") or "").strip()
                if not sku or not name or sku in seen_skus:
                    continue
                brand_name = str(prod.get("brandName") or "").strip()
                full_name = (
                    f"{brand_name} {name}".strip()
                    if brand_name and brand_name.lower() not in name.lower()
                    else name
                )
                rel_url = str(prod.get("relativeUrl") or prod.get("url") or "").strip()
                if rel_url and not rel_url.startswith(("http://", "https://", "/")):
                    rel_url = f"/{rel_url}"
                img = prod.get("imageUrl") or prod.get("imageUrlVertical")
                price = prod.get("price") or prod.get("specialPrice")
                old_price = prod.get("oldPrice") or prod.get("firstPrice")
                if old_price is None and price is not None:
                    disc_rate = prod.get("discountRate")
                    try:
                        rate_num = float(disc_rate) if disc_rate is not None else 0.0
                        price_num = float(price)
                        if 0 < rate_num < 95 and price_num > 0:
                            old_price = round(price_num / (1.0 - rate_num / 100.0), 2)
                    except (TypeError, ValueError):
                        pass
                seen_skus.add(sku)
                items.append(
                    {
                        "sku": sku,
                        "name": full_name,
                        "url": rel_url or f"/urun/{sku}",
                        "detailUrl": rel_url or f"/urun/{sku}",
                        "imageUrl": img if isinstance(img, str) else None,
                        "salePrice": price,
                        "originalPrice": old_price,
                        "brand": brand_name,
                        "currency": "TRY",
                    }
                )
            if items:
                return items
    return items


def _parse_instreet_listing_html(
    html: str, *, current_url: str, page_num: int
) -> tuple[list[dict[str, Any]], str | None]:
    """In Street HTML'inden sırasıyla JSON-LD `ItemList`, RSC `products` veya ürün kartlarını çıkarır."""
    soup = BeautifulSoup(html, "html.parser")
    items: list[dict[str, Any]] = []
    seen_skus: set[str] = set()

    # 1. Schema.org ItemList JSON-LD
    for sc in soup.find_all("script", type="application/ld+json"):
        raw = sc.string or sc.get_text() or ""
        if "ItemList" not in raw:
            continue
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            continue
        if not isinstance(data, Mapping) or data.get("@type") != "ItemList":
            continue
        for elem in data.get("itemListElement") or ():
            if not isinstance(elem, Mapping):
                continue
            prod = elem.get("item") if isinstance(elem.get("item"), Mapping) else elem
            if not isinstance(prod, Mapping):
                continue
            sku = str(prod.get("sku") or "").strip()
            name = str(prod.get("name") or "").strip()
            url = str(prod.get("url") or "").strip()
            if not sku and url:
                m_sku = re.search(r"-(\d+)(?:\?|$)", url)
                if m_sku:
                    sku = m_sku.group(1)
            if not sku or not name or sku in seen_skus:
                continue
            offers = prod.get("offers") if isinstance(prod.get("offers"), Mapping) else {}
            brand_obj = prod.get("brand")
            brand_name = brand_obj.get("name") if isinstance(brand_obj, Mapping) else brand_obj
            img = prod.get("image")
            if isinstance(img, list) and img:
                img = img[0]
            seen_skus.add(sku)
            items.append(
                {
                    "sku": sku,
                    "name": name,
                    "url": url,
                    "detailUrl": url,
                    "imageUrl": img if isinstance(img, str) else None,
                    "salePrice": offers.get("price"),
                    "brand": str(brand_name) if brand_name else "",
                    "currency": offers.get("priceCurrency") or "TRY",
                }
            )

    # 2. Yedek: Next.js RSC gömülü `products` dizisi (bulut/edge yanıtlarda JSON-LD yoksa)
    if not items:
        items = _extract_instreet_rsc_products(html)

    # 3. Yedek: DOM ürün bağlantıları (`a[href*='/urun/']`)
    if not items:
        for anchor in soup.select("a[href*='/urun/']"):
            href = str(anchor.get("href") or "").strip()
            m_sku = re.search(r"-(\d+)(?:\?|#|$)", href)
            if not m_sku:
                continue
            sku = m_sku.group(1)
            if sku in seen_skus:
                continue
            card = anchor.parent if anchor.parent is not None else anchor
            text_blob = card.get_text(" ", strip=True)
            prices = [
                p for m in _INSTREET_PRICE_RE.findall(text_blob) if (p := parse_price(m)) is not None
            ]
            if not prices:
                continue
            img_el = card.select_one("img[src], img[data-src]")
            img_url = (
                str(img_el.get("data-src") or img_el.get("src") or "").strip()
                if img_el is not None
                else None
            )
            title = (
                str(anchor.get("title") or "").strip()
                or (str(img_el.get("alt") or "").strip() if img_el is not None else "")
                or anchor.get_text(" ", strip=True)
            )
            if not title:
                continue
            seen_skus.add(sku)
            items.append(
                {
                    "sku": sku,
                    "name": title,
                    "url": href,
                    "detailUrl": href,
                    "imageUrl": img_url if (img_url and img_url.startswith("https://")) else None,
                    "salePrice": min(prices),
                    "originalPrice": max(prices) if len(prices) >= 2 else None,
                    "brand": "",
                    "currency": "TRY",
                }
            )

    next_url = _set_query_param(current_url, "page", str(page_num + 1)) if len(items) >= 16 else None
    return items, next_url


def _parse_instreet_detail_html(html: str) -> dict[str, Any]:
    """In Street detay RSC HTML içindeki `sizes` (`value`, `isExist`, `quantity`) ve fiyatları çıkarır."""
    out: dict[str, Any] = {}
    dec = json.JSONDecoder()
    for needle, unescape in (('\\"sizes\\":[', True), ('"sizes":[', False)):
        pos = 0
        while True:
            idx = html.find(needle, pos)
            if idx == -1:
                break
            pos = idx + len(needle)
            chunk = html[idx + len(needle) - 1 : idx + 25000]
            if unescape:
                chunk = chunk.replace('\\"', '"').replace("\\\\", "\\")
            try:
                arr, _ = dec.raw_decode(chunk)
            except json.JSONDecodeError:
                continue
            if isinstance(arr, list) and arr and isinstance(arr[0], Mapping):
                if "value" in arr[0] and ("isExist" in arr[0] or "quantity" in arr[0]):
                    out["sizes"] = [
                        {
                            "size": str(v.get("value") or "").strip(),
                            "inStock": bool(v.get("isExist")),
                            "qty": v.get("quantity"),
                        }
                        for v in arr
                        if isinstance(v, Mapping) and v.get("value")
                    ]
                    break
        if "sizes" in out:
            break
    return out


def _parse_sneaksup_listing_html(
    html: str,
    *,
    current_url: str | None = None,
    page_num: int = 1,
) -> tuple[list[dict[str, Any]], str | None]:
    """SneaksUp Next.js `__NEXT_DATA__` içinden ürün, fiyat, görsel, beden ve sonraki sayfayı çıkarır."""
    soup = BeautifulSoup(html, "html.parser")
    nd = soup.find("script", id="__NEXT_DATA__")
    if nd is None:
        return [], None
    try:
        data = json.loads(nd.string or nd.get_text() or "{}")
    except json.JSONDecodeError:
        return [], None

    prod_list = (
        data.get("props", {})
        .get("pageProps", {})
        .get("productList", {})
        .get("products", {})
    )
    if not isinstance(prod_list, Mapping):
        return [], None

    raw_data = prod_list.get("data")
    if not isinstance(raw_data, list):
        return [], None

    items: list[dict[str, Any]] = []
    for entry in raw_data:
        if not isinstance(entry, Mapping):
            continue
        vid = entry.get("variantId") or entry.get("productId")
        name = str(entry.get("productName") or entry.get("name") or "").strip()
        if vid is None or not name:
            continue
        brand_name = str(entry.get("brandName") or "").strip()
        full_title = (
            f"{brand_name} {name}".strip()
            if brand_name and brand_name.lower() not in name.lower()
            else name
        )
        slug = str(entry.get("slug") or "").strip()
        price_obj = entry.get("price") if isinstance(entry.get("price"), Mapping) else {}
        new_p = price_obj.get("newPrice")
        old_p = price_obj.get("oldPrice")
        pics = entry.get("pictures") if isinstance(entry.get("pictures"), list) else []
        img_url: str | None = None
        for pic in pics:
            if isinstance(pic, Mapping) and isinstance(pic.get("url"), str) and pic["url"].strip():
                img_url = pic["url"].strip()
                break

        raw_variants: list[dict[str, Any]] = []
        for var in entry.get("variants") or ():
            if not isinstance(var, Mapping):
                continue
            sz_lbl = var.get("specValueName") or var.get("size")
            if not sz_lbl:
                continue
            qty = var.get("quantity")
            raw_variants.append(
                {
                    "size": str(sz_lbl).strip(),
                    "qty": qty,
                    "inStock": (qty > 0) if isinstance(qty, int) else None,
                }
            )

        gender_val: str | None = None
        for prop in entry.get("productProperties") or ():
            if isinstance(prop, Mapping) and str(prop.get("code") or "").lower() == "cinsiyet":
                gender_val = str(prop.get("valueName") or "").strip() or None
                break

        items.append(
            {
                "id": str(vid),
                "name": full_title,
                "url": f"/{slug.lstrip('/')}" if slug else f"/p/{vid}",
                "detailUrl": f"/{slug.lstrip('/')}" if slug else f"/p/{vid}",
                "imageUrl": img_url,
                "salePrice": new_p,
                "originalPrice": old_p if (old_p and new_p and old_p > new_p) else None,
                "variants": raw_variants,
                "gender": gender_val,
                "brand": brand_name,
                "currency": price_obj.get("currencyCode") or "TRY",
            }
        )

    next_url: str | None = None
    has_next = prod_list.get("hasNextPage")
    total_pages = prod_list.get("totalPages")
    if current_url and items and (
        has_next is True
        or (isinstance(total_pages, int) and page_num < total_pages)
    ):
        next_url = _set_query_param(current_url, "pageIndex", str(page_num + 1))

    return items, next_url


def _parse_puma_listing_html(html: str, *, section_gender: str) -> tuple[list[dict[str, Any]], str | None]:
    """Puma TR Magento 2 `.product-item` kartlarını ve sonraki sayfa bağlantısını çıkarır."""
    soup = BeautifulSoup(html, "html.parser")
    items: list[dict[str, Any]] = []
    for card in soup.select(".product-item"):
        sku = str(card.get("data-product-sku") or "").strip()
        name_link = card.select_one("a.product-item__name, a.product-item-link")
        if name_link is None:
            continue
        title = name_link.get_text(" ", strip=True)
        href = str(name_link.get("href") or "").strip()
        if not sku:
            price_box = card.select_one("[data-product-id]")
            if price_box is not None:
                sku = str(price_box.get("data-product-id") or "").strip()
        if not sku or not title:
            continue

        img_el = card.select_one("img[data-product-image], img.product-item__img, img")
        img_url: str | None = None
        if img_el is not None:
            cand = str(img_el.get("data-src") or img_el.get("src") or "").strip()
            if cand.startswith("https://"):
                img_url = cand

        final_el = card.select_one('[data-price-type="finalPrice"]')
        old_el = card.select_one('[data-price-type="oldPrice"]')
        cur_p = final_el.get("data-price-amount") if final_el is not None else None
        old_p = old_el.get("data-price-amount") if old_el is not None else None
        if cur_p is None and final_el is not None:
            cur_p = final_el.get_text(strip=True)
        if old_p is None and old_el is not None:
            old_p = old_el.get_text(strip=True)

        items.append(
            {
                "sku": sku,
                "name": title,
                "url": href,
                "detailUrl": href,
                "imageUrl": img_url,
                "salePrice": cur_p,
                "originalPrice": old_p,
                "gender": section_gender,
                "currency": "TRY",
            }
        )

    next_el = soup.select_one("a.action.next[href], link[rel='next'][href]")
    next_url = str(next_el.get("href") or "").strip() if next_el is not None else None
    return items, (next_url or None)


def _parse_puma_detail_spconfig(html: str) -> dict[str, Any]:
    """Puma TR Magento 2 detay sayfasındaki `spConfig` bloğundan EU ayakkabı bedenlerini çıkarır."""
    idx = html.find('"spConfig":')
    if idx == -1:
        return {}
    dec = json.JSONDecoder()
    try:
        cfg, _ = dec.raw_decode(html[idx + len('"spConfig":') :].lstrip())
    except json.JSONDecodeError:
        return {}
    if not isinstance(cfg, Mapping):
        return {}
    attrs = cfg.get("attributes")
    if not isinstance(attrs, Mapping):
        return {}

    variants_out: list[dict[str, Any]] = []
    for attr in attrs.values():
        if not isinstance(attr, Mapping):
            continue
        code = str(attr.get("code") or "").lower()
        label = str(attr.get("label") or "").lower()
        if code != "size" and "beden" not in label and "size" not in label:
            continue
        for opt in attr.get("options") or ():
            if not isinstance(opt, Mapping):
                continue
            sz_lbl = str(opt.get("label") or "").strip()
            if not sz_lbl:
                continue
            in_stock_prods = opt.get("products") or []
            variants_out.append(
                {
                    "size": sz_lbl,
                    "inStock": bool(in_stock_prods),
                }
            )
        if variants_out:
            break
    return {"variants": variants_out} if variants_out else {}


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
        raw_lower = raw_status.strip().lower()
        mapped_status = _SHOE_STATUS_MAP.get(raw_lower)
        if mapped_status is None:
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
        max_pages_per_gender: int = 8,
        live_detail_cap: int = 12,
        **kwargs: Any,
    ) -> None:
        super().__init__(brand_config, **kwargs)
        resolved_spec = spec or INDEPENDENT_SHOES_SPECS.get(brand_config.slug)
        if resolved_spec is None:
            raise ValueError(f"Bağımsız ayakkabı yapılandırması bulunamadı: {brand_config.slug!r}")
        self.spec: ShoeBrandSpec = resolved_spec
        self.max_pages_per_gender: int = max(1, int(max_pages_per_gender))
        self._live_detail_cap: int = max(0, int(live_detail_cap))
        self._live_detail_fetched: int = 0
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
                or price_obj.get("newPrice")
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
        parsed_cur = parse_price(current_raw)
        parsed_list = parse_price(list_raw)
        if parsed_list is not None and parsed_cur is not None and parsed_list <= parsed_cur:
            parsed_list = None
        return parsed_cur, parsed_list

    def _extract_sizes(self, item: Mapping[str, Any]) -> list[SizeStock]:
        raw_entries: list[Mapping[str, Any]] = []
        for key in ("variation_list", "variants", "sizes", "sizeOptions", "skus"):
            val = item.get(key)
            if isinstance(val, list):
                raw_entries.extend(e for e in val if isinstance(e, Mapping))

        # Akinon (Barçın, Sportive) liste yanıtında tekil numara `attributes` içinden gelir.
        if not raw_entries and isinstance(item.get("attributes"), Mapping):
            attrs = item["attributes"]
            for sz_key in _AKINON_SIZE_KEYS:
                sz_val = attrs.get(sz_key)
                if isinstance(sz_val, str) and sz_val.strip():
                    raw_entries.append(
                        {
                            "size": sz_val.strip(),
                            "in_stock": item.get("in_stock"),
                            "stock": item.get("stock"),
                        }
                    )
                    break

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
        elif self.http._transport is None and self.spec.slug in ("barcin", "sportive") and product_url:
            detail_url = product_url
        else:
            detail_url = self.build_detail_url(external_id)

        raw_gender = item.get("gender")
        if not raw_gender and isinstance(item.get("attributes"), Mapping):
            for gk in _AKINON_GENDER_KEYS:
                if item["attributes"].get(gk):
                    raw_gender = item["attributes"][gk]
                    break
        raw_gender_str = str(raw_gender).strip() if raw_gender else ""
        explicit_gender = infer_explicit_title_gender(title, url=product_url)
        if raw_gender_str and is_kids_product(gender=raw_gender_str):
            gender = raw_gender_str
        elif explicit_gender and (not raw_gender_str or normalize_gender(raw_gender_str) == "unisex"):
            gender = explicit_gender
        else:
            gender = raw_gender_str or section_gender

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

    def _extract_listing_items(
        self,
        payload: Any,
        *,
        current_url: str,
    ) -> tuple[list[Mapping[str, Any]], str | None]:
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

        if next_str is None and isinstance(payload.get("pagination"), Mapping):
            pag = payload["pagination"]
            cur_p = pag.get("current_page")
            num_p = pag.get("num_pages")
            if isinstance(cur_p, int) and isinstance(num_p, int) and cur_p < num_p:
                next_str = _set_query_param(current_url, "page", str(cur_p + 1))

        return items, next_str

    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        self.http.warmup(self.brand_config.base_url)
        self._live_detail_fetched = 0

        queue: deque[tuple[str, str, int]] = deque(
            (gender, urljoin(f"{self._origin}/", path.lstrip("/")), 1)
            for gender, path in self.spec.section_paths
            if gender in ADULT_GENDERS
        )
        seen_ids: set[str] = set()
        visited_urls: set[str] = set()
        succeeded_pages = 0
        yielded_count = 0
        is_live = self.http._transport is None
        last_404_exc: httpx.HTTPStatusError | None = None

        while queue:
            gender, page_url, page_num = queue.popleft()
            if page_url in visited_urls:
                continue
            visited_urls.add(page_url)

            self.budget.ensure_budget()
            response = self.http.request(
                "GET",
                page_url,
                json_mode=(self.spec.listing_mode == "json"),
                allow_playwright_fallback=(self.spec.slug in ("adidas_outlet", "instreet")),
            )
            if response.status_code == 404:
                last_404_exc = httpx.HTTPStatusError(
                    f"404 Not Found: {page_url}",
                    request=response.request,
                    response=response,
                )
                continue
            response.raise_for_status()
            succeeded_pages += 1

            content_type = response.headers.get("content-type", "").lower()
            body_text = response.text or ""

            if "json" in content_type or body_text.lstrip().startswith(("{", "[")):
                payload = parse_json_response(response)
                raw_items, next_url = self._extract_listing_items(payload, current_url=page_url)
            elif self.spec.listing_mode == "instreet_html":
                raw_items, next_url = _parse_instreet_listing_html(
                    body_text, current_url=page_url, page_num=page_num
                )
                # Bulut/yurt dışı IP'den CAPTCHA olmayan boş veya farklı DOM dönerse Playwright yedeğine düş.
                if (
                    is_live
                    and not raw_items
                    and self.http.enable_playwright_fallback
                    and self.http.last_fetch_method != "playwright"
                ):
                    pw_resp = self.http.fetch_with_playwright(
                        page_url,
                        wait_until="domcontentloaded",
                        wait_selector="a[href*='/urun/'], script[type='application/ld+json']",
                    )
                    if pw_resp.status_code == 200:
                        raw_items, next_url = _parse_instreet_listing_html(
                            pw_resp.text or "", current_url=page_url, page_num=page_num
                        )
            elif self.spec.listing_mode == "sneaksup_next":
                raw_items, next_url = _parse_sneaksup_listing_html(
                    body_text, current_url=page_url, page_num=page_num
                )
            elif self.spec.listing_mode == "puma_html":
                raw_items, next_url = _parse_puma_listing_html(body_text, section_gender=gender)
            else:
                parse_json_response(response)
                raw_items, next_url = [], None

            for raw_item in raw_items:
                candidate = self._build_candidate(raw_item, section_gender=gender)
                if candidate is None or candidate.external_id in seen_ids:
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
        is_live = self.http._transport is None
        if is_live and self.spec.slug == "sneaksup" and candidate.sizes:
            return candidate
        if is_live and self._live_detail_fetched >= self._live_detail_cap:
            return candidate

        detail_url = candidate.detail_url or self.build_detail_url(candidate.external_id)
        response = self.http.get(detail_url)
        if is_live:
            self._live_detail_fetched += 1
        if response.status_code == 404:
            return candidate
        response.raise_for_status()

        content_type = response.headers.get("content-type", "").lower()
        body_text = response.text or ""
        if "json" not in content_type and not body_text.lstrip().startswith(("{", "[")):
            node: Mapping[str, Any] = {}
            if self.spec.slug in ("barcin", "sportive"):
                rsc_variants = extract_akinon_rsc_sizes(body_text)
                if rsc_variants:
                    node = {"variants": rsc_variants}
            elif self.spec.slug == "instreet":
                node = _parse_instreet_detail_html(body_text)
            elif self.spec.slug == "puma_outlet":
                node = _parse_puma_detail_spconfig(body_text)
            if node:
                detail_sizes = self._extract_sizes(node)
                if detail_sizes:
                    candidate.sizes = detail_sizes
            return candidate

        payload = parse_json_response(response)
        if not isinstance(payload, Mapping):
            return candidate
        node = payload.get("product") if isinstance(payload.get("product"), Mapping) else payload

        detail_title = node.get("displayName") or node.get("name") or node.get("title")
        if isinstance(detail_title, str) and detail_title.strip():
            candidate.title = detail_title.strip()

        detail_gender = node.get("gender")
        if not detail_gender and isinstance(node.get("attributes"), Mapping):
            for gk in _AKINON_GENDER_KEYS:
                if node["attributes"].get(gk):
                    detail_gender = node["attributes"][gk]
                    break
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
