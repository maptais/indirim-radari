"""Faz 5 Blok B (`independent_clothing` — 4 marka) adaptör, fixture, SSRF, bütçe ve CLI testleri."""

from __future__ import annotations

from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import unittest
from typing import Any
from urllib.parse import urlsplit

from scraper.adapters import (
    BLOCK_B_ADAPTERS,
    DeFactoScraper,
    HMScraper,
    JackJonesScraper,
    MaviScraper,
    parse_clothing_size_entry,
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
BLOCK_B_SLUGS: tuple[str, ...] = ("defacto", "hm", "mavi", "jackjones")


def load_block_b_fixture(slug: str) -> dict[str, Any]:
    with (FIXTURES_DIR / f"{slug}.json").open("r", encoding="utf-8") as fh:
        return json.load(fh)


class TestBlockBIndependentClothing(unittest.TestCase):
    def test_block_b_brands_registered_in_cli_and_group(self) -> None:
        registry = load_brand_registry()
        group_brands = [b.slug for b in registry.resolve_brands(group="independent_clothing")]
        self.assertEqual(group_brands, list(BLOCK_B_SLUGS))
        for slug in BLOCK_B_SLUGS:
            self.assertIn(slug, ADAPTER_REGISTRY)
            self.assertIs(ADAPTER_REGISTRY[slug], BLOCK_B_ADAPTERS[slug])
        self.assertIs(ADAPTER_REGISTRY["defacto"], DeFactoScraper)
        self.assertIs(ADAPTER_REGISTRY["hm"], HMScraper)
        self.assertIs(ADAPTER_REGISTRY["mavi"], MaviScraper)
        self.assertIs(ADAPTER_REGISTRY["jackjones"], JackJonesScraper)

    def test_clothing_size_parser_handles_denim_and_letter_and_one_size(self) -> None:
        denim = parse_clothing_size_entry({"size": "W32 L32", "inStock": True, "stock": 2})
        std = parse_clothing_size_entry({"SizeName": "Standart", "IsInStock": True, "Stock": 11})
        oos = parse_clothing_size_entry({"size": "3XL", "inStock": False, "stock": 0})
        unk = parse_clothing_size_entry({"size": "4XL", "Availability": "unknown", "Stock": None})
        self.assertIsNotNone(denim)
        self.assertEqual((denim.size, denim.status, denim.qty), ("32/32", "critical", 2))
        self.assertIsNotNone(std)
        self.assertEqual((std.size, std.status, std.qty), ("ONE SIZE", "in_stock", 11))
        self.assertIsNotNone(oos)
        self.assertEqual((oos.size, oos.status, oos.qty), ("XXXL", "out_of_stock", 0))
        self.assertIsNotNone(unk)
        self.assertEqual((unk.size, unk.status, unk.qty), ("XXXXL", "unknown", None))

    def test_all_four_block_b_adapters_replay_fixtures_with_ssrf_kids_interleave_and_rules(self) -> None:
        registry = load_brand_registry()
        for slug in BLOCK_B_SLUGS:
            with self.subTest(brand=slug):
                brand_cfg = registry.get_brand(slug)
                fixture = load_block_b_fixture(slug)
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

                all_sizes = [sz.to_dict() for u in result.upserts for sz in u.sizes]
                assert_matches_faz2_sizes_jsonb_constraint(all_sizes)
                self.assertEqual(
                    {sz["status"] for sz in all_sizes},
                    {"in_stock", "critical", "out_of_stock", "unknown"},
                )

                event_types = {ev.event_type for ev in result.events}
                self.assertIn("price_drop", event_types)
                self.assertIn("critical_stock", event_types)

    def test_block_b_hm_availability_mavi_denim_budget_and_cli_group(self) -> None:
        registry = load_brand_registry()

        # 1. H&M 210 sn bütçe kesintisi -> partial
        hm_cfg = registry.get_brand("hm")
        hm_fixture = load_block_b_fixture("hm")
        clock = FakeClock(start=300.0)
        calls: list[str] = []

        def _slow(path: str) -> None:
            calls.append(path)
            clock.advance(110.0)

        http_hm = SafeHttpClient(
            hm_cfg.allowed_domains,
            transport=build_path_mock_transport(hm_fixture, on_detail_request=_slow),
            http2=False,
        )
        scraper_hm = HMScraper(hm_cfg, http_client=http_hm, clock=clock)
        try:
            res_hm = scraper_hm.run(DryRunStorage(), section="all")
        finally:
            scraper_hm.close()
            http_hm.close()

        self.assertEqual(len(calls), 2)
        self.assertEqual(res_hm.run.status, "partial")
        self.assertTrue(res_hm.run.budget_exhausted)
        self.assertEqual(res_hm.run.upserted_count, 2)

        # 2. Mavi SSRF koruması
        mavi_cfg = registry.get_brand("mavi")
        mavi_bad = load_block_b_fixture("mavi")
        mavi_bad["responses"]["listings"][
            "/maviwebservices/v2/mavi/products/search?fields=FULL&categoryCode=2&currentPage=0&pageSize=24&query=:relevance:allCategories:2"
        ]["results"][0]["detailUrl"] = "http://www.mavi.com/insecure"
        http_mavi = SafeHttpClient(
            mavi_cfg.allowed_domains,
            transport=build_path_mock_transport(mavi_bad),
            http2=False,
        )
        scraper_mavi = MaviScraper(mavi_cfg, http_client=http_mavi)
        try:
            res_mavi = scraper_mavi.run(DryRunStorage(), section="all")
        finally:
            scraper_mavi.close()
            http_mavi.close()
        self.assertEqual(res_mavi.run.status, "failed")
        self.assertEqual(res_mavi.run.error_code, "SSRF_BLOCKED")

        # 3. CLI --group independent_clothing yürütmesi
        fake_sb = _FakeSupabaseClient()
        storage = SupabaseStorage(client=fake_sb, batch_size=2)

        def _wrap(slug: str, cls: type) -> type:
            fix = load_block_b_fixture(slug)

            class _Mocked(cls):
                def __init__(self, brand_config: BrandConfig, **kwargs: Any) -> None:
                    h = SafeHttpClient(
                        brand_config.allowed_domains,
                        transport=build_path_mock_transport(fix),
                        http2=False,
                        retry_backoff_seconds=0.0,
                    )
                    super().__init__(brand_config, http_client=h, **kwargs)
                    self._owns_http = True

            return _Mocked

        mocked = {slug: _wrap(slug, ADAPTER_REGISTRY[slug]) for slug in BLOCK_B_SLUGS}
        buf = io.StringIO()
        with redirect_stdout(buf):
            code, summary = run_cli(
                ["--section", "all", "--group", "independent_clothing"],
                adapters=mocked,
                storage=storage,
            )
        self.assertEqual(code, 0)
        self.assertEqual(summary["brands_executed"], 4)
        self.assertEqual(summary["totals"]["upserted"], 12)
        self.assertEqual(summary["totals"]["skipped_kids"], 4)


if __name__ == "__main__":
    unittest.main()
