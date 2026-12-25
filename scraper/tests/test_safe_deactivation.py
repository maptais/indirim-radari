"""Faz 5 güvenli `complete`-bazlı pasifleştirme testleri (`complete` vs `partial` vs `failed`)."""

from __future__ import annotations

from collections.abc import Iterable
import unittest

from scraper.adapters import MangoScraper
from scraper.base import BaseScraper
from scraper.config import load_brand_registry
from scraper.http_client import SafeHttpClient
from scraper.models import ProductCandidate
from scraper.storage import (
    DEACTIVATE_LOOKUP_COLUMNS,
    DryRunStorage,
    SupabaseStorage,
)
from scraper.tests.test_block_a_mango_trendyol import (
    build_path_mock_transport,
    load_block_a_fixture,
)
from scraper.tests.test_cli_and_storage import _FakeSupabaseClient
from scraper.tests.test_rules_and_budget import FakeClock


class _MidFailDetailScraper(BaseScraper):
    """İlk 2 ürünü doğrulayıp 3. detay isteğinde beklenmeyen hata fırlatan test tarayıcısı."""

    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        domain = self.brand_config.allowed_domains[0]
        for idx, gender in enumerate(("men", "women", "unisex"), start=1):
            yield ProductCandidate(
                brand=self.brand_config.slug,
                external_id=f"LIVE-{idx}",
                title=f"Yetişkin Ürün {idx}",
                gender=gender,
                product_url=f"https://{domain}/tr/p/live-{idx}",
                list_price="800.00",
                current_price="500.00",
                sizes=[{"size": "M", "status": "in_stock", "qty": 5}],
            )

    def enrich_product_detail(self, candidate: ProductCandidate) -> ProductCandidate:
        if candidate.external_id == "LIVE-3":
            raise RuntimeError("Simüle edilen 500 detay hatası")
        return candidate


class TestSafeCompleteOnlyDeactivation(unittest.TestCase):
    def test_complete_run_deactivates_only_unseen_active_products_of_same_brand(self) -> None:
        registry = load_brand_registry()
        mango_cfg = registry.get_brand("mango")
        fixture = load_block_a_fixture("mango")

        fake_sb = _FakeSupabaseClient(
            active_products=[
                {
                    "id": "uuid-mng-m-101",
                    "brand": "mango",
                    "external_id": "MNG-M-101",
                    "is_active": True,
                    "last_seen_run_id": "old-run-001",
                },
                {
                    "id": "uuid-mng-old-1",
                    "brand": "mango",
                    "external_id": "MNG-OLD-1",
                    "is_active": True,
                    "last_seen_run_id": "old-run-001",
                },
                {
                    "id": "uuid-mng-old-null",
                    "brand": "mango",
                    "external_id": "MNG-OLD-NULL",
                    "is_active": True,
                    "last_seen_run_id": None,
                },
                {
                    "id": "uuid-mng-already-off",
                    "brand": "mango",
                    "external_id": "MNG-ALREADY-OFF",
                    "is_active": False,
                    "last_seen_run_id": "old-run-000",
                },
                {
                    "id": "uuid-zara-other",
                    "brand": "zara",
                    "external_id": "ZR-OTHER-1",
                    "is_active": True,
                    "last_seen_run_id": "old-run-zara",
                },
            ]
        )
        storage = SupabaseStorage(client=fake_sb, batch_size=2)
        http = SafeHttpClient(
            mango_cfg.allowed_domains,
            transport=build_path_mock_transport(fixture),
            http2=False,
            retry_backoff_seconds=0.0,
        )
        scraper = MangoScraper(mango_cfg, http_client=http)
        try:
            result = scraper.run(storage, section="all", run_id="run-complete-1")
        finally:
            scraper.close()
            http.close()

        self.assertEqual(result.run.status, "complete")
        self.assertFalse(result.run.budget_exhausted)
        self.assertEqual(result.run.upserted_count, 3)
        self.assertEqual(result.run.deactivated_count, 2)

        # Yalnızca MNG-OLD-1 ve MNG-OLD-NULL pasifleştirilmeli; görülenler ve diğer marka korunmalı
        by_key = {(r["brand"], r["external_id"]): r["is_active"] for r in fake_sb.active_products}
        self.assertTrue(by_key[("mango", "MNG-M-101")])
        self.assertTrue(by_key[("mango", "MNG-W-201")])
        self.assertTrue(by_key[("mango", "MNG-U-301")])
        self.assertFalse(by_key[("mango", "MNG-OLD-1")])
        self.assertFalse(by_key[("mango", "MNG-OLD-NULL")])
        self.assertFalse(by_key[("mango", "MNG-ALREADY-OFF")])
        self.assertTrue(by_key[("zara", "ZR-OTHER-1")])

        # Hiçbir sorguda select('*') kullanılmamış olmalı
        select_calls = [c for c in fake_sb.calls if c["op"] == "select"]
        self.assertTrue(select_calls)
        for call in select_calls:
            self.assertNotIn("*", call["select_cols"] or "")
        deactivate_selects = [
            c for c in select_calls if c["filters"].get("is_active") is True
        ]
        self.assertEqual(len(deactivate_selects), 1)
        self.assertEqual(deactivate_selects[0]["select_cols"], DEACTIVATE_LOOKUP_COLUMNS)

        update_calls = [c for c in fake_sb.calls if c["table"] == "products" and c["op"] == "update"]
        self.assertEqual(len(update_calls), 1)
        self.assertEqual(update_calls[0]["payload"], {"is_active": False})
        self.assertEqual(
            set(update_calls[0]["filters"]["external_id__in"]),
            {"MNG-OLD-1", "MNG-OLD-NULL"},
        )

        # scrape_runs kaydı deactivated_count == 2 içermeli
        run_inserts = [c for c in fake_sb.calls if c["table"] == "scrape_runs" and c["op"] == "insert"]
        self.assertEqual(len(run_inserts), 1)
        self.assertEqual(run_inserts[0]["payload"]["deactivated_count"], 2)

    def test_partial_budget_cutoff_writes_verified_and_never_deactivates_unseen(self) -> None:
        registry = load_brand_registry()
        mango_cfg = registry.get_brand("mango")
        fixture = load_block_a_fixture("mango")
        fake_clock = FakeClock(start=100.0)

        def _slow_detail(_path: str) -> None:
            fake_clock.advance(110.0)

        fake_sb = _FakeSupabaseClient(
            active_products=[
                {
                    "id": "uuid-mng-old-1",
                    "brand": "mango",
                    "external_id": "MNG-OLD-1",
                    "is_active": True,
                    "last_seen_run_id": "old-run-001",
                },
                {
                    "id": "uuid-mng-u-301",
                    "brand": "mango",
                    "external_id": "MNG-U-301",
                    "is_active": True,
                    "last_seen_run_id": "old-run-001",
                },
            ]
        )
        storage = SupabaseStorage(client=fake_sb, batch_size=2)
        http = SafeHttpClient(
            mango_cfg.allowed_domains,
            transport=build_path_mock_transport(fixture, on_detail_request=_slow_detail),
            http2=False,
        )
        scraper = MangoScraper(mango_cfg, http_client=http, clock=fake_clock)
        try:
            result = scraper.run(storage, section="all", run_id="run-partial-1")
        finally:
            scraper.close()
            http.close()

        self.assertEqual(result.run.status, "partial")
        self.assertTrue(result.run.budget_exhausted)
        self.assertEqual(result.run.error_code, "SOFT_BUDGET_EXHAUSTED")
        self.assertEqual(result.run.scraped_count, 2)
        self.assertEqual(result.run.upserted_count, 2)
        self.assertEqual(result.run.deactivated_count, 0)

        # Görülmeyen aktif ürünler kesinlikle korunmuş ve 0 update atılmış olmalı
        update_calls = [c for c in fake_sb.calls if c["table"] == "products" and c["op"] == "update"]
        self.assertEqual(update_calls, [])
        by_key = {(r["brand"], r["external_id"]): r["is_active"] for r in fake_sb.active_products}
        self.assertTrue(by_key[("mango", "MNG-OLD-1")])
        self.assertTrue(by_key[("mango", "MNG-U-301")])

    def test_failed_run_writes_already_verified_and_never_deactivates_unseen(self) -> None:
        registry = load_brand_registry()
        mango_cfg = registry.get_brand("mango")
        fake_sb = _FakeSupabaseClient(
            active_products=[
                {
                    "id": "uuid-mng-old-keep",
                    "brand": "mango",
                    "external_id": "MNG-OLD-KEEP",
                    "is_active": True,
                    "last_seen_run_id": "old-run-001",
                }
            ]
        )
        storage = SupabaseStorage(client=fake_sb, batch_size=2)
        scraper = _MidFailDetailScraper(mango_cfg)
        try:
            result = scraper.run(storage, section="all", run_id="run-failed-1")
        finally:
            scraper.close()

        self.assertEqual(result.run.status, "failed")
        self.assertEqual(result.run.error_code, "RUNTIME_ERROR")
        # Hata öncesinde doğrulanan 2 ürün kaydedilmiş olmalı
        self.assertEqual(result.run.scraped_count, 2)
        self.assertEqual(result.run.upserted_count, 2)
        # Görülmeyen aktif ürün kesinlikle pasifleştirilmemiş olmalı
        self.assertEqual(result.run.deactivated_count, 0)

        update_calls = [c for c in fake_sb.calls if c["table"] == "products" and c["op"] == "update"]
        self.assertEqual(update_calls, [])
        by_key = {(r["brand"], r["external_id"]): r["is_active"] for r in fake_sb.active_products}
        self.assertTrue(by_key[("mango", "MNG-OLD-KEEP")])
        self.assertTrue(by_key[("mango", "LIVE-1")])
        self.assertTrue(by_key[("mango", "LIVE-2")])

    def test_dry_run_storage_tracks_planned_deactivations_with_zero_db_writes(self) -> None:
        registry = load_brand_registry()
        mango_cfg = registry.get_brand("mango")
        fixture = load_block_a_fixture("mango")

        # 1. complete dry-run
        dry_complete = DryRunStorage()
        dry_complete.seed_existing_rows(
            "mango",
            [
                *fixture["existing_state"],
                {
                    "id": "70000000-0000-4000-8000-000000000099",
                    "brand": "mango",
                    "external_id": "MNG-GONE-99",
                    "current_price": "999.00",
                    "is_active": True,
                    "last_seen_run_id": "prev-run",
                },
            ],
        )
        http = SafeHttpClient(
            mango_cfg.allowed_domains,
            transport=build_path_mock_transport(fixture),
            http2=False,
        )
        scraper = MangoScraper(mango_cfg, http_client=http)
        try:
            res = scraper.run(dry_complete, section="all")
        finally:
            scraper.close()
            http.close()

        self.assertEqual(res.run.status, "complete")
        self.assertEqual(res.run.deactivated_count, 1)
        self.assertEqual(dry_complete.planned_deactivations.get("mango"), ["MNG-GONE-99"])
        self.assertEqual(dry_complete.db_write_count, 0)
        self.assertEqual(dry_complete.push_send_count, 0)

        # 2. partial dry-run -> 0 planned deactivation
        dry_partial = DryRunStorage()
        dry_partial.seed_existing_rows(
            "mango",
            [
                {
                    "id": "70000000-0000-4000-8000-000000000099",
                    "brand": "mango",
                    "external_id": "MNG-GONE-99",
                    "current_price": "999.00",
                    "is_active": True,
                    "last_seen_run_id": "prev-run",
                },
            ],
        )
        clock = FakeClock(start=10.0)
        http_p = SafeHttpClient(
            mango_cfg.allowed_domains,
            transport=build_path_mock_transport(
                fixture, on_detail_request=lambda _p: clock.advance(120.0)
            ),
            http2=False,
        )
        scraper_p = MangoScraper(mango_cfg, http_client=http_p, clock=clock)
        try:
            res_p = scraper_p.run(dry_partial, section="all")
        finally:
            scraper_p.close()
            http_p.close()

        self.assertEqual(res_p.run.status, "partial")
        self.assertEqual(res_p.run.deactivated_count, 0)
        self.assertEqual(dry_partial.planned_deactivations, {})
        self.assertEqual(dry_partial.db_write_count, 0)

    def test_empty_scrape_marks_partial_and_never_deactivates_active_products(self) -> None:
        class _EmptyCompleteScraper(BaseScraper):
            def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
                return []

        registry = load_brand_registry()
        mango_cfg = registry.get_brand("mango")
        fake_sb = _FakeSupabaseClient(
            active_products=[
                {
                    "id": "uuid-mng-1",
                    "brand": "mango",
                    "external_id": "MNG-1",
                    "is_active": True,
                    "last_seen_run_id": "old-run",
                },
                {
                    "id": "uuid-mng-2",
                    "brand": "mango",
                    "external_id": "MNG-2",
                    "is_active": True,
                    "last_seen_run_id": "old-run",
                },
                {
                    "id": "uuid-mng-off",
                    "brand": "mango",
                    "external_id": "MNG-OFF",
                    "is_active": False,
                    "last_seen_run_id": "old-run",
                },
                {
                    "id": "uuid-zara-keep",
                    "brand": "zara",
                    "external_id": "ZR-KEEP",
                    "is_active": True,
                    "last_seen_run_id": "old-run",
                },
            ]
        )
        storage = SupabaseStorage(client=fake_sb, batch_size=1)
        scraper = _EmptyCompleteScraper(mango_cfg)
        try:
            res = scraper.run(storage, section="all", run_id="run-empty-complete")
        finally:
            scraper.close()

        # Boş tarama sonucu kesinlikle partial olmalı ve hiçbir aktif ürünü pasifleştirmemeli
        self.assertEqual(res.run.status, "partial")
        self.assertEqual(res.run.error_code, "EMPTY_SCRAPE_RESULT")
        self.assertEqual(res.run.scraped_count, 0)
        self.assertEqual(res.run.deactivated_count, 0)

        by_key = {(r["brand"], r["external_id"]): r["is_active"] for r in fake_sb.active_products}
        self.assertTrue(by_key[("mango", "MNG-1")])
        self.assertTrue(by_key[("mango", "MNG-2")])
        self.assertFalse(by_key[("mango", "MNG-OFF")])
        self.assertTrue(by_key[("zara", "ZR-KEEP")])

        update_calls = [c for c in fake_sb.calls if c["table"] == "products" and c["op"] == "update"]
        self.assertEqual(update_calls, [])

    def test_complete_run_respects_matching_last_seen_run_id_in_supabase_and_dry_run(self) -> None:
        # SupabaseStorage: active_run_id ile eşleşen satırlar seen_external_ids içinde olmasa bile korunur
        fake_sb = _FakeSupabaseClient(
            active_products=[
                {
                    "id": "uuid-same-run",
                    "brand": "zara",
                    "external_id": "ZR-SAME-RUN",
                    "is_active": True,
                    "last_seen_run_id": "run-current",
                },
                {
                    "id": "uuid-prev-run",
                    "brand": "zara",
                    "external_id": "ZR-PREV-RUN",
                    "is_active": True,
                    "last_seen_run_id": "run-previous",
                },
                {
                    "id": "uuid-seen-now",
                    "brand": "zara",
                    "external_id": "ZR-SEEN-NOW",
                    "is_active": True,
                    "last_seen_run_id": "run-previous",
                },
                {
                    "id": "uuid-hm-other",
                    "brand": "hm",
                    "external_id": "HM-OTHER",
                    "is_active": True,
                    "last_seen_run_id": "run-previous",
                },
            ]
        )
        sb_storage = SupabaseStorage(client=fake_sb, batch_size=2)
        deactivated = sb_storage.deactivate_unseen_products(
            "zara",
            "run-current",
            ["ZR-SEEN-NOW"],
        )
        self.assertEqual(deactivated, 1)
        by_key = {(r["brand"], r["external_id"]): r["is_active"] for r in fake_sb.active_products}
        self.assertTrue(by_key[("zara", "ZR-SAME-RUN")])
        self.assertTrue(by_key[("zara", "ZR-SEEN-NOW")])
        self.assertFalse(by_key[("zara", "ZR-PREV-RUN")])
        self.assertTrue(by_key[("hm", "HM-OTHER")])

        # DryRunStorage aynı last_seen_run_id koruma kuralını birebir uygular
        dry = DryRunStorage()
        dry.seed_existing_rows(
            "zara",
            [
                {
                    "id": "uuid-1",
                    "brand": "zara",
                    "external_id": "ZR-SAME-RUN",
                    "current_price": "500.00",
                    "is_active": True,
                    "last_seen_run_id": "run-current",
                },
                {
                    "id": "uuid-2",
                    "brand": "zara",
                    "external_id": "ZR-PREV-RUN",
                    "current_price": "500.00",
                    "is_active": True,
                    "last_seen_run_id": "run-previous",
                },
            ],
        )
        dry_count = dry.deactivate_unseen_products("zara", "run-current", [])
        self.assertEqual(dry_count, 1)
        self.assertEqual(dry.planned_deactivations, {"zara": ["ZR-PREV-RUN"]})
        self.assertEqual(dry.db_write_count, 0)


if __name__ == "__main__":
    unittest.main()
