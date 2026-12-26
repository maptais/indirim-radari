"""TrendyolMilla & TrendyolMan (Grup 3 — Blok A) ortak adaptörü (`www.trendyol-milla.com`).

Desteklenen markalar (`config/brands.json` -> `group == "mango/trendyol"`):
- `trendyolmilla` (`https://www.trendyol-milla.com/`)
- `trendyolman` (`https://www.trendyol-milla.com/erkek-x-g2`)
İzinli alan adları: `www.trendyol-milla.com`, `www.trendyol.com`, `apigw.trendyol.com`, `cdn.dsmcdn.com`.

Güvenlik ve performans garantileri:
- Eski ve DNS çözümlemesi vermeyen `public.trendyol.com` adresi yerine TrendyolMilla'nın güncel
  çalışan `www.trendyol-milla.com` SSR vitrin veri akışı kullanılır.
- Tüm HTTP çağrıları yalnızca `self.http` (`SafeHttpClient`) üzerinden, izinli alan adlarına ve
  `https://` şemasıyla yapılır.
- Yetişkin cinsiyetleri dönüşümlü taranır; `Trendyol Kids` / çocuk ürünleri elenir.
- Varyant beden/stokları ortak `normalize_size_stock(..., category_type="clothing")` standardıyla
  Faz 2 `SizeStock` kurallarına dönüştürülür.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from decimal import Decimal
import json
import logging
import random
import time
from typing import Any
from urllib.parse import parse_qsl, quote, urlencode, urljoin, urlsplit, urlunsplit

import httpx

from scraper.base import BaseScraper
from scraper.budget import BudgetExhaustedError
from scraper.config import BrandConfig
from scraper.http_client import (
    SSRFBlockedError,
    SafeHttpClient,
    _parse_retry_after_seconds,
    parse_json_response,
)
from scraper.models import ADULT_GENDERS, ProductCandidate, SizeStock

logger = logging.getLogger("indirim_radari.trendyol")

# Aynı grupta ardışık çalışan Trendyol markaları (trendyolmilla -> trendyolman)
# arasında ortak alan adı hız sınırını tetiklememek için modül-düzeyi zaman damgası.
_LAST_LIVE_REQUEST_MONO: float = 0.0
_LAST_LIVE_BRAND_SLUG: str | None = None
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
    """TrendyolMilla veya TrendyolMan mağaza/API yapılandırması."""

    slug: str
    api_host: str = "www.trendyol-milla.com"
    web_host: str = "www.trendyol-milla.com"
    cdn_host: str = "cdn.dsmcdn.com"
    section_paths: tuple[tuple[str, str], ...] = ()
    detail_path_template: str = "/urun-p-{external_id}"
    currency: str = "TRY"
    forced_gender: str | None = None


TRENDYOL_BRAND_SPECS: dict[str, TrendyolBrandSpec] = {
    "trendyolmilla": TrendyolBrandSpec(
        slug="trendyolmilla",
        forced_gender="women",
        section_paths=(
            ("women", "/kadin-x-g1?fl=indirimli-urunler&pi=1"),
            ("women", "/trendyolmilla-kadin-x-b101476-g1?fl=indirimli-urunler&pi=1"),
            ("women", "/kadin-outlet-x-g1?pi=1"),
        ),
    ),
    "trendyolman": TrendyolBrandSpec(
        slug="trendyolman",
        forced_gender="men",
        section_paths=(
            ("men", "/trendyol-man-erkek-x-b103500-g2?fl=indirimli-urunler&pi=1"),
            ("men", "/trendyol-man-x-b103500?fl=indirimli-urunler&pi=1"),
            ("men", "/erkek-x-g2?pi=1"),
        ),
    ),
}

# Canlı taramada ek indirimli SSR sayfaları (mock fixture testlerini etkilemez).
LIVE_TRENDYOL_EXTRA_PATHS: dict[str, tuple[tuple[str, str], ...]] = {
    "trendyolmilla": (
        ("women", "/sr?q=indirim&pi=1"),
        ("women", "/kadin-sweatshirt-x-g1-c1179?fl=indirimli-urunler&pi=1"),
        ("women", "/kadin-tisort-x-g1-c73?fl=indirimli-urunler&pi=1"),
        ("women", "/kadin-gomlek-x-g1-c75?fl=indirimli-urunler&pi=1"),
        ("women", "/kadin-hirka-x-g1-c1070?fl=indirimli-urunler&pi=1"),
        ("women", "/kadin-elbise-x-g1-c56?fl=indirimli-urunler&pi=1"),
        ("women", "/kadin-pantolon-x-g1-c70?fl=indirimli-urunler&pi=1"),
        ("women", "/kadin-jean-x-g1-c120?fl=indirimli-urunler&pi=1"),
        ("women", "/kadin-ceket-x-g1-c1030?fl=indirimli-urunler&pi=1"),
        ("women", "/kadin-mont-x-g1-c118?fl=indirimli-urunler&pi=1"),
        ("women", "/kadin-bluz-x-g1-c1019?fl=indirimli-urunler&pi=1"),
    ),
}


def _set_pi_param(url: str, page_num: int) -> str:
    parts = urlsplit(url)
    query_items = dict(parse_qsl(parts.query, keep_blank_values=True))
    query_items["pi"] = str(page_num)
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query_items), ""))


def extract_trendyol_ssr_products(html: str) -> list[Mapping[str, Any]]:
    """TrendyolMilla SSR HTML içindeki en büyük gömülü `"products":[...]` JSON dizisini çıkarır."""
    if not html:
        return []
    dec = json.JSONDecoder()
    best: list[Mapping[str, Any]] = []
    pos = 0
    needle = '"products":['
    while True:
        idx = html.find(needle, pos)
        if idx == -1:
            break
        pos = idx + len(needle)
        try:
            arr, _ = dec.raw_decode(html[idx + len('"products":') :])
        except json.JSONDecodeError:
            continue
        if isinstance(arr, list):
            dicts = [item for item in arr if isinstance(item, Mapping)]
            if len(dicts) > len(best):
                best = dicts
    return best


def extract_trendyol_detail_variants(html: str) -> list[Mapping[str, Any]]:
    """TrendyolMilla ürün detay HTML'inden gömülü `allVariants`/`variants` listesini çıkarır."""
    if not html:
        return []
    dec = json.JSONDecoder()
    for key in ('"allVariants":[', '"variants":['):
        pos = 0
        while True:
            idx = html.find(key, pos)
            if idx == -1:
                break
            pos = idx + len(key)
            try:
                arr, _ = dec.raw_decode(html[idx + len(key) - 1 :])
            except json.JSONDecodeError:
                continue
            if isinstance(arr, list) and arr and isinstance(arr[0], Mapping):
                if any(
                    k in arr[0]
                    for k in ("value", "attributeValue", "beautifiedValue", "inStock", "size")
                ):
                    return [v for v in arr if isinstance(v, Mapping)]
    return []


def parse_trendyol_variant_entry(
    entry: Mapping[str, Any],
    *,
    category_type: str = "clothing",
    critical_threshold: int = 3,
) -> SizeStock | None:
    """Tek bir Trendyol varyant nesnesini Faz 2 uyumlu `SizeStock` kaydına dönüştürür."""
    raw_label = (
        entry.get("attributeValue")
        or entry.get("beautifiedValue")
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
        max_pages_per_gender: int = 8,
        live_detail_cap: int = 4,
        inter_brand_delay_seconds: float = 3.0,
        listing_jitter_range: tuple[float, float] = (0.15, 0.4),
        detail_jitter_range: tuple[float, float] = (0.2, 0.5),
        max_429_retries: int = 2,
        sleep: Callable[[float], None] | None = None,
        **kwargs: Any,
    ) -> None:
        if "http_client" not in kwargs or kwargs["http_client"] is None:
            # 429 yeniden denemeleri yalnızca `_get_with_rate_limit` içinde tek katmanda yönetilir;
            # iç içe retry patlamasını önlemek için `SafeHttpClient(max_retries=0)` kullanılır.
            kwargs["http_client"] = SafeHttpClient(
                allowed_domains=brand_config.allowed_domains,
                timeout=12.0,
                max_retries=0,
                retry_backoff_seconds=1.0,
                sleep=sleep,
            )
            created_default_http = True
        else:
            created_default_http = False

        super().__init__(brand_config, **kwargs)
        if created_default_http:
            self._owns_http = True

        resolved_spec = spec or TRENDYOL_BRAND_SPECS.get(brand_config.slug)
        if resolved_spec is None:
            raise ValueError(f"Trendyol marka yapılandırması bulunamadı: {brand_config.slug!r}")
        self.spec: TrendyolBrandSpec = resolved_spec
        self.max_pages_per_gender: int = max(1, int(max_pages_per_gender))
        self._live_detail_cap: int = max(0, int(live_detail_cap))
        self._live_detail_fetched: int = 0
        self._detail_rate_limited: bool = False
        self._inter_brand_delay_seconds: float = max(0.0, float(inter_brand_delay_seconds))
        self._listing_jitter_range: tuple[float, float] = listing_jitter_range
        self._detail_jitter_range: tuple[float, float] = detail_jitter_range
        self._max_429_retries: int = max(0, int(max_429_retries))
        self._sleep: Callable[[float], None] = sleep or time.sleep
        self._api_origin: str = f"https://{self.spec.api_host}"
        self._web_origin: str = f"https://{self.spec.web_host}"
        self._cdn_origin: str = f"https://{self.spec.cdn_host}"

    def _sleep_respecting_budget(self, seconds: float) -> bool:
        """Bütçe elveriyorsa belirtilen süre kadar bekler; bütçe yetmiyorsa False döner."""
        if seconds <= 0:
            return True
        if not self.budget.can_start_request(estimated_seconds=seconds):
            return False
        self._sleep(seconds)
        return True

    def _apply_inter_brand_cooldown(self) -> None:
        """Önceki Trendyol markası (örn. trendyolmilla) yeni bittiyse kısa bekleme uygular."""
        global _LAST_LIVE_BRAND_SLUG, _LAST_LIVE_REQUEST_MONO
        if self.http._transport is not None:
            return
        if (
            _LAST_LIVE_BRAND_SLUG is not None
            and _LAST_LIVE_BRAND_SLUG != self.brand_config.slug
            and _LAST_LIVE_REQUEST_MONO > 0.0
            and self._inter_brand_delay_seconds > 0.0
        ):
            elapsed = max(0.0, time.monotonic() - _LAST_LIVE_REQUEST_MONO)
            remaining = self._inter_brand_delay_seconds - elapsed
            if remaining > 0.0:
                logger.info(
                    "Trendyol markalar arası hız sınırı beklemesi (%s -> %s): %.1f sn",
                    _LAST_LIVE_BRAND_SLUG,
                    self.brand_config.slug,
                    remaining,
                )
                self._sleep_respecting_budget(remaining)

    def _get_with_rate_limit(self, url: str, *, is_detail: bool = False) -> Any:
        """Canlı isteklerde kısa jitter ve tek katmanlı sınırlı HTTP 429 geri çekilmesi uygular."""
        global _LAST_LIVE_BRAND_SLUG, _LAST_LIVE_REQUEST_MONO
        is_live = self.http._transport is None
        min_budget_reserve = 45.0 if is_detail else 35.0

        if is_live and self.budget.remaining() > min_budget_reserve:
            lo, hi = self._detail_jitter_range if is_detail else self._listing_jitter_range
            if hi > 0:
                delay = random.uniform(max(0.0, lo), max(lo, hi))
                self._sleep_respecting_budget(delay)

        effective_max_429 = min(1, self._max_429_retries) if is_detail else self._max_429_retries
        attempt = 0
        transport_retries = 0
        while True:
            self.budget.ensure_budget()
            try:
                response = self.http.get(url)
            except httpx.TransportError:
                if is_detail or transport_retries >= 1:
                    raise
                transport_retries += 1
                if not self._sleep_respecting_budget(1.0):
                    raise
                continue

            if is_live:
                _LAST_LIVE_REQUEST_MONO = time.monotonic()
                _LAST_LIVE_BRAND_SLUG = self.brand_config.slug

            if response.status_code != 429:
                return response

            if attempt >= effective_max_429:
                return response

            if is_live and self.budget.remaining() < min_budget_reserve:
                return response

            retry_after = _parse_retry_after_seconds(response.headers.get("retry-after"))
            if is_detail:
                exp_wait = 1.0 + (random.uniform(0.1, 0.4) if is_live else 0.0)
                wait_sec = min(
                    max(exp_wait, retry_after) if retry_after is not None else exp_wait,
                    2.0,
                )
            else:
                exp_wait = 1.5 * (2**attempt) + (random.uniform(0.15, 0.5) if is_live else 0.0)
                wait_sec = min(
                    max(exp_wait, retry_after) if retry_after is not None else exp_wait,
                    8.0,
                )
            logger.warning(
                "Trendyol HTTP 429 (%s, detail=%s, deneme=%d/%d) — %.1f sn bekleniyor",
                self.brand_config.slug,
                is_detail,
                attempt + 1,
                effective_max_429,
                wait_sec,
            )
            if not self._sleep_respecting_budget(wait_sec):
                return response
            attempt += 1

    def _safe_allowed_url(
        self,
        raw_url: str | None,
        *,
        base_origin: str,
        fallback_path: str | None = None,
    ) -> str:
        if isinstance(raw_url, str) and raw_url.strip():
            candidate = raw_url.strip()
            if candidate.startswith("//"):
                candidate = f"https:{candidate}"
            elif candidate.startswith("/"):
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
        # Yeni SSR şeması: {"media": {"image": "https://cdn.dsmcdn.com/...", "images": [...]}}
        media = item.get("media")
        if isinstance(media, Mapping):
            m_img = media.get("image")
            if isinstance(m_img, str) and m_img.strip():
                resolved = self._safe_allowed_url(m_img, base_origin=self._cdn_origin)
                if resolved:
                    return resolved
            m_imgs = media.get("images")
            if isinstance(m_imgs, list):
                for img in m_imgs:
                    if isinstance(img, str) and img.strip():
                        resolved = self._safe_allowed_url(img, base_origin=self._cdn_origin)
                        if resolved:
                            return resolved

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
            # Yeni TrendyolMilla SSR fiyat yapısı: price.sanitizedPrice.{finalPrice, strikeThroughPrice}
            sanitized = price_obj.get("sanitizedPrice")
            if isinstance(sanitized, Mapping):
                fp = sanitized.get("finalPrice")
                if isinstance(fp, Mapping):
                    current_raw = fp.get("value") or fp.get("text")
                sp = sanitized.get("strikeThroughPrice") or sanitized.get("firstPrice")
                if isinstance(sp, Mapping):
                    list_raw = sp.get("value") or sp.get("text")

            if current_raw is None:
                current_raw = (
                    price_obj.get("discountedPrice")
                    or price_obj.get("sellingPrice")
                    or price_obj.get("current")
                    or price_obj.get("value")
                )
            if list_raw is None:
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
            elif isinstance(val, Mapping):
                # Yeni SSR liste öğesi: {"size": {"selectedLabel": "32"}}
                sz_obj = val.get("size")
                if isinstance(sz_obj, Mapping) and sz_obj.get("selectedLabel"):
                    raw_variants.append(
                        {"value": str(sz_obj["selectedLabel"]), "inStock": True}
                    )
                elif val.get("isOneSize") is True:
                    raw_variants.append({"value": "ONE SIZE", "inStock": True})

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

        raw_title = item.get("name") or item.get("title")
        brand_label = ""
        if isinstance(raw_title, Mapping):
            title = str(raw_title.get("name") or "").strip()
            brand_label = str(raw_title.get("brand") or "").strip()
        else:
            title = str(raw_title or "").strip()
        if not title:
            return None

        folded_brand = fold_turkish_text(brand_label)
        if folded_brand:
            if "home" in folded_brand or "kids" in folded_brand or "cocuk" in folded_brand:
                return None
            if self.spec.forced_gender == "women" and "man" in folded_brand.split():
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
        elif self.http._transport is None and product_url:
            detail_url = product_url
        else:
            detail_url = self.build_detail_url(external_id)

        raw_gender = item.get("gender")
        if isinstance(raw_gender, Mapping):
            raw_gender = raw_gender.get("name")
        raw_gender_str = str(raw_gender).strip() if raw_gender else ""
        if raw_gender_str and is_kids_product(gender=raw_gender_str):
            gender = raw_gender_str
        elif self.spec.forced_gender:
            gender = self.spec.forced_gender
        else:
            gender = raw_gender_str or section_gender

        raw_cat = item.get("category")
        if isinstance(raw_cat, Mapping):
            cat_name = str(raw_cat.get("name") or "").strip()
        else:
            cat_name = str(
                item.get("categoryHierarchy") or item.get("categoryName") or ""
            ).strip()
        category = cat_name or section_gender

        tags: list[str] = []
        if brand_label:
            tags.append(brand_label)
        for field in ("categoryName", "brand", "productGroupId"):
            val = item.get(field)
            if isinstance(val, Mapping):
                val = val.get("name")
            if isinstance(val, str) and val.strip() and val.strip() not in tags:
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
        self._apply_inter_brand_cooldown()
        self.http.warmup(self.brand_config.base_url)
        self._live_detail_fetched = 0
        self._detail_rate_limited = False

        is_live = self.http._transport is None
        section_paths = list(self.spec.section_paths)
        if is_live and self.brand_config.slug in LIVE_TRENDYOL_EXTRA_PATHS:
            section_paths = list(LIVE_TRENDYOL_EXTRA_PATHS[self.brand_config.slug]) + section_paths

        queue: deque[tuple[str, str, int]] = deque(
            (gender, urljoin(f"{self._api_origin}/", path.lstrip("/")), 1)
            for gender, path in section_paths
            if gender in ADULT_GENDERS
        )
        seen_ids: set[str] = set()
        visited_urls: set[str] = set()
        last_429_response: Any = None
        yielded_count = 0
        ssr_pagination_duplicated = False

        while queue:
            gender, page_url, page_num = queue.popleft()
            if page_url in visited_urls:
                continue
            visited_urls.add(page_url)

            if is_live and yielded_count > 0 and self.budget.remaining() < 35.0:
                logger.info(
                    "Trendyol liste bütçe rezervine ulaşıldı (%s, kalan=%.1f sn); %d indirimli ürün korunuyor.",
                    self.brand_config.slug,
                    self.budget.remaining(),
                    yielded_count,
                )
                self.mark_truncated("budget_reserve")
                break

            self.budget.ensure_budget()
            response = self._get_with_rate_limit(page_url, is_detail=False)
            if response.status_code == 429:
                last_429_response = response
                if seen_ids:
                    logger.warning(
                        "Trendyol liste isteği 429 hız sınırına ulaştı (%s); toplanan %d indirimli ürün korunuyor.",
                        self.brand_config.slug,
                        yielded_count,
                    )
                    self.mark_truncated("rate_limited_429")
                    break
                if queue:
                    logger.warning(
                        "Trendyol bölüm 429 döndü (%s, %s); sıradaki bölüm deneniyor.",
                        self.brand_config.slug,
                        gender,
                    )
                    continue
                response.raise_for_status()
            response.raise_for_status()

            content_type = response.headers.get("content-type", "").lower()
            body_text = response.text or ""
            is_html_ssr = not ("json" in content_type or body_text.lstrip().startswith(("{", "[")))
            if not is_html_ssr:
                payload = parse_json_response(response)
                raw_items, next_url = self._extract_listing_items(payload)
            else:
                raw_items = extract_trendyol_ssr_products(body_text)
                next_url = (
                    _set_pi_param(page_url, page_num + 1)
                    if (len(raw_items) >= 24 and not ssr_pagination_duplicated)
                    else None
                )

            raw_new_in_page = 0
            for raw_item in raw_items:
                candidate = self._build_candidate(raw_item, section_gender=gender)
                if candidate is None or candidate.external_id in seen_ids:
                    continue
                seen_ids.add(candidate.external_id)
                raw_new_in_page += 1
                if is_live and not self.is_qualifying_discounted_candidate(candidate):
                    continue
                yielded_count += 1
                yield candidate

            if is_live and is_html_ssr and page_num >= 2 and len(raw_items) >= 24 and raw_new_in_page == 0:
                # TrendyolMilla SSR HTML `pi=2` sayfalarında `pi=1` ile birebir aynı ürünleri döndürür;
                # boşuna tekrar istek atıp 429 hız sınırını tetiklememek için sonraki SSR pi>1'leri atla.
                ssr_pagination_duplicated = True

            if next_url and raw_new_in_page > 0 and not (is_html_ssr and ssr_pagination_duplicated):
                resolved_next = self._safe_allowed_url(next_url, base_origin=self._api_origin)
                if resolved_next and resolved_next not in visited_urls:
                    if page_num < self.max_pages_per_gender:
                        queue.append((gender, resolved_next, page_num + 1))
                    else:
                        self.mark_truncated("max_pages_per_gender")

        if not seen_ids and last_429_response is not None:
            last_429_response.raise_for_status()
        if is_live and yielded_count == 0 and seen_ids:
            self.mark_no_active_discounts()

    def enrich_product_detail(self, candidate: ProductCandidate) -> ProductCandidate:
        if self._detail_rate_limited:
            return candidate
        is_live = self.http._transport is None
        if is_live:
            if self._live_detail_fetched >= self._live_detail_cap:
                return candidate
            if self.budget.remaining() < 45.0:
                self._detail_rate_limited = True
                return candidate

        detail_url = candidate.detail_url or self.build_detail_url(candidate.external_id)
        try:
            response = self._get_with_rate_limit(detail_url, is_detail=True)
        except (httpx.HTTPError, BudgetExhaustedError) as exc:
            if not is_live:
                raise
            self._detail_rate_limited = True
            logger.warning(
                "Trendyol canlı detay isteği atlandı (%s, ürün=%s, %s); liste verisi korunuyor.",
                self.brand_config.slug,
                candidate.external_id,
                type(exc).__name__,
            )
            return candidate
        if is_live:
            self._live_detail_fetched += 1
        if response.status_code == 429 or (is_live and response.status_code == 403):
            self._detail_rate_limited = True
            logger.warning(
                "Trendyol detay isteği HTTP %d döndü (%s, ürün=%s); kalan ürünler liste verisiyle korunacak.",
                response.status_code,
                self.brand_config.slug,
                candidate.external_id,
            )
            return candidate
        if response.status_code == 404:
            return candidate
        response.raise_for_status()

        content_type = response.headers.get("content-type", "").lower()
        body_text = response.text or ""

        if "json" not in content_type and not body_text.lstrip().startswith(("{", "[")):
            raw_variants = extract_trendyol_detail_variants(body_text)
            if raw_variants:
                parsed_sizes = [
                    sz
                    for v in raw_variants
                    if (
                        sz := parse_trendyol_variant_entry(
                            v,
                            category_type=self.brand_config.category_type,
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
            if isinstance(payload.get("result"), Mapping):
                detail_node = payload["result"]
            elif isinstance(payload.get("product"), Mapping):
                detail_node = payload["product"]
            else:
                detail_node = payload
        if detail_node is None:
            return candidate

        detail_title = detail_node.get("name") or detail_node.get("title")
        if isinstance(detail_title, Mapping):
            detail_title = detail_title.get("name")
        if isinstance(detail_title, str) and detail_title.strip():
            candidate.title = detail_title.strip()

        raw_gender = detail_node.get("gender")
        if isinstance(raw_gender, Mapping):
            raw_gender = raw_gender.get("name")
        if isinstance(raw_gender, str) and raw_gender.strip():
            cleaned_gender = raw_gender.strip()
            if is_kids_product(gender=cleaned_gender):
                candidate.gender = cleaned_gender
            elif self.spec.forced_gender:
                candidate.gender = self.spec.forced_gender
            elif normalize_gender(cleaned_gender) in ADULT_GENDERS:
                candidate.gender = cleaned_gender
        elif self.spec.forced_gender:
            candidate.gender = self.spec.forced_gender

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
