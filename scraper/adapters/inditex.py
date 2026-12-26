"""Inditex (Grup 1) ortak API istemcisi ve 5 marka adaptörü.

Desteklenen markalar (`config/brands.json` -> `group == "inditex"`):
- `zara` (Zara — Ajax katalog/detay uç noktaları)
- `pullandbear` (Pull&Bear — ITXREST v2/v3 katalog/detay uç noktaları)
- `bershka` (Bershka — ITXREST v2/v3 katalog/detay uç noktaları)
- `lefties` (Lefties — ITXREST v2/v3 katalog/detay uç noktaları, TR storeId=94009021 / catalogId=90009051)
- `massimodutti` (Massimo Dutti — ITXREST v2/v3 katalog/detay uç noktaları)

Güvenlik ve performans garantileri:
- Tüm HTTP çağrıları yalnızca `self.http` (`SafeHttpClient`, `curl_cffi` Chrome TLS taklitli)
  üzerinden, ilgili markanın `config/brands.json` içindeki `allowed_domains` alan adlarına ve
  `https://` şemasıyla yapılır.
- Çocuk/bebek/junior kategori dalları kategori ağacı aşamasında elenir; yetişkin kategorisi
  içine sızabilecek çocuk ürünleri ayrıca `BaseScraper` -> `is_kids_product()` katmanında elenir.
- Kategori ve detay istekleri `interleave_by_gender()` ile yetişkin cinsiyetler (`men`, `women`,
  `unisex`) arasında dengeli yürütülür ve 210 sn yumuşak zaman bütçesine uyar.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import logging
import re
from typing import Any
from urllib.parse import parse_qsl, quote, urlencode, urljoin, urlsplit, urlunsplit

import httpx

from scraper.base import BaseScraper
from scraper.budget import BudgetExhaustedError
from scraper.config import BrandConfig
from scraper.http_client import SSRFBlockedError, parse_json_response

logger = logging.getLogger("indirim_radari.inditex")
from scraper.models import ADULT_GENDERS, ProductCandidate, SizeStock
from scraper.normalization import (
    canonicalize_dedupe_title,
    canonicalize_product_url,
    fold_turkish_text,
    interleave_by_gender,
    is_kids_product,
    normalize_gender,
    normalize_size_stock,
    parse_price,
)

_DIGITS_ONLY_RE = re.compile(r"^\d+$")
_ITX_LOOK_CODE_URL_RE = re.compile(r"-l(\d{6,})(?:[./?#]|$)", re.IGNORECASE)
_INDITEX_SWATCH_ORIG_RE = re.compile(r"^r\d*$", re.IGNORECASE)
_INDITEX_SWATCH_URL_RE = re.compile(
    r"(?:swatch|/color[_-][^/]*\.(?:jpe?g|png|webp)|[-_]r\.(?:jpe?g|png|webp)(?:\?|$)|_3_1\.(?:jpe?g|png|webp)(?:\?|$))",
    re.IGNORECASE,
)
_INDITEX_VIDEO_URL_RE = re.compile(r"\.(?:mp4|webm|m3u8|mov)(?:\?|$)", re.IGNORECASE)
_INDITEX_CUTOUT_URL_RE = re.compile(r"[-_]c\.png(?:\?|$)", re.IGNORECASE)
_INDITEX_PRIMARY_ORIG_RE = re.compile(r"^(?:p|e|o|a|b|m|k)\d*", re.IGNORECASE)
_NON_APPAREL_SECTIONS: frozenset[str] = frozenset({
    "home",
    "zara home",
    "beauty",
    "perfumes",
    "fragrance",
    "cosmetics",
    "giftcard",
    "gift card",
    "hediye karti",
    "card",
    "divider",
    "new column",
    "footer",
    "espacio",
    "help",
    "yardim",
    "newsletter",
    "mmbrs",
    "digital fitting room",
    "test studio man",
    "studio pruebas man",
    "landing grids",
    "panners",
    "special projects",
    "ozel projeler",
    "bershka music",
    "massimo dutti world",
    "out of core",
    "by influencers",
    "editorial",
    "editoryal",
    "stories",
    "lookbook",
    "info",
    "join life",
    "the selection",
    "leather issue",
    "exclusive collection",
    "ozel gardrop",
    "the gift edit",
    "gift edit",
    "total look",
    "party",
    "parti",
    "party series",
    "special edition",
    "collaborations",
    "lisansli",
    "sizin icin sectiklerimiz",
    "one cikanlar",
    "sokak stili",
    "kurk zamani",
    "kayak koleksiyonu",
    "evening edition",
    "anime",
    "music",
    "spider-man",
    "juicy couture x bershka",
    "bershka active",
    "the new",
    "new in",
    "men's new in",
    "women's new in",
})

_APPAREL_PRIORITY_TOKENS: tuple[str, ...] = (
    "tumunu",
    "hepsini",
    "view all",
    "indirim",
    "sale",
    "giyim",
    "ceket",
    "mont",
    "kaban",
    "pantolon",
    "jean",
    "kot",
    "tisort",
    "t-shirt",
    "gomlek",
    "kazak",
    "sweatshirt",
    "triko",
    "elbise",
    "etek",
    "bluz",
    "hirka",
    "ayakkabi",
    "canta",
    "yeni urunler",
)
_KIDS_SECTION_TOKENS: frozenset[str] = frozenset({
    "kid",
    "kids",
    "child",
    "children",
    "cocuk",
    "cocuklar",
    "bebek",
    "bebekler",
    "baby",
    "babies",
    "bebe",
    "bebes",
    "nino",
    "ninos",
    "nina",
    "ninas",
    "infantil",
    "infantiles",
    "mini",
    "zara mini",
    "boy",
    "boys",
    "girl",
    "girls",
    "kiz",
    "kizlar",
    "teen",
    "teens",
    "junior",
    "juniors",
    "newborn",
    "yenidogan",
    "infant",
    "toddler",
})

_INDITEX_AVAILABILITY_MAP: dict[str, str] = {
    "in_stock": "in_stock",
    "instock": "in_stock",
    "available": "in_stock",
    "low_on_stock": "critical",
    "low_stock": "critical",
    "few_items_left": "critical",
    "last_units": "critical",
    "last_items": "critical",
    "critical": "critical",
    "out_of_stock": "out_of_stock",
    "outofstock": "out_of_stock",
    "back_soon": "out_of_stock",
    "coming_soon": "out_of_stock",
    "sold_out": "out_of_stock",
    "unavailable": "out_of_stock",
    "unknown": "unknown",
}


@dataclass(frozen=True)
class InditexBrandSpec:
    """Her Inditex markası için Türkiye (TR) mağaza ve API yapılandırması."""

    slug: str
    api_mode: str  # "zara_ajax" | "itxrest"
    static_host: str
    locale_prefix: str = "/tr/tr"
    store_id: str | None = None
    catalog_id: str | None = None
    language_id: str = "-43"
    currency: str = "TRY"
    price_in_minor_units: bool = True
    warmup_base: bool = False


@dataclass(frozen=True)
class InditexCategoryTarget:
    """Tarama için seçilmiş yetişkin Inditex kategori hedefi."""

    category_id: str
    name: str
    gender: str
    section_path: str


INDITEX_BRAND_SPECS: dict[str, InditexBrandSpec] = {
    "zara": InditexBrandSpec(
        slug="zara",
        api_mode="zara_ajax",
        static_host="static.zara.net",
        locale_prefix="/tr/tr",
    ),
    "pullandbear": InditexBrandSpec(
        slug="pullandbear",
        api_mode="itxrest",
        static_host="static.pullandbear.net",
        locale_prefix="/tr",
        store_id="25009521",
        catalog_id="20309457",
        language_id="-43",
    ),
    "bershka": InditexBrandSpec(
        slug="bershka",
        api_mode="itxrest",
        static_host="static.bershka.net",
        locale_prefix="/tr",
        store_id="44109521",
        catalog_id="40259537",
        language_id="-43",
        # Bershka /tr/ HTML sayfası Akamai interstitial döndürürken ITXREST API doğrudan açıktır.
        warmup_base=False,
    ),
    "lefties": InditexBrandSpec(
        slug="lefties",
        api_mode="itxrest",
        static_host="static.lefties.com",
        locale_prefix="/tr",
        store_id="94009021",
        catalog_id="90009051",
        language_id="-43",
        # Lefties /tr/ HTML sayfası Akamai interstitial döndürürken ITXREST API doğrudan açıktır.
        warmup_base=False,
    ),
    "massimodutti": InditexBrandSpec(
        slug="massimodutti",
        api_mode="itxrest",
        static_host="static.massimodutti.net",
        locale_prefix="/tr",
        store_id="35009521",
        catalog_id="30359528",
        language_id="-43",
    ),
}


def parse_inditex_price(value: Any, *, minor_units: bool = True) -> Decimal | None:
    """Inditex fiyatlarını (kuruş tam sayısı veya ondalıklı metin) pozitif `Decimal`'a çevirir."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, Decimal):
        return parse_price(value)
    if isinstance(value, int):
        if value <= 0:
            return None
        if minor_units:
            return (Decimal(value) / Decimal("100")).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )
        return parse_price(value)
    if isinstance(value, float):
        return parse_price(value)
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return None
        if minor_units and _DIGITS_ONLY_RE.fullmatch(stripped):
            try:
                raw_int = int(stripped)
            except ValueError:
                return None
            if raw_int <= 0:
                return None
            return (Decimal(raw_int) / Decimal("100")).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )
        try:
            return parse_price(stripped)
        except InvalidOperation:
            return None
    return None


def parse_inditex_size_entry(
    entry: Mapping[str, Any],
    *,
    category_type: str = "clothing",
    critical_threshold: int = 3,
) -> SizeStock | None:
    """Tek bir Inditex beden nesnesini Faz 2 uyumlu `SizeStock` kaydına dönüştürür."""
    raw_label = (
        entry.get("name")
        or entry.get("size")
        or entry.get("label")
        or entry.get("description")
    )
    if not raw_label or not str(raw_label).strip():
        return None

    raw_avail = entry.get("availability")
    if raw_avail is None:
        raw_avail = entry.get("status")
    if raw_avail is None:
        raw_avail = entry.get("state")

    mapped_status: str | None = None
    if isinstance(raw_avail, str) and raw_avail.strip():
        key = fold_turkish_text(raw_avail).strip().replace("-", "_").replace(" ", "_")
        mapped_status = _INDITEX_AVAILABILITY_MAP.get(key)
    elif isinstance(entry.get("isBuyable"), bool):
        mapped_status = "in_stock" if entry["isBuyable"] else "out_of_stock"

    raw_qty = entry.get("stock")
    if raw_qty is None:
        raw_qty = entry.get("qty")
    if raw_qty is None:
        raw_qty = entry.get("quantity")
    if raw_qty is None:
        raw_qty = entry.get("units")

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


def _is_skipped_category_node(
    name: str,
    *,
    name_en: str | None = None,
    section_name: str | None = None,
    key: str | None = None,
    url: str | None = None,
) -> bool:
    """Çocuk/bebek/mini veya giyim-dışı ev/kozmetik/footer/divider dallarını eler."""
    for raw in (name, name_en, section_name, key):
        if not raw:
            continue
        folded = fold_turkish_text(str(raw)).strip()
        if not folded:
            continue
        # Yalnızca tire/noktalama içeren yer tutucu düğümleri (örn. Lefties "-") atla.
        if not any(ch.isalnum() for ch in folded):
            return True
        if folded in _KIDS_SECTION_TOKENS or folded in _NON_APPAREL_SECTIONS:
            return True
        if (
            "divider" in folded
            or "new column" in folded
            or "footer" in folded
            or "editorial" in folded
            or "editoryal" in folded
        ):
            return True
        tokens = {tok for tok in re.split(r"[\s/,_\-|]+", folded) if tok}
        if tokens & _KIDS_SECTION_TOKENS:
            return True

    return is_kids_product(
        name or (name_en or ""),
        category=section_name or key,
        url=url,
        gender=section_name,
    )


_SALE_CATEGORY_TOKENS: tuple[str, ...] = (
    "ozel fiyat",
    "special price",
    "special offer",
    "ozel teklif",
    "indirim",
    "sale",
    "promosyon",
    "promotion",
    "firsat",
    "kampanya",
    "outlet",
    "rebaja",
    "son sans",
    "last chance",
    "mid season",
    "varan",
    "%50",
    "%40",
    "%30",
    "%20",
)
_MULTI_BUY_EXCLUDE_TOKENS: tuple[str, ...] = (
    "karistir ve eslestir",
    "mix & match",
    "mix and match",
)


def _is_sale_category_target(target: InditexCategoryTarget) -> bool:
    """Hedef kategorinin gerçek mağaza indirimi / Special Prices / Promotions dalı olup olmadığını kontrol eder."""
    combined = fold_turkish_text(f"{target.name} {target.section_path}")
    if any(excl in combined for excl in _MULTI_BUY_EXCLUDE_TOKENS):
        return False
    return any(tok in combined for tok in _SALE_CATEGORY_TOKENS)


def _sale_category_priority_key(target: InditexCategoryTarget) -> tuple[int, int]:
    """Özel Fiyatlar / Special Prices / Promotions / Hepsi dallarını en öne alır."""
    folded_name = fold_turkish_text(target.name)
    folded_path = fold_turkish_text(target.section_path)
    if any(tok in folded_name for tok in ("ozel fiyat", "special price", "promosyon", "promotion")):
        return (0, len(target.section_path))
    if any(tok in folded_name for tok in ("hepsi", "tumunu", "view all", "indirim", "sale")):
        return (1, len(target.section_path))
    if any(tok in folded_path for tok in ("ozel fiyat", "special price", "promosyon", "promotion")):
        return (2, len(target.section_path))
    return (3, len(target.section_path))


def _category_priority_key(target: InditexCategoryTarget) -> tuple[int, int]:
    """Geniş yetişkin giyim/indirim kategorilerini küçük editoryal alt dalların önüne alır."""
    folded_name = fold_turkish_text(target.name)
    folded_path = fold_turkish_text(target.section_path)
    # "Tümünü gör / Hepsini gör / View all" veya indirim düğümleri en yüksek öncelikte
    if any(tok in folded_name for tok in ("tumunu", "hepsini", "view all", "indirim", "sale")):
        return (0, len(target.section_path))
    if any(tok in folded_name for tok in _APPAREL_PRIORITY_TOKENS):
        return (1, len(target.section_path))
    if any(tok in folded_path for tok in _APPAREL_PRIORITY_TOKENS):
        return (2, len(target.section_path))
    return (3, len(target.section_path))


def _extract_adult_categories_with_truncation(
    payload: Any,
    *,
    max_per_gender: int = 8,
) -> tuple[list[InditexCategoryTarget], bool]:
    """Yetişkin kategorileri ve `max_per_gender` kırpması olup olmadığını döndürür."""
    if isinstance(payload, Mapping):
        roots = payload.get("categories") or payload.get("data") or []
    elif isinstance(payload, list):
        roots = payload
    else:
        roots = []

    if not isinstance(roots, list):
        return [], False

    by_gender: dict[str, list[InditexCategoryTarget]] = {g: [] for g in ADULT_GENDERS}
    seen_ids: set[str] = set()
    truncated = False

    def _walk(
        nodes: Sequence[Any],
        inherited_gender: str | None,
        path_parts: tuple[str, ...],
    ) -> None:
        nonlocal truncated
        for node in nodes:
            if not isinstance(node, Mapping):
                continue

            name = str(node.get("name") or "").strip()
            name_en = str(node.get("nameEn") or "").strip() or None
            section_name = str(node.get("sectionName") or "").strip() or None
            key = str(node.get("key") or "").strip() or None
            category_url = str(node.get("categoryUrl") or "").strip() or None
            if not category_url and isinstance(node.get("seo"), Mapping):
                seo_kw = node["seo"].get("keyword")
                if seo_kw:
                    category_url = f"/{seo_kw}"

            if _is_skipped_category_node(
                name,
                name_en=name_en,
                section_name=section_name,
                key=key,
                url=category_url,
            ):
                continue

            if inherited_gender in ("men", "women"):
                # Üst dalda kesinleşmiş ERKEK/KADIN cinsiyetini alt başlık adlarındaki yanıltıcı
                # kelimelerle (örn. "Spider-Man") bozma; yalnızca açık section_name farklıysa güncelle.
                section_gender = (
                    normalize_gender(section_name, default=None) if section_name else None
                )
                resolved_gender = (
                    section_gender if section_gender in ADULT_GENDERS else inherited_gender
                )
            else:
                resolved_gender = normalize_gender(
                    section_name or name_en,
                    category=name or name_en or key,
                    url=category_url,
                    default=inherited_gender,
                )
                if resolved_gender not in ADULT_GENDERS:
                    resolved_gender = inherited_gender

            next_path = (*path_parts, name) if name else path_parts
            raw_sub = node.get("subcategories")
            subcategories = raw_sub if isinstance(raw_sub, list) else []

            if subcategories:
                _walk(subcategories, resolved_gender, next_path)
                if not node.get("hasProducts") and not node.get("isProductCategory"):
                    continue

            if not name and not name_en:
                continue

            view_cat_id = node.get("viewCategoryId")
            raw_id = (
                view_cat_id
                if (isinstance(view_cat_id, int) and view_cat_id > 0)
                else (node.get("redirectCategoryId") or node.get("id"))
            )
            if raw_id is None or resolved_gender not in ADULT_GENDERS:
                continue

            cat_id = str(raw_id).strip()
            if not cat_id or cat_id == "0" or cat_id in seen_ids:
                continue

            bucket = by_gender[resolved_gender]
            if max_per_gender > 0 and len(bucket) >= max_per_gender:
                truncated = True
                continue

            seen_ids.add(cat_id)
            bucket.append(
                InditexCategoryTarget(
                    category_id=cat_id,
                    name=name or name_en or cat_id,
                    gender=resolved_gender,
                    section_path=" / ".join(next_path) if next_path else resolved_gender,
                )
            )

    _walk(roots, None, ())
    return interleave_by_gender(by_gender), truncated


def extract_adult_categories(
    payload: Any,
    *,
    max_per_gender: int = 8,
) -> list[InditexCategoryTarget]:
    """Inditex kategori ağacından yalnız yetişkin (`men|women|unisex`) hedefleri çıkarır."""
    targets, _ = _extract_adult_categories_with_truncation(
        payload,
        max_per_gender=max_per_gender,
    )
    return targets


class InditexBaseScraper(BaseScraper):
    """Inditex (Grup 1) markaları için ortak `BaseScraper` tabanı."""

    BRAND_SLUG: str = ""

    def __init__(
        self,
        brand_config: BrandConfig,
        *,
        spec: InditexBrandSpec | None = None,
        max_categories_per_gender: int = 8,
        itx_batch_size: int = 30,
        live_max_categories_with_products: int = 12,
        live_max_ids_per_category: int = 240,
        live_max_candidates: int = 600,
        **kwargs: Any,
    ) -> None:
        super().__init__(brand_config, **kwargs)
        resolved_spec = spec or INDITEX_BRAND_SPECS.get(brand_config.slug)
        if resolved_spec is None:
            raise ValueError(f"Inditex marka yapılandırması bulunamadı: {brand_config.slug!r}")
        self.spec: InditexBrandSpec = resolved_spec
        self.max_categories_per_gender: int = max(1, int(max_categories_per_gender))
        self.itx_batch_size: int = max(1, int(itx_batch_size))
        self._live_max_cats_per_gender: int = max(1, int(live_max_categories_with_products))
        self._live_max_ids_per_category: int = max(10, int(live_max_ids_per_category))
        self._live_max_candidates: int = max(50, int(live_max_candidates))
        self._zara_pdp_cache: dict[str, Any] = {}

        parsed_base = urlsplit(brand_config.base_url)
        self._origin: str = f"https://{parsed_base.hostname}"

    # --- URL oluşturucular (tümü yalnız brand_config.allowed_domains üzerinde) ---

    def build_categories_url(self) -> str:
        if self.spec.api_mode == "zara_ajax":
            return f"{self._origin}{self.spec.locale_prefix}/categories?ajax=true"
        return (
            f"{self._origin}/itxrest/2/catalog/store/"
            f"{self.spec.store_id}/{self.spec.catalog_id}/category"
            f"?languageId={self.spec.language_id}&typeCatalog=1&appId=1"
        )

    def build_category_products_url(self, category_id: str) -> str:
        safe_id = quote(str(category_id).strip(), safe="")
        if self.spec.api_mode == "zara_ajax":
            return f"{self._origin}{self.spec.locale_prefix}/category/{safe_id}/products?ajax=true"
        show_products = (
            "false"
            if (self.spec.slug == "bershka" and self.http._transport is None)
            else "true"
        )
        return (
            f"{self._origin}/itxrest/3/catalog/store/"
            f"{self.spec.store_id}/{self.spec.catalog_id}/category/{safe_id}/product"
            f"?languageId={self.spec.language_id}&showProducts={show_products}&appId=1"
        )

    def build_product_detail_url(self, external_id: str) -> str:
        safe_id = quote(str(external_id).strip(), safe="")
        if self.spec.api_mode == "zara_ajax":
            return f"{self._origin}{self.spec.locale_prefix}/products-details?productIds={safe_id}&ajax=true"
        return (
            f"{self._origin}/itxrest/3/catalog/store/"
            f"{self.spec.store_id}/{self.spec.catalog_id}/productsArray"
            f"?languageId={self.spec.language_id}&productIds={safe_id}&appId=1"
        )

    def build_products_array_url(self, product_ids: Sequence[str]) -> str:
        joined = ",".join(quote(str(pid).strip(), safe="") for pid in product_ids if str(pid).strip())
        return (
            f"{self._origin}/itxrest/3/catalog/store/"
            f"{self.spec.store_id}/{self.spec.catalog_id}/productsArray"
            f"?languageId={self.spec.language_id}&productIds={joined}&appId=1"
        )

    def _safe_allowed_url(self, raw_url: str | None, *, fallback_path: str | None = None) -> str:
        """Harici/güvensiz URL'leri eler; yalnız markanın `allowed_domains` + `https://` URL'ini döner."""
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

    def _is_swatch_or_non_photo(self, media: Mapping[str, Any], resolved_url: str) -> bool:
        """Inditex renk kartelası (`-r.jpg`, `orig=r1`, `COLOR_*`, `swatch`) ve video öğelerini eler."""
        if _INDITEX_VIDEO_URL_RE.search(resolved_url):
            return True
        if _INDITEX_SWATCH_URL_RE.search(resolved_url):
            return True

        fmt = media.get("format")
        if fmt is not None and str(fmt).strip() not in ("", "1"):
            return True

        kind = str(media.get("kind") or "").strip().lower()
        if "swatch" in kind or "video" in kind:
            return True

        media_type = str(media.get("type") or "").strip().lower()
        if "swatch" in media_type or "video" in media_type:
            return True

        extra = media.get("extraInfo")
        if isinstance(extra, Mapping):
            ex_type = str(extra.get("type") or "").strip().lower()
            if "swatch" in ex_type or "video" in ex_type:
                return True
            orig_name = str(extra.get("originalName") or "").strip()
            if orig_name and _INDITEX_SWATCH_ORIG_RE.match(orig_name):
                return True

        raw_name = str(media.get("name") or "").strip()
        if raw_name and _INDITEX_SWATCH_ORIG_RE.match(raw_name):
            return True

        for dim_key in ("width", "height"):
            dim_val = media.get(dim_key)
            if isinstance(dim_val, (int, float)) and 0 < dim_val < 180:
                return True

        return False

    def _score_media_candidate(self, media: Mapping[str, Any], resolved_url: str, order_idx: int) -> tuple[int, int]:
        """Gerçek yüksek çözünürlüklü tam boy / stüdyo ürün fotoğrafını önceliklendirir."""
        clazz = media.get("clazz")
        kind = str(media.get("kind") or "").strip().lower()
        extra = media.get("extraInfo")
        orig_name = str(extra.get("originalName") or "").strip() if isinstance(extra, Mapping) else ""
        is_cutout = bool(_INDITEX_CUTOUT_URL_RE.search(resolved_url)) or clazz in (5, "5")

        if not is_cutout and (clazz in (1, "1") or kind == "full"):
            if orig_name and _INDITEX_PRIMARY_ORIG_RE.match(orig_name):
                return (0, order_idx)
            return (1, order_idx)
        if not is_cutout and clazz in (None, 2, "2"):
            return (2, order_idx)
        return (3, order_idx)

    def _try_media_url(self, media: Mapping[str, Any]) -> str | None:
        extra = media.get("extraInfo")
        if isinstance(extra, Mapping):
            for key in ("deliveryUrl", "oDeliveryUrl", "url"):
                raw = extra.get(key)
                if isinstance(raw, str) and raw.strip().startswith("https://"):
                    cand = raw.strip().replace("{width}", "750")
                    if self._is_swatch_or_non_photo(media, cand):
                        return None
                    try:
                        return self.http.validate_url(cand)
                    except SSRFBlockedError:
                        pass

        raw = media.get("url")
        if isinstance(raw, str) and raw.strip():
            candidate = raw.strip().replace("{width}", "750")
            if candidate.startswith("https://"):
                if self._is_swatch_or_non_photo(media, candidate):
                    return None
                try:
                    return self.http.validate_url(candidate)
                except SSRFBlockedError:
                    pass
            elif candidate.startswith("/") and len(candidate) > 8 and "." in candidate:
                full_cand = f"https://{self.spec.static_host}{candidate}"
                if self._is_swatch_or_non_photo(media, full_cand):
                    return None
                try:
                    return self.http.validate_url(full_cand)
                except SSRFBlockedError:
                    pass

        path = media.get("path")
        name = media.get("name")
        if isinstance(path, str) and isinstance(name, str) and path.strip() and name.strip():
            candidate = f"https://{self.spec.static_host}{path.strip()}/{name.strip()}.jpg"
            if self._is_swatch_or_non_photo(media, candidate):
                return None
            try:
                return self.http.validate_url(candidate)
            except SSRFBlockedError:
                pass
        return None

    def _resolve_image_url(self, node: Mapping[str, Any]) -> str | None:
        """Inditex `xmedia` (Zara ve ITXREST v3 `xmediaItems`) içinden swatch olmayan tam boy ürün görselini seçer."""
        direct = node.get("imageUrl") or node.get("image_url") or node.get("image")
        if isinstance(direct, str) and direct.strip():
            url = direct.strip()
            if url.startswith("/"):
                url = f"https://{self.spec.static_host}{url}"
            if not _INDITEX_SWATCH_URL_RE.search(url) and not _INDITEX_VIDEO_URL_RE.search(url):
                try:
                    return self.http.validate_url(url)
                except SSRFBlockedError:
                    return None

        xmedia_sources: list[Mapping[str, Any]] = []

        def _collect_xmedia(raw_xmedia: Any) -> None:
            if not isinstance(raw_xmedia, list):
                return
            for entry in raw_xmedia:
                if not isinstance(entry, Mapping):
                    continue
                # ITXREST v3: xmedia[i].xmediaItems[j].medias[k]
                xm_items = entry.get("xmediaItems")
                if isinstance(xm_items, list):
                    for xm_item in xm_items:
                        if not isinstance(xm_item, Mapping):
                            continue
                        medias = xm_item.get("medias")
                        if isinstance(medias, list):
                            for m in medias:
                                if isinstance(m, Mapping):
                                    xmedia_sources.append(m)
                else:
                    xmedia_sources.append(entry)

        _collect_xmedia(node.get("xmedia"))
        detail = node.get("detail")
        if isinstance(detail, Mapping):
            _collect_xmedia(detail.get("xmedia"))
            colors = detail.get("colors")
            if isinstance(colors, list):
                for color in colors:
                    if not isinstance(color, Mapping):
                        continue
                    _collect_xmedia(color.get("xmedia"))
                    img = color.get("image")
                    if isinstance(img, Mapping) and img.get("url"):
                        xmedia_sources.append(img)

        best_url: str | None = None
        best_score: tuple[int, int] | None = None
        for idx, media in enumerate(xmedia_sources):
            resolved = self._try_media_url(media)
            if not resolved:
                continue
            score = self._score_media_candidate(media, resolved, idx)
            if best_score is None or score < best_score:
                best_score = score
                best_url = resolved
                if score[0] == 0:
                    break
        return best_url

    def _extract_product_url(self, item: Mapping[str, Any], external_id: str) -> str:
        raw_url = item.get("productUrl") or item.get("product_url") or item.get("url")
        if isinstance(raw_url, str) and raw_url.strip():
            cleaned = raw_url.strip()
            if not cleaned.startswith(("http://", "https://", "/")):
                cleaned = f"{self.spec.locale_prefix}/{cleaned.lstrip('/')}"
            resolved = self._safe_allowed_url(cleaned)
            if resolved:
                return resolved

        seo = item.get("seo")
        if isinstance(seo, Mapping):
            keyword = str(seo.get("keyword") or "").strip().strip("/")
            seo_pid = str(seo.get("seoProductId") or external_id).strip()
            if keyword and seo_pid:
                path = f"{self.spec.locale_prefix}/{keyword}-p{seo_pid}.html"
                return self._safe_allowed_url(path)

        return self._safe_allowed_url(f"{self.spec.locale_prefix}/p{external_id}.html")

    def _extract_prices_and_sizes(
        self,
        item: Mapping[str, Any],
    ) -> tuple[Decimal | None, Decimal | None, list[SizeStock]]:
        """Ürün (veya `bundleProductSummaries`) içinden fiyatlar ve beden stoklarını çıkarır."""
        minor = self.spec.price_in_minor_units
        current_price = parse_inditex_price(item.get("price"), minor_units=minor)
        list_price = parse_inditex_price(
            item.get("oldPrice") or item.get("compareAtPrice") or item.get("listPrice"),
            minor_units=minor,
        )

        raw_size_dicts: list[Mapping[str, Any]] = []
        size_prices: list[Decimal] = []
        size_old_prices: list[Decimal] = []

        def _collect_from_product_node(node: Mapping[str, Any]) -> None:
            nonlocal current_price, list_price
            if current_price is None:
                current_price = parse_inditex_price(node.get("price"), minor_units=minor)
            if list_price is None:
                list_price = parse_inditex_price(
                    node.get("oldPrice") or node.get("compareAtPrice") or node.get("listPrice"),
                    minor_units=minor,
                )

            if isinstance(node.get("sizes"), list):
                for sz in node["sizes"]:
                    if isinstance(sz, Mapping):
                        raw_size_dicts.append(sz)

            detail = node.get("detail")
            if isinstance(detail, Mapping):
                colors = detail.get("colors")
                if isinstance(colors, list):
                    for color in colors:
                        if not isinstance(color, Mapping):
                            continue
                        if current_price is None:
                            current_price = parse_inditex_price(color.get("price"), minor_units=minor)
                        if list_price is None:
                            list_price = parse_inditex_price(
                                color.get("oldPrice")
                                or color.get("compareAtPrice")
                                or color.get("listPrice"),
                                minor_units=minor,
                            )
                        if isinstance(color.get("sizes"), list):
                            for sz in color["sizes"]:
                                if isinstance(sz, Mapping):
                                    raw_size_dicts.append(sz)

        _collect_from_product_node(item)
        bundles = item.get("bundleProductSummaries")
        if isinstance(bundles, list):
            for bundle in bundles:
                if isinstance(bundle, Mapping):
                    _collect_from_product_node(bundle)

        parsed_sizes: list[SizeStock] = []
        for sz in raw_size_dicts:
            sz_price = parse_inditex_price(sz.get("price"), minor_units=minor)
            if sz_price is not None:
                size_prices.append(sz_price)
            sz_old = parse_inditex_price(
                sz.get("oldPrice") or sz.get("compareAtPrice"),
                minor_units=minor,
            )
            if sz_old is not None:
                size_old_prices.append(sz_old)

            parsed = parse_inditex_size_entry(
                sz,
                category_type=self.brand_config.category_type,
                critical_threshold=self.critical_stock_threshold,
            )
            if parsed is not None:
                parsed_sizes.append(parsed)

        if current_price is None and size_prices:
            current_price = min(size_prices)
        if list_price is None and size_old_prices:
            list_price = max(size_old_prices)

        return current_price, list_price, parsed_sizes

    def _resolve_canonical_external_id(
        self,
        raw_external_id: str,
        product_url: str,
    ) -> str:
        """ITXREST ürünlerinde kategoriye göre değişen `ccId` yerine kararlı `-l{kod}` ürün kimliğini kullanır."""
        if self.spec.api_mode == "itxrest" and product_url:
            match = _ITX_LOOK_CODE_URL_RE.search(product_url)
            if match:
                look_digits = match.group(1)
                if raw_external_id.isdigit() and int(raw_external_id) == int(look_digits):
                    return raw_external_id
                return f"l{look_digits}"
        return raw_external_id

    @staticmethod
    def _extract_primary_color_id(item: Mapping[str, Any]) -> str | None:
        detail = item.get("detail")
        if isinstance(detail, Mapping):
            colors = detail.get("colors")
            if isinstance(colors, list):
                for color in colors:
                    if isinstance(color, Mapping) and color.get("id") is not None:
                        cid = str(color["id"]).strip()
                        if cid:
                            return cid
        return None

    @staticmethod
    def _append_ajax_query(url: str) -> str:
        parts = urlsplit(url)
        query_items = dict(parse_qsl(parts.query, keep_blank_values=True))
        query_items["ajax"] = "true"
        return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query_items), ""))

    def _extract_zara_pdp_color_data(
        self,
        payload: Any,
        *,
        external_id: str,
        color_id: str | None = None,
    ) -> tuple[Decimal | None, Decimal | None, list[SizeStock]]:
        """Zara `{product_url}?ajax=true` yanıtından yalnızca eşleşen rengin beden ve fiyatlarını çıkarır."""
        if not isinstance(payload, Mapping):
            return None, None, []

        product_node = payload.get("product")
        if not isinstance(product_node, Mapping):
            product_node = payload

        detail = product_node.get("detail")
        colors = detail.get("colors") if isinstance(detail, Mapping) else None
        if not isinstance(colors, list) or not colors:
            return self._extract_prices_and_sizes(product_node)

        selected_color: Mapping[str, Any] | None = None
        # 1. Önce birebir productId eşleşmesi
        for color in colors:
            if not isinstance(color, Mapping):
                continue
            if str(color.get("productId") or "").strip() == external_id:
                selected_color = color
                break
        # 2. Sonra liste öğesindeki renk kimliği (`detail.colors[0].id`)
        if selected_color is None and color_id:
            for color in colors:
                if not isinstance(color, Mapping):
                    continue
                if str(color.get("id") or "").strip() == color_id:
                    selected_color = color
                    break
        # 3. Yedek: indirimli ve bedenli ilk renk, yoksa bedenli ilk renk
        if selected_color is None:
            for color in colors:
                if (
                    isinstance(color, Mapping)
                    and isinstance(color.get("sizes"), list)
                    and color["sizes"]
                    and color.get("oldPrice")
                ):
                    selected_color = color
                    break
        if selected_color is None:
            for color in colors:
                if (
                    isinstance(color, Mapping)
                    and isinstance(color.get("sizes"), list)
                    and color["sizes"]
                ):
                    selected_color = color
                    break

        if selected_color is None:
            return None, None, []

        return self._extract_prices_and_sizes({"detail": {"colors": [selected_color]}})

    def _build_candidate_from_raw(
        self,
        item: Mapping[str, Any],
        *,
        category_target: InditexCategoryTarget,
    ) -> ProductCandidate | None:
        raw_id = item.get("id") or item.get("productId") or item.get("reference")
        if raw_id is None:
            return None
        raw_external_id = str(raw_id).strip()
        if not raw_external_id:
            return None

        title = str(item.get("name") or item.get("title") or "").strip()
        if not title and isinstance(item.get("bundleProductSummaries"), list):
            for bundle in item["bundleProductSummaries"]:
                if isinstance(bundle, Mapping) and bundle.get("name"):
                    title = str(bundle["name"]).strip()
                    break
        if not title:
            return None

        current_price, list_price, sizes = self._extract_prices_and_sizes(item)
        product_url = self._extract_product_url(item, raw_external_id)
        external_id = self._resolve_canonical_external_id(raw_external_id, product_url)
        image_url = self._resolve_image_url(item)
        if image_url is None and isinstance(item.get("bundleProductSummaries"), list):
            for bundle in item["bundleProductSummaries"]:
                if isinstance(bundle, Mapping):
                    image_url = self._resolve_image_url(bundle)
                    if image_url:
                        break

        raw_section = item.get("sectionName") or item.get("section")
        gender = str(raw_section).strip() if raw_section else category_target.gender

        tags: list[str] = []
        for field_name in ("familyName", "subfamilyName", "kind", "sectionName"):
            val = item.get(field_name)
            if isinstance(val, str) and val.strip():
                tags.append(val.strip())
        if isinstance(item.get("tags"), list):
            tags.extend(str(t).strip() for t in item["tags"] if t)

        raw_detail_url = item.get("detailUrl") or item.get("detail_url")
        if isinstance(raw_detail_url, str) and raw_detail_url.strip():
            cleaned_detail = raw_detail_url.strip()
            detail_url = (
                urljoin(f"{self._origin}/", cleaned_detail)
                if cleaned_detail.startswith("/")
                else cleaned_detail
            )
        else:
            detail_url = self.build_product_detail_url(raw_external_id)

        metadata: dict[str, Any] = {
            "category_id": category_target.category_id,
            "raw_product_id": raw_external_id,
        }
        primary_color_id = self._extract_primary_color_id(item)
        if primary_color_id:
            metadata["zara_color_id"] = primary_color_id

        return ProductCandidate(
            brand=self.brand_config.slug,
            external_id=external_id,
            title=title,
            gender=gender,
            category_type=self.brand_config.category_type,
            product_url=product_url,
            image_url=image_url,
            currency=self.spec.currency,
            list_price=list_price,
            current_price=current_price,
            sizes=sizes,
            category=category_target.section_path,
            tags=tags,
            detail_url=detail_url,
            metadata=metadata,
        )

    def _extract_listing_items(
        self,
        payload: Any,
        *,
        category_target: InditexCategoryTarget,
    ) -> list[Mapping[str, Any]]:
        if not isinstance(payload, Mapping):
            return []

        items: list[Mapping[str, Any]] = []
        if self.spec.api_mode == "zara_ajax":
            groups = payload.get("productGroups")
            if isinstance(groups, list):
                for grp in groups:
                    if not isinstance(grp, Mapping):
                        continue
                    elements = grp.get("elements")
                    if not isinstance(elements, list):
                        continue
                    for elem in elements:
                        if not isinstance(elem, Mapping):
                            continue
                        comps = elem.get("commercialComponents")
                        if not isinstance(comps, list):
                            continue
                        for comp in comps:
                            if not isinstance(comp, Mapping):
                                continue
                            comp_type = str(comp.get("type") or "Product")
                            if comp_type not in ("Product", "Bundle"):
                                continue
                            items.append(comp)
            if not items and isinstance(payload.get("products"), list):
                items.extend(p for p in payload["products"] if isinstance(p, Mapping))
            return items

        # ITXREST modu: satır içi ilk ~10 ürün + kalan `productIds` yığınını `productsArray` ile tamamla.
        inline_ids: set[str] = set()
        raw_products = payload.get("products")
        if isinstance(raw_products, list):
            for p in raw_products:
                if isinstance(p, Mapping):
                    items.append(p)
                    pid = p.get("id") or p.get("productId")
                    if pid is not None:
                        inline_ids.add(str(pid).strip())
        elif isinstance(raw_products, Mapping):
            for p in raw_products.values():
                if isinstance(p, Mapping):
                    items.append(p)
                    pid = p.get("id") or p.get("productId")
                    if pid is not None:
                        inline_ids.add(str(pid).strip())

        raw_ids = payload.get("productIds")
        if isinstance(raw_ids, list) and raw_ids:
            str_ids = [
                str(pid).strip()
                for pid in raw_ids
                if str(pid).strip() and str(pid).strip() not in inline_ids
            ]
            if str_ids:
                is_live = self.http._transport is None
                remaining_budget = (
                    max(0, self._live_max_ids_per_category - len(items))
                    if is_live
                    else len(str_ids)
                )
                fetch_ids = str_ids[:remaining_budget]
                for offset in range(0, len(fetch_ids), self.itx_batch_size):
                    self.budget.ensure_budget()
                    chunk = fetch_ids[offset : offset + self.itx_batch_size]
                    batch_url = self.build_products_array_url(chunk)
                    batch_resp = self.http.request("GET", batch_url, json_mode=True)
                    if is_live and batch_resp.status_code in (400, 404):
                        continue
                    batch_resp.raise_for_status()
                    batch_data = parse_json_response(batch_resp)
                    if isinstance(batch_data, Mapping) and isinstance(
                        batch_data.get("products"), list
                    ):
                        items.extend(p for p in batch_data["products"] if isinstance(p, Mapping))
                    elif isinstance(batch_data, list):
                        items.extend(p for p in batch_data if isinstance(p, Mapping))

        return items

    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        """Yetişkin indirim/özel fiyat kategorilerini keşfeder ve dengeli sırada ham ürün adayları üretir."""
        self._zara_pdp_cache.clear()
        if self.spec.warmup_base:
            self.http.warmup(self.brand_config.base_url)

        categories_payload = self.http.get_json(self.build_categories_url())
        is_live = self.http._transport is None
        sale_targets: list[InditexCategoryTarget] = []
        fallback_targets_by_gender: dict[str, list[InditexCategoryTarget]] = {
            g: [] for g in ADULT_GENDERS
        }

        if is_live:
            # Canlıda tüm yetişkin ağacını keşfet; önce İndirim / Özel Fiyatlar / Promotions
            # kategorilerini tara, kategori kotasını indirimsiz sezon ürünleriyle harcama.
            raw_targets, _ = _extract_adult_categories_with_truncation(
                categories_payload,
                max_per_gender=0,
            )
            sale_by_gender: dict[str, list[InditexCategoryTarget]] = {
                g: [] for g in ADULT_GENDERS
            }
            for t in raw_targets:
                if _is_sale_category_target(t):
                    sale_by_gender[t.gender].append(t)
                else:
                    fallback_targets_by_gender[t.gender].append(t)
            for g in ADULT_GENDERS:
                sale_by_gender[g].sort(key=_sale_category_priority_key)
                fallback_targets_by_gender[g].sort(key=_category_priority_key)
            sale_targets = interleave_by_gender(sale_by_gender)
            targets = sale_targets
        else:
            targets, categories_truncated = _extract_adult_categories_with_truncation(
                categories_payload,
                max_per_gender=self.max_categories_per_gender,
            )
            if categories_truncated:
                self.mark_truncated("max_categories_per_gender")

        seen_ids: set[str] = set()
        seen_canon_urls: set[str] = set()
        seen_title_imgs: set[tuple[str, str]] = set()
        populated_per_gender: dict[str, int] = {g: 0 for g in ADULT_GENDERS}
        yielded_per_gender: dict[str, int] = {g: 0 for g in ADULT_GENDERS}
        yielded_total = 0

        def _scan_target_list(
            target_list: Sequence[InditexCategoryTarget],
            *,
            enforce_cat_cap: bool,
        ) -> Iterable[ProductCandidate]:
            nonlocal yielded_total
            for target in target_list:
                if is_live and yielded_total >= self._live_max_candidates:
                    self.mark_truncated("live_max_candidates")
                    break
                if (
                    is_live
                    and enforce_cat_cap
                    and populated_per_gender.get(target.gender, 0)
                    >= self._live_max_cats_per_gender
                ):
                    active_genders = {t.gender for t in target_list}
                    if all(
                        populated_per_gender.get(g, 0) >= self._live_max_cats_per_gender
                        for g in active_genders
                    ):
                        self.mark_truncated("live_max_categories_per_gender")
                        break
                    continue

                self.budget.ensure_budget()
                listing_url = self.build_category_products_url(target.category_id)
                resp = self.http.request("GET", listing_url, json_mode=True)
                if is_live and resp.status_code in (400, 404):
                    continue
                resp.raise_for_status()
                listing_payload = parse_json_response(resp)
                raw_items = self._extract_listing_items(listing_payload, category_target=target)

                yielded_in_cat = 0
                for raw_item in raw_items:
                    candidate = self._build_candidate_from_raw(raw_item, category_target=target)
                    if candidate is None:
                        continue
                    if is_live and not self.is_qualifying_discounted_candidate(candidate):
                        continue
                    if candidate.external_id in seen_ids:
                        continue
                    canon_url = canonicalize_product_url(candidate.product_url)
                    if canon_url and canon_url in seen_canon_urls:
                        continue
                    title_key = canonicalize_dedupe_title(candidate.title)
                    img_key = (candidate.image_url or "").strip()
                    if title_key and img_key and (title_key, img_key) in seen_title_imgs:
                        continue
                    seen_ids.add(candidate.external_id)
                    if canon_url:
                        seen_canon_urls.add(canon_url)
                    if title_key and img_key:
                        seen_title_imgs.add((title_key, img_key))
                    yielded_in_cat += 1
                    yielded_total += 1
                    yielded_per_gender[target.gender] = (
                        yielded_per_gender.get(target.gender, 0) + 1
                    )
                    yield candidate
                    if is_live and yielded_total >= self._live_max_candidates:
                        self.mark_truncated("live_max_candidates")
                        break

                # Yalnızca gerçek indirimli ürün döndüren kategoriler kotadan düşülür.
                if yielded_in_cat > 0:
                    populated_per_gender[target.gender] = (
                        populated_per_gender.get(target.gender, 0) + 1
                    )

        yield from _scan_target_list(targets, enforce_cat_cap=True)

        # Canlıda bir cinsiyette özel indirim dalı boşsa (örn. Lefties) en fazla 2 geniş
        # kategoriyi hızlıca kontrol et; yine indirimli ürün yoksa sahte veri üretmeden 0 dön.
        if is_live and yielded_total < self._live_max_candidates:
            fallback_slice: dict[str, list[InditexCategoryTarget]] = {}
            for g in ("men", "women"):
                if yielded_per_gender.get(g, 0) == 0 and fallback_targets_by_gender.get(g):
                    fallback_slice[g] = fallback_targets_by_gender[g][:2]
            if fallback_slice:
                yield from _scan_target_list(
                    interleave_by_gender(fallback_slice),
                    enforce_cat_cap=False,
                )

        if is_live and yielded_total == 0:
            self.mark_no_active_discounts()

    def _select_detail_node(self, payload: Any, external_id: str) -> Mapping[str, Any] | None:
        if isinstance(payload, list):
            for entry in payload:
                if isinstance(entry, Mapping) and str(entry.get("id", "")).strip() == external_id:
                    return entry
            for entry in payload:
                if isinstance(entry, Mapping):
                    return entry
            return None

        if isinstance(payload, Mapping):
            products = payload.get("products")
            if isinstance(products, list):
                return self._select_detail_node(products, external_id)
            if isinstance(payload.get("product"), Mapping):
                return payload["product"]
            return payload

        return None

    def enrich_product_detail(self, candidate: ProductCandidate) -> ProductCandidate:
        """Ürün detay API'sinden güncel fiyat ve beden/stok durumlarını zenginleştirir."""
        is_live = self.http._transport is None
        # ITXREST v3 canlı kategori listesi beden/fiyat/görsel verisini zaten tam döndürür.
        if is_live and self.spec.api_mode == "itxrest" and candidate.sizes:
            return candidate
        # Zara canlı `/products-details` uç noktası 403 döndürürken `{product_url}?ajax=true`
        # PDP uç noktası tüm beden ve stok durumlarını (in_stock / low_on_stock / out_of_stock)
        # hızlı (~0.2 sn/ürün) ve güvenilir biçimde döndürür.
        if is_live and self.spec.api_mode == "zara_ajax":
            if candidate.sizes or not candidate.product_url:
                return candidate
            if not self.budget.can_start_request(estimated_seconds=12.0):
                return candidate
            pdp_url = self._append_ajax_query(candidate.product_url)
            cache_key = canonicalize_product_url(candidate.product_url) or pdp_url
            payload = self._zara_pdp_cache.get(cache_key)
            if payload is None:
                try:
                    resp = self.http.request("GET", pdp_url, json_mode=True)
                except BudgetExhaustedError:
                    raise
                except (httpx.HTTPError, SSRFBlockedError) as exc:
                    logger.warning(
                        "Zara PDP beden isteği atlandı (ürün=%s, %s); liste verisi korunuyor.",
                        candidate.external_id,
                        type(exc).__name__,
                    )
                    return candidate
                if resp.status_code != 200:
                    return candidate
                try:
                    payload = parse_json_response(resp)
                except Exception as exc:  # noqa: BLE001
                    logger.warning(
                        "Zara PDP JSON ayrıştırılamadı (ürün=%s, %s).",
                        candidate.external_id,
                        type(exc).__name__,
                    )
                    return candidate
                self._zara_pdp_cache[cache_key] = payload

            color_id = (
                str(candidate.metadata.get("zara_color_id") or "").strip()
                if isinstance(candidate.metadata, Mapping)
                else ""
            ) or None
            pdp_cur, pdp_list, pdp_sizes = self._extract_zara_pdp_color_data(
                payload,
                external_id=candidate.external_id,
                color_id=color_id,
            )
            if pdp_sizes:
                candidate.sizes = pdp_sizes
            if candidate.current_price is None and pdp_cur is not None:
                candidate.current_price = pdp_cur
            if candidate.list_price is None and pdp_list is not None:
                candidate.list_price = pdp_list
            return candidate

        detail_url = candidate.detail_url or self.build_product_detail_url(candidate.external_id)
        response = self.http.request("GET", detail_url, json_mode=True)
        if response.status_code == 404 or (is_live and response.status_code == 403):
            return candidate
        response.raise_for_status()
        payload = parse_json_response(response)

        lookup_id = str(
            (candidate.metadata or {}).get("raw_product_id") or candidate.external_id
        ).strip()
        detail_node = self._select_detail_node(payload, lookup_id)
        if detail_node is None:
            return candidate

        current_price, list_price, sizes = self._extract_prices_and_sizes(detail_node)
        if current_price is not None:
            candidate.current_price = current_price
        if list_price is not None:
            candidate.list_price = list_price
        if sizes:
            candidate.sizes = sizes

        detail_image = self._resolve_image_url(detail_node)
        if detail_image:
            candidate.image_url = detail_image

        detail_name = detail_node.get("name") or detail_node.get("title")
        if isinstance(detail_name, str) and detail_name.strip():
            candidate.title = detail_name.strip()

        detail_gender_raw = (
            detail_node.get("gender")
            or detail_node.get("sectionName")
            or detail_node.get("section")
        )
        if isinstance(detail_gender_raw, str) and detail_gender_raw.strip():
            cleaned_gender = detail_gender_raw.strip()
            if is_kids_product(gender=cleaned_gender) or normalize_gender(cleaned_gender) in ADULT_GENDERS:
                candidate.gender = cleaned_gender

        detail_category = detail_node.get("category") or detail_node.get("categoryName")
        if isinstance(detail_category, str) and detail_category.strip():
            cat_str = detail_category.strip()
            if not candidate.category:
                candidate.category = cat_str
            elif cat_str not in candidate.category:
                candidate.category = f"{candidate.category} / {cat_str}"

        for field_name in ("sectionName", "section", "familyName", "subfamilyName", "kind"):
            val = detail_node.get(field_name)
            if isinstance(val, str) and val.strip() and val.strip() not in candidate.tags:
                candidate.tags.append(val.strip())
        if isinstance(detail_node.get("tags"), list):
            for tag in detail_node["tags"]:
                tag_str = str(tag).strip()
                if tag_str and tag_str not in candidate.tags:
                    candidate.tags.append(tag_str)

        return candidate


class ZaraScraper(InditexBaseScraper):
    """Zara (`zara`) adaptörü."""

    BRAND_SLUG = "zara"


class PullAndBearScraper(InditexBaseScraper):
    """Pull&Bear (`pullandbear`) adaptörü."""

    BRAND_SLUG = "pullandbear"


class BershkaScraper(InditexBaseScraper):
    """Bershka (`bershka`) adaptörü."""

    BRAND_SLUG = "bershka"


class LeftiesScraper(InditexBaseScraper):
    """Lefties (`lefties`) adaptörü."""

    BRAND_SLUG = "lefties"


class MassimoDuttiScraper(InditexBaseScraper):
    """Massimo Dutti (`massimodutti`) adaptörü."""

    BRAND_SLUG = "massimodutti"


INDITEX_ADAPTERS: dict[str, type[InditexBaseScraper]] = {
    "zara": ZaraScraper,
    "pullandbear": PullAndBearScraper,
    "bershka": BershkaScraper,
    "lefties": LeftiesScraper,
    "massimodutti": MassimoDuttiScraper,
}
