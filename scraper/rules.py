"""Gerçek indirim ve kritik stok olay üretim kural motoru."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP

from scraper.models import (
    ExistingProductState,
    NormalizedProduct,
    ProductEventRecord,
    ProductUpsertRecord,
)
from scraper.normalization import is_excluded_hosiery_or_socks, is_kids_product

ZERO_RATE = Decimal("0.00")
MAX_RATE = Decimal("100.00")
MIN_STORE_DISCOUNT_PERCENT = Decimal("5.00")


def is_excluded_catalog_product(
    title: str = "",
    *,
    category: str | None = None,
    url: str | None = None,
    detail_url: str | None = None,
    gender: str | None = None,
    tags: tuple[str, ...] | list[str] | None = None,
    sizes: tuple[object, ...] | list[object] | None = None,
    category_type: str | None = None,
) -> bool:
    """Çocuk veya çorap/külotlu çorap ürünlerini katalog kapsamı dışında bırakır."""
    if is_kids_product(
        title,
        category=category,
        url=url,
        detail_url=detail_url,
        gender=gender,
        tags=tags,
        sizes=sizes,
        category_type=category_type,
    ):
        return True
    return is_excluded_hosiery_or_socks(
        title,
        category=category,
        url=url,
        detail_url=detail_url,
        tags=tags,
    )


@dataclass(frozen=True)
class RuleEvaluationResult:
    """Tek bir ürün için kural motorunun ürettiği upsert kaydı ve olaylar."""

    upsert: ProductUpsertRecord
    events: tuple[ProductEventRecord, ...]


def calculate_discount_rate(old_price: Decimal, new_price: Decimal) -> Decimal:
    """Doğrulanmış gerçek düşüş yüzdesini Faz 2 SQL formülüyle birebir hesaplar.

    SQL karşılığı (`public.products.discount_rate`):
    `LEAST(100.00, GREATEST(0.00, ROUND(((old - new) / old) * 100.0, 2)))`
    """
    if old_price <= Decimal("0") or new_price >= old_price:
        return ZERO_RATE
    raw = ((old_price - new_price) / old_price) * Decimal("100")
    rounded = raw.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    if rounded < ZERO_RATE:
        return ZERO_RATE
    if rounded > MAX_RATE:
        return MAX_RATE
    return rounded


def has_qualifying_store_discount(
    list_price: Decimal | None,
    current_price: Decimal | None,
    *,
    min_discount_percent: Decimal = MIN_STORE_DISCOUNT_PERCENT,
) -> bool:
    """Ürünün gerçek mağaza indirimi (`list_price > current_price` ve `>= min_discount_percent`) taşıdığını doğrular."""
    if list_price is None or current_price is None:
        return False
    if current_price <= Decimal("0") or list_price <= current_price:
        return False
    return calculate_discount_rate(list_price, current_price) >= min_discount_percent


def build_price_drop_dedupe_key(
    brand: str,
    external_id: str,
    old_price: Decimal,
    new_price: Decimal,
    observed_at: datetime,
) -> str:
    """Aynı fiyat geçişinin tekilleştirme anahtarını üretir."""
    day = observed_at.date().isoformat()
    return f"price_drop:{brand}:{external_id}:{old_price:.2f}->{new_price:.2f}:{day}"


def build_critical_stock_dedupe_key(
    brand: str,
    external_id: str,
    affected_sizes: tuple[str, ...],
    observed_at: datetime,
) -> str:
    """İlk kez kritik stoğa geçen bedenler için tekilleştirme anahtarını üretir."""
    day = observed_at.date().isoformat()
    joined = ",".join(sorted(affected_sizes))
    return f"critical_stock:{brand}:{external_id}:{joined}:{day}"


def evaluate_product_rules(
    product: NormalizedProduct,
    existing: ExistingProductState | None,
    *,
    run_id: str,
    observed_at: datetime,
) -> RuleEvaluationResult:
    """Ürün için gerçek indirim ve ilk kritik stok geçişi kurallarını değerlendirir.

    Kurallar:
    1. İlk gözlem (`existing is None`):
       - Yalnızca ürün kaydı oluşturulur (`prev_verified_price=None`, `prev_price_at=None`).
       - Hiçbir `price_drop` veya `critical_stock` olayı üretilmez.
    2. Doğrulanmış fiyat düşüşü (`new_price < existing.current_price`):
       - `prev_verified_price = existing.current_price`, `prev_price_at = observed_at` atanır.
       - `discount_rate > 0` ise tek seferlik `price_drop` olayı (`dedupe_key` ile) üretilir.
    3. Aynı fiyat tekrarı (`new_price == existing.current_price`):
       - Mevcut `prev_verified_price` ve `prev_price_at` korunur (DB'deki doğrulanmış indirim
         gösterimi bozulmaz).
       - Yeni `price_drop` olayı üretilmez.
    4. Fiyat artışı (`new_price > existing.current_price`):
       - `prev_verified_price = existing.current_price`, `prev_price_at = observed_at` güncellenir
         (böylece üretilmiş `discount_rate` 0.00 olur).
       - Olay üretilmez.
    5. Kritik stok geçişi:
       - Yalnızca mevcut üründe daha önce `critical` olmayan ve şimdi `critical` durumuna geçen
         stokta bedenler için `critical_stock` olayı üretilir.
       - `out_of_stock` ve `unknown` bedenler için asla kritik stok olayı üretilmez.
    """
    new_price = product.current_price.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    events: list[ProductEventRecord] = []

    if existing is None:
        upsert = ProductUpsertRecord(
            brand=product.brand,
            external_id=product.external_id,
            title=product.title,
            gender=product.gender,
            category_type=product.category_type,
            product_url=product.product_url,
            image_url=product.image_url,
            currency=product.currency,
            list_price=product.list_price,
            current_price=new_price,
            prev_verified_price=None,
            prev_price_at=None,
            sizes=product.sizes,
            is_active=True,
            last_seen_run_id=run_id,
            last_seen_at=observed_at,
        )
        return RuleEvaluationResult(upsert=upsert, events=())

    old_price = existing.current_price.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

    if new_price < old_price:
        prev_verified_price: Decimal | None = old_price
        prev_price_at: datetime | None = observed_at
        rate = calculate_discount_rate(old_price, new_price)
        if rate > ZERO_RATE:
            events.append(
                ProductEventRecord(
                    event_type="price_drop",
                    brand=product.brand,
                    external_id=product.external_id,
                    gender=product.gender,
                    run_id=run_id,
                    dedupe_key=build_price_drop_dedupe_key(
                        product.brand,
                        product.external_id,
                        old_price,
                        new_price,
                        observed_at,
                    ),
                    product_id=existing.id,
                    old_price=old_price,
                    new_price=new_price,
                    discount_rate=rate,
                    affected_sizes=(),
                )
            )
    elif new_price == old_price:
        # Aynı fiyat tekrarında önceki doğrulanmış referans fiyat ve tarih korunur.
        if existing.prev_verified_price is not None and existing.prev_price_at is not None:
            prev_verified_price = existing.prev_verified_price.quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )
            prev_price_at = existing.prev_price_at
        else:
            prev_verified_price = None
            prev_price_at = None
    else:
        # Fiyat artışı: yeni referans önceki fiyat olur; DB'de discount_rate 0.00'a döner.
        prev_verified_price = old_price
        prev_price_at = observed_at

    # İlk kez critical durumuna geçen stokta bedenleri bul.
    current_critical = {item.size for item in product.sizes if item.status == "critical"}
    previous_critical = existing.known_critical_sizes()
    newly_critical = tuple(sorted(current_critical - previous_critical))

    if newly_critical:
        events.append(
            ProductEventRecord(
                event_type="critical_stock",
                brand=product.brand,
                external_id=product.external_id,
                gender=product.gender,
                run_id=run_id,
                dedupe_key=build_critical_stock_dedupe_key(
                    product.brand,
                    product.external_id,
                    newly_critical,
                    observed_at,
                ),
                product_id=existing.id,
                old_price=None,
                new_price=new_price,
                discount_rate=ZERO_RATE,
                affected_sizes=newly_critical,
            )
        )

    upsert = ProductUpsertRecord(
        brand=product.brand,
        external_id=product.external_id,
        title=product.title,
        gender=product.gender,
        category_type=product.category_type,
        product_url=product.product_url,
        image_url=product.image_url,
        currency=product.currency,
        list_price=product.list_price,
        current_price=new_price,
        prev_verified_price=prev_verified_price,
        prev_price_at=prev_price_at,
        sizes=product.sizes,
        is_active=True,
        last_seen_run_id=run_id,
        last_seen_at=observed_at,
    )
    return RuleEvaluationResult(upsert=upsert, events=tuple(events))
