"""Faz 5 Blok A (`mango/trendyol` — 4 marka) adaptör, fixture, SSRF, bütçe ve CLI testleri."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import unittest
from typing import Any
from urllib.parse import urlsplit

import httpx

from scraper.adapters import (
    BLOCK_A_ADAPTERS,
    MangoOutletScraper,
    MangoScraper,
    TrendyolManScraper,
    TrendyolMillaScraper,
    parse_mango_size_entry,
    parse_trendyol_variant_entry,
)
from scraper.config import BrandConfig, load_brand_registry
from scraper.http_client import SafeHttpClient
from scraper.main import ADAPTER_REGISTRY, run_cli
from scraper.storage import DryRunStorage, SupabaseStorage
from scraper.tests.test_cli_and_storage import _FakeSupabaseClient
from scraper.tests.test_normalization import assert_matches_faz2_sizes_jsonb_constraint
from scraper.tests.test_rules_and_budget import FakeClock

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
BLOCK_A_SLUGS: tuple[str, ...] = ("mango", "mango_outlet", "trendyolmilla", "trendyolman")


def load_block_a_fixture(slug: str) -> dict[str, Any]:
    with (FIXTURES_DIR / f"{slug}.json").open("r", encoding="utf-8") as fh:
        return json.load(fh)


def build_path_mock_transport(
    fixture: dict[str, Any],
    *,
    recorded_urls: list[str] | None = None,
    on_detail_request: Callable[[str], None] | None = None,
    fail_all_with_status: int | None = None,
) -> httpx.MockTransport:
    """Listing/detail sözlüğü içeren marka fixture'larını `httpx.MockTransport` ile sunar."""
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
        if parts.path in listings:
            return httpx.Response(200, json=listings[parts.path])
        if path_with_query in details:
            if on_detail_request is not None:
                on_detail_request(path_with_query)
            return httpx.Response(200, json=details[path_with_query])
        if parts.path in details:
            if on_detail_request is not None:
                on_detail_request(parts.path)
            return httpx.Response(200, json=details[parts.path])

        return httpx.Response(404, json={"error": f"Unhandled {path_with_query}"})

    return httpx.MockTransport(handler)


class TestBlockAMangoTrendyol(unittest.TestCase):
    def test_block_a_brands_registered_in_cli_and_group(self) -> None:
        registry = load_brand_registry()
        all_group_brands = [
            b.slug for b in registry.resolve_brands(group="mango/trendyol", enabled_only=False)
        ]
        self.assertEqual(all_group_brands, list(BLOCK_A_SLUGS))
        enabled_group_brands = [
            b.slug for b in registry.resolve_brands(group="mango/trendyol", enabled_only=True)
        ]
        self.assertEqual(enabled_group_brands, ["trendyolmilla", "trendyolman"])
        for slug in BLOCK_A_SLUGS:
            self.assertIn(slug, ADAPTER_REGISTRY)
            self.assertIs(ADAPTER_REGISTRY[slug], BLOCK_A_ADAPTERS[slug])
        self.assertIs(ADAPTER_REGISTRY["mango"], MangoScraper)
        self.assertIs(ADAPTER_REGISTRY["mango_outlet"], MangoOutletScraper)
        self.assertIs(ADAPTER_REGISTRY["trendyolmilla"], TrendyolMillaScraper)
        self.assertIs(ADAPTER_REGISTRY["trendyolman"], TrendyolManScraper)

    def test_mango_and_trendyol_size_parsers_follow_unified_standard(self) -> None:
        m_size = parse_mango_size_entry({"label": "2XL", "lastUnits": True, "stock": 2})
        m_os = parse_mango_size_entry({"label": "Tek Beden", "available": True, "stock": 8})
        t_denim = parse_trendyol_variant_entry(
            {"attributeValue": "W32 L32", "inStock": True, "quantity": 2}
        )
        t_unk = parse_trendyol_variant_entry(
            {"attributeValue": "TR 38", "status": "unknown", "quantity": None}
        )
        self.assertIsNotNone(m_size)
        self.assertEqual((m_size.size, m_size.status, m_size.qty), ("XXL", "critical", 2))
        self.assertIsNotNone(m_os)
        self.assertEqual((m_os.size, m_os.status, m_os.qty), ("ONE SIZE", "in_stock", 8))
        self.assertIsNotNone(t_denim)
        self.assertEqual((t_denim.size, t_denim.status, t_denim.qty), ("32/32", "critical", 2))
        self.assertIsNotNone(t_unk)
        self.assertEqual((t_unk.size, t_unk.status, t_unk.qty), ("38", "unknown", None))

    def test_all_four_block_a_adapters_replay_fixtures_with_ssrf_kids_interleave_and_rules(self) -> None:
        registry = load_brand_registry()
        for slug in BLOCK_A_SLUGS:
            with self.subTest(brand=slug):
                brand_cfg = registry.get_brand(slug)
                fixture = load_block_a_fixture(slug)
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

                # SSRF/allowlist doğrulaması
                self.assertGreaterEqual(len(recorded_urls), 6)
                for req_url in recorded_urls:
                    parsed = urlsplit(req_url)
                    self.assertEqual(parsed.scheme, "https")
                    self.assertIn(parsed.hostname, brand_cfg.allowed_domains)

                # Tek cinsiyetli Trendyol markaları kesin sabitlenir; Mango markaları 3 yetişkin cinsiyeti dengeler
                if slug == "trendyolmilla":
                    self.assertEqual({u.gender for u in result.upserts}, {"women"})
                elif slug == "trendyolman":
                    self.assertEqual({u.gender for u in result.upserts}, {"men"})
                else:
                    self.assertEqual(result.detail_order_genders, ("men", "women", "unisex"))
                    self.assertEqual({u.gender for u in result.upserts}, {"men", "women", "unisex"})

                # Tüm 4 Faz 2 beden durumu ve şema uyumu
                all_sizes = [sz.to_dict() for u in result.upserts for sz in u.sizes]
                assert_matches_faz2_sizes_jsonb_constraint(all_sizes)
                self.assertEqual(
                    {sz["status"] for sz in all_sizes},
                    {"in_stock", "critical", "out_of_stock", "unknown"},
                )

                # Doğrulanmış indirim + kritik stok olayları
                event_types = {ev.event_type for ev in result.events}
                self.assertIn("price_drop", event_types)
                self.assertIn("critical_stock", event_types)

    def test_block_a_ssrf_block_and_210s_budget_partial_and_cli_group(self) -> None:
        registry = load_brand_registry()
        mango_cfg = registry.get_brand("mango")

        # 1. Harici detailUrl SSRF tarafından engellenmeli
        bad_fixture = load_block_a_fixture("mango")
        bad_fixture["responses"]["listings"]["/services/catalog/v1/tr/men"]["garments"][0][
            "detailUrl"
        ] = "https://attacker.invalid/steal"
        recorded: list[str] = []
        http = SafeHttpClient(
            mango_cfg.allowed_domains,
            transport=build_path_mock_transport(bad_fixture, recorded_urls=recorded),
            http2=False,
        )
        scraper = MangoScraper(mango_cfg, http_client=http)
        try:
            res = scraper.run(DryRunStorage(), section="all")
        finally:
            scraper.close()
            http.close()
        self.assertEqual(res.run.status, "failed")
        self.assertEqual(res.run.error_code, "SSRF_BLOCKED")
        self.assertTrue(all("attacker.invalid" not in u for u in recorded))

        # 2. TrendyolMilla 210 sn bütçe kesintisi -> partial
        tm_cfg = registry.get_brand("trendyolmilla")
        tm_fixture = load_block_a_fixture("trendyolmilla")
        clock = FakeClock(start=200.0)
        calls: list[str] = []

        def _slow(path: str) -> None:
            calls.append(path)
            clock.advance(110.0)

        http_tm = SafeHttpClient(
            tm_cfg.allowed_domains,
            transport=build_path_mock_transport(tm_fixture, on_detail_request=_slow),
            http2=False,
        )
        scraper_tm = TrendyolMillaScraper(tm_cfg, http_client=http_tm, clock=clock)
        try:
            res_tm = scraper_tm.run(DryRunStorage(), section="all")
        finally:
            scraper_tm.close()
            http_tm.close()
        self.assertEqual(len(calls), 2)
        self.assertEqual(res_tm.run.status, "partial")
        self.assertTrue(res_tm.run.budget_exhausted)
        self.assertEqual(res_tm.run.upserted_count, 2)

        # 3. CLI --group mango/trendyol grup yürütmesi (toplu SupabaseStorage)
        fake_sb = _FakeSupabaseClient()
        storage = SupabaseStorage(client=fake_sb, batch_size=2)

        def _wrap(slug: str, cls: type) -> type:
            fix = load_block_a_fixture(slug)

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

        mocked = {slug: _wrap(slug, ADAPTER_REGISTRY[slug]) for slug in BLOCK_A_SLUGS}
        buf = io.StringIO()
        with redirect_stdout(buf):
            code, summary = run_cli(
                ["--section", "all", "--group", "mango/trendyol"],
                adapters=mocked,
                storage=storage,
            )
        self.assertEqual(code, 0)
        # mango ve mango_outlet geçici olarak enabled=false olduğundan 2 etkin marka çalışır
        self.assertEqual(summary["brands_executed"], 2)
        self.assertEqual(summary["totals"]["upserted"], 6)
        self.assertEqual(summary["totals"]["skipped_kids"], 2)


if __name__ == "__main__":
    unittest.main()
