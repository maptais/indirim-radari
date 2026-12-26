"""Bağımsız Giyim (Grup 4 — Blok B) 4 marka adaptörü: DeFacto, H&M, Mavi, Jack & Jones.

Desteklenen markalar (`config/brands.json` -> `group == "independent_clothing"`):
- `defacto` (`www.defacto.com.tr`, `dfcdn.defacto.com.tr`)
- `hm` (`www2.hm.com`, `api.hm.com`, `image.hm.com`, `lp2.hm.com`)
- `mavi` (`www.mavi.com`, `p1-api.mavi.com`, `sky-static.mavi.com`)
- `jackjones` (`www.jackjones.com.tr`, `www.jackjones.com`, `images.jackjones.com.tr`)

Güvenlik ve performans garantileri:
- Tüm HTTP istekleri yalnız `self.http` (`SafeHttpClient`) üzerinden, markanın `allowed_domains`
  alan adlarına ve `https://` şemasıyla yapılır.
- Mavi doğrudan Türkiye API uç noktasını (`p1-api.mavi.com`) kullandığından ABD/bulut IP'lerinde
  `us.mavi.com` yönlendirmesine takılmaz.
- Yetişkin bölümleri dönüşümlü (round-robin) taranır; çocuk ürünleri `is_kids_product()` ile elenir.
- Harf bedenleri (`XXXS`–`XXXXL`), `ONE SIZE`, TR/EU sayısal bedenler ve denim bel/boy (`32/32`)
  etiketleri ortak `normalize_size_stock(..., category_type="clothing")` standardıyla işlenir.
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

from scraper.base import BaseScraper
from scraper.config import BrandConfig
from scraper.http_client import SSRFBlockedError, parse_json_response
from scraper.models import ADULT_GENDERS, ProductCandidate, SizeStock
from scraper.normalization import (
    fix_turkish_title_casing_glitches,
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
    "https://schema.org/instock": "in_stock",
    "http://schema.org/instock": "in_stock",
    "critical": "critical",
    "low": "critical",
    "low_stock": "critical",
    "lowstock": "critical",
    "low_on_stock": "critical",
    "few_piece_left": "critical",
    "few_left": "critical",
    "last_items": "critical",
    "https://schema.org/limitedavailability": "critical",
    "out_of_stock": "out_of_stock",
    "outofstock": "out_of_stock",
    "sold_out": "out_of_stock",
    "soldout": "out_of_stock",
    "unavailable": "out_of_stock",
    "https://schema.org/outofstock": "out_of_stock",
    "http://schema.org/outofstock": "out_of_stock",
    "unknown": "unknown",
}

_TL_PRICE_RE = re.compile(r"\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?\s*(?:TL|₺|TRY)", re.IGNORECASE)
HM_IMAGE_DEFAULT_WIDTH = 768


def optimize_hm_image_url(url: str | None, *, width: int = HM_IMAGE_DEFAULT_WIDTH) -> str | None:
    """`image.hm.com` ham yüksek çözünürlüklü (2333×3500) görsellerine güvenli `imwidth` ölçeği ekler."""
    if not isinstance(url, str) or not url.strip():
        return url
    cleaned = url.strip()
    try:
        parts = urlsplit(cleaned)
    except ValueError:
        return cleaned
    if parts.scheme.lower() != "https" or (parts.hostname or "").lower() != "image.hm.com":
        return cleaned
    query_items = dict(parse_qsl(parts.query, keep_blank_values=True))
    if "imwidth" in query_items:
        return cleaned
    query_items["imwidth"] = str(max(200, int(width)))
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query_items), ""))


def parse_hm_search_size_entry(
    entry: Mapping[str, Any],
    *,
    category_type: str = "clothing",
    critical_threshold: int = 3,
) -> SizeStock | None:
    """H&M `api.hm.com` arama yanıtındaki kategorik `stock` kodunu (`0=tükendi, 1=kritik, 2=stokta`) dönüştürür.

    H&M Search API'de `stock: 2` fiziksel adet değil 'stokta' (available) durum kodudur;
    bunu adet olarak işlemek tüm H&M bedenlerini yanlışlıkla `Son Adet` (`critical`) yapıyordu.
    """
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

    has_explicit_status = any(
        entry.get(k) is not None
        for k in (
            "status",
            "stockStatus",
            "stockLevelStatus",
            "availability",
            "Availability",
            "fewPieceLeft",
            "lowStock",
            "inStock",
            "in_stock",
            "isAvailable",
            "available",
            "IsInStock",
        )
    )
    raw_stock = entry.get("stock")
    if (
        not has_explicit_status
        and isinstance(raw_stock, int)
        and not isinstance(raw_stock, bool)
        and entry.get("qty") is None
        and entry.get("quantity") is None
        and entry.get("stockLevel") is None
    ):
        if raw_stock <= 0:
            mapped_status = "out_of_stock"
            mapped_qty: int | None = 0
        elif raw_stock == 1:
            mapped_status = "critical"
            mapped_qty = None
        else:
            mapped_status = "in_stock"
            mapped_qty = None
        try:
            return normalize_size_stock(
                str(raw_label),
                status=mapped_status,
                qty=mapped_qty,
                critical_threshold=critical_threshold,
                category_type=category_type,
            )
        except ValueError:
            return None

    return parse_clothing_size_entry(
        entry,
        category_type=category_type,
        critical_threshold=critical_threshold,
    )

_CLOTHING_DEFAULT_MAX_PAGES: dict[str, int] = {
    "defacto": 8,
    "hm": 8,
    "mavi": 8,
    "jackjones": 8,
}


@dataclass(frozen=True)
class ClothingBrandSpec:
    """Bağımsız giyim markaları için mağaza/API yapılandırması."""

    slug: str
    cdn_host: str
    section_paths: tuple[tuple[str, str], ...]
    detail_path_template: str
    api_host: str | None = None
    currency: str = "TRY"
    warmup_base: bool = True
    extra_headers: tuple[tuple[str, str], ...] = ()


INDEPENDENT_CLOTHING_SPECS: dict[str, ClothingBrandSpec] = {
    "defacto": ClothingBrandSpec(
        slug="defacto",
        cdn_host="dfcdn.defacto.com.tr",
        section_paths=(
            ("men", "/Catalog/PartialIndexScrollResult?page=1&fx_c1=1&fx_sb1=280&sortorder=0&pageSize=24"),
            ("women", "/Catalog/PartialIndexScrollResult?page=1&fx_c1=2&fx_sb1=280&sortorder=0&pageSize=24"),
            ("men", "/Catalog/PartialIndexScrollResult?page=1&fx_c1=1&sortorder=6&pageSize=24"),
            ("women", "/Catalog/PartialIndexScrollResult?page=1&fx_c1=2&sortorder=6&pageSize=24"),
        ),
        detail_path_template="/api/product/{external_id}",
        extra_headers=(("X-Requested-With", "XMLHttpRequest"),),
    ),
    "hm": ClothingBrandSpec(
        slug="hm",
        api_host="api.hm.com",
        cdn_host="image.hm.com",
        section_paths=(
            (
                "men",
                "/search-services/v1/tr_tr/listing/resultpage?pageSource=PLP&page=1"
                "&sort=RELEVANCE&pageId=/men/sale/view-all&page-size=36"
                "&categoryId=men_sale_all&filters=sale:true||oldSale:false"
                "&touchPoint=DESKTOP&skipStockCheck=false",
            ),
            (
                "women",
                "/search-services/v1/tr_tr/listing/resultpage?pageSource=PLP&page=1"
                "&sort=RELEVANCE&pageId=/ladies/sale/view-all&page-size=36"
                "&categoryId=ladies_sale_all&filters=sale:true||oldSale:false"
                "&touchPoint=DESKTOP&skipStockCheck=false",
            ),
        ),
        detail_path_template="/hmwebservices/service/product/tr/availability/{external_id}.json",
        warmup_base=False,
        extra_headers=(
            ("Origin", "https://www2.hm.com"),
            ("Referer", "https://www2.hm.com/"),
        ),
    ),
    "mavi": ClothingBrandSpec(
        slug="mavi",
        api_host="p1-api.mavi.com",
        cdn_host="sky-static.mavi.com",
        section_paths=(
            (
                "men",
                "/maviwebservices/v2/mavi/products/search?fields=FULL&categoryCode=2"
                "&currentPage=0&pageSize=24&query=:sale:allCategories:2",
            ),
            (
                "women",
                "/maviwebservices/v2/mavi/products/search?fields=FULL&categoryCode=1"
                "&currentPage=0&pageSize=24&query=:sale:allCategories:1",
            ),
        ),
        detail_path_template="/maviwebservices/v2/mavi/products/{external_id}?fields=FULL",
        # Doğrudan p1-api.mavi.com kullanıldığı için www.mavi.com geo-redirect (us.mavi.com) oluşmaz.
        warmup_base=False,
        extra_headers=(
            ("Origin", "https://www.mavi.com"),
            ("Referer", "https://www.mavi.com/"),
        ),
    ),
    "jackjones": ClothingBrandSpec(
        slug="jackjones",
        cdn_host="images.jackjones.com.tr",
        section_paths=(
            ("men", "/tr-tr/erkek-giyim"),
            ("women", "/tr-tr/kadin-giyim"),
        ),
        detail_path_template="/tr-tr/product/{external_id}",
        # Ana sayfa warmup bulut/yurt dışı IP'de geo-redirect çerezi bırakabileceği için doğrudan /tr-tr/ açılır.
        warmup_base=False,
        extra_headers=(
            ("Accept-Language", "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7"),
        ),
    ),
}


def _replace_query_param(url: str, key: str, value: str) -> str:
    parts = urlsplit(url)
    query_items = dict(parse_qsl(parts.query, keep_blank_values=True))
    query_items[key] = value
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query_items), ""))


def _extract_mavi_variant_size_label(entry: Mapping[str, Any]) -> str | None:
    """Mavi SAP Commerce `variantOptionQualifiers` içinden beden (+ denim boyu) etiketini çıkarır."""
    qualifiers = entry.get("variantOptionQualifiers")
    if not isinstance(qualifiers, list):
        return None
    size_val = ""
    length_val = ""
    display_val = ""
    for q in qualifiers:
        if not isinstance(q, Mapping):
            continue
        q_key = str(q.get("qualifier") or q.get("name") or "").strip().lower()
        q_val = str(q.get("value") or "").strip()
        if not q_val:
            continue
        if q_key == "size":
            size_val = q_val
        elif q_key == "length":
            length_val = q_val
        elif q_key == "displaysize":
            display_val = q_val
    if size_val and length_val:
        return f"{size_val}/{length_val}"
    return size_val or display_val or None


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
    if not raw_label:
        raw_label = _extract_mavi_variant_size_label(entry)
    if not raw_label or not str(raw_label).strip():
        return None

    stock_obj = entry.get("stock") if isinstance(entry.get("stock"), Mapping) else None

    raw_status: Any = (
        entry.get("status")
        or entry.get("stockStatus")
        or entry.get("stockLevelStatus")
        or entry.get("availability")
        or entry.get("Availability")
    )
    if raw_status is None and stock_obj is not None:
        raw_status = stock_obj.get("stockLevelStatus")

    mapped_status: str | None = None
    if isinstance(raw_status, str) and raw_status.strip():
        raw_lower = raw_status.strip().lower()
        mapped_status = _CLOTHING_STATUS_MAP.get(raw_lower)
        if mapped_status is None:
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
    for qty_key in ("qty", "stock", "Stock", "quantity", "Quantity", "inventoryCount", "stockLevel"):
        val = entry.get(qty_key)
        if val is not None and not isinstance(val, Mapping):
            raw_qty = val
            break
    if raw_qty is None and stock_obj is not None:
        raw_qty = stock_obj.get("stockLevel")

    # DeFacto `Sizes` listesi yalnızca stoktaki bedenleri (`SizeName` + `Barcode`) döndürür.
    if mapped_status is None and raw_qty is None and entry.get("ProductVariantMatrixId"):
        mapped_status = "in_stock"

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


def _parse_jackjones_listing_html(
    html: str,
    *,
    section_gender: str,
) -> list[dict[str, Any]]:
    """Jack & Jones TR kategori HTML'inden ürün kartlarını (veya JSON-LD yedeklerini) çıkarır."""
    soup = BeautifulSoup(html, "html.parser")
    items: list[dict[str, Any]] = []
    seen_ids: set[str] = set()

    tiles = soup.select(
        "article.product-tile-core, article[class*='product-tile'], [data-testid*='product-tile']"
    )
    for tile in tiles:
        raw_id = str(tile.get("id") or tile.get("data-product-id") or "").strip()
        if raw_id.startswith("p-"):
            raw_id = raw_id[2:]
        link_el = tile.select_one("a[href*='/tr-tr/product/'], a[href*='/product/']")
        if link_el is None:
            continue
        href = str(link_el.get("href") or "").strip()
        if not raw_id:
            m_id = re.search(r"/product/([^/?#]+)", href)
            if m_id:
                raw_id = m_id.group(1)
        if not raw_id or raw_id in seen_ids:
            continue

        title = ""
        title_el = tile.select_one(
            ".product-tile-info__name, [class*='product-name'], [class*='title'], h2, h3"
        )
        if title_el is not None:
            title = title_el.get_text(" ", strip=True)
        if not title:
            aria = str(link_el.get("aria-label") or "").strip()
            title = re.sub(r"\s*sayfasına yönlendirin\s*$", "", aria, flags=re.IGNORECASE).strip()
        if not title:
            continue

        img_url: str | None = None
        for src_el in tile.select("source[srcset], img[src], img[data-src]"):
            candidate_src = str(
                src_el.get("src") or src_el.get("data-src") or src_el.get("srcset") or ""
            ).strip()
            if not candidate_src:
                continue
            first_url = candidate_src.split(",")[0].strip().split(" ")[0].strip()
            if first_url.startswith("//"):
                first_url = f"https:{first_url}"
            if first_url.startswith("https://"):
                img_url = first_url
                break

        price_block = tile.select_one("[class*='product-price'], [class*='price']")
        price_text = (
            price_block.get_text(" ", strip=True)
            if price_block is not None
            else tile.get_text(" ", strip=True)
        )
        found_prices = [
            p for m in _TL_PRICE_RE.findall(price_text) if (p := parse_price(m)) is not None
        ]
        if not found_prices:
            # data-price veya itemprop="price" (yalnızca TRY/TL bağlamında)
            for p_attr in tile.select("[data-price], [itemprop='price']"):
                val = p_attr.get("data-price") or p_attr.get("content") or p_attr.get_text(strip=True)
                p = parse_price(val)
                if p is not None:
                    found_prices.append(p)
        current_price: Decimal | None = None
        list_price: Decimal | None = None
        if len(found_prices) >= 2:
            current_price = min(found_prices)
            list_price = max(found_prices)
        elif len(found_prices) == 1:
            current_price = found_prices[0]

        if current_price is None:
            continue

        seen_ids.add(raw_id)
        items.append(
            {
                "id": raw_id,
                "title": title,
                "url": href,
                "detailUrl": href,
                "imageUrl": img_url,
                "salePrice": current_price,
                "originalPrice": list_price,
                "gender": section_gender,
                "currency": "TRY",
            }
        )

    if items:
        return items

    # Yedek ayrıştırıcı: bulut IP'den farklı DOM dönüp JSON-LD ItemList varsa onu oku.
    for sc in soup.find_all("script", type="application/ld+json"):
        raw = sc.string or sc.get_text() or ""
        if "ItemList" not in raw and "Product" not in raw:
            continue
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            continue
        nodes = (
            data.get("@graph", [data])
            if isinstance(data, Mapping)
            else (data if isinstance(data, list) else [])
        )
        for node in nodes:
            if not isinstance(node, Mapping) or node.get("@type") != "ItemList":
                continue
            for elem in node.get("itemListElement") or ():
                if not isinstance(elem, Mapping):
                    continue
                prod = elem.get("item") if isinstance(elem.get("item"), Mapping) else elem
                if not isinstance(prod, Mapping):
                    continue
                href = str(prod.get("url") or "").strip()
                sku = str(prod.get("sku") or prod.get("productID") or "").strip()
                if not sku and href:
                    m_id = re.search(r"/product/([^/?#]+)", href)
                    if m_id:
                        sku = m_id.group(1)
                title = str(prod.get("name") or "").strip()
                offers = prod.get("offers") if isinstance(prod.get("offers"), Mapping) else {}
                currency = str(offers.get("priceCurrency") or "TRY").strip().upper()
                price_val = parse_price(offers.get("price"))
                if not sku or not title or price_val is None or currency != "TRY" or sku in seen_ids:
                    continue
                img = prod.get("image")
                if isinstance(img, list) and img:
                    img = img[0]
                seen_ids.add(sku)
                items.append(
                    {
                        "id": sku,
                        "title": title,
                        "url": href,
                        "detailUrl": href,
                        "imageUrl": img if isinstance(img, str) else None,
                        "salePrice": price_val,
                        "originalPrice": None,
                        "gender": section_gender,
                        "currency": "TRY",
                    }
                )
    return items


def _parse_jackjones_detail_jsonld(html: str) -> dict[str, Any] | None:
    """Jack & Jones detay HTML içindeki Schema.org `ProductGroup` JSON-LD varyantlarını çıkarır."""
    soup = BeautifulSoup(html, "html.parser")
    for sc in soup.find_all("script", type="application/ld+json"):
        raw = sc.string or sc.get_text() or ""
        if "ProductGroup" not in raw:
            continue
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            continue
        nodes = data.get("@graph", [data]) if isinstance(data, Mapping) else (data if isinstance(data, list) else [])
        for node in nodes:
            if not isinstance(node, Mapping) or node.get("@type") != "ProductGroup":
                continue
            variants_out: list[dict[str, Any]] = []
            prices: list[Decimal] = []
            image_url: str | None = None
            raw_variants = node.get("hasVariant") or []
            if isinstance(raw_variants, list):
                for var in raw_variants:
                    if not isinstance(var, Mapping):
                        continue
                    sz_label = var.get("size")
                    offers = var.get("offers") if isinstance(var.get("offers"), Mapping) else {}
                    avail = str(offers.get("availability") or "")
                    price_val = parse_price(offers.get("price"))
                    if price_val is not None:
                        prices.append(price_val)
                    if image_url is None and isinstance(var.get("image"), str):
                        image_url = var["image"]
                    if sz_label:
                        variants_out.append(
                            {
                                "size": str(sz_label),
                                "availability": avail or "unknown",
                            }
                        )
            return {
                "title": node.get("name"),
                "imageUrl": image_url or (node.get("image") if isinstance(node.get("image"), str) else None),
                "salePrice": min(prices) if prices else None,
                "sizes": variants_out,
                "category": node.get("category"),
            }
    return None


class IndependentClothingBaseScraper(BaseScraper):
    """Bağımsız giyim markaları (Grup 4) için ortak `BaseScraper` tabanı."""

    BRAND_SLUG: str = ""

    def __init__(
        self,
        brand_config: BrandConfig,
        *,
        spec: ClothingBrandSpec | None = None,
        max_pages_per_gender: int | None = None,
        live_detail_cap: int = 15,
        **kwargs: Any,
    ) -> None:
        super().__init__(brand_config, **kwargs)
        resolved_spec = spec or INDEPENDENT_CLOTHING_SPECS.get(brand_config.slug)
        if resolved_spec is None:
            raise ValueError(f"Bağımsız giyim yapılandırması bulunamadı: {brand_config.slug!r}")
        self.spec: ClothingBrandSpec = resolved_spec
        default_pages = _CLOTHING_DEFAULT_MAX_PAGES.get(brand_config.slug, 6)
        self.max_pages_per_gender: int = max(
            1, int(max_pages_per_gender if max_pages_per_gender is not None else default_pages)
        )
        self._live_detail_cap: int = max(0, int(live_detail_cap))
        self._live_detail_fetched: int = 0
        parsed_base = urlsplit(brand_config.base_url)
        self._web_origin: str = f"https://{parsed_base.hostname}"
        self._origin: str = (
            f"https://{self.spec.api_host}" if self.spec.api_host else self._web_origin
        )
        self._cdn_origin: str = f"https://{self.spec.cdn_host}"

    def _safe_allowed_url(
        self,
        raw_url: str | None,
        *,
        base_origin: str | None = None,
        fallback_path: str | None = None,
    ) -> str:
        origin = base_origin or self._web_origin
        if isinstance(raw_url, str) and raw_url.strip():
            candidate = raw_url.strip()
            if candidate.startswith("//"):
                candidate = f"https:{candidate}"
            elif candidate.startswith("/"):
                candidate = urljoin(f"{origin}/", candidate)
            elif not candidate.startswith(("http://", "https://")):
                candidate = urljoin(f"{origin}/", candidate.lstrip("/"))
            try:
                return self.http.validate_url(candidate)
            except SSRFBlockedError:
                pass
        if fallback_path:
            fallback = urljoin(f"{origin}/", fallback_path.lstrip("/"))
            return self.http.validate_url(fallback)
        return ""

    def _resolve_image_url(self, item: Mapping[str, Any]) -> str | None:
        for key in (
            "productImage",
            "modelImage",
            "imageUrl",
            "image_url",
            "image",
            "PicturePath",
            "thumbnail",
        ):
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

        # DeFacto `ProductPictures`: [{"ProductPicturePath": "F3677AX_...jpg"}]
        df_pics = item.get("ProductPictures")
        if isinstance(df_pics, list):
            for pic in df_pics:
                if not isinstance(pic, Mapping):
                    continue
                path = pic.get("ProductPicturePath")
                if isinstance(path, str) and path.strip():
                    cleaned = path.strip()
                    if not cleaned.startswith(("http://", "https://", "//", "/")):
                        cleaned = f"/1280/{cleaned}"
                    resolved = self._safe_allowed_url(cleaned, base_origin=self._cdn_origin)
                    if resolved:
                        return resolved

        images = item.get("images") or item.get("pictures")
        if isinstance(images, list):
            # Mavi gibi çok boyutlu dizilerde `product` formatını tercih et.
            preferred = [
                img
                for img in images
                if isinstance(img, Mapping) and str(img.get("format") or "").lower() == "product"
            ]
            ordered = preferred + [img for img in images if img not in preferred]
            for img in ordered:
                url = img.get("url") or img.get("src") if isinstance(img, Mapping) else img
                if isinstance(url, str) and url.strip():
                    resolved = self._safe_allowed_url(url, base_origin=self._cdn_origin)
                    if resolved:
                        return resolved
        return None

    def _extract_prices(self, item: Mapping[str, Any]) -> tuple[Decimal | None, Decimal | None]:
        current_raw: Any = None
        list_raw: Any = None

        # H&M Search API `prices`: [{"price": 509.0, "priceType": "redPrice"}, {"price": 849.99, "priceType": "whitePrice"}]
        hm_prices = item.get("prices")
        if isinstance(hm_prices, list) and hm_prices:
            red_price: Any = None
            white_price: Any = None
            for p_entry in hm_prices:
                if not isinstance(p_entry, Mapping):
                    continue
                ptype = str(p_entry.get("priceType") or "").lower()
                pval = p_entry.get("price") or p_entry.get("minPrice") or p_entry.get("formattedPrice")
                if ptype == "redprice":
                    red_price = pval
                elif ptype == "whiteprice":
                    white_price = pval
            if red_price is not None:
                return parse_price(red_price), parse_price(white_price)
            if white_price is not None:
                return parse_price(white_price), None

        # DeFacto `ProductVariantDiscountedPriceInclTax` + `ProductPriceInclTax` + `CampaignBadge`
        df_disc = parse_price(item.get("ProductVariantDiscountedPriceInclTax"))
        df_base = parse_price(item.get("ProductPriceInclTax"))
        df_old = parse_price(item.get("ProductOldPriceInclTax"))
        df_camp_disc: Decimal | None = None
        camp_badge = item.get("CampaignBadge")
        if isinstance(camp_badge, Mapping):
            df_camp_disc = parse_price(camp_badge.get("DiscountPrice"))
        if df_camp_disc is None and isinstance(item.get("DataLayer"), Mapping):
            df_camp_disc = parse_price(item["DataLayer"].get("CampaignDiscountedPrice"))
        if df_disc is not None or df_base is not None:
            effective_cur = df_disc if df_disc is not None else df_base
            effective_list: Decimal | None = None
            if df_disc is not None and df_base is not None and df_disc < df_base:
                effective_list = df_base
            elif df_old is not None and effective_cur is not None and df_old > effective_cur:
                effective_list = df_old
            if df_camp_disc is not None and effective_cur is not None and df_camp_disc < effective_cur:
                effective_list = effective_list or effective_cur
                effective_cur = df_camp_disc
            return effective_cur, effective_list

        # Mavi SAP Commerce: `salePrice: {"value": 1379.99}` (indirimli) + `price: {"value": 2299.99}` (liste)
        top_sale = item.get("salePrice")
        top_price = item.get("price")
        if isinstance(top_sale, Mapping) and isinstance(top_price, Mapping):
            sale_dec = parse_price(top_sale.get("value") or top_sale.get("formattedValue"))
            base_dec = parse_price(top_price.get("value") or top_price.get("formattedValue"))
            if sale_dec is not None:
                return sale_dec, (base_dec if (base_dec is not None and base_dec > sale_dec) else None)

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
                or price_obj
            )

        if current_raw is None:
            current_raw = item.get("current_price") or item.get("price")
        if list_raw is None:
            for list_key in ("wasPrice", "lastPrice", "strikeThroughPrice", "originalPrice", "oldPrice", "list_price"):
                candidate_list = item.get(list_key)
                if isinstance(candidate_list, Mapping):
                    candidate_list = candidate_list.get("value") or candidate_list.get("formattedValue")
                if candidate_list is not None:
                    list_raw = candidate_list
                    break
            # H&M redPrice (indirimli) + price (liste fiyatı) durumu
            if list_raw is None and item.get("redPrice") and item.get("price"):
                list_raw = item.get("price")

        parsed_cur = parse_price(current_raw)
        parsed_list = parse_price(list_raw)
        if parsed_list is not None and parsed_cur is not None and parsed_list <= parsed_cur:
            parsed_list = None
        return parsed_cur, parsed_list

    def _extract_sizes(self, item: Mapping[str, Any]) -> list[SizeStock]:
        raw_entries: list[Mapping[str, Any]] = []
        for key in (
            "variantOptions",
            "allSizeVariants",
            "sizes",
            "Sizes",
            "variants",
            "ProductSizes",
            "sizeList",
        ):
            val = item.get(key)
            if isinstance(val, list):
                raw_entries.extend(e for e in val if isinstance(e, Mapping))
                if raw_entries and key == "variantOptions":
                    break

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
            or item.get("ProductVariantIndex")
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

        title = fix_turkish_title_casing_glitches(
            str(
                item.get("productName")
                or item.get("title")
                or item.get("name")
                or item.get("ProductName")
                or ""
            ).strip()
        )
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
        if (
            raw_url
            and item.get("ProductSeoName")
            and item.get("ProductVariantIndex")
            and not str(raw_url).startswith(("http://", "https://", "/"))
        ):
            raw_url = f"/{str(raw_url).strip('/')}-{item['ProductVariantIndex']}"
        product_url = self._safe_allowed_url(
            str(raw_url) if raw_url else None,
            base_origin=self._web_origin,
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
        if isinstance(raw_gender, Mapping):
            raw_gender = raw_gender.get("name")
        gender = str(raw_gender).strip() if raw_gender else section_gender

        category = str(
            item.get("category")
            or item.get("categoryName")
            or item.get("CategoryName")
            or section_gender
        ).strip()
        tags: list[str] = []
        for field in ("categoryName", "department", "fit", "productType", "Division", "SubDivision"):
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

        raw_items: list[Mapping[str, Any]] = []
        next_str: str | None = None

        # 1. DeFacto Data.SearchResponse (Template productCard veya Documents)
        data_node = payload.get("Data")
        if isinstance(data_node, Mapping):
            sr = data_node.get("SearchResponse")
            if isinstance(sr, Mapping):
                if isinstance(sr.get("Documents"), list):
                    raw_items.extend(p for p in sr["Documents"] if isinstance(p, Mapping))
                if not raw_items and isinstance(sr.get("Template"), list):
                    for row in sr["Template"]:
                        if not isinstance(row, Mapping):
                            continue
                        for col in row.get("columns") or ():
                            if not isinstance(col, Mapping):
                                continue
                            widget = (col.get("content") or {}).get("widget")
                            if (
                                isinstance(widget, Mapping)
                                and widget.get("widgetType") == "productCard"
                                and isinstance(widget.get("widgetContent"), Mapping)
                            ):
                                raw_items.append(widget["widgetContent"])
            if data_node.get("NextDataUrl") and isinstance(data_node["NextDataUrl"], str):
                next_str = data_node["NextDataUrl"].strip()

        # 2. H&M Search API `plpList.productList`
        if not raw_items and isinstance(payload.get("plpList"), Mapping):
            plp_list = payload["plpList"].get("productList")
            if isinstance(plp_list, list):
                raw_items.extend(p for p in plp_list if isinstance(p, Mapping))

        # 3. Genel / Mavi OCC `products` / `results` / `items` / `Documents`
        if not raw_items:
            for key in ("products", "results", "items", "Documents"):
                if isinstance(payload.get(key), list):
                    raw_items.extend(p for p in payload[key] if isinstance(p, Mapping))
                    break

        if next_str is None:
            raw_next = payload.get("nextPage") or payload.get("next") or payload.get("next_page_url")
            if isinstance(raw_next, str) and raw_next.strip():
                next_str = raw_next.strip()

        # H&M / Mavi sayfalama nesnesi
        if next_str is None and isinstance(payload.get("pagination"), Mapping):
            pag = payload["pagination"]
            if isinstance(pag.get("nextPageNum"), int) and isinstance(pag.get("totalPages"), int):
                if pag["nextPageNum"] <= pag["totalPages"]:
                    next_str = _replace_query_param(current_url, "page", str(pag["nextPageNum"]))
            elif isinstance(pag.get("currentPage"), int) and isinstance(pag.get("totalPages"), int):
                if pag["currentPage"] + 1 < pag["totalPages"]:
                    next_str = _replace_query_param(
                        current_url, "currentPage", str(pag["currentPage"] + 1)
                    )

        return raw_items, next_str

    def _request_headers(self) -> dict[str, str] | None:
        return dict(self.spec.extra_headers) if self.spec.extra_headers else None

    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        if self.spec.warmup_base:
            self.http.warmup(self.brand_config.base_url)
        self._live_detail_fetched = 0

        queue: deque[tuple[str, str, int]] = deque(
            (gender, urljoin(f"{self._origin}/", path.lstrip("/")), 1)
            for gender, path in self.spec.section_paths
            if gender in ADULT_GENDERS
        )
        seen_ids: set[str] = set()
        visited_urls: set[str] = set()
        req_headers = self._request_headers()
        is_live = self.http._transport is None
        yielded_count = 0

        while queue:
            gender, page_url, page_num = queue.popleft()
            if page_url in visited_urls:
                continue
            visited_urls.add(page_url)

            self.budget.ensure_budget()
            response = self.http.request(
                "GET",
                page_url,
                headers=req_headers,
                json_mode=(self.spec.slug != "jackjones"),
                allow_playwright_fallback=(self.spec.slug == "jackjones"),
            )
            if is_live and page_num > 1 and response.status_code == 404:
                continue
            response.raise_for_status()

            content_type = response.headers.get("content-type", "").lower()
            body_text = response.text or ""
            if "json" in content_type or body_text.lstrip().startswith(("{", "[")):
                payload = parse_json_response(response)
                raw_items, next_url = self._extract_listing_items(payload, current_url=page_url)
            elif self.spec.slug == "jackjones":
                raw_items = _parse_jackjones_listing_html(body_text, section_gender=gender)
                # Bulut/yurt dışı IP'den CAPTCHA olmayan boş veya farklı DOM dönerse Playwright yedeğine düş.
                if (
                    is_live
                    and not raw_items
                    and self.http.enable_playwright_fallback
                    and self.http.last_fetch_method != "playwright"
                ):
                    pw_resp = self.http.fetch_with_playwright(
                        page_url,
                        headers=req_headers,
                        wait_until="domcontentloaded",
                        wait_selector="article.product-tile-core, article[class*='product-tile'], a[href*='/product/']",
                    )
                    if pw_resp.status_code == 200:
                        raw_items = _parse_jackjones_listing_html(
                            pw_resp.text or "", section_gender=gender
                        )
                next_url = (
                    _replace_query_param(page_url, "page", str(page_num + 1))
                    if len(raw_items) >= 24
                    else None
                )
            else:
                # Beklenmeyen HTML yanıtı -> güvenli teşhis hatası (status + content-type + gövde)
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
                resolved_next = self._safe_allowed_url(next_url, base_origin=self._origin)
                if resolved_next and resolved_next not in visited_urls:
                    if page_num < self.max_pages_per_gender:
                        queue.append((gender, resolved_next, page_num + 1))
                    else:
                        self.mark_truncated("max_pages_per_gender")

        if is_live and yielded_count == 0 and seen_ids:
            self.mark_no_active_discounts()

    def _apply_detail_metadata(
        self,
        candidate: ProductCandidate,
        node: Mapping[str, Any],
    ) -> None:
        detail_title = node.get("title") or node.get("name") or node.get("ProductName")
        if isinstance(detail_title, str) and detail_title.strip():
            candidate.title = fix_turkish_title_casing_glitches(detail_title.strip())

        detail_gender = node.get("gender") or node.get("Gender") or node.get("section")
        if isinstance(detail_gender, Mapping):
            detail_gender = detail_gender.get("name")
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
        is_live = self.http._transport is None
        if is_live and self._live_detail_fetched >= self._live_detail_cap:
            return candidate

        detail_url = candidate.detail_url or self.build_detail_url(candidate.external_id)
        response = self.http.request(
            "GET",
            detail_url,
            headers=self._request_headers(),
            json_mode=(self.spec.slug != "jackjones"),
        )
        if is_live:
            self._live_detail_fetched += 1
        if response.status_code == 404:
            return candidate
        response.raise_for_status()

        content_type = response.headers.get("content-type", "").lower()
        body_text = response.text or ""
        if "json" not in content_type and not body_text.lstrip().startswith(("{", "[")):
            if self.spec.slug == "jackjones":
                parsed_ld = _parse_jackjones_detail_jsonld(body_text)
                if parsed_ld is not None:
                    return self._apply_detail_payload(candidate, parsed_ld)
            return candidate

        return self._apply_detail_payload(candidate, parse_json_response(response))


class DeFactoScraper(IndependentClothingBaseScraper):
    """DeFacto Türkiye (`defacto`, Grup 4) adaptörü."""

    BRAND_SLUG = "defacto"

    def enrich_product_detail(self, candidate: ProductCandidate) -> ProductCandidate:
        # Canlı DeFacto liste yanıtı beden, görsel ve indirimli fiyatları zaten içerir.
        if self.http._transport is None and candidate.sizes:
            return candidate
        return super().enrich_product_detail(candidate)


class HMScraper(IndependentClothingBaseScraper):
    """H&M Türkiye (`hm`, Grup 4) adaptörü (`api.hm.com` + `availability`/`fewPieceLeft` desteği)."""

    BRAND_SLUG = "hm"

    def _resolve_image_url(self, item: Mapping[str, Any]) -> str | None:
        resolved = super()._resolve_image_url(item)
        if not resolved:
            return None
        optimized = optimize_hm_image_url(resolved)
        if not optimized:
            return None
        try:
            return self.http.validate_url(optimized)
        except SSRFBlockedError:
            return resolved

    def _extract_sizes(self, item: Mapping[str, Any]) -> list[SizeStock]:
        raw_entries: list[Mapping[str, Any]] = []
        for key in (
            "variantOptions",
            "allSizeVariants",
            "sizes",
            "Sizes",
            "variants",
            "ProductSizes",
            "sizeList",
        ):
            val = item.get(key)
            if isinstance(val, list):
                raw_entries.extend(e for e in val if isinstance(e, Mapping))
                if raw_entries and key == "variantOptions":
                    break

        parsed: list[SizeStock] = []
        for entry in raw_entries:
            sz = parse_hm_search_size_entry(
                entry,
                category_type=self.brand_config.category_type,
                critical_threshold=self.critical_stock_threshold,
            )
            if sz is not None:
                parsed.append(sz)
        return parsed

    def enrich_product_detail(self, candidate: ProductCandidate) -> ProductCandidate:
        # Canlı api.hm.com liste yanıtı beden, stok, redPrice/whitePrice ve görseli zaten içerir.
        if self.http._transport is None and candidate.sizes:
            return candidate
        return super().enrich_product_detail(candidate)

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
                    try:
                        parsed_sizes.append(
                            normalize_size_stock(
                                str(label),
                                status=status_val,
                                qty=qty_val,
                                critical_threshold=self.critical_stock_threshold,
                                category_type=self.brand_config.category_type,
                            )
                        )
                    except ValueError:
                        continue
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
    """Mavi Türkiye (`mavi`, Grup 4) adaptörü (`p1-api.mavi.com` TR OCC API)."""

    BRAND_SLUG = "mavi"


class JackJonesScraper(IndependentClothingBaseScraper):
    """Jack & Jones Türkiye (`jackjones`, Grup 4) adaptörü (HTML + ProductGroup JSON-LD)."""

    BRAND_SLUG = "jackjones"


INDEPENDENT_CLOTHING_ADAPTERS: dict[str, type[BaseScraper]] = {
    "defacto": DeFactoScraper,
    "hm": HMScraper,
    "mavi": MaviScraper,
    "jackjones": JackJonesScraper,
}
