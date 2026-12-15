"""Grup 1 (Inditex — 5 marka) adaptör, fixture, SSRF, 210 sn bütçe ve hata izolasyonu testleri."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import redirect_stdout
from decimal import Decimal
import io
import json
from pathlib import Path
import re
import unittest
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx

from scraper.adapters import (
    INDITEX_ADAPTERS,
    BershkaScraper,
    LeftiesScraper,
    MassimoDuttiScraper,
    PullAndBearScraper,
    ZaraScraper,
    extract_adult_categories,
    parse_inditex_price,
    parse_inditex_size_entry,
)
from scraper.config import BrandConfig, load_brand_registry
from scraper.http_client import SafeHttpClient
from scraper.main import ADAPTER_REGISTRY, run_cli
from scraper.storage import DryRunStorage, SupabaseStorage
from scraper.tests.test_cli_and_storage import _FakeSupabaseClient
from scraper.tests.test_rules_and_budget import FakeClock

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
INDITEX_SLUGS: tuple[str, ...] = ("zara", "pullandbear", "bershka", "lefties", "massimodutti")


def load_brand_fixture(slug: str) -> dict[str, Any]:
    path = FIXTURES_DIR / f"{slug}.json"
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def build_inditex_mock_transport(
    fixture: dict[str, Any],
    *,
    recorded_urls: list[str] | None = None,
    on_detail_request: Callable[[str], None] | None = None,
    fail_all_with_status: int | None = None,
) -> httpx.MockTransport:
    """Inditex fixture verisini `httpx.MockTransport` üzerinden servis eder."""
    responses = fixture["responses"]
    categories_payload = responses["categories"]
    listings: dict[str, Any] = responses["listings"]
    details: dict[str, Any] = responses["details"]

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if recorded_urls is not None:
            recorded_urls.append(url)

        if fail_all_with_status is not None:
            return httpx.Response(fail_all_with_status, json={"error": "simulated"})

        parts = urlsplit(url)
        path = parts.path
        qs = parse_qs(parts.query)

        # 1. Kategori ağacı uç noktaları (Zara Ajax veya ITXREST)
        if path.endswith("/categories") or path.endswith("/category"):
            return httpx.Response(200, json=categories_payload)

        # 2. Kategori ürün listesi uç noktaları
        zara_cat_match = re.search(r"/category/([^/]+)/products$", path)
        if zara_cat_match:
            cat_id = zara_cat_match.group(1)
            if cat_id in listings:
                return httpx.Response(200, json=listings[cat_id])
            return httpx.Response(404, json={"error": f"unknown category {cat_id}"})

        itx_cat_match = re.search(r"/category/([^/]+)/product$", path)
        if itx_cat_match:
            cat_id = itx_cat_match.group(1)
            if cat_id in listings:
                return httpx.Response(200, json=listings[cat_id])
            return httpx.Response(404, json={"error": f"unknown category {cat_id}"})

        # 3. Detay / productsArray uç noktaları
        if path.endswith("/products-details") or path.endswith("/productsArray"):
            raw_pids = qs.get("productIds", [""])[0]
            pid_list = [pid.strip() for pid in raw_pids.split(",") if pid.strip()]
            if len(pid_list) == 1:
                pid = pid_list[0]
                if on_detail_request is not None:
                    on_detail_request(pid)
                if pid in details:
                    return httpx.Response(200, json=details[pid])
                return httpx.Response(404, json={"error": f"unknown product {pid}"})

            # Çoklu ID (ITXREST batch productsArray)
            combined: list[dict[str, Any]] = []
            for pid in pid_list:
                entry = details.get(pid)
                if isinstance(entry, dict) and isinstance(entry.get("products"), list):
                    combined.extend(entry["products"])
                elif isinstance(entry, list):
                    combined.extend(entry)
            return httpx.Response(200, json={"products": combined})

        return httpx.Response(404, json={"error": f"unhandled path {path}"})

    return httpx.MockTransport(handler)


class TestInditexParsersAndRegistry(unittest.TestCase):
    def test_all_five_inditex_brands_registered_in_cli_adapter_registry(self) -> None:
        registry = load_brand_registry()
        group_brands = [b.slug for b in registry.resolve_brands(group="inditex")]
        self.assertEqual(group_brands, list(INDITEX_SLUGS))
        for slug in INDITEX_SLUGS:
            self.assertIn(slug, ADAPTER_REGISTRY)
            self.assertIs(ADAPTER_REGISTRY[slug], INDITEX_ADAPTERS[slug])

        self.assertIs(ADAPTER_REGISTRY["zara"], ZaraScraper)
        self.assertIs(ADAPTER_REGISTRY["pullandbear"], PullAndBearScraper)
        self.assertIs(ADAPTER_REGISTRY["bershka"], BershkaScraper)
        self.assertIs(ADAPTER_REGISTRY["lefties"], LeftiesScraper)
        self.assertIs(ADAPTER_REGISTRY["massimodutti"], MassimoDuttiScraper)

    def test_inditex_price_and_size_parsers_obey_faz2_constraints(self) -> None:
        self.assertEqual(parse_inditex_price(80000), Decimal("800.00"))
        self.assertEqual(parse_inditex_price("129995"), Decimal("1299.95"))
        self.assertEqual(parse_inditex_price("899,90 TL"), Decimal("899.90"))
        self.assertIsNone(parse_inditex_price(0))
        self.assertIsNone(parse_inditex_price(None))

        in_stock = parse_inditex_size_entry({"name": "S", "availability": "in_stock", "stock": 6})
        critical = parse_inditex_size_entry({"name": "M", "availability": "low_on_stock", "stock": 2})
        oos = parse_inditex_size_entry({"name": "L", "availability": "back_soon"})
        unknown = parse_inditex_size_entry({"name": "XL", "availability": None})

        self.assertIsNotNone(in_stock)
        self.assertEqual((in_stock.status, in_stock.qty), ("in_stock", 6))
        self.assertIsNotNone(critical)
        self.assertEqual((critical.status, critical.qty), ("critical", 2))
        self.assertIsNotNone(oos)
        self.assertEqual((oos.status, oos.qty), ("out_of_stock", None))
        self.assertIsNotNone(unknown)
        self.assertEqual((unknown.status, unknown.qty), ("unknown", None))

    def test_extract_adult_categories_skips_kids_and_balances_genders(self) -> None:
        fixture = load_brand_fixture("zara")
        targets = extract_adult_categories(fixture["responses"]["categories"])
        target_ids = {t.category_id for t in targets}
        target_genders = [t.gender for t in targets]

        self.assertNotIn("2445000", target_ids)
        self.assertNotIn("2445010", target_ids)
        self.assertEqual(target_genders, ["men", "women", "unisex"])


class TestInditexEndToEndFixtures(unittest.TestCase):
    def test_all_five_inditex_adapters_replay_fixtures_with_ssrf_kids_interleave_and_rules(self) -> None:
        registry = load_brand_registry()

        for slug in INDITEX_SLUGS:
            with self.subTest(brand=slug):
                brand_cfg = registry.get_brand(slug)
                fixture = load_brand_fixture(slug)
                recorded_urls: list[str] = []
                transport = build_inditex_mock_transport(fixture, recorded_urls=recorded_urls)

                storage = DryRunStorage()
                storage.seed_existing_rows(slug, fixture.get("existing_state", []))

                http = SafeHttpClient(
                    brand_cfg.allowed_domains,
                    transport=transport,
                    http2=False,
                    retry_backoff_seconds=0.0,
                )
                adapter_cls = ADAPTER_REGISTRY[slug]
                scraper = adapter_cls(brand_cfg, http_client=http)
                try:
                    result = scraper.run(storage, section="all")
                finally:
                    scraper.close()
                    http.close()

                # 1. Durum ve sayım doğrulamaları
                self.assertEqual(result.run.status, "complete")
                self.assertFalse(result.run.budget_exhausted)
                self.assertEqual(result.run.scraped_count, 3)
                self.assertEqual(result.run.upserted_count, 3)
                self.assertEqual(result.run.skipped_kids_count, 1)
                self.assertEqual(storage.db_write_count, 0)
                self.assertEqual(storage.push_send_count, 0)

                # 2. Tüm HTTP istekleri yalnız https:// ve izinli alan adlarına atılmış olmalı
                self.assertGreaterEqual(len(recorded_urls), 5)
                for req_url in recorded_urls:
                    parsed = urlsplit(req_url)
                    self.assertEqual(parsed.scheme, "https")
                    self.assertIn(parsed.hostname, brand_cfg.allowed_domains)
                    # Çocuk kategori ID'leri asla istenmemiş olmalı
                    self.assertNotIn("2445010", req_url)
                    self.assertNotIn("1030204998", req_url)
                    self.assertNotIn("1010193998", req_url)
                    self.assertNotIn("910998", req_url)
                    self.assertNotIn("310998", req_url)

                # 3. Cinsiyetler arası dengeli detay sırası (men, women, unisex)
                self.assertEqual(result.detail_order_genders, ("men", "women", "unisex"))
                upserted_genders = {u.gender for u in result.upserts}
                self.assertEqual(upserted_genders, {"men", "women", "unisex"})

                # 4. Tüm 4 Faz 2 beden stok durumu temsili + kısıt uyumu
                all_statuses = {sz.status for u in result.upserts for sz in u.sizes}
                self.assertEqual(all_statuses, {"in_stock", "critical", "out_of_stock", "unknown"})
                for u in result.upserts:
                    self.assertTrue(u.product_url.startswith("https://"))
                    for sz in u.sizes:
                        if sz.status == "unknown":
                            self.assertIsNone(sz.qty)
                        elif sz.status == "out_of_stock":
                            self.assertIn(sz.qty, (None, 0))
                        else:
                            self.assertTrue(sz.qty is None or sz.qty >= 1)

                # 5. Doğrulanmış price_drop ve critical_stock olayları
                event_types = {ev.event_type for ev in result.events}
                self.assertIn("price_drop", event_types)
                self.assertIn("critical_stock", event_types)

    def test_inditex_adapter_blocks_injected_external_detail_url_via_ssrf(self) -> None:
        registry = load_brand_registry()
        zara_cfg = registry.get_brand("zara")
        fixture = load_brand_fixture("zara")
        # Kötü niyetli harici detailUrl enjeksiyonu
        fixture["responses"]["listings"]["2419045"]["productGroups"][0]["elements"][0][
            "commercialComponents"
        ][0]["detailUrl"] = "https://evil.example.com/exfiltrate"

        recorded_urls: list[str] = []
        transport = build_inditex_mock_transport(fixture, recorded_urls=recorded_urls)
        storage = DryRunStorage()
        http = SafeHttpClient(zara_cfg.allowed_domains, transport=transport, http2=False)
        scraper = ZaraScraper(zara_cfg, http_client=http)
        try:
            result = scraper.run(storage, section="all")
        finally:
            scraper.close()
            http.close()

        self.assertEqual(result.run.status, "failed")
        self.assertEqual(result.run.error_code, "SSRF_BLOCKED")
        self.assertTrue(all("evil.example.com" not in u for u in recorded_urls))

    def test_inditex_210s_soft_budget_cutoff_saves_partial_and_stops_new_requests(self) -> None:
        registry = load_brand_registry()
        zara_cfg = registry.get_brand("zara")
        fixture = load_brand_fixture("zara")
        fake_clock = FakeClock(start=500.0)
        detail_calls: list[str] = []

        def _slow_detail(pid: str) -> None:
            detail_calls.append(pid)
            # Her detay isteği 110 sn sürer: 2. istekte 220 sn >= 210 sn olur; 3. istek atılmaz.
            fake_clock.advance(110.0)

        transport = build_inditex_mock_transport(fixture, on_detail_request=_slow_detail)
        storage = DryRunStorage()
        storage.seed_existing_rows("zara", fixture["existing_state"])

        http = SafeHttpClient(zara_cfg.allowed_domains, transport=transport, http2=False)
        scraper = ZaraScraper(zara_cfg, http_client=http, clock=fake_clock)
        try:
            result = scraper.run(storage, section="all")
        finally:
            scraper.close()
            http.close()

        self.assertEqual(len(detail_calls), 2)
        self.assertEqual(result.run.status, "partial")
        self.assertTrue(result.run.budget_exhausted)
        self.assertEqual(result.run.error_code, "SOFT_BUDGET_EXHAUSTED")
        self.assertEqual(result.run.scraped_count, 2)
        self.assertEqual(result.run.upserted_count, 2)
        # İlk 2 detay isteği dengeli olmalı: men, women
        self.assertEqual(result.detail_order_genders, ("men", "women"))

    def test_inditex_group_error_isolation_and_batch_supabase_upsert(self) -> None:
        """Grup 1 içinde 1 marka (bershka) 500 hatası verse bile diğer 4 marka complete bitirir."""
        fake_supabase = _FakeSupabaseClient()
        storage = SupabaseStorage(client=fake_supabase, batch_size=2)

        def _make_mocked_adapter(slug: str, base_cls: type) -> type:
            fixture = load_brand_fixture(slug)
            fail_status = 500 if slug == "bershka" else None

            class _MockedAdapter(base_cls):
                def __init__(self, brand_config: BrandConfig, **kwargs: Any) -> None:
                    transport = build_inditex_mock_transport(
                        fixture,
                        fail_all_with_status=fail_status,
                    )
                    http = SafeHttpClient(
                        brand_config.allowed_domains,
                        transport=transport,
                        http2=False,
                        max_retries=0,
                        retry_backoff_seconds=0.0,
                    )
                    super().__init__(brand_config, http_client=http, **kwargs)
                    self._owns_http = True

            return _MockedAdapter

        mocked_adapters = {
            slug: _make_mocked_adapter(slug, ADAPTER_REGISTRY[slug])
            for slug in INDITEX_SLUGS
        }

        buf = io.StringIO()
        with redirect_stdout(buf):
            code, summary = run_cli(
                ["--section", "all", "--group", "inditex"],
                adapters=mocked_adapters,
                storage=storage,
            )

        # 1 başarısız marka olduğundan çıkış kodu 1, fakat diğer 4 marka tamamen çalışmış olmalı
        self.assertEqual(code, 1)
        self.assertEqual(summary["brands_executed"], 5)
        self.assertEqual(summary["totals"]["failed_runs"], 1)
        self.assertEqual(summary["totals"]["partial_runs"], 0)
        self.assertEqual(summary["totals"]["upserted"], 12)  # 4 sağlıklı marka x 3 ürün

        runs_by_brand = {r["brand"]: r for r in summary["runs"]}
        self.assertEqual(runs_by_brand["bershka"]["status"], "failed")
        self.assertEqual(runs_by_brand["bershka"]["error_code"], "HTTP_500")
        for healthy in ("zara", "pullandbear", "lefties", "massimodutti"):
            self.assertEqual(runs_by_brand[healthy]["status"], "complete")
            self.assertEqual(runs_by_brand[healthy]["upserted"], 3)
            self.assertEqual(runs_by_brand[healthy]["skipped_kids"], 1)

        # SupabaseStorage toplu upsert ve scrape_runs kayıtlarını doğrulama
        product_upserts = [
            c for c in fake_supabase.calls if c["table"] == "products" and c["op"] == "upsert"
        ]
        self.assertGreaterEqual(len(product_upserts), 8)  # batch_size=2, 4 marka x 3 ürün = 8 batch
        for call in product_upserts:
            self.assertEqual(call["kwargs"]["on_conflict"], "brand,external_id")

        scrape_run_inserts = [
            c for c in fake_supabase.calls if c["table"] == "scrape_runs" and c["op"] == "insert"
        ]
        self.assertEqual(len(scrape_run_inserts), 5)
        recorded_statuses = {c["payload"]["brand"]: c["payload"]["status"] for c in scrape_run_inserts}
        self.assertEqual(
            recorded_statuses,
            {
                "zara": "complete",
                "pullandbear": "complete",
                "bershka": "failed",
                "lefties": "complete",
                "massimodutti": "complete",
            },
        )


if __name__ == "__main__":
    unittest.main()
