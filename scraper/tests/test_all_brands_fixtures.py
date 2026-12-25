"""20 marka adaptörünün her biri için ayrı deterministik ağsız parser/fixture testleri."""

from __future__ import annotations

from collections import Counter
from decimal import Decimal
import json
from pathlib import Path
from typing import Any
import unittest
from urllib.parse import urlsplit

import httpx

from scraper.config import load_brand_registry
from scraper.http_client import SafeHttpClient
from scraper.main import ADAPTER_REGISTRY
from scraper.normalization import is_kids_product
from scraper.storage import DryRunStorage
from scraper.tests.test_block_a_mango_trendyol import build_path_mock_transport
from scraper.tests.test_fashfed_adapter import build_fashfed_mock_transport
from scraper.tests.test_inditex_adapters import INDITEX_SLUGS, build_inditex_mock_transport
from scraper.tests.test_normalization import assert_matches_faz2_sizes_jsonb_constraint

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
ALL_TWENTY_BRAND_SLUGS: tuple[str, ...] = (
    # Grup 1: inditex (5)
    "zara",
    "pullandbear",
    "bershka",
    "lefties",
    "massimodutti",
    # Grup 2: eren (1)
    "fashfed",
    # Grup 3: mango/trendyol (4)
    "mango",
    "mango_outlet",
    "trendyolmilla",
    "trendyolman",
    # Grup 4: independent_clothing (4)
    "defacto",
    "hm",
    "mavi",
    "jackjones",
    # Grup 5: independent_shoes (6)
    "barcin",
    "sportive",
    "instreet",
    "sneaksup",
    "adidas_outlet",
    "puma_outlet",
)


def _load_fixture(slug: str) -> dict[str, Any]:
    path = FIXTURES_DIR / f"{slug}.json"
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _build_transport_for_brand(
    slug: str,
    fixture: dict[str, Any],
    *,
    recorded_urls: list[str],
) -> httpx.MockTransport:
    if slug in INDITEX_SLUGS:
        return build_inditex_mock_transport(fixture, recorded_urls=recorded_urls)
    if slug == "fashfed":
        return build_fashfed_mock_transport(fixture, recorded_urls=recorded_urls)
    return build_path_mock_transport(fixture, recorded_urls=recorded_urls)


class TestAllTwentyBrandFixtures(unittest.TestCase):
    """5 gruptaki 20 markanın her biri için ayrı tekil unittest metodu ile uçtan uca doğrulama."""

    def _assert_brand_fixture_pipeline(self, slug: str) -> None:
        registry = load_brand_registry()
        brand_cfg = registry.get_brand(slug)
        self.assertIn(slug, ADAPTER_REGISTRY)

        fixture = _load_fixture(slug)
        recorded_urls: list[str] = []
        transport = _build_transport_for_brand(slug, fixture, recorded_urls=recorded_urls)

        storage = DryRunStorage()
        storage.seed_existing_rows(slug, fixture.get("existing_state", []))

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

        # 1. Çalışma durumu ve dry-run 0-yazım garantisi
        self.assertEqual(result.run.brand, slug)
        self.assertEqual(result.run.group_name, brand_cfg.group)
        self.assertEqual(result.run.status, "complete")
        self.assertFalse(result.run.budget_exhausted)
        self.assertIsNone(result.run.error_code)
        self.assertGreaterEqual(result.run.scraped_count, 3)
        self.assertEqual(result.run.upserted_count, result.run.scraped_count)
        self.assertGreaterEqual(result.run.skipped_kids_count, 1)
        self.assertEqual(storage.db_write_count, 0)
        self.assertEqual(storage.push_send_count, 0)

        # 2. SSRF / allowlist doğrulaması: tüm HTTP istekleri yalnız https:// ve allowed_domains
        self.assertGreaterEqual(len(recorded_urls), 4)
        for req_url in recorded_urls:
            parsed = urlsplit(req_url)
            self.assertEqual(parsed.scheme, "https", f"{slug} için https dışı istek: {req_url}")
            self.assertIn(
                parsed.hostname,
                brand_cfg.allowed_domains,
                f"{slug} için izin dışı alan adı: {req_url}",
            )

        # 3. Çocuk filtresi: kaydedilen hiçbir ürün çocuk sinyali taşımamalı
        for upsert in result.upserts:
            self.assertEqual(upsert.brand, slug)
            self.assertTrue(upsert.product_url.startswith("https://"))
            if upsert.image_url is not None:
                self.assertTrue(upsert.image_url.startswith("https://"))
            self.assertFalse(
                is_kids_product(
                    upsert.title,
                    url=upsert.product_url,
                    gender=upsert.gender,
                    sizes=upsert.sizes,
                ),
                f"{slug} çıktısında çocuk ürünü sızdı: {upsert.title}",
            )

        # 4. Cinsiyet dengesi: tek cinsiyetli Trendyol markaları sabitlenir, çok cinsiyetliler dengeli harmanlanır
        if slug == "trendyolmilla":
            self.assertEqual({u.gender for u in result.upserts}, {"women"})
        elif slug == "trendyolman":
            self.assertEqual({u.gender for u in result.upserts}, {"men"})
        else:
            self.assertEqual(result.detail_order_genders[:3], ("men", "women", "unisex"))
            self.assertEqual({u.gender for u in result.upserts}, {"men", "women", "unisex"})
            prefix_counts: Counter[str] = Counter({"men": 0, "women": 0, "unisex": 0})
            for gender in result.detail_order_genders[:3]:
                prefix_counts[gender] += 1
                self.assertLessEqual(max(prefix_counts.values()) - min(prefix_counts.values()), 1)

        # 5. Kategori ve Faz 2 beden normalizasyonu doğrulaması
        if brand_cfg.category_type == "mixed":
            self.assertEqual({u.category_type for u in result.upserts}, {"clothing", "shoes"})
        else:
            self.assertTrue(all(u.category_type == brand_cfg.category_type for u in result.upserts))

        all_size_dicts = [sz.to_dict() for u in result.upserts for sz in u.sizes]
        self.assertTrue(all_size_dicts)
        assert_matches_faz2_sizes_jsonb_constraint(all_size_dicts)
        self.assertEqual(
            {sz["status"] for sz in all_size_dicts},
            {"in_stock", "critical", "out_of_stock", "unknown"},
        )

        # 6. Kural motoru: doğrulanmış price_drop ve critical_stock olayları üretilmiş olmalı
        price_drops = [ev for ev in result.events if ev.event_type == "price_drop"]
        critical_events = [ev for ev in result.events if ev.event_type == "critical_stock"]
        self.assertGreaterEqual(len(price_drops), 1, f"{slug} için price_drop olayı bekleniyor")
        self.assertGreaterEqual(len(critical_events), 1, f"{slug} için critical_stock olayı bekleniyor")
        for ev in price_drops:
            self.assertIsNotNone(ev.old_price)
            self.assertIsNotNone(ev.new_price)
            assert ev.old_price is not None and ev.new_price is not None
            self.assertLess(ev.new_price, ev.old_price)
            self.assertGreater(ev.discount_rate, Decimal("0.00"))
            self.assertTrue(ev.dedupe_key)
        for ev in critical_events:
            self.assertGreaterEqual(len(ev.affected_sizes), 1)
            self.assertTrue(ev.dedupe_key)

    def test_all_twenty_registry_brands_have_individual_fixture_test_methods(self) -> None:
        registry = load_brand_registry()
        registry_slugs = tuple(b.slug for b in registry.resolve_brands(enabled_only=False))
        self.assertEqual(len(registry_slugs), 20)
        self.assertEqual(set(registry_slugs), set(ALL_TWENTY_BRAND_SLUGS))
        enabled_slugs = {b.slug for b in registry.resolve_brands(enabled_only=True)}
        self.assertEqual(len(enabled_slugs), 16)
        self.assertEqual(
            set(registry_slugs) - enabled_slugs,
            {"mango", "mango_outlet", "instreet", "adidas_outlet"},
        )
        for slug in registry_slugs:
            method_name = f"test_fixture_{slug}"
            self.assertTrue(
                hasattr(self, method_name) and callable(getattr(self, method_name)),
                f"Marka için tekil test metodu eksik: {method_name}",
            )

    # --- Grup 1: inditex (5 marka) ---
    def test_fixture_zara(self) -> None:
        self._assert_brand_fixture_pipeline("zara")

    def test_fixture_pullandbear(self) -> None:
        self._assert_brand_fixture_pipeline("pullandbear")

    def test_fixture_bershka(self) -> None:
        self._assert_brand_fixture_pipeline("bershka")

    def test_fixture_lefties(self) -> None:
        self._assert_brand_fixture_pipeline("lefties")

    def test_fixture_massimodutti(self) -> None:
        self._assert_brand_fixture_pipeline("massimodutti")

    # --- Grup 2: eren (1 marka) ---
    def test_fixture_fashfed(self) -> None:
        self._assert_brand_fixture_pipeline("fashfed")

    # --- Grup 3: mango/trendyol (4 marka) ---
    def test_fixture_mango(self) -> None:
        self._assert_brand_fixture_pipeline("mango")

    def test_fixture_mango_outlet(self) -> None:
        self._assert_brand_fixture_pipeline("mango_outlet")

    def test_fixture_trendyolmilla(self) -> None:
        self._assert_brand_fixture_pipeline("trendyolmilla")

    def test_fixture_trendyolman(self) -> None:
        self._assert_brand_fixture_pipeline("trendyolman")

    # --- Grup 4: independent_clothing (4 marka) ---
    def test_fixture_defacto(self) -> None:
        self._assert_brand_fixture_pipeline("defacto")

    def test_fixture_hm(self) -> None:
        self._assert_brand_fixture_pipeline("hm")

    def test_fixture_mavi(self) -> None:
        self._assert_brand_fixture_pipeline("mavi")

    def test_fixture_jackjones(self) -> None:
        self._assert_brand_fixture_pipeline("jackjones")

    # --- Grup 5: independent_shoes (6 marka) ---
    def test_fixture_barcin(self) -> None:
        self._assert_brand_fixture_pipeline("barcin")

    def test_fixture_sportive(self) -> None:
        self._assert_brand_fixture_pipeline("sportive")

    def test_fixture_instreet(self) -> None:
        self._assert_brand_fixture_pipeline("instreet")

    def test_fixture_sneaksup(self) -> None:
        self._assert_brand_fixture_pipeline("sneaksup")

    def test_fixture_adidas_outlet(self) -> None:
        self._assert_brand_fixture_pipeline("adidas_outlet")

    def test_fixture_puma_outlet(self) -> None:
        self._assert_brand_fixture_pipeline("puma_outlet")


if __name__ == "__main__":
    unittest.main()
