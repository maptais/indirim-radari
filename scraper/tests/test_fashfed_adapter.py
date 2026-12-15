"""Grup 2 (Eren / FashFed) karma kategori adaptör, fixture, SSRF, 210 sn bütçe ve CLI testleri."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import redirect_stdout
from decimal import Decimal
import io
import json
from pathlib import Path
import unittest
from typing import Any
from urllib.parse import urlsplit

import httpx

from scraper.adapters import (
    FashFedScraper,
    infer_fashfed_category_type,
    parse_fashfed_size_entry,
)
from scraper.config import BrandConfig, load_brand_registry
from scraper.http_client import SafeHttpClient
from scraper.main import ADAPTER_REGISTRY, run_cli
from scraper.storage import DryRunStorage, SupabaseStorage
from scraper.tests.test_cli_and_storage import _FakeSupabaseClient
from scraper.tests.test_rules_and_budget import FakeClock

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "fashfed.json"


def load_fashfed_fixture() -> dict[str, Any]:
    with FIXTURE_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def build_fashfed_mock_transport(
    fixture: dict[str, Any],
    *,
    recorded_urls: list[str] | None = None,
    on_detail_request: Callable[[str], None] | None = None,
    detail_404_paths: set[str] | None = None,
    fail_all_with_status: int | None = None,
) -> httpx.MockTransport:
    """FashFed fixture verisini `httpx.MockTransport` üzerinden servis eder."""
    listings: dict[str, Any] = fixture["responses"]["listings"]
    details: dict[str, Any] = fixture["responses"]["details"]

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if recorded_urls is not None:
            recorded_urls.append(url)

        if fail_all_with_status is not None:
            return httpx.Response(fail_all_with_status, json={"error": "simulated"})

        parts = urlsplit(url)
        path_with_query = f"{parts.path}?{parts.query}" if parts.query else parts.path

        if path_with_query in listings:
            return httpx.Response(200, json=listings[path_with_query])

        if detail_404_paths and parts.path in detail_404_paths:
            return httpx.Response(404, json={"detail": "Not found"})

        if parts.path in details:
            if on_detail_request is not None:
                on_detail_request(parts.path)
            return httpx.Response(200, json=details[parts.path])

        return httpx.Response(404, json={"detail": f"Unhandled {path_with_query}"})

    return httpx.MockTransport(handler)


class TestFashFedParsersAndRegistry(unittest.TestCase):
    def test_fashfed_registered_in_cli_and_resolved_by_group_and_brand(self) -> None:
        registry = load_brand_registry()
        group_brands = [b.slug for b in registry.resolve_brands(group="eren")]
        self.assertEqual(group_brands, ["fashfed"])
        self.assertIn("fashfed", ADAPTER_REGISTRY)
        self.assertIs(ADAPTER_REGISTRY["fashfed"], FashFedScraper)

    def test_mixed_category_inference_for_clothing_and_shoes(self) -> None:
        self.assertEqual(
            infer_fashfed_category_type("Nike Dunk Low Retro Sneaker", size_labels=["EU 42", "43"]),
            "shoes",
        )
        self.assertEqual(
            infer_fashfed_category_type("Lacoste Classic Polo Tişört", size_labels=["S", "M", "2XL"]),
            "clothing",
        )
        self.assertEqual(
            infer_fashfed_category_type("Standart Ürün", size_labels=["42", "42.5"]),
            "shoes",
        )
        self.assertEqual(
            infer_fashfed_category_type("Standart Ürün", size_labels=["XS", "L"]),
            "clothing",
        )
        self.assertEqual(infer_fashfed_category_type("Belirsiz Aksesuar"), "mixed")

    def test_fashfed_size_parser_supports_eu_shoes_and_clothing_constraints(self) -> None:
        eu = parse_fashfed_size_entry(
            {"size": "EU 42,5", "stock": 2, "in_stock": True},
            category_type="shoes",
        )
        xl = parse_fashfed_size_entry(
            {"size": "2XL", "stock": 8, "in_stock": True},
            category_type="clothing",
        )
        oos = parse_fashfed_size_entry(
            {"size": "43", "stock": 0, "in_stock": False},
            category_type="shoes",
        )
        unk = parse_fashfed_size_entry(
            {"size": "44", "status": "unknown", "stock": None},
            category_type="shoes",
        )
        self.assertIsNotNone(eu)
        self.assertEqual((eu.size, eu.status, eu.qty), ("42.5", "critical", 2))
        self.assertIsNotNone(xl)
        self.assertEqual((xl.size, xl.status, xl.qty), ("XXL", "in_stock", 8))
        self.assertIsNotNone(oos)
        self.assertEqual((oos.size, oos.status, oos.qty), ("43", "out_of_stock", 0))
        self.assertIsNotNone(unk)
        self.assertEqual((unk.size, unk.status, unk.qty), ("44", "unknown", None))


class TestFashFedEndToEnd(unittest.TestCase):
    def test_fashfed_fixture_replay_mixed_categories_pagination_kids_and_events(self) -> None:
        registry = load_brand_registry()
        brand_cfg = registry.get_brand("fashfed")
        fixture = load_fashfed_fixture()
        recorded_urls: list[str] = []
        transport = build_fashfed_mock_transport(fixture, recorded_urls=recorded_urls)

        storage = DryRunStorage()
        storage.seed_existing_rows("fashfed", fixture["existing_state"])

        http = SafeHttpClient(
            brand_cfg.allowed_domains,
            transport=transport,
            http2=False,
            retry_backoff_seconds=0.0,
        )
        scraper = FashFedScraper(brand_cfg, http_client=http)
        try:
            result = scraper.run(storage, section="all")
        finally:
            scraper.close()
            http.close()

        self.assertEqual(result.run.status, "complete")
        self.assertFalse(result.run.budget_exhausted)
        self.assertEqual(result.run.scraped_count, 4)
        self.assertEqual(result.run.upserted_count, 4)
        self.assertEqual(result.run.skipped_kids_count, 1)  # Nike Air Force 1 (GS) Junior elenmeli
        self.assertEqual(storage.db_write_count, 0)
        self.assertEqual(storage.push_send_count, 0)

        # Tüm HTTP çağrıları yalnızca https://www.fashfed.com üzerinde olmalı
        for req_url in recorded_urls:
            parsed = urlsplit(req_url)
            self.assertEqual(parsed.scheme, "https")
            self.assertIn(parsed.hostname, brand_cfg.allowed_domains)
        # Sayfalama 2. sayfası da gezilmiş olmalı
        self.assertTrue(any("page=2" in u for u in recorded_urls))

        # Cinsiyetler arası dengeli detay sırası: men, women, unisex, men
        self.assertEqual(result.detail_order_genders, ("men", "women", "unisex", "men"))

        by_id = {u.external_id: u for u in result.upserts}
        # Karma kategori: hem shoes hem clothing doğru çıkarılmış olmalı
        self.assertEqual(by_id["FF-SHOE-101"].category_type, "shoes")
        self.assertEqual(by_id["FF-UNI-301"].category_type, "shoes")
        self.assertEqual(by_id["FF-APP-102"].category_type, "clothing")
        self.assertEqual(by_id["FF-APP-201"].category_type, "clothing")

        # Ayakkabı bedenleri ("EU 42" -> "42", "42,5" -> "42.5") ve giyim ("2XL" -> "XXL")
        shoe_sizes = {sz.size: (sz.status, sz.qty) for sz in by_id["FF-SHOE-101"].sizes}
        self.assertEqual(
            shoe_sizes,
            {
                "42": ("critical", 2),
                "42.5": ("in_stock", 8),
                "43": ("out_of_stock", 0),
                "44": ("unknown", None),
            },
        )
        polo_sizes = {sz.size: (sz.status, sz.qty) for sz in by_id["FF-APP-102"].sizes}
        self.assertIn("XXL", polo_sizes)
        self.assertEqual(polo_sizes["XXL"], ("critical", 1))

        # Doğrulanmış indirim (4000 -> 3200 = %20) ve kritik stok olayları (42, M)
        price_drops = [ev for ev in result.events if ev.event_type == "price_drop"]
        crit_events = [ev for ev in result.events if ev.event_type == "critical_stock"]
        self.assertEqual(len(price_drops), 1)
        self.assertEqual(price_drops[0].external_id, "FF-SHOE-101")
        self.assertEqual(price_drops[0].discount_rate, Decimal("20.00"))
        self.assertEqual({ev.external_id for ev in crit_events}, {"FF-SHOE-101", "FF-APP-201"})

    def test_fashfed_210s_soft_budget_cutoff_records_partial_and_saves_collected(self) -> None:
        registry = load_brand_registry()
        brand_cfg = registry.get_brand("fashfed")
        fixture = load_fashfed_fixture()
        fake_clock = FakeClock(start=100.0)
        detail_calls: list[str] = []

        def _slow_detail(path: str) -> None:
            detail_calls.append(path)
            # 3. istek sonunda 210 sn dolsun -> 4. detay isteği hiç başlatılmasın
            fake_clock.advance(75.0)

        transport = build_fashfed_mock_transport(fixture, on_detail_request=_slow_detail)
        storage = DryRunStorage()
        http = SafeHttpClient(brand_cfg.allowed_domains, transport=transport, http2=False)
        scraper = FashFedScraper(brand_cfg, http_client=http, clock=fake_clock)
        try:
            result = scraper.run(storage, section="all")
        finally:
            scraper.close()
            http.close()

        self.assertEqual(len(detail_calls), 3)
        self.assertEqual(result.run.status, "partial")
        self.assertTrue(result.run.budget_exhausted)
        self.assertEqual(result.run.error_code, "SOFT_BUDGET_EXHAUSTED")
        self.assertEqual(result.run.scraped_count, 3)
        self.assertEqual(result.run.upserted_count, 3)
        self.assertEqual(result.detail_order_genders, ("men", "women", "unisex"))

    def test_fashfed_blocks_external_detail_url_and_handles_detail_404_gracefully(self) -> None:
        registry = load_brand_registry()
        brand_cfg = registry.get_brand("fashfed")

        # 1. Tek ürün detayında 404 gelirse marka çökmez, liste verisiyle complete biter
        fixture_404 = load_fashfed_fixture()
        transport_404 = build_fashfed_mock_transport(
            fixture_404,
            detail_404_paths={"/converse-chuck-70-unisex-sneaker-ff-uni-301/"},
        )
        storage_404 = DryRunStorage()
        http_404 = SafeHttpClient(brand_cfg.allowed_domains, transport=transport_404, http2=False)
        scraper_404 = FashFedScraper(brand_cfg, http_client=http_404)
        try:
            res_404 = scraper_404.run(storage_404, section="all")
        finally:
            scraper_404.close()
            http_404.close()
        self.assertEqual(res_404.run.status, "complete")
        self.assertEqual(res_404.run.upserted_count, 4)

        # 2. Harici/izin-dışı detail_url SSRF koruması tarafından engellenir
        fixture_ssrf = load_fashfed_fixture()
        fixture_ssrf["responses"]["listings"]["/kadin/?format=json"]["products"][0][
            "detail_url"
        ] = "https://169.254.169.254/latest/meta-data/"
        recorded_urls: list[str] = []
        transport_ssrf = build_fashfed_mock_transport(fixture_ssrf, recorded_urls=recorded_urls)
        storage_ssrf = DryRunStorage()
        http_ssrf = SafeHttpClient(brand_cfg.allowed_domains, transport=transport_ssrf, http2=False)
        scraper_ssrf = FashFedScraper(brand_cfg, http_client=http_ssrf)
        try:
            res_ssrf = scraper_ssrf.run(storage_ssrf, section="all")
        finally:
            scraper_ssrf.close()
            http_ssrf.close()

        self.assertEqual(res_ssrf.run.status, "failed")
        self.assertEqual(res_ssrf.run.error_code, "SSRF_BLOCKED")
        self.assertTrue(all("169.254.169.254" not in u for u in recorded_urls))

    def test_cli_eren_group_with_batch_supabase_storage(self) -> None:
        fixture = load_fashfed_fixture()
        fake_supabase = _FakeSupabaseClient()
        storage = SupabaseStorage(client=fake_supabase, batch_size=2)

        class _MockedFashFed(FashFedScraper):
            def __init__(self, brand_config: BrandConfig, **kwargs: Any) -> None:
                transport = build_fashfed_mock_transport(fixture)
                http = SafeHttpClient(
                    brand_config.allowed_domains,
                    transport=transport,
                    http2=False,
                    retry_backoff_seconds=0.0,
                )
                super().__init__(brand_config, http_client=http, **kwargs)
                self._owns_http = True

        buf = io.StringIO()
        with redirect_stdout(buf):
            code, summary = run_cli(
                ["--section", "all", "--group", "eren"],
                adapters={"fashfed": _MockedFashFed},
                storage=storage,
            )

        self.assertEqual(code, 0)
        self.assertEqual(summary["brands_executed"], 1)
        self.assertEqual(summary["runs"][0]["brand"], "fashfed")
        self.assertEqual(summary["runs"][0]["status"], "complete")
        self.assertEqual(summary["runs"][0]["upserted"], 4)
        self.assertEqual(summary["runs"][0]["skipped_kids"], 1)

        product_upserts = [
            c for c in fake_supabase.calls if c["table"] == "products" and c["op"] == "upsert"
        ]
        self.assertEqual(len(product_upserts), 2)  # 4 ürün / batch_size 2 = 2 toplu yazım
        self.assertEqual(product_upserts[0]["kwargs"]["on_conflict"], "brand,external_id")


if __name__ == "__main__":
    unittest.main()
