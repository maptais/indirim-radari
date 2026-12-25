"""Gerçek indirim / kritik stok kural motoru ve sahte saatli 210 sn bütçe kesintisi testleri."""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime, timezone
from decimal import Decimal
import unittest

import httpx

from scraper.base import BaseScraper
from scraper.budget import BudgetExhaustedError, SoftBudgetTimer
from scraper.config import load_brand_registry
from scraper.http_client import SafeHttpClient
from scraper.models import (
    ExistingProductState,
    NormalizedProduct,
    ProductCandidate,
    ProductEventRecord,
    ProductUpsertRecord,
    SizeStock,
)
from scraper.normalization import normalize_size_stock
from scraper.rules import calculate_discount_rate, evaluate_product_rules
from scraper.storage import DryRunStorage


class FakeClock:
    def __init__(self, start: float = 0.0) -> None:
        self.now = float(start)

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += float(seconds)


def _sample_product(
    *,
    price: str = "1000.00",
    list_price: str | None = "1200.00",
    sizes: tuple[SizeStock, ...] = (SizeStock("M", "in_stock", 5),),
) -> NormalizedProduct:
    return NormalizedProduct(
        brand="zara",
        external_id="ZR-100",
        title="Yün Palto",
        gender="women",
        category_type="clothing",
        product_url="https://www.zara.com/tr/tr/yun-palto-p100.html",
        image_url="https://static.zara.net/p100.jpg",
        currency="TRY",
        list_price=Decimal(list_price) if list_price is not None else None,
        current_price=Decimal(price),
        sizes=sizes,
    )


class TestPriceAndStockRuleEngine(unittest.TestCase):
    def setUp(self) -> None:
        self.now = datetime(2026, 12, 15, 12, 0, 0, tzinfo=timezone.utc)
        self.prev_time = datetime(2026, 12, 14, 10, 0, 0, tzinfo=timezone.utc)

    def test_first_observation_creates_record_without_events(self) -> None:
        product = _sample_product(
            price="800.00",
            list_price="1200.00",
            sizes=(SizeStock("M", "critical", 1), SizeStock("L", "out_of_stock", 0)),
        )
        res = evaluate_product_rules(product, existing=None, run_id="run-1", observed_at=self.now)

        self.assertIsNone(res.upsert.prev_verified_price)
        self.assertIsNone(res.upsert.prev_price_at)
        self.assertEqual(res.upsert.current_price, Decimal("800.00"))
        self.assertEqual(res.events, ())

    def test_verified_price_drop_emits_single_event_with_exact_discount_rate(self) -> None:
        self.assertEqual(
            calculate_discount_rate(Decimal("1000.00"), Decimal("800.00")),
            Decimal("20.00"),
        )
        existing = ExistingProductState(
            id="prod-uuid-1",
            brand="zara",
            external_id="ZR-100",
            current_price=Decimal("1000.00"),
            prev_verified_price=None,
            prev_price_at=None,
            critical_sizes=(),
        )
        product = _sample_product(price="800.00")
        res = evaluate_product_rules(product, existing=existing, run_id="run-2", observed_at=self.now)

        self.assertEqual(res.upsert.prev_verified_price, Decimal("1000.00"))
        self.assertEqual(res.upsert.prev_price_at, self.now)
        self.assertEqual(len(res.events), 1)
        ev = res.events[0]
        self.assertEqual(ev.event_type, "price_drop")
        self.assertEqual(ev.old_price, Decimal("1000.00"))
        self.assertEqual(ev.new_price, Decimal("800.00"))
        self.assertEqual(ev.discount_rate, Decimal("20.00"))
        self.assertIn("1000.00->800.00", ev.dedupe_key)

    def test_repeated_same_price_preserves_prev_verified_price_and_emits_no_event(self) -> None:
        existing = ExistingProductState(
            id="prod-uuid-1",
            brand="zara",
            external_id="ZR-100",
            current_price=Decimal("800.00"),
            prev_verified_price=Decimal("1000.00"),
            prev_price_at=self.prev_time,
            critical_sizes=(),
        )
        product = _sample_product(price="800.00")
        res = evaluate_product_rules(product, existing=existing, run_id="run-3", observed_at=self.now)

        self.assertEqual(res.upsert.prev_verified_price, Decimal("1000.00"))
        self.assertEqual(res.upsert.prev_price_at, self.prev_time)
        self.assertEqual(res.events, ())

    def test_price_increase_updates_prev_verified_price_and_emits_no_event(self) -> None:
        existing = ExistingProductState(
            id="prod-uuid-1",
            brand="zara",
            external_id="ZR-100",
            current_price=Decimal("800.00"),
            prev_verified_price=Decimal("1000.00"),
            prev_price_at=self.prev_time,
        )
        product = _sample_product(price="950.00")
        res = evaluate_product_rules(product, existing=existing, run_id="run-4", observed_at=self.now)

        self.assertEqual(res.upsert.prev_verified_price, Decimal("800.00"))
        self.assertEqual(res.upsert.prev_price_at, self.now)
        self.assertEqual(res.events, ())

    def test_critical_stock_emits_only_on_first_transition_and_never_for_oos_or_unknown(self) -> None:
        existing = ExistingProductState(
            id="prod-uuid-1",
            brand="zara",
            external_id="ZR-100",
            current_price=Decimal("1000.00"),
            critical_sizes=("S",),
            sizes=(
                {"size": "S", "status": "critical", "qty": 2},
                {"size": "M", "status": "in_stock", "qty": 6},
                {"size": "L", "status": "in_stock", "qty": 4},
                {"size": "XL", "status": "in_stock", "qty": 5},
            ),
        )
        # S zaten critical, M yeni critical, L tükendi, XL unknown -> yalnız M için olay!
        product = _sample_product(
            price="1000.00",
            sizes=(
                SizeStock("S", "critical", 1),
                SizeStock("M", "critical", 2),
                SizeStock("L", "out_of_stock", 0),
                SizeStock("XL", "unknown", None),
            ),
        )
        res = evaluate_product_rules(product, existing=existing, run_id="run-5", observed_at=self.now)
        self.assertEqual(len(res.events), 1)
        ev = res.events[0]
        self.assertEqual(ev.event_type, "critical_stock")
        self.assertEqual(ev.affected_sizes, ("M",))

        # Sadece out_of_stock ve unknown kaldığında asla critical_stock olayı üretilmemeli
        oos_and_unknown = _sample_product(
            price="1000.00",
            sizes=(
                SizeStock("S", "out_of_stock", 0),
                SizeStock("M", "unknown", None),
            ),
        )
        res2 = evaluate_product_rules(
            oos_and_unknown, existing=existing, run_id="run-6", observed_at=self.now
        )
        self.assertEqual(res2.events, ())

    def test_store_list_price_discount_without_observed_drop_emits_no_price_drop(self) -> None:
        # Mağaza liste fiyatı (list_price=2000) yüksek gösterilse bile ilk gözlemde olay yok
        first = _sample_product(price="1000.00", list_price="2000.00")
        res_first = evaluate_product_rules(first, existing=None, run_id="run-lp-1", observed_at=self.now)
        self.assertEqual(res_first.events, ())
        self.assertEqual(res_first.upsert.list_price, Decimal("2000.00"))
        self.assertIsNone(res_first.upsert.prev_verified_price)

        # Önceki gözlenen fiyat 1000 iken mağaza list_price'ı 1800'e şişirse dahi current_price 1000 ise olay yok
        existing = ExistingProductState(
            id="prod-uuid-lp",
            brand="zara",
            external_id="ZR-100",
            current_price=Decimal("1000.00"),
            prev_verified_price=None,
            prev_price_at=None,
        )
        fake_discount = _sample_product(price="1000.00", list_price="1800.00")
        res_same = evaluate_product_rules(
            fake_discount, existing=existing, run_id="run-lp-2", observed_at=self.now
        )
        self.assertEqual(res_same.events, ())
        self.assertIsNone(res_same.upsert.prev_verified_price)

    def test_price_increase_resets_baseline_then_subsequent_drop_emits_new_event(self) -> None:
        # 1. 1000 -> 800 düşüşü (%20.00)
        state_1000 = ExistingProductState(
            id="prod-uuid-seq",
            brand="zara",
            external_id="ZR-100",
            current_price=Decimal("1000.00"),
        )
        drop_1 = evaluate_product_rules(
            _sample_product(price="800.00"),
            existing=state_1000,
            run_id="run-seq-1",
            observed_at=self.prev_time,
        )
        self.assertEqual(len(drop_1.events), 1)
        self.assertEqual(drop_1.events[0].discount_rate, Decimal("20.00"))

        # 2. 800 -> 1000 artışı (yeni baz 1000, olay yok)
        state_800 = ExistingProductState(
            id="prod-uuid-seq",
            brand="zara",
            external_id="ZR-100",
            current_price=drop_1.upsert.current_price,
            prev_verified_price=drop_1.upsert.prev_verified_price,
            prev_price_at=drop_1.upsert.prev_price_at,
        )
        inc = evaluate_product_rules(
            _sample_product(price="1000.00"),
            existing=state_800,
            run_id="run-seq-2",
            observed_at=self.prev_time,
        )
        self.assertEqual(inc.events, ())
        self.assertEqual(inc.upsert.current_price, Decimal("1000.00"))
        self.assertEqual(inc.upsert.prev_verified_price, Decimal("800.00"))

        # 3. 1000 -> 900 yeni düşüşü (%10.00)
        state_inc = ExistingProductState(
            id="prod-uuid-seq",
            brand="zara",
            external_id="ZR-100",
            current_price=inc.upsert.current_price,
            prev_verified_price=inc.upsert.prev_verified_price,
            prev_price_at=inc.upsert.prev_price_at,
        )
        drop_2 = evaluate_product_rules(
            _sample_product(price="900.00"),
            existing=state_inc,
            run_id="run-seq-3",
            observed_at=self.now,
        )
        self.assertEqual(len(drop_2.events), 1)
        ev = drop_2.events[0]
        self.assertEqual(ev.event_type, "price_drop")
        self.assertEqual(ev.old_price, Decimal("1000.00"))
        self.assertEqual(ev.new_price, Decimal("900.00"))
        self.assertEqual(ev.discount_rate, Decimal("10.00"))

    def test_repeated_critical_stock_never_emits_duplicate_event(self) -> None:
        # M zaten sizes içinde critical iken tekrar critical (qty 2->1) gelirse mükerrer olay üretilmez
        existing = ExistingProductState(
            id="prod-uuid-crit",
            brand="zara",
            external_id="ZR-100",
            current_price=Decimal("1000.00"),
            critical_sizes=(),
            sizes=(
                {"size": "M", "status": "critical", "qty": 2},
                {"size": "L", "status": "in_stock", "qty": 5},
            ),
        )
        repeat = _sample_product(
            price="1000.00",
            sizes=(SizeStock("M", "critical", 1), SizeStock("L", "in_stock", 5)),
        )
        res_repeat = evaluate_product_rules(
            repeat, existing=existing, run_id="run-crit-1", observed_at=self.now
        )
        self.assertEqual(res_repeat.events, ())

        # L yeni critical olduğunda yalnızca L için olay çıkar, M tekrar edilmez
        new_crit = _sample_product(
            price="1000.00",
            sizes=(SizeStock("M", "critical", 1), SizeStock("L", "critical", 2)),
        )
        res_new = evaluate_product_rules(
            new_crit, existing=existing, run_id="run-crit-2", observed_at=self.now
        )
        self.assertEqual(len(res_new.events), 1)
        self.assertEqual(res_new.events[0].event_type, "critical_stock")
        self.assertEqual(res_new.events[0].affected_sizes, ("L",))

    def test_unknown_stock_qty_none_and_out_of_stock_never_emit_critical_and_combined_events(self) -> None:
        unknown_stock = normalize_size_stock("XL", status="unknown")
        self.assertEqual(unknown_stock.status, "unknown")
        self.assertIsNone(unknown_stock.qty)

        existing = ExistingProductState(
            id="prod-uuid-comb",
            brand="zara",
            external_id="ZR-100",
            current_price=Decimal("1000.00"),
            sizes=(
                {"size": "S", "status": "in_stock", "qty": 8},
                {"size": "M", "status": "in_stock", "qty": 6},
                {"size": "L", "status": "in_stock", "qty": 4},
                {"size": "XL", "status": "in_stock", "qty": 5},
            ),
        )
        # Hem fiyat düşüşü (1000->750) hem S kritik + L tükendi (qty=0) + XL unknown (qty=None)
        combined = _sample_product(
            price="750.00",
            sizes=(
                SizeStock("S", "critical", 1),
                SizeStock("M", "in_stock", 5),
                SizeStock("L", "out_of_stock", 0),
                unknown_stock,
            ),
        )
        res = evaluate_product_rules(
            combined, existing=existing, run_id="run-comb-1", observed_at=self.now
        )
        by_type = {ev.event_type: ev for ev in res.events}
        self.assertEqual(set(by_type.keys()), {"price_drop", "critical_stock"})
        self.assertEqual(by_type["price_drop"].discount_rate, Decimal("25.00"))
        self.assertEqual(by_type["critical_stock"].affected_sizes, ("S",))

    def test_event_and_upsert_records_enforce_schema_invariants(self) -> None:
        # price_drop için new_price >= old_price veya discount_rate <= 0 reddedilir
        with self.assertRaises(ValueError):
            ProductEventRecord(
                event_type="price_drop",
                brand="zara",
                external_id="ZR-1",
                gender="women",
                run_id="r1",
                dedupe_key="k1",
                old_price=Decimal("800.00"),
                new_price=Decimal("800.00"),
                discount_rate=Decimal("10.00"),
            )
        with self.assertRaises(ValueError):
            ProductEventRecord(
                event_type="price_drop",
                brand="zara",
                external_id="ZR-1",
                gender="women",
                run_id="r1",
                dedupe_key="k2",
                old_price=Decimal("1000.00"),
                new_price=Decimal("800.00"),
                discount_rate=Decimal("0.00"),
            )
        # critical_stock için boş affected_sizes reddedilir
        with self.assertRaises(ValueError):
            ProductEventRecord(
                event_type="critical_stock",
                brand="zara",
                external_id="ZR-1",
                gender="women",
                run_id="r1",
                dedupe_key="k3",
                affected_sizes=(),
            )
        # ProductUpsertRecord prev_verified_price ve prev_price_at eşleşmesini zorunlu kılar
        with self.assertRaises(ValueError):
            ProductUpsertRecord(
                brand="zara",
                external_id="ZR-1",
                title="Palto",
                gender="women",
                category_type="clothing",
                product_url="https://www.zara.com/tr/p1",
                image_url=None,
                currency="TRY",
                list_price=None,
                current_price=Decimal("800.00"),
                prev_verified_price=Decimal("1000.00"),
                prev_price_at=None,
                sizes=(SizeStock("M", "in_stock", 3),),
                is_active=True,
                last_seen_run_id="r1",
                last_seen_at=self.now,
            )


class _BudgetTestScraper(BaseScraper):
    def __init__(self, brand_config, fake_clock: FakeClock, per_detail_seconds: float, **kwargs) -> None:
        super().__init__(brand_config, clock=fake_clock, **kwargs)
        self.fake_clock = fake_clock
        self.per_detail_seconds = per_detail_seconds
        self.detail_calls = 0

    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        genders = ["men", "women", "unisex"]
        for i in range(6):
            g = genders[i % 3]
            yield ProductCandidate(
                brand=self.brand_config.slug,
                external_id=f"{self.brand_config.slug.upper()}-{i}",
                title=f"Ürün {i}",
                gender=g,
                product_url=f"https://{self.brand_config.allowed_domains[0]}/p/{i}",
                list_price="800.00",
                current_price="500.00",
                sizes=[{"size": "M", "status": "in_stock", "qty": 5}],
            )

    def enrich_product_detail(self, candidate: ProductCandidate) -> ProductCandidate:
        self.budget.ensure_budget()
        self.detail_calls += 1
        self.fake_clock.advance(self.per_detail_seconds)
        return candidate


class TestSoftBudgetAndPartialCutoff(unittest.TestCase):
    def test_210s_budget_stops_new_requests_saves_partial_and_moves_to_next_brand(self) -> None:
        registry = load_brand_registry()
        zara_cfg = registry.get_brand("zara")
        fashfed_cfg = registry.get_brand("fashfed")

        fake_clock = FakeClock(start=1000.0)
        storage = DryRunStorage()

        # Her detay isteği 60 sn sürer: 4. istek sonunda 240 sn >= 210 sn olur;
        # 5. ve 6. istekler HİÇ başlatılmaz, 4 ürün veri kaybı olmadan partial kaydedilir.
        zara_scraper = _BudgetTestScraper(zara_cfg, fake_clock=fake_clock, per_detail_seconds=60.0)
        try:
            zara_result = zara_scraper.run(storage, section="all")
        finally:
            zara_scraper.close()

        self.assertEqual(zara_scraper.detail_calls, 4)
        self.assertEqual(zara_result.run.status, "partial")
        self.assertTrue(zara_result.run.budget_exhausted)
        self.assertEqual(zara_result.run.error_code, "SOFT_BUDGET_EXHAUSTED")
        self.assertEqual(zara_result.run.scraped_count, 4)
        self.assertEqual(zara_result.run.upserted_count, 4)
        self.assertEqual(len(zara_result.upserts), 4)
        # İlk 4 detay isteği dengeli olmalı: men, women, unisex, men
        self.assertEqual(zara_result.detail_order_genders, ("men", "women", "unisex", "men"))

        # Sıradaki marka kendi yeni 210 sn bütçesiyle complete bitirmeli
        fashfed_scraper = _BudgetTestScraper(
            fashfed_cfg, fake_clock=fake_clock, per_detail_seconds=10.0
        )
        try:
            fashfed_result = fashfed_scraper.run(storage, section="all")
        finally:
            fashfed_scraper.close()

        self.assertEqual(fashfed_result.run.status, "complete")
        self.assertFalse(fashfed_result.run.budget_exhausted)
        self.assertEqual(fashfed_result.run.upserted_count, 6)
        self.assertEqual(len(storage.planned_runs), 2)
        self.assertEqual([r.status for r in storage.planned_runs], ["partial", "complete"])

    def test_http_client_does_not_retry_when_soft_budget_is_nearly_exhausted(self) -> None:
        fake_clock = FakeClock(start=0.0)
        budget = SoftBudgetTimer(soft_budget_seconds=210.0, clock=fake_clock)
        calls = 0
        sleeps: list[float] = []

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            # İlk istek 209.5 sn'de 503 döndürür; 1.0 sn backoff 210 sn eşiğini aşar.
            fake_clock.advance(209.5)
            return httpx.Response(503)

        transport = httpx.MockTransport(handler)
        with SafeHttpClient(
            ["www.zara.com"],
            budget=budget,
            max_retries=2,
            retry_backoff_seconds=1.0,
            sleep=sleeps.append,
            transport=transport,
            http2=False,
        ) as client:
            with self.assertRaises(BudgetExhaustedError):
                client.get("https://www.zara.com/tr/test")

        # Yalnız 1 istek atıldı, uyuma ve retry hiç başlatılmadı
        self.assertEqual(calls, 1)
        self.assertEqual(sleeps, [])
        self.assertTrue(budget.is_exhausted())


if __name__ == "__main__":
    unittest.main()
