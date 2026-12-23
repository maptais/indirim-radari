"""İndirim Radarı — Web Push Bildirim Motoru (`python -m scraper.notifier`).

Kurallar:
- Yalnızca doğrulanmış `product_events` kayıtlarını okur (`select('*')` kullanmaz).
- Kullanıcı cinsiyet/beden/marka/min_discount tercihleri yalnızca bildirim eşleştirmesinde
  uygulanır (`men -> men+unisex`, `women -> women+unisex`, `all -> tüm yetişkinler`).
- `products` tablosuna asla yazım yapılmaz (salt okunur ürün özeti).
- `notification_deliveries` üzerinden `(event_id, subscription_id)` benzersizliğiyle
  mükerrer bildirim %100 engellenir.
- HTTP `404` / `410` dönen ölü abonelikler otomatik olarak `is_active = False` yapılır.
- Log ve özet çıktılarında push `endpoint` URL'leri, anahtarlar ve gizli değerler maskelenir.
"""

from __future__ import annotations

import argparse
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from decimal import Decimal
import ipaddress
import json
import logging
import os
import re
import sys
from typing import Any, Protocol
from urllib.parse import urlsplit

import requests

from scraper.config import BrandRegistry, load_brand_registry
from scraper.http_client import SSRFBlockedError, resolve_and_validate_host
from scraper.models import ADULT_GENDERS, VALID_EVENT_TYPES
from scraper.normalization import (
    fold_turkish_text,
    normalize_clothing_size,
    normalize_https_url,
    normalize_shoe_size,
    normalize_size_label,
)

logger = logging.getLogger("indirim_radari.notifier")

# `02-performans-ve-hiz.mdc` gereği asla `select('*')` kullanılmaz.
PENDING_EVENT_COLUMNS = (
    "id,product_id,run_id,event_type,brand,gender,old_price,new_price,"
    "discount_rate,affected_sizes,dedupe_key,notified_at,created_at"
)
PRODUCT_SNAPSHOT_COLUMNS = (
    "id,brand,title,gender,category_type,product_url,image_url,currency,"
    "current_price,in_stock_sizes,critical_sizes,is_active"
)
ACTIVE_SUBSCRIPTION_COLUMNS = (
    "id,endpoint,p256dh,auth,genders,sizes,clothing_sizes,outerwear_sizes,"
    "pants_sizes,shoe_sizes,brands,min_discount,notify_price_drop,"
    "notify_critical_stock,is_active"
)
DELIVERY_KEY_COLUMNS = "event_id,subscription_id,status"

DEFAULT_BATCH_SIZE = 200
DEFAULT_PAGE_SIZE = 500
DEFAULT_EVENT_LIMIT = 500
DEFAULT_PUSH_TTL_SECONDS = 3600
DEFAULT_PUSH_TIMEOUT_SECONDS = 15

_ERROR_CODE_SANITIZE_RE = re.compile(r"[^A-Z0-9_]+")
_URL_REDACT_RE = re.compile(r"https?://[^\s'\"<>]+", re.IGNORECASE)
_CONTROL_OR_SPACE_RE = re.compile(r"[\s\x00-\x1f\x7f]")
_HOSTNAME_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
_BEARER_TOKEN_RE = re.compile(r"(?i)\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*")
_VAPID_HEADER_RE = re.compile(r"(?i)\bvapid\s+[^\n\r;'\"}]+")
_JWT_TOKEN_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]+)?\b")
_SECRET_KV_RE = re.compile(
    r"""(?i)(['"]?\b(?:api[_-]?key|authorization|proxy-authorization|access[_-]?token|refresh[_-]?token|token|secret(?:[_-]?key)?|vapid(?:[_-]?(?:private[_-]?key|public[_-]?key|claims|key))?|service[_-]?role[_-]?key|password|passwd|p256dh)\b['"]?\s*[:=]\s*)(['"]?)([^\s,;'"\}\]]+)\2"""
)

ALLOWED_PUSH_EXACT_HOSTS: frozenset[str] = frozenset({
    "fcm.googleapis.com",
    "updates.push.services.mozilla.com",
    "push.services.mozilla.com",
    "android.googleapis.com",
})
ALLOWED_PUSH_SUFFIX_HOSTS: tuple[str, ...] = (
    ".push.apple.com",
    ".notify.windows.com",
)


class PushEndpointBlockedError(ValueError):
    """Web Push abonelik `endpoint` URL'si SSRF/allowlist kurallarını ihlal ettiğinde yükseltilir."""


def _is_allowed_push_host(hostname: str) -> bool:
    if hostname in ALLOWED_PUSH_EXACT_HOSTS:
        return True
    for suffix in ALLOWED_PUSH_SUFFIX_HOSTS:
        if hostname.endswith(suffix):
            prefix = hostname[: -len(suffix)]
            if not prefix:
                return False
            labels = prefix.split(".")
            if all(_HOSTNAME_LABEL_RE.match(label) for label in labels):
                return True
    return False


def validate_push_endpoint(
    endpoint: str,
    *,
    resolve_dns: bool = True,
    resolver: Callable[[str], Iterable[str]] | None = None,
) -> str:
    """Web Push `endpoint` URL'sini SSRF ve sağlayıcı allowlist kurallarına göre doğrular.

    Kurallar:
    - Yalnızca `https://` şeması, varsayılan port (`None` veya `443`)
    - Kimlik bilgisi (`user:pass@`), boşluk veya kontrol karakteri içeremez
    - Doğrudan IP adresi, `localhost` veya `.local` kabul edilmez
    - Yalnızca resmi Web Push sağlayıcı alan adları (`fcm.googleapis.com`,
      `updates.push.services.mozilla.com`, `push.services.mozilla.com`,
      `*.push.apple.com`, `*.notify.windows.com`, `android.googleapis.com`) kabul edilir
    - `resolve_dns=True` veya `resolver` verildiğinde DNS çözümlemesindeki TÜM IP'ler
      global/public olmak zorundadır (private/loopback/link-local/reserved/multicast/unspecified reddedilir)
    """
    if not isinstance(endpoint, str) or not endpoint.strip():
        raise PushEndpointBlockedError("Boş Web Push endpoint reddedildi.")

    candidate = endpoint.strip()
    if _CONTROL_OR_SPACE_RE.search(candidate):
        raise PushEndpointBlockedError("Boşluk veya kontrol karakteri içeren endpoint reddedildi.")

    try:
        parsed = urlsplit(candidate)
    except ValueError as exc:
        raise PushEndpointBlockedError(f"Ayrıştırılamayan endpoint reddedildi: {exc}") from exc

    if parsed.scheme.lower() != "https":
        raise PushEndpointBlockedError(
            f"Web Push endpoint yalnız https:// olabilir (reddedilen: {parsed.scheme!r})."
        )

    if parsed.username is not None or parsed.password is not None:
        raise PushEndpointBlockedError("Kimlik bilgisi gömülü endpoint reddedildi.")

    try:
        port = parsed.port
    except ValueError as exc:
        raise PushEndpointBlockedError("Geçersiz port içeren endpoint reddedildi.") from exc
    if port not in (None, 443):
        raise PushEndpointBlockedError(f"Standart dışı port reddedildi: {port}")

    hostname = (parsed.hostname or "").strip().lower().rstrip(".")
    if not hostname:
        raise PushEndpointBlockedError("Alan adı olmayan endpoint reddedildi.")

    if hostname == "localhost" or hostname.endswith(".localhost") or hostname.endswith(".local"):
        raise PushEndpointBlockedError(f"Yerel alan adı reddedildi: {hostname!r}")

    try:
        ipaddress.ip_address(hostname)
    except ValueError:
        pass
    else:
        raise PushEndpointBlockedError(f"Doğrudan IP adresi reddedildi: {hostname!r}")

    if not _is_allowed_push_host(hostname):
        raise PushEndpointBlockedError(f"İzinli Web Push sağlayıcı listesinde olmayan host: {hostname!r}")

    if resolve_dns or resolver is not None:
        try:
            resolve_and_validate_host(hostname, resolver=resolver)
        except SSRFBlockedError as exc:
            raise PushEndpointBlockedError(str(exc)) from exc

    return candidate


def mask_endpoint(endpoint: str) -> str:
    """Push endpoint URL'sinin yol/belirteç ve olası kimlik bilgisini gizler, yalnız alan adını bırakır."""
    if not isinstance(endpoint, str) or not endpoint.strip():
        return "[REDACTED_ENDPOINT]"
    try:
        parsed = urlsplit(endpoint.strip())
        scheme = parsed.scheme.lower()
        hostname = (parsed.hostname or "").strip().lower()
        if scheme and hostname:
            return f"{scheme}://{hostname}/[REDACTED]"
    except ValueError:
        pass
    return "[REDACTED_ENDPOINT]"


def sanitize_log_text(text: str) -> str:
    """Log satırındaki push endpoint URL'lerini ve olası gizli belirteçleri maskeler."""
    redacted = _URL_REDACT_RE.sub(lambda m: mask_endpoint(m.group(0)), text)
    redacted = _VAPID_HEADER_RE.sub("vapid [REDACTED]", redacted)
    redacted = _BEARER_TOKEN_RE.sub(r"\1 [REDACTED]", redacted)
    redacted = _JWT_TOKEN_RE.sub("[REDACTED_JWT]", redacted)
    redacted = _SECRET_KV_RE.sub(r"\1\2[REDACTED]\2", redacted)
    return redacted


def sanitize_error_code(raw: str | None) -> str:
    """`notification_deliveries.error_code` (`^[A-Z0-9_]{1,64}$`) kısıtına uygun kod üretir."""
    if not raw:
        return "PUSH_ERROR"
    cleaned = _ERROR_CODE_SANITIZE_RE.sub("_", raw.upper()).strip("_")
    return (cleaned or "PUSH_ERROR")[:64]


def _parse_iso_datetime(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value
    if isinstance(value, str) and value.strip():
        raw = value.strip()
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        return datetime.fromisoformat(raw)
    return None


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _chunked(items: Sequence[Any], size: int) -> list[Sequence[Any]]:
    step = max(1, int(size))
    return [items[i : i + step] for i in range(0, len(items), step)]


@dataclass(frozen=True)
class VerifiedProductEvent:
    """`public.product_events` tablosundan okunan doğrulanmış fiyat/stok olayı."""

    id: str
    product_id: str
    event_type: str
    brand: str
    gender: str
    dedupe_key: str
    run_id: str | None = None
    old_price: Decimal | None = None
    new_price: Decimal | None = None
    discount_rate: Decimal = Decimal("0.00")
    affected_sizes: tuple[str, ...] = ()
    notified_at: datetime | None = None
    created_at: datetime | None = None

    def is_valid_verified_event(self) -> bool:
        """Faz 2 doğrulama kısıtlarını yeniden kontrol eder (sahte/eksik olay koruması)."""
        if not self.id or not self.product_id or not self.dedupe_key:
            return False
        if self.event_type not in VALID_EVENT_TYPES:
            return False
        if self.gender not in ADULT_GENDERS:
            return False
        if self.event_type == "price_drop":
            if self.old_price is None or self.new_price is None:
                return False
            if self.new_price <= Decimal("0") or not (self.new_price < self.old_price):
                return False
            if self.discount_rate <= Decimal("0"):
                return False
            return True
        if self.event_type == "critical_stock":
            return len(self.affected_sizes) > 0
        return False


@dataclass(frozen=True)
class ProductSnapshot:
    """`public.products` tablosunun salt-okunur minimum ürün özeti."""

    id: str
    brand: str
    title: str
    gender: str
    category_type: str
    product_url: str
    current_price: Decimal
    currency: str = "TRY"
    image_url: str | None = None
    in_stock_sizes: tuple[str, ...] = ()
    critical_sizes: tuple[str, ...] = ()
    is_active: bool = True


@dataclass(frozen=True)
class PushSubscription:
    """`public.push_subscriptions` tablosundan okunan aktif abonelik kaydı."""

    id: str
    endpoint: str
    p256dh: str
    auth: str
    genders: tuple[str, ...] = ADULT_GENDERS
    sizes: tuple[str, ...] = ()
    clothing_sizes: tuple[str, ...] = ()
    outerwear_sizes: tuple[str, ...] = ()
    pants_sizes: tuple[str, ...] = ()
    shoe_sizes: tuple[str, ...] = ()
    brands: tuple[str, ...] = ()
    min_discount: int = 0
    notify_price_drop: bool = True
    notify_critical_stock: bool = True
    is_active: bool = True


@dataclass(frozen=True)
class PushSendResult:
    """Tek bir Web Push gönderim denemesinin sonucu."""

    ok: bool
    http_status: int | None = None
    error_code: str | None = None


@dataclass(frozen=True)
class NotificationSummary:
    """`notify_pending_events()` çalışma özeti (gizli bilgi veya endpoint içermez)."""

    dry_run: bool
    events_scanned: int
    active_subscriptions: int
    matched_pairs: int
    already_delivered_skipped: int
    sent_count: int
    failed_count: int
    deactivated_count: int
    deactivated_subscription_ids: tuple[str, ...]
    events_marked_notified: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "dry_run": self.dry_run,
            "events_scanned": self.events_scanned,
            "active_subscriptions": self.active_subscriptions,
            "matched_pairs": self.matched_pairs,
            "already_delivered_skipped": self.already_delivered_skipped,
            "sent_count": self.sent_count,
            "failed_count": self.failed_count,
            "deactivated_count": self.deactivated_count,
            "deactivated_subscription_ids": list(self.deactivated_subscription_ids),
            "events_marked_notified": self.events_marked_notified,
        }


def parse_event_row(row: Mapping[str, Any]) -> VerifiedProductEvent:
    old_p = row.get("old_price")
    new_p = row.get("new_price")
    disc = row.get("discount_rate")
    raw_sizes = row.get("affected_sizes") or ()
    return VerifiedProductEvent(
        id=str(row["id"]).strip(),
        product_id=str(row["product_id"]).strip(),
        run_id=str(row["run_id"]).strip() if row.get("run_id") else None,
        event_type=str(row.get("event_type") or "").strip(),
        brand=str(row.get("brand") or "").strip().lower(),
        gender=str(row.get("gender") or "").strip().lower(),
        old_price=Decimal(str(old_p)) if old_p is not None else None,
        new_price=Decimal(str(new_p)) if new_p is not None else None,
        discount_rate=Decimal(str(disc)) if disc is not None else Decimal("0.00"),
        affected_sizes=tuple(
            str(s).strip() for s in raw_sizes if isinstance(s, str) and s.strip()
        ),
        dedupe_key=str(row.get("dedupe_key") or "").strip(),
        notified_at=_parse_iso_datetime(row.get("notified_at")),
        created_at=_parse_iso_datetime(row.get("created_at")),
    )


def parse_product_snapshot_row(row: Mapping[str, Any]) -> ProductSnapshot:
    raw_in_stock = row.get("in_stock_sizes") or ()
    raw_critical = row.get("critical_sizes") or ()
    return ProductSnapshot(
        id=str(row["id"]).strip(),
        brand=str(row.get("brand") or "").strip().lower(),
        title=str(row.get("title") or "").strip(),
        gender=str(row.get("gender") or "").strip().lower(),
        category_type=str(row.get("category_type") or "clothing").strip().lower(),
        product_url=str(row.get("product_url") or "").strip(),
        image_url=str(row["image_url"]).strip() if row.get("image_url") else None,
        currency=str(row.get("currency") or "TRY").strip().upper(),
        current_price=Decimal(str(row.get("current_price") or "0")),
        in_stock_sizes=tuple(
            str(s).strip() for s in raw_in_stock if isinstance(s, str) and s.strip()
        ),
        critical_sizes=tuple(
            str(s).strip() for s in raw_critical if isinstance(s, str) and s.strip()
        ),
        is_active=bool(row.get("is_active", True)),
    )


def parse_subscription_row(row: Mapping[str, Any]) -> PushSubscription:
    raw_genders = row.get("genders")
    genders = (
        tuple(str(g).strip().lower() for g in raw_genders if isinstance(g, str) and g.strip())
        if raw_genders is not None
        else ADULT_GENDERS
    )
    raw_sizes = row.get("sizes") or ()
    raw_clothing_sizes = row.get("clothing_sizes") or ()
    raw_outerwear_sizes = row.get("outerwear_sizes") or ()
    raw_pants_sizes = row.get("pants_sizes") or ()
    raw_shoe_sizes = row.get("shoe_sizes") or ()
    raw_brands = row.get("brands") or ()
    raw_min_disc = row.get("min_discount", 0)
    try:
        min_discount = max(0, min(100, int(raw_min_disc)))
    except (TypeError, ValueError):
        min_discount = 0
    return PushSubscription(
        id=str(row["id"]).strip(),
        endpoint=str(row.get("endpoint") or "").strip(),
        p256dh=str(row.get("p256dh") or "").strip(),
        auth=str(row.get("auth") or "").strip(),
        genders=genders,
        sizes=tuple(str(s).strip() for s in raw_sizes if isinstance(s, str) and s.strip()),
        clothing_sizes=tuple(
            str(s).strip() for s in raw_clothing_sizes if isinstance(s, str) and s.strip()
        ),
        outerwear_sizes=tuple(
            str(s).strip() for s in raw_outerwear_sizes if isinstance(s, str) and s.strip()
        ),
        pants_sizes=tuple(
            str(s).strip() for s in raw_pants_sizes if isinstance(s, str) and s.strip()
        ),
        shoe_sizes=tuple(
            str(s).strip() for s in raw_shoe_sizes if isinstance(s, str) and s.strip()
        ),
        brands=tuple(
            str(b).strip().lower() for b in raw_brands if isinstance(b, str) and b.strip()
        ),
        min_discount=min_discount,
        notify_price_drop=bool(row.get("notify_price_drop", True)),
        notify_critical_stock=bool(row.get("notify_critical_stock", True)),
        is_active=bool(row.get("is_active", True)),
    )


def expand_subscription_genders(genders: Sequence[str]) -> frozenset[str]:
    """Abonelik cinsiyet tercihine `gender + unisex` eşleşme kuralını uygular.

    - `men` seçiliyse → `{"men", "unisex"}`
    - `women` seçiliyse → `{"women", "unisex"}`
    - `all` veya boş liste veya `men+women` → `{"men", "women", "unisex"}`
    - Yalnız `unisex` → `{"unisex"}`
    """
    cleaned = {g.strip().lower() for g in genders if isinstance(g, str) and g.strip()}
    if not cleaned or "all" in cleaned:
        return frozenset(ADULT_GENDERS)

    allowed: set[str] = set()
    if "men" in cleaned:
        allowed.update(("men", "unisex"))
    if "women" in cleaned:
        allowed.update(("women", "unisex"))
    if "unisex" in cleaned:
        allowed.add("unisex")
    return frozenset(allowed)


_SHOE_BUCKET_KEYWORDS: tuple[str, ...] = (
    "ayakkabi",
    "sneaker",
    "cizme",
    "sandalet",
    "terlik",
    "loafer",
    "mokasen",
    "stiletto",
    "topuklu",
    "babet",
    "espadril",
    "krampon",
    "boots",
    "footwear",
    "shoe",
)
_CLOTHING_EXCLUSION_BUCKET_KEYWORDS: tuple[str, ...] = (
    "pantolon",
    "ceket",
    "mont",
    "kaban",
    "parka",
    "trenckot",
    "gomlek",
    "tisort",
    "t-shirt",
    "tshirt",
    "sweatshirt",
    "hoodie",
    "kazak",
    "hirka",
    "sort",
    "shorts",
    " etek",
    "skirt",
    "elbise",
    "dress",
    "yelek",
    "esofman",
    "jean",
    "bluz",
    "canta",
    "bere",
    "sapka",
)
_OUTERWEAR_BUCKET_KEYWORDS: tuple[str, ...] = (
    "mont",
    "kaban",
    "parka",
    "trenckot",
    "trench",
    "palto",
    "pardosu",
    "yagmurluk",
    "anorak",
    "puffer",
    "sisme",
    "coat",
    "ceket",
    "blazer",
    "yelek",
    "bomber",
    "jacket",
    "vest",
    "gilet",
    "harrington",
    "biker",
    "varsity",
    "shacket",
)
_PANTS_BUCKET_KEYWORDS: tuple[str, ...] = (
    "jean",
    "kot pantolon",
    "denim pantolon",
    "jegging",
    "pantolon",
    "trouser",
    "pants",
    "chino",
    "palazzo",
    "culotte",
    "tayt",
    "legging",
    "kapri",
    "capri",
    "salvar",
    "esofman",
    "jogger",
    "sweatpant",
    "track pant",
    "sort",
    "shorts",
    "bermuda",
    "boardshort",
    "etek",
    "skirt",
    "skort",
)
_PANTS_WAIST_SLASH_RE = re.compile(r"^(\d{2})/(\d{2})$")
_PANTS_WAIST_ONLY_RE = re.compile(r"^W(\d{2})$")
_VALID_DENIM_LENGTHS: frozenset[int] = frozenset({26, 28, 29, 30, 31, 32, 33, 34, 36, 38})


def classify_product_size_bucket(product: ProductSnapshot) -> str:
    """Ürünü kategoriye duyarlı beden eşleştirmesi için 4 kovadan birine ayırır."""
    folded_title = fold_turkish_text(product.title or "")
    cat = (product.category_type or "clothing").strip().lower()

    has_clothing_excl = any(kw in folded_title for kw in _CLOTHING_EXCLUSION_BUCKET_KEYWORDS)
    has_shoe_kw = any(kw in folded_title for kw in _SHOE_BUCKET_KEYWORDS) or (
        cat == "mixed" and ("bot" in folded_title and "botanik" not in folded_title and "robot" not in folded_title)
    )

    if cat == "shoes" and not has_clothing_excl:
        return "shoes"
    if has_shoe_kw and not has_clothing_excl:
        return "shoes"

    has_pants_kw = any(kw in folded_title for kw in _PANTS_BUCKET_KEYWORDS)
    has_outerwear_kw = any(kw in folded_title for kw in _OUTERWEAR_BUCKET_KEYWORDS)

    if has_outerwear_kw and not has_pants_kw:
        return "outerwear"
    if has_pants_kw and not has_outerwear_kw:
        return "pants"
    if cat == "shoes":
        return "shoes"
    return "tops"


def _normalize_size_for_bucket(raw: str, *, bucket: str, category_type: str) -> str:
    if bucket == "shoes":
        return normalize_shoe_size(raw)
    if bucket in ("tops", "outerwear", "pants"):
        return normalize_clothing_size(raw)
    return normalize_size_label(raw, category_type=category_type)


def _extract_pants_waist(normalized_size: str) -> str | None:
    slash = _PANTS_WAIST_SLASH_RE.match(normalized_size)
    if slash:
        waist, length = int(slash.group(1)), int(slash.group(2))
        if 22 <= waist <= 50 and length in _VALID_DENIM_LENGTHS:
            return str(waist)
    waist_only = _PANTS_WAIST_ONLY_RE.match(normalized_size)
    if waist_only:
        waist = int(waist_only.group(1))
        if 22 <= waist <= 50:
            return str(waist)
    return None


def _normalize_size_set(
    sizes: Sequence[str],
    *,
    category_type: str,
    bucket: str = "tops",
) -> dict[str, str]:
    """Beden etiketlerini standartlaştırıp `{anahtar: gösterim}` döner."""
    normalized: dict[str, str] = {}
    for raw in sizes:
        if not isinstance(raw, str) or not raw.strip():
            continue
        try:
            norm = _normalize_size_for_bucket(
                raw, bucket=bucket, category_type=category_type
            )
        except ValueError:
            norm = raw.strip().upper()
        normalized.setdefault(norm, norm)
        if bucket == "pants":
            waist = _extract_pants_waist(norm)
            if waist and waist not in normalized:
                normalized[waist] = norm
    return normalized


def _resolve_subscription_sizes_for_bucket(
    subscription: PushSubscription,
    bucket: str,
) -> tuple[bool, tuple[str, ...]]:
    """Aboneliğin ilgili kategori kovasındaki hedef bedenlerini döner.

    Dönüş: `(uses_size_filter, target_sizes)`
    - Kategori bazlı sütunlardan biri doluysa kesin kova eşleşmesi uygulanır
      (`42` pantolon ile `42` ayakkabı asla karışmaz).
    - Tüm kategori bazlı sütunlar boşsa eski `subscription.sizes` sütunu kullanılır.
    """
    has_categorized = bool(
        subscription.clothing_sizes
        or subscription.outerwear_sizes
        or subscription.pants_sizes
        or subscription.shoe_sizes
    )
    if not has_categorized:
        return bool(subscription.sizes), subscription.sizes

    if bucket == "shoes":
        return True, subscription.shoe_sizes
    if bucket == "tops":
        return True, subscription.clothing_sizes
    if bucket == "outerwear":
        if subscription.outerwear_sizes:
            return True, subscription.outerwear_sizes
        if not subscription.pants_sizes and subscription.clothing_sizes:
            return True, subscription.clothing_sizes
        return True, ()
    # pants
    if subscription.pants_sizes:
        return True, subscription.pants_sizes
    if not subscription.outerwear_sizes and subscription.clothing_sizes:
        return True, subscription.clothing_sizes
    return True, ()


def match_event_to_subscription(
    event: VerifiedProductEvent,
    product: ProductSnapshot | None,
    subscription: PushSubscription,
) -> tuple[bool, tuple[str, ...]]:
    """Olayın aboneliğe uyup uymadığını ve eşleşen bedenleri döndürür.

    Tarama/katalog verisine asla dokunmaz; yalnızca bildirim filtrelemesi yapar.
    """
    if not subscription.is_active:
        return False, ()
    try:
        validate_push_endpoint(subscription.endpoint, resolve_dns=False)
    except PushEndpointBlockedError:
        return False, ()
    if not event.is_valid_verified_event():
        return False, ()
    if product is None or not product.is_active:
        return False, ()
    if normalize_https_url(product.product_url) is None:
        return False, ()

    # 1. Olay türü tercihi
    if event.event_type == "price_drop" and not subscription.notify_price_drop:
        return False, ()
    if event.event_type == "critical_stock" and not subscription.notify_critical_stock:
        return False, ()

    # 2. Cinsiyet tercihi (`gender + unisex` kuralı)
    allowed_genders = expand_subscription_genders(subscription.genders)
    if event.gender not in allowed_genders:
        return False, ()

    # 3. Marka filtresi (boşsa tüm markalar)
    if subscription.brands:
        allowed_brands = {b.strip().lower() for b in subscription.brands if b.strip()}
        if event.brand not in allowed_brands:
            return False, ()

    # 4. Minimum indirim ve kategoriye duyarlı beden eşleşmesi
    category_type = product.category_type or "clothing"
    bucket = classify_product_size_bucket(product)
    uses_size_filter, raw_target_sizes = _resolve_subscription_sizes_for_bucket(
        subscription, bucket
    )
    if uses_size_filter and not raw_target_sizes:
        return False, ()

    user_sizes = _normalize_size_set(
        raw_target_sizes, category_type=category_type, bucket=bucket
    )

    if event.event_type == "price_drop":
        if event.discount_rate < Decimal(subscription.min_discount):
            return False, ()

        available_sizes = _normalize_size_set(
            product.in_stock_sizes, category_type=category_type, bucket=bucket
        )
        if uses_size_filter:
            matched_keys = set(user_sizes).intersection(available_sizes)
            if not matched_keys:
                return False, ()
            matched = tuple(sorted({available_sizes[k] for k in matched_keys}))
            return True, matched
        return True, tuple(sorted(set(available_sizes.values())))

    # critical_stock
    critical_sizes = _normalize_size_set(
        event.affected_sizes, category_type=category_type, bucket=bucket
    )
    if not critical_sizes:
        return False, ()
    if uses_size_filter:
        matched_keys = set(user_sizes).intersection(critical_sizes)
        if not matched_keys:
            return False, ()
        matched = tuple(sorted({critical_sizes[k] for k in matched_keys}))
        return True, matched
    return True, tuple(sorted(set(critical_sizes.values())))


def _format_price_tr(value: Decimal | None, currency: str) -> str:
    if value is None:
        return ""
    quantized = value.quantize(Decimal("0.01"))
    text = f"{quantized:,.2f}".replace(",", "_").replace(".", ",").replace("_", ".")
    if text.endswith(",00"):
        text = text[:-3]
    symbol = "TL" if currency == "TRY" else currency
    return f"{text} {symbol}"


def build_push_payload(
    event: VerifiedProductEvent,
    product: ProductSnapshot,
    matched_sizes: Sequence[str],
    *,
    brand_display_name: str | None = None,
) -> dict[str, Any]:
    """Service Worker (`web/public/sw.js`) ile birebir uyumlu Web Push JSON yükü üretir."""
    brand_label = brand_display_name or product.brand.replace("_", " ").title()
    safe_url = normalize_https_url(product.product_url) or "/"
    sizes_preview = ", ".join(list(matched_sizes)[:5])

    if event.event_type == "price_drop":
        pct = int(event.discount_rate.quantize(Decimal("1")))
        title = f"{brand_label} · %{pct} Gerçek İndirim"
        old_str = _format_price_tr(event.old_price, product.currency)
        new_str = _format_price_tr(event.new_price, product.currency)
        body = f"{product.title} — {old_str} → {new_str}"
        if sizes_preview:
            body = f"{body} (Beden: {sizes_preview})"
    else:
        title = f"{brand_label} · Kritik Stok"
        body = f"{product.title} — Son stoklar"
        if sizes_preview:
            body = f"{body}: {sizes_preview}"

    return {
        "title": title[:120],
        "body": body[:280],
        "url": safe_url,
        "tag": f"{event.event_type}:{event.id}",
        "type": event.event_type,
        "brand": event.brand,
        "event_id": event.id,
    }


class PushSenderProtocol(Protocol):
    """Enjekte edilebilir / mocklanabilir Web Push gönderici sözleşmesi."""

    def send(
        self,
        subscription: PushSubscription,
        payload: Mapping[str, Any],
    ) -> PushSendResult:
        ...


class _SafePushSession(requests.Session):
    """Yönlendirmeleri ve ortam proxy/.netrc ayarlarını kesin olarak kapatan push oturumu."""

    def __init__(self) -> None:
        super().__init__()
        self.trust_env = False

    def request(
        self,
        method: str | bytes,
        url: str | bytes,
        *args: Any,
        **kwargs: Any,
    ) -> requests.Response:
        kwargs["allow_redirects"] = False
        return super().request(method, url, *args, **kwargs)

    def send(
        self,
        request: requests.PreparedRequest,
        **kwargs: Any,
    ) -> requests.Response:
        kwargs["allow_redirects"] = False
        return super().send(request, **kwargs)


class PyWebPushSender:
    """`pywebpush==2.5.0` tabanlı VAPID Web Push gönderici."""

    def __init__(
        self,
        *,
        vapid_private_key: str | None = None,
        vapid_claims_sub: str | None = None,
        ttl: int = DEFAULT_PUSH_TTL_SECONDS,
        timeout: int = DEFAULT_PUSH_TIMEOUT_SECONDS,
        dns_resolver: Callable[[str], Iterable[str]] | None = None,
    ) -> None:
        self._vapid_private_key = vapid_private_key
        self._vapid_claims_sub = vapid_claims_sub
        self.ttl = max(60, int(ttl))
        self.timeout = max(1, int(timeout))
        self._dns_resolver = dns_resolver

    def _resolve_vapid(self) -> tuple[str, str]:
        try:
            from dotenv import load_dotenv

            load_dotenv(override=False)
        except ImportError:
            pass

        private_key = (
            self._vapid_private_key
            or os.environ.get("VAPID_PRIVATE_KEY", "")
        ).strip()
        claims_sub = (
            self._vapid_claims_sub
            or os.environ.get("VAPID_CLAIMS_SUB", "")
            or os.environ.get("VAPID_SUBJECT", "")
        ).strip()

        if not private_key or not claims_sub:
            raise RuntimeError(
                "Canlı Web Push gönderimi için VAPID_PRIVATE_KEY ve VAPID_CLAIMS_SUB "
                "ortam değişkenleri tanımlı olmalıdır."
            )
        return private_key, claims_sub

    def send(
        self,
        subscription: PushSubscription,
        payload: Mapping[str, Any],
    ) -> PushSendResult:
        try:
            safe_endpoint = validate_push_endpoint(
                subscription.endpoint,
                resolve_dns=True,
                resolver=self._dns_resolver,
            )
        except PushEndpointBlockedError as exc:
            logger.warning(
                sanitize_log_text(
                    f"Güvensiz push endpoint engellendi: sub_id={subscription.id} "
                    f"endpoint={mask_endpoint(subscription.endpoint)} reason={exc}"
                )
            )
            return PushSendResult(
                ok=False,
                http_status=None,
                error_code="PUSH_ENDPOINT_BLOCKED",
            )

        from pywebpush import WebPushException, webpush

        private_key, claims_sub = self._resolve_vapid()
        try:
            with _SafePushSession() as session:
                response = webpush(
                    subscription_info={
                        "endpoint": safe_endpoint,
                        "keys": {
                            "p256dh": subscription.p256dh,
                            "auth": subscription.auth,
                        },
                    },
                    data=json.dumps(payload, ensure_ascii=False),
                    vapid_private_key=private_key,
                    vapid_claims={"sub": claims_sub},
                    ttl=self.ttl,
                    timeout=self.timeout,
                    requests_session=session,
                )
            status = int(getattr(response, "status_code", 201) or 201)
            if 200 <= status < 300:
                return PushSendResult(ok=True, http_status=status)
            return PushSendResult(
                ok=False,
                http_status=status,
                error_code=sanitize_error_code(f"HTTP_{status}"),
            )
        except WebPushException as exc:
            resp = getattr(exc, "response", None)
            status = getattr(resp, "status_code", None)
            status_int = int(status) if isinstance(status, int) else None
            code = f"HTTP_{status_int}" if status_int else "WEBPUSH_EXCEPTION"
            return PushSendResult(
                ok=False,
                http_status=status_int,
                error_code=sanitize_error_code(code),
            )
        except Exception as exc:  # noqa: BLE001
            return PushSendResult(
                ok=False,
                http_status=None,
                error_code=sanitize_error_code(type(exc).__name__),
            )


class NotifierStorageProtocol(Protocol):
    """Bildirim motorunun veritabanı erişim sözleşmesi (`products` salt okunur)."""

    def fetch_pending_events(
        self,
        *,
        limit: int = DEFAULT_EVENT_LIMIT,
        run_id: str | None = None,
        include_notified: bool = False,
    ) -> list[VerifiedProductEvent]:
        ...

    def fetch_products_by_ids(
        self,
        product_ids: Sequence[str],
    ) -> dict[str, ProductSnapshot]:
        ...

    def fetch_active_subscriptions(self) -> list[PushSubscription]:
        ...

    def fetch_existing_delivery_keys(
        self,
        event_ids: Sequence[str],
    ) -> set[tuple[str, str]]:
        ...

    def reserve_delivery(
        self,
        event_id: str,
        subscription_id: str,
        *,
        sent_at: datetime,
    ) -> bool:
        """`(event_id, subscription_id)` benzersiz anahtarını ayırır; zaten varsa `False` döner."""
        ...

    def finalize_delivery(
        self,
        event_id: str,
        subscription_id: str,
        *,
        status: str,
        http_status: int | None,
        error_code: str | None,
        sent_at: datetime,
    ) -> None:
        ...

    def deactivate_subscription(
        self,
        subscription_id: str,
        *,
        reason: str,
    ) -> None:
        ...

    def touch_subscription_notified(
        self,
        subscription_id: str,
        *,
        notified_at: datetime,
    ) -> None:
        ...

    def mark_event_notified(
        self,
        event_id: str,
        *,
        notified_at: datetime,
    ) -> None:
        ...


class InMemoryNotifierStorage:
    """Test ve çevrimdışı simülasyon için bellek-içi bildirim deposu.

    `products` tablosuna asla yazım yapmaz (`products_write_count` her zaman `0` kalır)
    ve `notification_deliveries` üzerinde `(event_id, subscription_id)` benzersizliğini
    PostgreSQL kısıtıyla birebir aynı biçimde uygular.
    """

    def __init__(
        self,
        *,
        events: Sequence[VerifiedProductEvent] = (),
        products: Mapping[str, ProductSnapshot] | None = None,
        subscriptions: Sequence[PushSubscription] = (),
    ) -> None:
        self.events: dict[str, VerifiedProductEvent] = {ev.id: ev for ev in events}
        self._products: dict[str, ProductSnapshot] = dict(products or {})
        self.subscriptions: dict[str, PushSubscription] = {
            sub.id: sub for sub in subscriptions
        }
        self.deactivated_reasons: dict[str, str] = {}
        self.last_notified_by_subscription: dict[str, datetime] = {}
        self.deliveries: dict[tuple[str, str], dict[str, Any]] = {}
        self.products_write_count: int = 0
        self.db_write_count: int = 0

    def fetch_pending_events(
        self,
        *,
        limit: int = DEFAULT_EVENT_LIMIT,
        run_id: str | None = None,
        include_notified: bool = False,
    ) -> list[VerifiedProductEvent]:
        result: list[VerifiedProductEvent] = []
        for ev in self.events.values():
            if not include_notified and ev.notified_at is not None:
                continue
            if run_id is not None and ev.run_id != run_id:
                continue
            result.append(ev)
        result.sort(
            key=lambda item: (
                item.created_at or datetime.min.replace(tzinfo=timezone.utc),
                item.id,
            )
        )
        return result[: max(1, int(limit))]

    def fetch_products_by_ids(
        self,
        product_ids: Sequence[str],
    ) -> dict[str, ProductSnapshot]:
        return {pid: self._products[pid] for pid in product_ids if pid in self._products}

    def fetch_active_subscriptions(self) -> list[PushSubscription]:
        valid: list[PushSubscription] = []
        for sub in self.subscriptions.values():
            if not sub.is_active:
                continue
            try:
                validate_push_endpoint(sub.endpoint, resolve_dns=False)
            except PushEndpointBlockedError as exc:
                logger.warning(
                    sanitize_log_text(
                        f"Geçersiz push endpoint abonelik yüklemesinde elendi: "
                        f"sub_id={sub.id} endpoint={mask_endpoint(sub.endpoint)} reason={exc}"
                    )
                )
                continue
            valid.append(sub)
        return valid

    def fetch_existing_delivery_keys(
        self,
        event_ids: Sequence[str],
    ) -> set[tuple[str, str]]:
        id_set = set(event_ids)
        return {key for key in self.deliveries if key[0] in id_set}

    def reserve_delivery(
        self,
        event_id: str,
        subscription_id: str,
        *,
        sent_at: datetime,
    ) -> bool:
        key = (event_id, subscription_id)
        if key in self.deliveries:
            return False
        self.deliveries[key] = {
            "event_id": event_id,
            "subscription_id": subscription_id,
            "status": "pending",
            "http_status": None,
            "error_code": None,
            "sent_at": sent_at,
        }
        self.db_write_count += 1
        return True

    def finalize_delivery(
        self,
        event_id: str,
        subscription_id: str,
        *,
        status: str,
        http_status: int | None,
        error_code: str | None,
        sent_at: datetime,
    ) -> None:
        key = (event_id, subscription_id)
        self.deliveries[key] = {
            "event_id": event_id,
            "subscription_id": subscription_id,
            "status": status,
            "http_status": http_status,
            "error_code": error_code,
            "sent_at": sent_at,
        }
        self.db_write_count += 1

    def deactivate_subscription(
        self,
        subscription_id: str,
        *,
        reason: str,
    ) -> None:
        sub = self.subscriptions.get(subscription_id)
        if sub is not None:
            self.subscriptions[subscription_id] = replace(sub, is_active=False)
            self.deactivated_reasons[subscription_id] = reason
            self.db_write_count += 1

    def touch_subscription_notified(
        self,
        subscription_id: str,
        *,
        notified_at: datetime,
    ) -> None:
        self.last_notified_by_subscription[subscription_id] = notified_at
        self.db_write_count += 1

    def mark_event_notified(
        self,
        event_id: str,
        *,
        notified_at: datetime,
    ) -> None:
        ev = self.events.get(event_id)
        if ev is not None:
            self.events[event_id] = replace(ev, notified_at=notified_at)
            self.db_write_count += 1


class SupabaseNotifierStorage:
    """Supabase PostgreSQL sunucu-tarafı bildirim deposu.

    Yalnızca `SUPABASE_URL` ve `SUPABASE_SERVICE_ROLE_KEY` kullanır; asla `select('*')`
    kullanmaz ve `products` tablosuna hiçbir yazım işlemi yapmaz.
    """

    def __init__(
        self,
        client: Any | None = None,
        *,
        batch_size: int = DEFAULT_BATCH_SIZE,
        page_size: int = DEFAULT_PAGE_SIZE,
    ) -> None:
        self.batch_size = max(1, int(batch_size))
        self.page_size = max(1, int(page_size))
        self._client = client if client is not None else self._create_client_from_env()

    @staticmethod
    def _create_client_from_env() -> Any:
        try:
            from dotenv import load_dotenv

            load_dotenv(override=False)
        except ImportError:
            pass

        supabase_url = os.environ.get("SUPABASE_URL", "").strip()
        service_role_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
        if not supabase_url or not service_role_key:
            raise RuntimeError(
                "Bildirim motoru için SUPABASE_URL ve SUPABASE_SERVICE_ROLE_KEY "
                "ortam değişkenleri tanımlı olmalıdır."
            )

        from supabase import create_client

        return create_client(supabase_url, service_role_key)

    def fetch_pending_events(
        self,
        *,
        limit: int = DEFAULT_EVENT_LIMIT,
        run_id: str | None = None,
        include_notified: bool = False,
    ) -> list[VerifiedProductEvent]:
        query = (
            self._client.table("product_events")
            .select(PENDING_EVENT_COLUMNS)
            .order("created_at", desc=False)
            .order("id", desc=False)
            .limit(max(1, int(limit)))
        )
        if not include_notified:
            query = query.is_("notified_at", "null")
        if run_id is not None:
            query = query.eq("run_id", run_id)

        response = query.execute()
        rows = getattr(response, "data", None) or []
        return [parse_event_row(row) for row in rows]

    def fetch_products_by_ids(
        self,
        product_ids: Sequence[str],
    ) -> dict[str, ProductSnapshot]:
        unique_ids = list(dict.fromkeys(pid for pid in product_ids if pid))
        if not unique_ids:
            return {}

        snapshots: dict[str, ProductSnapshot] = {}
        for chunk in _chunked(unique_ids, self.batch_size):
            response = (
                self._client.table("products")
                .select(PRODUCT_SNAPSHOT_COLUMNS)
                .in_("id", list(chunk))
                .execute()
            )
            rows = getattr(response, "data", None) or []
            for row in rows:
                snap = parse_product_snapshot_row(row)
                snapshots[snap.id] = snap
        return snapshots

    def fetch_active_subscriptions(self) -> list[PushSubscription]:
        subscriptions: list[PushSubscription] = []
        offset = 0
        while True:
            query = (
                self._client.table("push_subscriptions")
                .select(ACTIVE_SUBSCRIPTION_COLUMNS)
                .eq("is_active", True)
                .order("id", desc=False)
            )
            if hasattr(query, "range"):
                query = query.range(offset, offset + self.page_size - 1)
            response = query.execute()
            rows = getattr(response, "data", None) or []
            for row in rows:
                sub = parse_subscription_row(row)
                try:
                    validate_push_endpoint(sub.endpoint, resolve_dns=False)
                except PushEndpointBlockedError as exc:
                    logger.warning(
                        sanitize_log_text(
                            f"Geçersiz push endpoint abonelik yüklemesinde elendi: "
                            f"sub_id={sub.id} endpoint={mask_endpoint(sub.endpoint)} reason={exc}"
                        )
                    )
                    continue
                subscriptions.append(sub)
            if len(rows) < self.page_size:
                break
            offset += self.page_size
        return subscriptions

    def fetch_existing_delivery_keys(
        self,
        event_ids: Sequence[str],
    ) -> set[tuple[str, str]]:
        unique_ids = list(dict.fromkeys(eid for eid in event_ids if eid))
        if not unique_ids:
            return set()

        keys: set[tuple[str, str]] = set()
        for chunk in _chunked(unique_ids, self.batch_size):
            response = (
                self._client.table("notification_deliveries")
                .select(DELIVERY_KEY_COLUMNS)
                .in_("event_id", list(chunk))
                .execute()
            )
            rows = getattr(response, "data", None) or []
            for row in rows:
                ev_id = str(row.get("event_id") or "").strip()
                sub_id = str(row.get("subscription_id") or "").strip()
                if ev_id and sub_id:
                    keys.add((ev_id, sub_id))
        return keys

    def reserve_delivery(
        self,
        event_id: str,
        subscription_id: str,
        *,
        sent_at: datetime,
    ) -> bool:
        response = (
            self._client.table("notification_deliveries")
            .upsert(
                {
                    "event_id": event_id,
                    "subscription_id": subscription_id,
                    "status": "pending",
                    "http_status": None,
                    "error_code": None,
                    "sent_at": sent_at.isoformat(),
                },
                on_conflict="event_id,subscription_id",
                ignore_duplicates=True,
            )
            .execute()
        )
        rows = getattr(response, "data", None)
        return bool(rows)

    def finalize_delivery(
        self,
        event_id: str,
        subscription_id: str,
        *,
        status: str,
        http_status: int | None,
        error_code: str | None,
        sent_at: datetime,
    ) -> None:
        (
            self._client.table("notification_deliveries")
            .update(
                {
                    "status": status,
                    "http_status": http_status,
                    "error_code": error_code,
                    "sent_at": sent_at.isoformat(),
                }
            )
            .eq("event_id", event_id)
            .eq("subscription_id", subscription_id)
            .execute()
        )

    def deactivate_subscription(
        self,
        subscription_id: str,
        *,
        reason: str,
    ) -> None:
        (
            self._client.table("push_subscriptions")
            .update(
                {
                    "is_active": False,
                    "deactivated_reason": reason,
                }
            )
            .eq("id", subscription_id)
            .execute()
        )

    def touch_subscription_notified(
        self,
        subscription_id: str,
        *,
        notified_at: datetime,
    ) -> None:
        (
            self._client.table("push_subscriptions")
            .update({"last_notified_at": notified_at.isoformat()})
            .eq("id", subscription_id)
            .execute()
        )

    def mark_event_notified(
        self,
        event_id: str,
        *,
        notified_at: datetime,
    ) -> None:
        (
            self._client.table("product_events")
            .update({"notified_at": notified_at.isoformat()})
            .eq("id", event_id)
            .execute()
        )


def notify_pending_events(
    storage: NotifierStorageProtocol,
    sender: PushSenderProtocol | None = None,
    *,
    dry_run: bool = False,
    limit: int = DEFAULT_EVENT_LIMIT,
    run_id: str | None = None,
    include_notified: bool = False,
    registry: BrandRegistry | None = None,
    now_fn: Callable[[], datetime] = _utc_now,
) -> NotificationSummary:
    """Doğrulanmış olayları aktif aboneliklerle eşleştirip mükerrer-korumalı gönderir.

    - `dry_run=True` iken 0 Web Push gönderimi ve 0 veritabanı yazımı yapılır.
    - HTTP `404` / `410` yanıtlarında ilgili abonelik anında pasifleştirilir (`is_active=False`).
    - Log çıktılarında push `endpoint` URL'leri maskelenir.
    """
    brand_names: dict[str, str] = {}
    if registry is not None:
        brand_names = {b.slug: b.name for b in registry.brands}
    else:
        try:
            loaded = load_brand_registry()
            brand_names = {b.slug: b.name for b in loaded.brands}
        except Exception:  # noqa: BLE001
            brand_names = {}

    events = storage.fetch_pending_events(
        limit=limit,
        run_id=run_id,
        include_notified=include_notified,
    )
    subscriptions = storage.fetch_active_subscriptions()

    if not events:
        return NotificationSummary(
            dry_run=dry_run,
            events_scanned=0,
            active_subscriptions=len(subscriptions),
            matched_pairs=0,
            already_delivered_skipped=0,
            sent_count=0,
            failed_count=0,
            deactivated_count=0,
            deactivated_subscription_ids=(),
            events_marked_notified=0,
        )

    products_by_id = storage.fetch_products_by_ids([ev.product_id for ev in events])
    existing_keys = storage.fetch_existing_delivery_keys([ev.id for ev in events])

    active_sender = sender if sender is not None else PyWebPushSender()
    deactivated_ids: list[str] = []
    deactivated_set: set[str] = set()

    matched_pairs = 0
    already_delivered_skipped = 0
    sent_count = 0
    failed_count = 0
    events_marked_notified = 0

    for event in events:
        product = products_by_id.get(event.product_id)

        for subscription in subscriptions:
            if subscription.id in deactivated_set:
                continue

            matched, matched_sizes = match_event_to_subscription(
                event, product, subscription
            )
            if not matched or product is None:
                continue

            matched_pairs += 1
            pair_key = (event.id, subscription.id)
            if pair_key in existing_keys:
                already_delivered_skipped += 1
                continue

            if dry_run:
                continue

            now = now_fn()
            reserved = storage.reserve_delivery(
                event.id,
                subscription.id,
                sent_at=now,
            )
            if not reserved:
                existing_keys.add(pair_key)
                already_delivered_skipped += 1
                continue

            existing_keys.add(pair_key)
            payload = build_push_payload(
                event,
                product,
                matched_sizes,
                brand_display_name=brand_names.get(event.brand),
            )

            try:
                result = active_sender.send(subscription, payload)
            except Exception as exc:  # noqa: BLE001
                result = PushSendResult(
                    ok=False,
                    http_status=None,
                    error_code=sanitize_error_code(type(exc).__name__),
                )

            if result.ok:
                storage.finalize_delivery(
                    event.id,
                    subscription.id,
                    status="sent",
                    http_status=result.http_status or 201,
                    error_code=None,
                    sent_at=now,
                )
                storage.touch_subscription_notified(subscription.id, notified_at=now)
                sent_count += 1
            elif result.http_status in (404, 410):
                reason = "http_404" if result.http_status == 404 else "http_410"
                storage.finalize_delivery(
                    event.id,
                    subscription.id,
                    status="gone",
                    http_status=result.http_status,
                    error_code=sanitize_error_code(reason),
                    sent_at=now,
                )
                storage.deactivate_subscription(subscription.id, reason=reason)
                deactivated_set.add(subscription.id)
                deactivated_ids.append(subscription.id)
                logger.info(
                    sanitize_log_text(
                        f"Ölü abonelik otomatik pasifleştirildi: sub_id={subscription.id} "
                        f"status={result.http_status} endpoint={mask_endpoint(subscription.endpoint)}"
                    )
                )
            else:
                safe_code = sanitize_error_code(result.error_code)
                storage.finalize_delivery(
                    event.id,
                    subscription.id,
                    status="failed",
                    http_status=result.http_status,
                    error_code=safe_code,
                    sent_at=now,
                )
                failed_count += 1
                logger.warning(
                    sanitize_log_text(
                        f"Push gönderimi başarısız: sub_id={subscription.id} "
                        f"event_id={event.id} status={result.http_status} "
                        f"code={safe_code} endpoint={mask_endpoint(subscription.endpoint)}"
                    )
                )

        if not dry_run and event.notified_at is None:
            storage.mark_event_notified(event.id, notified_at=now_fn())
            events_marked_notified += 1

    return NotificationSummary(
        dry_run=dry_run,
        events_scanned=len(events),
        active_subscriptions=len(subscriptions),
        matched_pairs=matched_pairs,
        already_delivered_skipped=already_delivered_skipped,
        sent_count=sent_count,
        failed_count=failed_count,
        deactivated_count=len(deactivated_ids),
        deactivated_subscription_ids=tuple(deactivated_ids),
        events_marked_notified=events_marked_notified,
    )


def build_argument_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m scraper.notifier",
        description="İndirim Radarı Web Push bildirim motoru",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="0 push gönderimi ve 0 veritabanı yazımı ile eşleşme simülasyonu çalıştır.",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=DEFAULT_EVENT_LIMIT,
        help="Tek çalıştırmada işlenecek maksimum doğrulanmış olay sayısı.",
    )
    parser.add_argument(
        "--run-id",
        default=None,
        help="Yalnızca belirli bir tarama çalışmasına ait olayları işle.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="json_output",
        help="Özeti JSON biçiminde yazdır.",
    )
    return parser


def run_cli(
    argv: Sequence[str] | None = None,
    *,
    storage: NotifierStorageProtocol | None = None,
    sender: PushSenderProtocol | None = None,
) -> tuple[int, NotificationSummary]:
    parser = build_argument_parser()
    args = parser.parse_args(argv)

    active_storage: NotifierStorageProtocol = (
        storage if storage is not None else SupabaseNotifierStorage()
    )
    summary = notify_pending_events(
        active_storage,
        sender=sender,
        dry_run=args.dry_run,
        limit=args.limit,
        run_id=args.run_id,
    )

    if args.json_output:
        print(json.dumps(summary.to_dict(), ensure_ascii=False, indent=2))
    else:
        mode = "DRY-RUN" if summary.dry_run else "LIVE"
        print(
            f"[notifier] mode={mode} events={summary.events_scanned} "
            f"subs={summary.active_subscriptions} matched={summary.matched_pairs} "
            f"sent={summary.sent_count} skipped_dup={summary.already_delivered_skipped} "
            f"deactivated={summary.deactivated_count} failed={summary.failed_count}"
        )

    return 0, summary


def main(argv: Sequence[str] | None = None) -> int:
    exit_code, _ = run_cli(argv)
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
