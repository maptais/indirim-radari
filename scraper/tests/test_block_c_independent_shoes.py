"""Faz 5 Blok C (`independent_shoes` — 6 marka) adaptör, fixture, SSRF, bütçe ve 20/20 kayıt testleri."""

from __future__ import annotations

from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import unittest
from typing import Any
from urllib.parse import urlsplit

from scraper.adapters import (
    ALL_ADAPTER_REGISTRY,
    BLOCK_C_ADAPTERS,
    AdidasOutletScraper,
    BarcinScraper,
    InStreetScraper,
    PumaOutletScraper,
    SneaksUpScraper,
    SportiveScraper,
    parse_shoe_size_entry,
)
from scraper.config import BrandConfig, load_brand_registry
from scraper.http_client import SafeHttpClient
from scraper.main import ADAPTER_REGISTRY, run_cli
from scraper.storage import DryRunStorage, SupabaseStorage
from scraper.tests.test_block_a_mango_trendyol import build_path_mock_transport
from scraper.tests.test_cli_and_storage import _FakeSupabaseClient
from scraper.tests.test_normalization import assert_matches_faz2_sizes_jsonb_constraint
from scraper.tests.test_rules_and_budget import FakeClock

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
BLOCK_C_SLUGS: tuple[str, ...] = (
    "barcin",
    "sportive",
    "instreet",
    "sneaksup",
    "adidas_outlet",
    "puma_outlet",
)


def load_block_c_fixture(slug: str) -> dict[str, Any]:
    with (FIXTURES_DIR / f"{slug}.json").open("r", encoding="utf-8") as fh:
        return json.load(fh)


class TestBlockCIndependentShoes(unittest.TestCase):
    def test_block_c_and_all_twenty_brands_registered_with_fixtures(self) -> None:
        registry = load_brand_registry()
        group_brands = [
            b.slug for b in registry.resolve_brands(group="independent_shoes", enabled_only=False)
        ]
        self.assertEqual(group_brands, list(BLOCK_C_SLUGS))
        enabled_group_brands = [
            b.slug for b in registry.resolve_brands(group="independent_shoes", enabled_only=True)
        ]
        self.assertEqual(
            enabled_group_brands,
            ["barcin", "sportive", "instreet", "sneaksup", "puma_outlet"],
        )
        for slug in BLOCK_C_SLUGS:
            self.assertIn(slug, ADAPTER_REGISTRY)
            self.assertIs(ADAPTER_REGISTRY[slug], BLOCK_C_ADAPTERS[slug])

        self.assertIs(ADAPTER_REGISTRY["barcin"], BarcinScraper)
        self.assertIs(ADAPTER_REGISTRY["sportive"], SportiveScraper)
        self.assertIs(ADAPTER_REGISTRY["instreet"], InStreetScraper)
        self.assertIs(ADAPTER_REGISTRY["sneaksup"], SneaksUpScraper)
        self.assertIs(ADAPTER_REGISTRY["adidas_outlet"], AdidasOutletScraper)
        self.assertIs(ADAPTER_REGISTRY["puma_outlet"], PumaOutletScraper)

        # 5 gruptaki 20/20 markanın tamamı ADAPTER_REGISTRY içinde ve fixture dosyasına sahip olmalı
        all_brands = registry.resolve_brands(enabled_only=False)
        self.assertEqual(len(all_brands), 20)
        enabled_brands = registry.resolve_brands(enabled_only=True)
        self.assertEqual(len(enabled_brands), 17)
        self.assertEqual(len(ADAPTER_REGISTRY), 20)
        self.assertEqual(set(ADAPTER_REGISTRY.keys()), {b.slug for b in all_brands})
        self.assertEqual(set(ALL_ADAPTER_REGISTRY.keys()), {b.slug for b in all_brands})

        for brand in all_brands:
            fixture_file = FIXTURES_DIR / f"{brand.slug}.json"
            self.assertTrue(
                fixture_file.is_file(),
                f"Marka fixture dosyası eksik: {fixture_file}",
            )

        # Her grup CLI çözümleme denetimi (tüm kayıtlı markalar)
        expected_group_counts = {
            "inditex": 5,
            "eren": 1,
            "mango/trendyol": 4,
            "independent_clothing": 4,
            "independent_shoes": 6,
        }
        for group_id, expected_count in expected_group_counts.items():
            resolved = registry.resolve_brands(group=group_id, enabled_only=False)
            self.assertEqual(len(resolved), expected_count)
            for b in resolved:
                self.assertIn(b.slug, ADAPTER_REGISTRY)

    def test_shoe_size_parser_normalizes_eu_half_and_third_sizes(self) -> None:
        adidas_third = parse_shoe_size_entry(
            {"size": "42⅔", "availability_status": "LOW_STOCK", "availability": 2}
        )
        puma_half = parse_shoe_size_entry(
            {"size": "42 1/2", "orderable": True, "ats": 7}
        )
        barcin_oos = parse_shoe_size_entry(
            {"size": "43 EU", "in_stock": False, "stock": 0}
        )
        unk = parse_shoe_size_entry(
            {"size": "EU 44", "availability_status": "unknown", "availability": None}
        )
        self.assertIsNotNone(adidas_third)
        self.assertEqual((adidas_third.size, adidas_third.status, adidas_third.qty), ("42 2/3", "critical", 2))
        self.assertIsNotNone(puma_half)
        self.assertEqual((puma_half.size, puma_half.status, puma_half.qty), ("42.5", "in_stock", 7))
        self.assertIsNotNone(barcin_oos)
        self.assertEqual((barcin_oos.size, barcin_oos.status, barcin_oos.qty), ("43", "out_of_stock", 0))
        self.assertIsNotNone(unk)
        self.assertEqual((unk.size, unk.status, unk.qty), ("44", "unknown", None))

    def test_all_six_block_c_adapters_replay_fixtures_with_ssrf_kids_interleave_and_rules(self) -> None:
        registry = load_brand_registry()
        for slug in BLOCK_C_SLUGS:
            with self.subTest(brand=slug):
                brand_cfg = registry.get_brand(slug)
                fixture = load_block_c_fixture(slug)
                recorded_urls: list[str] = []
                transport = build_path_mock_transport(fixture, recorded_urls=recorded_urls)
                storage = DryRunStorage()
                storage.seed_existing_rows(slug, fixture["existing_state"])

                http = SafeHttpClient(
                    brand_cfg.allowed_domains,
                    transport=transport,
                    http2=False,
                    retry_backoff_seconds=0.0,
                )
                scraper = ADAPTER_REGISTRY[slug](brand_cfg, http_client=http)
                try:
                    result = scraper.run(storage, section="all")
                finally:
                    scraper.close()
                    http.close()

                self.assertEqual(result.run.status, "complete")
                self.assertFalse(result.run.budget_exhausted)
                self.assertEqual(result.run.scraped_count, 3)
                self.assertEqual(result.run.upserted_count, 3)
                self.assertEqual(result.run.skipped_kids_count, 1)
                self.assertEqual(storage.db_write_count, 0)
                self.assertEqual(storage.push_send_count, 0)

                for req_url in recorded_urls:
                    parsed = urlsplit(req_url)
                    self.assertEqual(parsed.scheme, "https")
                    self.assertIn(parsed.hostname, brand_cfg.allowed_domains)

                self.assertEqual(result.detail_order_genders, ("men", "women", "unisex"))
                self.assertEqual({u.gender for u in result.upserts}, {"men", "women", "unisex"})
                self.assertTrue(all(u.category_type == "shoes" for u in result.upserts))

                all_sizes = [sz.to_dict() for u in result.upserts for sz in u.sizes]
                assert_matches_faz2_sizes_jsonb_constraint(all_sizes)
                self.assertEqual(
                    {sz["status"] for sz in all_sizes},
                    {"in_stock", "critical", "out_of_stock", "unknown"},
                )

                event_types = {ev.event_type for ev in result.events}
                self.assertIn("price_drop", event_types)
                self.assertIn("critical_stock", event_types)

    def test_block_c_ssrf_210s_budget_and_cli_group_error_isolation(self) -> None:
        registry = load_brand_registry()

        # 1. Adidas Outlet 210 sn bütçe kesintisi -> partial
        adi_cfg = registry.get_brand("adidas_outlet")
        adi_fixture = load_block_c_fixture("adidas_outlet")
        clock = FakeClock(start=400.0)
        calls: list[str] = []

        def _slow(path: str) -> None:
            calls.append(path)
            clock.advance(110.0)

        http_adi = SafeHttpClient(
            adi_cfg.allowed_domains,
            transport=build_path_mock_transport(adi_fixture, on_detail_request=_slow),
            http2=False,
        )
        scraper_adi = AdidasOutletScraper(adi_cfg, http_client=http_adi, clock=clock)
        try:
            res_adi = scraper_adi.run(DryRunStorage(), section="all")
        finally:
            scraper_adi.close()
            http_adi.close()

        self.assertEqual(len(calls), 2)
        self.assertEqual(res_adi.run.status, "partial")
        self.assertTrue(res_adi.run.budget_exhausted)
        self.assertEqual(res_adi.run.upserted_count, 2)

        # 2. Puma Outlet harici detail_url SSRF engeli
        puma_cfg = registry.get_brand("puma_outlet")
        puma_bad = load_block_c_fixture("puma_outlet")
        puma_bad["responses"]["listings"]["/outlet/erkek/ayakkabi.html"]["products"][0][
            "detailUrl"
        ] = "https://127.0.0.1/internal"
        http_puma = SafeHttpClient(
            puma_cfg.allowed_domains,
            transport=build_path_mock_transport(puma_bad),
            http2=False,
        )
        scraper_puma = PumaOutletScraper(puma_cfg, http_client=http_puma)
        try:
            res_puma = scraper_puma.run(DryRunStorage(), section="all")
        finally:
            scraper_puma.close()
            http_puma.close()
        self.assertEqual(res_puma.run.status, "failed")
        self.assertEqual(res_puma.run.error_code, "SSRF_BLOCKED")

        # 3. CLI --group independent_shoes (6 marka, sneaksup 503 verse bile 5 marka complete)
        fake_sb = _FakeSupabaseClient()
        storage = SupabaseStorage(client=fake_sb, batch_size=2)

        def _wrap(slug: str, cls: type) -> type:
            fix = load_block_c_fixture(slug)
            fail_status = 503 if slug == "sneaksup" else None

            class _Mocked(cls):
                def __init__(self, brand_config: BrandConfig, **kwargs: Any) -> None:
                    h = SafeHttpClient(
                        brand_config.allowed_domains,
                        transport=build_path_mock_transport(fix, fail_all_with_status=fail_status),
                        http2=False,
                        max_retries=0,
                        retry_backoff_seconds=0.0,
                    )
                    super().__init__(brand_config, http_client=h, **kwargs)
                    self._owns_http = True

            return _Mocked

        mocked = {slug: _wrap(slug, ADAPTER_REGISTRY[slug]) for slug in BLOCK_C_SLUGS}
        buf = io.StringIO()
        with redirect_stdout(buf):
            code, summary = run_cli(
                ["--section", "all", "--group", "independent_shoes"],
                adapters=mocked,
                storage=storage,
            )
        self.assertEqual(code, 1)
        # adidas_outlet geçici olarak enabled=false olduğundan 5 etkin marka çalışır (sneaksup 503 -> 4 sağlıklı)
        self.assertEqual(summary["brands_executed"], 5)
        self.assertEqual(summary["totals"]["failed_runs"], 1)
        self.assertEqual(summary["totals"]["upserted"], 12)  # 4 sağlıklı etkin marka x 3 ayakkabı


if __name__ == "__main__":
    unittest.main()
