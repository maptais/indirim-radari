"""İndirim Radarı — Kaydedilen Ürünler Web Push Bildirim Motoru (`python -m scraper.notifier`).

Kurallar:
- Yalnızca kullanıcıların kaydettiği (`public.saved_products`) ürünler için bildirim gönderir;
  tüm kataloğa veya genel kategorilere toplu bildirim gönderilmez.
- 1) Tekrar İndirim Bildirimi (`saved_price_drop`):
     Kaydedilen ürünün `current_price` değeri kaydedildiği andaki (`saved_price`) veya
     önceki taramadaki (`prev_verified_price`) fiyatın (ve varsa `last_notified_price`'ın)
     altına düştüğünde gönderilir.
- 2) 3 Günde Bir Hatırlatma (`saved_reminder`):
     Kaydedilen ürün hâlâ aktif ve indirimdeyse (`list_price > current_price`) ve
     kaydedilme / son hatırlatma zamanından en az 72 saat (3 gün) geçtiyse gönderilir;
     `last_reminded_at` ile 72 saatten sık tekrar gönderilmesi engellenir.
- `products` tablosuna asla yazım yapılmaz (salt okunur ürün özeti), `select('*')` kullanılmaz.
- HTTP `404` / `410` dönen ölü abonelikler otomatik olarak `is_active = False` yapılır.
- Log ve özet çıktılarında push `endpoint` URL'leri, anahtarlar ve gizli değerler maskelenir.
"""

from __future__ import annotations

import argparse
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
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
from scraper.normalization import normalize_https_url
from scraper.rules import calculate_discount_rate

logger = logging.getLogger("indirim_radari.notifier")

# `02-performans-ve-hiz.mdc` gereği asla `select('*')` kullanılmaz.
SAVED_PRODUCT_COLUMNS = (
    "user_id,product_id,saved_price,last_notified_price,last_reminded_at,created_at"
)
PRODUCT_SNAPSHOT_COLUMNS = (
    "id,brand,title,gender,category_type,product_url,image_url,currency,"
    "list_price,current_price,prev_verified_price,is_active"
)
ACTIVE_SUBSCRIPTION_COLUMNS = (
    "id,user_id,endpoint,p256dh,auth,notify_saved_price_drop,"
    "notify_saved_reminder,notify_price_drop,is_active"
)

REMINDER_COOLDOWN = timedelta(hours=72)
DEFAULT_BATCH_SIZE = 200
DEFAULT_PAGE_SIZE = 500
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
    """Web Push `endpoint` URL'sini SSRF ve sağlayıcı allowlist kurallarına göre doğrular."""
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
    if not raw:
        return "PUSH_ERROR"
    cleaned = _ERROR_CODE_SANITIZE_RE.sub("_", raw.upper()).strip("_")
    return (cleaned or "PUSH_ERROR")[:64]


def _parse_iso_datetime(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)
    if isinstance(value, str) and value.strip():
        raw = value.strip()
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        dt = datetime.fromisoformat(raw)
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)
    return None


def _parse_optional_decimal(value: Any) -> Decimal | None:
    if value is None or value == "":
        return None
    try:
        dec = Decimal(str(value))
        return dec if dec > Decimal("0") else None
    except Exception:  # noqa: BLE001
        return None


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _chunked(items: Sequence[Any], size: int) -> list[Sequence[Any]]:
    step = max(1, int(size))
    return [items[i : i + step] for i in range(0, len(items), step)]


@dataclass(frozen=True)
class SavedProductRecord:
    """`public.saved_products` tablosundan okunan kullanıcı kayıtlı ürün satırı."""

    user_id: str
    product_id: str
    created_at: datetime
    saved_price: Decimal | None = None
    last_notified_price: Decimal | None = None
    last_reminded_at: datetime | None = None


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
    list_price: Decimal | None = None
    prev_verified_price: Decimal | None = None
    image_url: str | None = None
    is_active: bool = True


@dataclass(frozen=True)
class PushSubscription:
    """`public.push_subscriptions` tablosundan okunan kullanıcıya bağlı aktif abonelik."""

    id: str
    endpoint: str
    p256dh: str
    auth: str
    user_id: str | None = None
    notify_saved_price_drop: bool = True
    notify_saved_reminder: bool = True
    is_active: bool = True


@dataclass(frozen=True)
class PushSendResult:
    """Tek bir Web Push gönderim denemesinin sonucu."""

    ok: bool
    http_status: int | None = None
    error_code: str | None = None


@dataclass(frozen=True)
class NotificationSummary:
    """`notify_saved_products()` çalışma özeti (gizli bilgi veya endpoint içermez)."""

    dry_run: bool
    saved_items_scanned: int
    active_subscriptions: int
    price_drop_matched: int
    reminder_matched: int
    sent_count: int
    failed_count: int
    deactivated_count: int
    deactivated_subscription_ids: tuple[str, ...]

    def to_dict(self) -> dict[str, Any]:
        return {
            "dry_run": self.dry_run,
            "saved_items_scanned": self.saved_items_scanned,
            "active_subscriptions": self.active_subscriptions,
            "price_drop_matched": self.price_drop_matched,
            "reminder_matched": self.reminder_matched,
            "sent_count": self.sent_count,
            "failed_count": self.failed_count,
            "deactivated_count": self.deactivated_count,
            "deactivated_subscription_ids": list(self.deactivated_subscription_ids),
        }


def parse_saved_product_row(row: Mapping[str, Any]) -> SavedProductRecord:
    created = _parse_iso_datetime(row.get("created_at")) or _utc_now()
    return SavedProductRecord(
        user_id=str(row.get("user_id") or "").strip(),
        product_id=str(row.get("product_id") or "").strip(),
        created_at=created,
        saved_price=_parse_optional_decimal(row.get("saved_price")),
        last_notified_price=_parse_optional_decimal(row.get("last_notified_price")),
        last_reminded_at=_parse_iso_datetime(row.get("last_reminded_at")),
    )


def parse_product_snapshot_row(row: Mapping[str, Any]) -> ProductSnapshot:
    return ProductSnapshot(
        id=str(row["id"]).strip(),
        brand=str(row.get("brand") or "").strip().lower(),
        title=str(row.get("title") or "").strip(),
        gender=str(row.get("gender") or "").strip().lower(),
        category_type=str(row.get("category_type") or "clothing").strip().lower(),
        product_url=str(row.get("product_url") or "").strip(),
        image_url=str(row["image_url"]).strip() if row.get("image_url") else None,
        currency=str(row.get("currency") or "TRY").strip().upper(),
        list_price=_parse_optional_decimal(row.get("list_price")),
        current_price=Decimal(str(row.get("current_price") or "0")),
        prev_verified_price=_parse_optional_decimal(row.get("prev_verified_price")),
        is_active=bool(row.get("is_active", True)),
    )


def parse_subscription_row(row: Mapping[str, Any]) -> PushSubscription:
    raw_uid = row.get("user_id")
    user_id = str(raw_uid).strip() if isinstance(raw_uid, str) and raw_uid.strip() else None
    raw_drop = row.get("notify_saved_price_drop")
    if raw_drop is None:
        raw_drop = row.get("notify_price_drop", True)
    raw_rem = row.get("notify_saved_reminder", True)
    return PushSubscription(
        id=str(row["id"]).strip(),
        user_id=user_id,
        endpoint=str(row.get("endpoint") or "").strip(),
        p256dh=str(row.get("p256dh") or "").strip(),
        auth=str(row.get("auth") or "").strip(),
        notify_saved_price_drop=bool(raw_drop),
        notify_saved_reminder=bool(raw_rem),
        is_active=bool(row.get("is_active", True)),
    )


def _format_price_tr_symbol(value: Decimal, currency: str = "TRY") -> str:
    quantized = value.quantize(Decimal("0.01"))
    text = f"{quantized:,.2f}".replace(",", "_").replace(".", ",").replace("_", ".")
    if text.endswith(",00"):
        text = text[:-3]
    if currency == "TRY":
        return f"₺{text}"
    return f"{text} {currency}"


def evaluate_saved_price_drop(
    saved: SavedProductRecord,
    product: ProductSnapshot,
) -> tuple[Decimal, Decimal, Decimal] | None:
    """Kaydedilen üründe yeni fiyat düşüşü varsa `(old_price, new_price, discount_percent)` döner.

    Kurallar:
    - Daha önce fiyat düşüşü bildirildiyse (`last_notified_price`), yalnızca bunun da altına
      düşünce tekrar bildirim gider (mükerrer spam engellenir).
    - Henüz bildirilmediyse `saved_price` veya önceki tarama (`prev_verified_price`) fiyatının
      altına düşmesi kontrol edilir.
    """
    if not product.is_active or product.current_price <= Decimal("0"):
        return None
    if normalize_https_url(product.product_url) is None:
        return None

    new_price = product.current_price.quantize(Decimal("0.01"))
    baseline: Decimal | None = None

    if saved.last_notified_price is not None:
        if new_price < saved.last_notified_price:
            baseline = saved.last_notified_price.quantize(Decimal("0.01"))
    else:
        candidates: list[Decimal] = []
        if saved.saved_price is not None and new_price < saved.saved_price:
            candidates.append(saved.saved_price.quantize(Decimal("0.01")))
        if (
            product.prev_verified_price is not None
            and new_price < product.prev_verified_price
        ):
            candidates.append(product.prev_verified_price.quantize(Decimal("0.01")))
        if candidates:
            # Kullanıcının kaydettiği fiyat varsa öncelikle onu, yoksa önceki tarama fiyatını göster
            baseline = candidates[0]

    if baseline is None or new_price >= baseline:
        return None

    rate = calculate_discount_rate(baseline, new_price)
    if rate <= Decimal("0"):
        return None
    return baseline, new_price, rate


def is_saved_reminder_due(
    saved: SavedProductRecord,
    product: ProductSnapshot,
    *,
    now: datetime,
    cooldown: timedelta = REMINDER_COOLDOWN,
) -> Decimal | None:
    """Ürün hâlâ aktif + indirimde ve >= 72 saat geçtiyse mağaza indirim oranını döner."""
    if not product.is_active or product.current_price <= Decimal("0"):
        return None
    if normalize_https_url(product.product_url) is None:
        return None
    if product.list_price is None or product.list_price <= product.current_price:
        return None

    anchor = saved.last_reminded_at or saved.created_at
    if (now - anchor) < cooldown:
        return None

    rate = calculate_discount_rate(product.list_price, product.current_price)
    if rate <= Decimal("0"):
        return None
    return rate


def build_saved_price_drop_payload(
    product: ProductSnapshot,
    old_price: Decimal,
    new_price: Decimal,
    discount_rate: Decimal,
    *,
    brand_display_name: str | None = None,
) -> dict[str, Any]:
    """Kaydedilen ürün tekrar fiyat düşüşü bildirimi JSON yükü."""
    brand_label = (brand_display_name or product.brand.replace("_", " ")).upper()
    safe_url = normalize_https_url(product.product_url) or "/saved"
    pct = int(discount_rate.quantize(Decimal("1")))
    old_str = _format_price_tr_symbol(old_price, product.currency)
    new_str = _format_price_tr_symbol(new_price, product.currency)
    title = f"Fiyat Düştü • {brand_label}"
    body = f"{product.title}: {old_str} → {new_str} (-%{pct})"
    return {
        "title": title[:120],
        "body": body[:280],
        "url": safe_url,
        "tag": f"saved_price_drop:{product.id}:{new_price:.2f}",
        "type": "saved_price_drop",
        "brand": product.brand,
        "product_id": product.id,
    }


def build_saved_reminder_payload(
    product: ProductSnapshot,
    discount_rate: Decimal,
    *,
    now: datetime,
    brand_display_name: str | None = None,
) -> dict[str, Any]:
    """3 günde bir "Beğendiğiniz ürün hâlâ indirimde" hatırlatma JSON yükü."""
    brand_label = (brand_display_name or product.brand.replace("_", " ")).upper()
    safe_url = normalize_https_url(product.product_url) or "/saved"
    pct = int(discount_rate.quantize(Decimal("1")))
    cur_str = _format_price_tr_symbol(product.current_price, product.currency)
    title = f"Beğendiğiniz ürün hâlâ indirimde • {brand_label}"
    body = f"{product.title} şu an {cur_str} (-%{pct})"
    return {
        "title": title[:120],
        "body": body[:280],
        "url": safe_url,
        "tag": f"saved_reminder:{product.id}:{now.date().isoformat()}",
        "type": "saved_reminder",
        "brand": product.brand,
        "product_id": product.id,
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
    """Kaydedilen ürün bildirim motorunun depolama sözleşmesi (`products` salt okunur)."""

    def fetch_active_subscriptions(self) -> list[PushSubscription]:
        ...

    def fetch_saved_products_for_users(
        self,
        user_ids: Sequence[str],
    ) -> list[SavedProductRecord]:
        ...

    def fetch_products_by_ids(
        self,
        product_ids: Sequence[str],
    ) -> dict[str, ProductSnapshot]:
        ...

    def update_saved_notification_state(
        self,
        user_id: str,
        product_id: str,
        *,
        last_notified_price: Decimal | None = None,
        last_reminded_at: datetime | None = None,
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


class InMemoryNotifierStorage:
    """Test ve çevrimdışı simülasyon için bellek-içi bildirim deposu."""

    def __init__(
        self,
        *,
        saved_products: Sequence[SavedProductRecord] = (),
        products: Mapping[str, ProductSnapshot] | None = None,
        subscriptions: Sequence[PushSubscription] = (),
    ) -> None:
        self.saved_products: dict[tuple[str, str], SavedProductRecord] = {
            (sp.user_id, sp.product_id): sp for sp in saved_products
        }
        self._products: dict[str, ProductSnapshot] = dict(products or {})
        self.subscriptions: dict[str, PushSubscription] = {
            sub.id: sub for sub in subscriptions
        }
        self.deactivated_reasons: dict[str, str] = {}
        self.last_notified_by_subscription: dict[str, datetime] = {}
        self.products_write_count: int = 0
        self.db_write_count: int = 0

    def fetch_active_subscriptions(self) -> list[PushSubscription]:
        valid: list[PushSubscription] = []
        for sub in self.subscriptions.values():
            if not sub.is_active or not sub.user_id:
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

    def fetch_saved_products_for_users(
        self,
        user_ids: Sequence[str],
    ) -> list[SavedProductRecord]:
        uid_set = set(user_ids)
        return [
            rec
            for rec in self.saved_products.values()
            if rec.user_id in uid_set
        ]

    def fetch_products_by_ids(
        self,
        product_ids: Sequence[str],
    ) -> dict[str, ProductSnapshot]:
        return {pid: self._products[pid] for pid in product_ids if pid in self._products}

    def update_saved_notification_state(
        self,
        user_id: str,
        product_id: str,
        *,
        last_notified_price: Decimal | None = None,
        last_reminded_at: datetime | None = None,
    ) -> None:
        key = (user_id, product_id)
        existing = self.saved_products.get(key)
        if existing is None:
            return
        self.saved_products[key] = replace(
            existing,
            last_notified_price=(
                last_notified_price
                if last_notified_price is not None
                else existing.last_notified_price
            ),
            last_reminded_at=(
                last_reminded_at
                if last_reminded_at is not None
                else existing.last_reminded_at
            ),
        )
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


class SupabaseNotifierStorage:
    """Supabase PostgreSQL sunucu-tarafı kaydedilen ürün bildirim deposu.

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

    def fetch_active_subscriptions(self) -> list[PushSubscription]:
        subscriptions: list[PushSubscription] = []
        offset = 0
        while True:
            query = (
                self._client.table("push_subscriptions")
                .select(ACTIVE_SUBSCRIPTION_COLUMNS)
                .eq("is_active", True)
                .not_.is_("user_id", "null")
                .order("id", desc=False)
            )
            if hasattr(query, "range"):
                query = query.range(offset, offset + self.page_size - 1)
            response = query.execute()
            rows = getattr(response, "data", None) or []
            for row in rows:
                sub = parse_subscription_row(row)
                if not sub.user_id:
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
                subscriptions.append(sub)
            if len(rows) < self.page_size:
                break
            offset += self.page_size
        return subscriptions

    def fetch_saved_products_for_users(
        self,
        user_ids: Sequence[str],
    ) -> list[SavedProductRecord]:
        unique_users = list(dict.fromkeys(uid for uid in user_ids if uid))
        if not unique_users:
            return []

        records: list[SavedProductRecord] = []
        for chunk in _chunked(unique_users, self.batch_size):
            response = (
                self._client.table("saved_products")
                .select(SAVED_PRODUCT_COLUMNS)
                .in_("user_id", list(chunk))
                .execute()
            )
            rows = getattr(response, "data", None) or []
            for row in rows:
                rec = parse_saved_product_row(row)
                if rec.user_id and rec.product_id:
                    records.append(rec)
        return records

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

    def update_saved_notification_state(
        self,
        user_id: str,
        product_id: str,
        *,
        last_notified_price: Decimal | None = None,
        last_reminded_at: datetime | None = None,
    ) -> None:
        patch: dict[str, Any] = {}
        if last_notified_price is not None:
            patch["last_notified_price"] = float(last_notified_price.quantize(Decimal("0.01")))
        if last_reminded_at is not None:
            patch["last_reminded_at"] = last_reminded_at.isoformat()
        if not patch:
            return
        (
            self._client.table("saved_products")
            .update(patch)
            .eq("user_id", user_id)
            .eq("product_id", product_id)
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


def notify_saved_products(
    storage: NotifierStorageProtocol,
    sender: PushSenderProtocol | None = None,
    *,
    dry_run: bool = False,
    registry: BrandRegistry | None = None,
    now_fn: Callable[[], datetime] = _utc_now,
    reminder_cooldown: timedelta = REMINDER_COOLDOWN,
) -> NotificationSummary:
    """Yalnızca kullanıcıların kaydettiği (`saved_products`) ürünler için bildirim gönderir.

    1) Kaydedilen ürün fiyatı kaydedildiği / önceki tarama fiyatının altına düştüyse:
       `Fiyat Düştü • [MARKA]` bildirimi gönderir.
    2) Ürün hâlâ aktif ve indirimdeyse ve son hatırlatmadan / kayıttan >= 72 saat geçtiyse:
       `Beğendiğiniz ürün hâlâ indirimde • [MARKA]` bildirimi gönderir.
    - `dry_run=True` iken 0 Web Push gönderimi ve 0 veritabanı yazımı yapılır.
    - HTTP `404` / `410` yanıtlarında ilgili abonelik otomatik pasifleştirilir.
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

    subscriptions = storage.fetch_active_subscriptions()
    subs_by_user: dict[str, list[PushSubscription]] = {}
    for sub in subscriptions:
        if sub.user_id:
            subs_by_user.setdefault(sub.user_id, []).append(sub)

    if not subs_by_user:
        return NotificationSummary(
            dry_run=dry_run,
            saved_items_scanned=0,
            active_subscriptions=len(subscriptions),
            price_drop_matched=0,
            reminder_matched=0,
            sent_count=0,
            failed_count=0,
            deactivated_count=0,
            deactivated_subscription_ids=(),
        )

    saved_records = storage.fetch_saved_products_for_users(list(subs_by_user.keys()))
    if not saved_records:
        return NotificationSummary(
            dry_run=dry_run,
            saved_items_scanned=0,
            active_subscriptions=len(subscriptions),
            price_drop_matched=0,
            reminder_matched=0,
            sent_count=0,
            failed_count=0,
            deactivated_count=0,
            deactivated_subscription_ids=(),
        )

    products_by_id = storage.fetch_products_by_ids([r.product_id for r in saved_records])
    active_sender = sender if sender is not None else PyWebPushSender()

    deactivated_ids: list[str] = []
    deactivated_set: set[str] = set()
    price_drop_matched = 0
    reminder_matched = 0
    sent_count = 0
    failed_count = 0

    def _deliver_to_user_subs(
        target_subs: Sequence[PushSubscription],
        payload: Mapping[str, Any],
        now: datetime,
    ) -> bool:
        nonlocal sent_count, failed_count
        any_sent = False
        for subscription in target_subs:
            if subscription.id in deactivated_set:
                continue
            try:
                result = active_sender.send(subscription, payload)
            except Exception as exc:  # noqa: BLE001
                result = PushSendResult(
                    ok=False,
                    http_status=None,
                    error_code=sanitize_error_code(type(exc).__name__),
                )

            if result.ok:
                storage.touch_subscription_notified(subscription.id, notified_at=now)
                sent_count += 1
                any_sent = True
            elif result.http_status in (404, 410):
                reason = "http_404" if result.http_status == 404 else "http_410"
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
                failed_count += 1
                logger.warning(
                    sanitize_log_text(
                        f"Push gönderimi başarısız: sub_id={subscription.id} "
                        f"status={result.http_status} code={safe_code} "
                        f"endpoint={mask_endpoint(subscription.endpoint)}"
                    )
                )
        return any_sent

    for saved in saved_records:
        product = products_by_id.get(saved.product_id)
        if product is None or not product.is_active:
            continue

        user_subs = [
            s for s in subs_by_user.get(saved.user_id, ()) if s.id not in deactivated_set
        ]
        if not user_subs:
            continue

        now = now_fn()

        # 1) Önce tekrar fiyat düşüşü kontrolü
        drop = evaluate_saved_price_drop(saved, product)
        if drop is not None:
            drop_subs = [s for s in user_subs if s.notify_saved_price_drop]
            if drop_subs:
                old_price, new_price, rate = drop
                price_drop_matched += len(drop_subs)
                if not dry_run:
                    payload = build_saved_price_drop_payload(
                        product,
                        old_price,
                        new_price,
                        rate,
                        brand_display_name=brand_names.get(product.brand),
                    )
                    if _deliver_to_user_subs(drop_subs, payload, now):
                        storage.update_saved_notification_state(
                            saved.user_id,
                            saved.product_id,
                            last_notified_price=new_price,
                            last_reminded_at=now,
                        )
                continue

        # 2) Fiyat düşüşü yoksa 3 günde bir (72 saat) hatırlatma kontrolü
        rem_rate = is_saved_reminder_due(
            saved,
            product,
            now=now,
            cooldown=reminder_cooldown,
        )
        if rem_rate is not None:
            rem_subs = [s for s in user_subs if s.notify_saved_reminder]
            if rem_subs:
                reminder_matched += len(rem_subs)
                if not dry_run:
                    payload = build_saved_reminder_payload(
                        product,
                        rem_rate,
                        now=now,
                        brand_display_name=brand_names.get(product.brand),
                    )
                    if _deliver_to_user_subs(rem_subs, payload, now):
                        storage.update_saved_notification_state(
                            saved.user_id,
                            saved.product_id,
                            last_reminded_at=now,
                        )

    return NotificationSummary(
        dry_run=dry_run,
        saved_items_scanned=len(saved_records),
        active_subscriptions=len(subscriptions),
        price_drop_matched=price_drop_matched,
        reminder_matched=reminder_matched,
        sent_count=sent_count,
        failed_count=failed_count,
        deactivated_count=len(deactivated_ids),
        deactivated_subscription_ids=tuple(deactivated_ids),
    )


# Geriye dönük uyumluluk takma adı
notify_pending_events = notify_saved_products


def build_argument_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m scraper.notifier",
        description="İndirim Radarı — Kaydedilen Ürünler Web Push Bildirim Motoru",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="0 push gönderimi ve 0 veritabanı yazımı ile simülasyon modunda çalıştır.",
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
) -> tuple[int, dict[str, Any]]:
    parser = build_argument_parser()
    args = parser.parse_args(argv)

    active_storage = storage if storage is not None else SupabaseNotifierStorage()
    summary = notify_saved_products(
        active_storage,
        sender=sender,
        dry_run=args.dry_run,
    )
    payload = summary.to_dict()

    if args.json_output:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        mode = "DRY-RUN" if summary.dry_run else "LIVE"
        print(
            f"[notifier] mode={mode} saved={summary.saved_items_scanned} "
            f"subs={summary.active_subscriptions} price_drops={summary.price_drop_matched} "
            f"reminders={summary.reminder_matched} sent={summary.sent_count} "
            f"failed={summary.failed_count} deactivated={summary.deactivated_count}"
        )
    return 0, payload


def main(argv: Sequence[str] | None = None) -> int:
    code, _ = run_cli(argv)
    return code


if __name__ == "__main__":
    sys.exit(main())
