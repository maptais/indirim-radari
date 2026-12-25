"""Veri modelleri ve Faz 2 Supabase şema sözleşmesi doğrulayıcıları."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
import re
from typing import Any

ADULT_GENDERS: tuple[str, ...] = ("men", "women", "unisex")
VALID_CATEGORY_TYPES: tuple[str, ...] = ("clothing", "shoes", "mixed")
VALID_SIZE_STATUSES: tuple[str, ...] = ("in_stock", "critical", "out_of_stock", "unknown")
VALID_RUN_STATUSES: tuple[str, ...] = ("complete", "partial", "failed")
VALID_EVENT_TYPES: tuple[str, ...] = ("price_drop", "critical_stock")

_HTTPS_URL_RE = re.compile(r"^https://\S+$")
_CURRENCY_RE = re.compile(r"^[A-Z]{3}$")
_ERROR_CODE_RE = re.compile(r"^[A-Z0-9_]{1,64}$")

_LETTER_SIZE_RANK: dict[str, int] = {
    "XXXS": 0,
    "3XS": 0,
    "XXS": 1,
    "2XS": 1,
    "XS": 2,
    "S": 3,
    "M": 4,
    "L": 5,
    "XL": 6,
    "XXL": 7,
    "2XL": 7,
    "XXXL": 8,
    "3XL": 8,
    "XXXXL": 9,
    "4XL": 9,
    "XXXXXL": 10,
    "5XL": 10,
    "ONE SIZE": 11,
    "STD": 11,
    "OS": 11,
}
_SIZE_FRAC_RE = re.compile(r"^(\d+(?:\.\d+)?)\s+([12])/([23])$")
_SIZE_PAIR_RE = re.compile(r"^W?(\d+(?:\.\d+)?)[/\-xX](\d+(?:\.\d+)?)$")
_SIZE_NUM_RE = re.compile(r"^W?(\d+(?:\.\d+)?)$")


def logical_size_sort_key(size: str) -> tuple[int, float, float, str]:
    """Bedenleri alfabetik değil mantıksal sırada (XXS..3XL, ardından sayısal artan) sıralar."""
    cleaned = size.strip().upper()
    if cleaned in _LETTER_SIZE_RANK:
        return (0, float(_LETTER_SIZE_RANK[cleaned]), 0.0, cleaned)
    m_frac = _SIZE_FRAC_RE.match(cleaned)
    if m_frac:
        base = float(m_frac.group(1))
        frac = int(m_frac.group(2)) / int(m_frac.group(3))
        return (1, base + frac, 0.0, cleaned)
    m_pair = _SIZE_PAIR_RE.match(cleaned)
    if m_pair:
        return (1, float(m_pair.group(1)), float(m_pair.group(2)), cleaned)
    m_num = _SIZE_NUM_RE.match(cleaned)
    if m_num:
        return (1, float(m_num.group(1)), 0.0, cleaned)
    return (2, 0.0, 0.0, cleaned)


def format_decimal_price(value: Decimal | None) -> float | None:
    """Decimal fiyatı 2 ondalık basamaklı JSON uyumlu sayıya dönüştürür."""
    if value is None:
        return None
    return float(value.quantize(Decimal("0.01")))


def format_timestamp(value: datetime | None) -> str | None:
    """Zaman damgasını ISO-8601 UTC dizgesine dönüştürür."""
    if value is None:
        return None
    return value.isoformat()


@dataclass(frozen=True)
class SizeStock:
    """Tek bir bedenin stok temsili (`public.products.sizes` JSONB öğesi).

    Faz 2 `public.is_valid_sizes_jsonb` kısıtlarıyla birebir uyumludur:
    - `size`: boş olmayan, en çok 32 karakterlik metin.
    - `status`: `in_stock | critical | out_of_stock | unknown`.
    - `unknown` iken `qty` mutlaka `None` olmalıdır.
    - `out_of_stock` iken `qty` yalnızca `None` veya `0` olabilir.
    - `in_stock` / `critical` iken `qty` verilmişse `>= 1` tam sayı olmalıdır.
    """

    size: str
    status: str
    qty: int | None = None

    def __post_init__(self) -> None:
        cleaned = self.size.strip() if isinstance(self.size, str) else ""
        if not cleaned or len(cleaned) > 32:
            raise ValueError(f"Geçersiz beden etiketi: {self.size!r}")
        object.__setattr__(self, "size", cleaned)

        if self.status not in VALID_SIZE_STATUSES:
            raise ValueError(f"Geçersiz stok durumu: {self.status!r}")

        if self.qty is not None:
            if isinstance(self.qty, bool) or not isinstance(self.qty, int):
                raise ValueError(f"Stok adedi tam sayı veya None olmalıdır: {self.qty!r}")
            if self.qty < 0:
                raise ValueError(f"Stok adedi negatif olamaz: {self.qty!r}")
            if self.status == "unknown":
                raise ValueError("Stok durumu 'unknown' iken qty None olmalıdır.")
            if self.status == "out_of_stock" and self.qty != 0:
                raise ValueError("Stok durumu 'out_of_stock' iken qty yalnızca 0 veya None olabilir.")
            if self.status in ("in_stock", "critical") and self.qty == 0:
                raise ValueError("Stok durumu 'in_stock'/'critical' iken qty 0 olamaz.")

    def to_dict(self) -> dict[str, Any]:
        return {
            "size": self.size,
            "status": self.status,
            "qty": self.qty,
        }


@dataclass
class ProductCandidate:
    """Marka adaptörünün liste veya detay aşamasında ürettiği ham ürün adayı."""

    brand: str
    external_id: str
    title: str
    gender: str | None = None
    category_type: str | None = None
    product_url: str = ""
    image_url: str | None = None
    currency: str = "TRY"
    list_price: Any = None
    current_price: Any = None
    sizes: list[Any] = field(default_factory=list)
    category: str | None = None
    tags: list[str] = field(default_factory=list)
    detail_url: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class NormalizedProduct:
    """Doğrulanmış, yetişkin filtresinden geçmiş, kurallara hazır ürün kaydı."""

    brand: str
    external_id: str
    title: str
    gender: str
    category_type: str
    product_url: str
    image_url: str | None
    currency: str
    list_price: Decimal | None
    current_price: Decimal
    sizes: tuple[SizeStock, ...]

    def __post_init__(self) -> None:
        if not self.brand or not self.brand.strip():
            raise ValueError("Marka slug alanı boş olamaz.")
        if not self.external_id or not self.external_id.strip():
            raise ValueError("external_id boş olamaz.")
        if not self.title or not self.title.strip():
            raise ValueError("title boş olamaz.")
        if self.gender not in ADULT_GENDERS:
            raise ValueError(f"Geçersiz yetişkin cinsiyeti: {self.gender!r}")
        if self.category_type not in VALID_CATEGORY_TYPES:
            raise ValueError(f"Geçersiz kategori tipi: {self.category_type!r}")
        if not _HTTPS_URL_RE.match(self.product_url):
            raise ValueError(f"product_url yalnızca https:// olmalıdır: {self.product_url!r}")
        if self.image_url is not None and not _HTTPS_URL_RE.match(self.image_url):
            raise ValueError(f"image_url None veya https:// olmalıdır: {self.image_url!r}")
        if not _CURRENCY_RE.match(self.currency):
            raise ValueError(f"currency 3 büyük harf ISO kodu olmalıdır: {self.currency!r}")
        if self.current_price <= Decimal("0"):
            raise ValueError(f"current_price pozitif olmalıdır: {self.current_price!r}")
        if self.list_price is not None and self.list_price <= Decimal("0"):
            raise ValueError(f"list_price None veya pozitif olmalıdır: {self.list_price!r}")

    @property
    def critical_sizes(self) -> tuple[str, ...]:
        return tuple(
            sorted(
                {item.size for item in self.sizes if item.status == "critical"},
                key=logical_size_sort_key,
            )
        )

    @property
    def in_stock_sizes(self) -> tuple[str, ...]:
        return tuple(
            sorted(
                {item.size for item in self.sizes if item.status in ("in_stock", "critical")},
                key=logical_size_sort_key,
            )
        )


@dataclass(frozen=True)
class ExistingProductState:
    """Veritabanında mevcut bir ürünün kural motoru için minimum sütun özeti."""

    id: str | None
    brand: str
    external_id: str
    current_price: Decimal
    prev_verified_price: Decimal | None = None
    prev_price_at: datetime | None = None
    critical_sizes: tuple[str, ...] = ()
    sizes: tuple[dict[str, Any], ...] = ()
    is_active: bool = True
    last_seen_run_id: str | None = None

    def known_critical_sizes(self) -> set[str]:
        result = {s.strip() for s in self.critical_sizes if isinstance(s, str) and s.strip()}
        for item in self.sizes:
            if isinstance(item, dict) and item.get("status") == "critical":
                size_label = item.get("size")
                if isinstance(size_label, str) and size_label.strip():
                    result.add(size_label.strip())
        return result


@dataclass(frozen=True)
class ProductUpsertRecord:
    """`public.products` tablosuna toplu upsert için hazırlanan kayıt."""

    brand: str
    external_id: str
    title: str
    gender: str
    category_type: str
    product_url: str
    image_url: str | None
    currency: str
    list_price: Decimal | None
    current_price: Decimal
    prev_verified_price: Decimal | None
    prev_price_at: datetime | None
    sizes: tuple[SizeStock, ...]
    is_active: bool
    last_seen_run_id: str
    last_seen_at: datetime

    def __post_init__(self) -> None:
        if (self.prev_verified_price is None) != (self.prev_price_at is None):
            raise ValueError(
                "prev_verified_price ve prev_price_at birlikte None veya birlikte dolu olmalıdır."
            )

    def to_db_row(self) -> dict[str, Any]:
        """Faz 2 `public.products` upsert satırını döndürür.

        Üretilmiş sütunlar (`discount_rate`, `list_discount_rate`) ve tetikleyici
        tarafından hesaplanan sütunlar (`in_stock_sizes`, `critical_sizes`,
        `has_critical_stock`) PostgreSQL tarafından doldurulur; gönderilmez.
        """
        return {
            "brand": self.brand,
            "external_id": self.external_id,
            "title": self.title,
            "gender": self.gender,
            "category_type": self.category_type,
            "product_url": self.product_url,
            "image_url": self.image_url,
            "currency": self.currency,
            "list_price": format_decimal_price(self.list_price),
            "current_price": format_decimal_price(self.current_price),
            "prev_verified_price": format_decimal_price(self.prev_verified_price),
            "prev_price_at": format_timestamp(self.prev_price_at),
            "sizes": [item.to_dict() for item in self.sizes],
            "is_active": self.is_active,
            "last_seen_run_id": self.last_seen_run_id,
            "last_seen_at": format_timestamp(self.last_seen_at),
        }


@dataclass(frozen=True)
class ProductEventRecord:
    """`public.product_events` tablosuna yazılacak fiyat düşüşü veya kritik stok olayı."""

    event_type: str
    brand: str
    external_id: str
    gender: str
    run_id: str
    dedupe_key: str
    product_id: str | None = None
    old_price: Decimal | None = None
    new_price: Decimal | None = None
    discount_rate: Decimal = Decimal("0.00")
    affected_sizes: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if self.event_type not in VALID_EVENT_TYPES:
            raise ValueError(f"Geçersiz olay türü: {self.event_type!r}")
        if self.gender not in ADULT_GENDERS:
            raise ValueError(f"Geçersiz cinsiyet: {self.gender!r}")
        if not self.dedupe_key or not self.dedupe_key.strip():
            raise ValueError("dedupe_key boş olamaz.")
        if self.event_type == "price_drop":
            if self.old_price is None or self.new_price is None:
                raise ValueError("price_drop olayında old_price ve new_price zorunludur.")
            if not (self.new_price < self.old_price):
                raise ValueError("price_drop olayında new_price < old_price olmalıdır.")
            if self.discount_rate <= Decimal("0.00"):
                raise ValueError("price_drop olayında discount_rate > 0 olmalıdır.")
        elif self.event_type == "critical_stock":
            if len(self.affected_sizes) == 0:
                raise ValueError("critical_stock olayında en az 1 beden bulunmalıdır.")

    def with_product_id(self, product_id: str) -> ProductEventRecord:
        return ProductEventRecord(
            event_type=self.event_type,
            brand=self.brand,
            external_id=self.external_id,
            gender=self.gender,
            run_id=self.run_id,
            dedupe_key=self.dedupe_key,
            product_id=product_id,
            old_price=self.old_price,
            new_price=self.new_price,
            discount_rate=self.discount_rate,
            affected_sizes=self.affected_sizes,
        )

    def to_db_row(self) -> dict[str, Any]:
        if not self.product_id:
            raise ValueError("product_events satırı yazılmadan önce product_id atanmalıdır.")
        return {
            "product_id": self.product_id,
            "run_id": self.run_id,
            "event_type": self.event_type,
            "brand": self.brand,
            "gender": self.gender,
            "old_price": format_decimal_price(self.old_price),
            "new_price": format_decimal_price(self.new_price),
            "discount_rate": format_decimal_price(self.discount_rate),
            "affected_sizes": list(self.affected_sizes),
            "dedupe_key": self.dedupe_key,
        }


@dataclass(frozen=True)
class ScrapeRunRecord:
    """`public.scrape_runs` tablosuna yazılacak marka çalışma özeti."""

    run_id: str
    group_name: str
    brand: str
    status: str
    started_at: datetime
    finished_at: datetime
    duration_ms: int
    scraped_count: int = 0
    upserted_count: int = 0
    deactivated_count: int = 0
    events_created_count: int = 0
    skipped_kids_count: int = 0
    budget_exhausted: bool = False
    error_code: str | None = None
    error_detail: str | None = None

    def __post_init__(self) -> None:
        if self.status not in VALID_RUN_STATUSES:
            raise ValueError(f"Geçersiz scrape_runs durumu: {self.status!r}")
        if self.finished_at < self.started_at:
            raise ValueError("finished_at, started_at değerinden küçük olamaz.")
        for name, val in (
            ("duration_ms", self.duration_ms),
            ("scraped_count", self.scraped_count),
            ("upserted_count", self.upserted_count),
            ("deactivated_count", self.deactivated_count),
            ("events_created_count", self.events_created_count),
            ("skipped_kids_count", self.skipped_kids_count),
        ):
            if val < 0:
                raise ValueError(f"{name} negatif olamaz: {val}")
        if self.error_code is not None and not _ERROR_CODE_RE.match(self.error_code):
            raise ValueError(
                f"error_code ^[A-Z0-9_]{{1,64}}$ biçimine uymalıdır: {self.error_code!r}"
            )

    def to_db_row(self) -> dict[str, Any]:
        return {
            "run_id": self.run_id,
            "group_name": self.group_name,
            "brand": self.brand,
            "status": self.status,
            "started_at": format_timestamp(self.started_at),
            "finished_at": format_timestamp(self.finished_at),
            "duration_ms": self.duration_ms,
            "scraped_count": self.scraped_count,
            "upserted_count": self.upserted_count,
            "deactivated_count": self.deactivated_count,
            "events_created_count": self.events_created_count,
            "skipped_kids_count": self.skipped_kids_count,
            "budget_exhausted": self.budget_exhausted,
            "error_code": self.error_code,
            "error_detail": self.error_detail,
        }


@dataclass(frozen=True)
class ScrapeExecutionResult:
    """Tek bir marka taramasının uçtan uca çalışma sonucu."""

    run: ScrapeRunRecord
    upserts: tuple[ProductUpsertRecord, ...]
    events: tuple[ProductEventRecord, ...]
    detail_order_genders: tuple[str, ...] = ()
    dry_run: bool = False
