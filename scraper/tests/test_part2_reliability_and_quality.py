"""Part 2 — Scraper güvenilirlik, canlı veri kalitesi ve H&M görsel boyutlandırma testleri.

Kapsam:
1. Zara canlı PDP (`?ajax=true`) beden/stok çıkarımı, renk eşleştirme ve URL önbelleği
2. Ani düşüş koruması (`EXCESSIVE_DEACTIVATION_DROP`) ve `NO_ACTIVE_DISCOUNTS` ardışık doğrulama iyileşmesi
3. TrendyolMilla SSR mükerrer `pi=2` sayfalama kısa devresi
4. Bershka / ITXREST deterministik `-l{kod}` kimliği ve batch URL tekilleştirmesi
5. `Kloş Etekli ve Boyundan Askılı Elbise` kategori ayrımı (`dress` vs `skirt`)
6. `YARGICI` vb. yalnız kadın markalarının FashFed ve normalizasyonda `women` kilitlenmesi
7. Çorap / külotlu çorap / sneaker çorabı elemesi (`çorap bot` yanlış-pozitif koruması dahil)
8. DeFacto Türkçe başlık harf düzeltmesi (`Slım`, `Wıde`, `Basıc`, `Fıt`) ve beden normalizasyonu (`40 - BOY 32`, `39-42`, `ONE SIZE`)
9. H&M `api.hm.com` kategorik `stock` kodu (`0/1/2`) ve `image.hm.com?imwidth=768` görsel ölçekleme
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime, timezone
from decimal import Decimal
import unittest
from typing import Any
from unittest.mock import patch

import httpx

from scraper.adapters.fashfed import FashFedScraper
from scraper.adapters.independent_clothing import (
    DeFactoScraper,
    HMScraper,
    optimize_hm_image_url,
    parse_hm_search_size_entry,
)
from scraper.adapters.inditex import BershkaScraper, InditexCategoryTarget, ZaraScraper
from scraper.adapters.trendyol import TrendyolMillaScraper
from scraper.base import BaseScraper
from scraper.config import load_brand_registry
from scraper.http_client import SafeHttpClient
from scraper.models import ProductCandidate, ProductUpsertRecord, ScrapeRunRecord, SizeStock
from scraper.normalization import (
    classify_clothing_category_from_title,
    fix_turkish_title_casing_glitches,
    infer_brand_locked_gender,
    is_excluded_hosiery_or_socks,
    normalize_candidate,
    normalize_clothing_size,
    normalize_size_label,
)
from scraper.rules import is_excluded_catalog_product
from scraper.storage import (
    DryRunStorage,
    SupabaseStorage,
    deduplicate_upsert_records,
    is_confirmed_catalog_drop_from_runs,
    is_confirmed_no_discounts_from_runs,
)
from scraper.tests.test_cli_and_storage import _FakeSupabaseClient


class TestZaraLivePdpSizes(unittest.TestCase):
    def test_zara_pdp_extracts_matching_color_sizes_and_caches_by_url(self) -> None:
        registry = load_brand_registry()
        zara_cfg = registry.get_brand("zara")

        pdp_calls: list[str] = []
        pdp_payload = {
            "product": {
                "id": 570180604,
                "name": "ZW Collection Kısa Kollu Dökümlü Bluz",
                "detail": {
                    "colors": [
                        {
                            "id": "600",
                            "productId": 549225529,
                            "price": 219000,
                            "oldPrice": None,
                            "sizes": [
                                {"name": "XS", "availability": "in_stock"},
                            ],
                        },
                        {
                            "id": "251",
                            "productId": 570180604,
                            "price": 109000,
                            "oldPrice": 199000,
                            "sizes": [
                                {"name": "S", "availability": "in_stock"},
                                {"name": "M", "availability": "low_on_stock"},
                                {"name": "L", "availability": "out_of_stock"},
                            ],
                        },
                    ]
                },
            }
        }

        def _fake_request(method: str, url: str, **kwargs: Any) -> httpx.Response:
            pdp_calls.append(url)
            req = httpx.Request(method, url)
            return httpx.Response(200, json=pdp_payload, request=req)

        scraper = ZaraScraper(zara_cfg)
        try:
            # Canlı modu simüle et (_transport is None) ve yalnızca HTTP çağrısını yakala
            with patch.object(scraper.http, "request", side_effect=_fake_request):
                target = InditexCategoryTarget(
                    category_id="2419737",
                    name="TÜMÜNÜ GÖR",
                    gender="women",
                    section_path="KADIN / ÖZEL FİYATLAR",
                )
                raw_item = {
                    "id": 570180604,
                    "name": "ZW Collection Kısa Kollu Dökümlü Bluz",
                    "sectionName": "WOMAN",
                    "price": 109000,
                    "oldPrice": 199000,
                    "seo": {
                        "keyword": "zw-collection-kisa-kollu-dokumlu-bluz",
                        "seoProductId": "04786296",
                    },
                    "detail": {"colors": [{"id": "251", "productId": 570180604}]},
                }
                cand1 = scraper._build_candidate_from_raw(raw_item, category_target=target)
                self.assertIsNotNone(cand1)
                assert cand1 is not None
                self.assertEqual(cand1.sizes, [])
                self.assertEqual(cand1.metadata.get("zara_color_id"), "251")

                enriched1 = scraper.enrich_product_detail(cand1)
                self.assertEqual(
                    [(s.size, s.status) for s in enriched1.sizes],
                    [("S", "in_stock"), ("M", "critical"), ("L", "out_of_stock")],
                )
                self.assertEqual(len(pdp_calls), 1)
                self.assertIn("ajax=true", pdp_calls[0])

                # Aynı ürün URL'sindeki ikinci renk adayı önbellekten çözülmeli (ek HTTP çağrısı yok)
                cand2 = ProductCandidate(
                    brand="zara",
                    external_id="549225529",
                    title="ZW Collection Kısa Kollu Dökümlü Bluz",
                    gender="women",
                    product_url=cand1.product_url,
                    list_price=Decimal("1990.00"),
                    current_price=Decimal("1090.00"),
                    metadata={"zara_color_id": "600"},
                )
                enriched2 = scraper.enrich_product_detail(cand2)
                self.assertEqual([(s.size, s.status) for s in enriched2.sizes], [("XS", "in_stock")])
                self.assertEqual(len(pdp_calls), 1)
        finally:
            scraper.close()


class TestConfirmedDropAndNoDiscountsRecovery(unittest.TestCase):
    def test_confirmed_drop_heals_after_two_consecutive_guard_runs(self) -> None:
        registry = load_brand_registry()
        zara_cfg = registry.get_brand("zara")

        # 20 aktif ürün varken tarama yalnızca 4 ürün döndürüyor (%80 düşüş > %50)
        class _ShrunkSaleScraper(BaseScraper):
            def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
                for idx in range(1, 5):
                    yield ProductCandidate(
                        brand="zara",
                        external_id=f"ZR-{idx:03d}",
                        title=f"Yetişkin Kaban {idx}",
                        gender="women",
                        product_url=f"https://www.zara.com/tr/tr/kaban-p{idx:03d}.html",
                        list_price="2500.00",
                        current_price="1499.00",
                        sizes=[{"size": "M", "status": "in_stock", "qty": 5}],
                    )

        dry = DryRunStorage()
        dry.seed_existing_rows(
            "zara",
            [
                {
                    "id": f"uuid-zr-{i:03d}",
                    "brand": "zara",
                    "external_id": f"ZR-{i:03d}",
                    "current_price": "1499.00",
                    "is_active": True,
                    "last_seen_run_id": "old-run",
                }
                for i in range(1, 21)
            ],
        )

        scraper = _ShrunkSaleScraper(zara_cfg)
        try:
            # 1. ve 2. koşu: ani düşüş koruması tetiklenir -> partial, 0 pasifleştirme
            res1 = scraper.run(dry, section="all", run_id="run-1")
            self.assertEqual(res1.run.status, "partial")
            self.assertEqual(res1.run.error_code, "EXCESSIVE_DEACTIVATION_DROP")
            self.assertEqual(res1.run.deactivated_count, 0)

            res2 = scraper.run(dry, section="all", run_id="run-2")
            self.assertEqual(res2.run.status, "partial")
            self.assertEqual(res2.run.error_code, "EXCESSIVE_DEACTIVATION_DROP")
            self.assertEqual(res2.run.deactivated_count, 0)

            # 3. ardışık tutarlı koşu: düşüş doğrulandı -> complete ve 16 eski ürün pasifleştirilir
            res3 = scraper.run(dry, section="all", run_id="run-3")
            self.assertEqual(res3.run.status, "complete")
            self.assertIsNone(res3.run.error_code)
            self.assertEqual(res3.run.deactivated_count, 16)
            self.assertEqual(len(dry.planned_deactivations.get("zara", [])), 16)
        finally:
            scraper.close()

    def test_confirmed_no_active_discounts_cleans_stale_rows_on_third_run_only(self) -> None:
        registry = load_brand_registry()
        lefties_cfg = registry.get_brand("lefties")

        class _NoDiscountLeftiesScraper(BaseScraper):
            def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
                self.mark_no_active_discounts()
                return []

        dry = DryRunStorage()
        dry.seed_existing_rows(
            "lefties",
            [
                {
                    "id": f"uuid-lf-{i:03d}",
                    "brand": "lefties",
                    "external_id": f"LF-{i:03d}",
                    "current_price": "499.00",
                    "is_active": True,
                    "last_seen_run_id": "old-sale-run",
                }
                for i in range(1, 15)
            ],
        )

        scraper = _NoDiscountLeftiesScraper(lefties_cfg)
        try:
            r1 = scraper.run(dry, section="all", run_id="lf-1")
            r2 = scraper.run(dry, section="all", run_id="lf-2")
            self.assertEqual(r1.run.status, "partial")
            self.assertEqual(r1.run.deactivated_count, 0)
            self.assertEqual(r2.run.status, "partial")
            self.assertEqual(r2.run.deactivated_count, 0)

            r3 = scraper.run(dry, section="all", run_id="lf-3")
            self.assertEqual(r3.run.status, "complete")
            self.assertEqual(r3.run.error_code, "NO_ACTIVE_DISCOUNTS")
            self.assertEqual(r3.run.deactivated_count, 14)
        finally:
            scraper.close()

    def test_empty_scrape_without_no_discount_signal_never_deactivates(self) -> None:
        self.assertFalse(
            is_confirmed_no_discounts_from_runs(
                [
                    {"error_code": "EMPTY_SCRAPE_RESULT", "scraped_count": 0},
                    {"error_code": "EMPTY_SCRAPE_RESULT", "scraped_count": 0},
                ]
            )
        )
        self.assertFalse(
            is_confirmed_catalog_drop_from_runs(
                [
                    {"error_code": "EXCESSIVE_DEACTIVATION_DROP", "scraped_count": 200},
                    {"error_code": "EXCESSIVE_DEACTIVATION_DROP", "scraped_count": 200},
                ],
                current_seen_count=20,
            )
        )


class TestBershkaDeterministicDedup(unittest.TestCase):
    def test_bershka_duplicate_commercial_ids_collapse_to_single_canonical_look_id(self) -> None:
        registry = load_brand_registry()
        bershka_cfg = registry.get_brand("bershka")
        scraper = BershkaScraper(bershka_cfg)
        try:
            target = InditexCategoryTarget(
                category_id="1010753412",
                name="ÖZEL FİYATLAR",
                gender="men",
                section_path="ERKEK / ÖZEL FİYATLAR",
            )
            url_slug = "/tr/romb-desenli-kapusonlu-sisme-ceket-l02309046"
            item_a = {
                "id": 252966256,
                "name": "Baklava desenli kapüşonlu şişme ceket",
                "productUrl": url_slug,
                "price": 179000,
                "oldPrice": 259000,
            }
            item_b = {
                "id": 255980331,
                "name": "Baklava desenli kapüşonlu şişme ceket",
                "productUrl": url_slug,
                "price": 179000,
                "oldPrice": 259000,
            }
            cand_a = scraper._build_candidate_from_raw(item_a, category_target=target)
            cand_b = scraper._build_candidate_from_raw(item_b, category_target=target)
            self.assertIsNotNone(cand_a)
            self.assertIsNotNone(cand_b)
            assert cand_a is not None and cand_b is not None
            self.assertEqual(cand_a.external_id, "l02309046")
            self.assertEqual(cand_b.external_id, "l02309046")
            self.assertEqual(cand_a.metadata.get("raw_product_id"), "252966256")
            self.assertEqual(cand_b.metadata.get("raw_product_id"), "255980331")
        finally:
            scraper.close()

    def test_storage_upsert_deduplicates_same_canonical_url_across_different_external_ids(self) -> None:
        now = datetime(2026, 12, 26, 12, 0, tzinfo=timezone.utc)
        rec1 = ProductUpsertRecord(
            brand="bershka",
            external_id="252966256",
            title="Baklava desenli kapüşonlu şişme ceket",
            gender="men",
            category_type="clothing",
            product_url="https://www.bershka.com/tr/romb-desenli-kapusonlu-sisme-ceket-l02309046",
            image_url="https://static.bershka.net/assets/public/ceket.jpg",
            currency="TRY",
            list_price=Decimal("2590.00"),
            current_price=Decimal("1790.00"),
            prev_verified_price=None,
            prev_price_at=None,
            sizes=(SizeStock(size="M", status="in_stock", qty=None),),
            is_active=True,
            last_seen_run_id="run-1",
            last_seen_at=now,
        )
        rec2 = ProductUpsertRecord(
            brand="bershka",
            external_id="255980331",
            title="Baklava desenli kapüşonlu şişme ceket",
            gender="men",
            category_type="clothing",
            product_url="https://www.bershka.com/tr/romb-desenli-kapusonlu-sisme-ceket-l02309046?pelement=99",
            image_url="https://static.bershka.net/assets/public/ceket.jpg",
            currency="TRY",
            list_price=Decimal("2590.00"),
            current_price=Decimal("1790.00"),
            prev_verified_price=None,
            prev_price_at=None,
            sizes=(SizeStock(size="M", status="in_stock", qty=None),),
            is_active=True,
            last_seen_run_id="run-1",
            last_seen_at=now,
        )
        deduped = deduplicate_upsert_records([rec1, rec2])
        self.assertEqual(len(deduped), 1)
        self.assertEqual(deduped[0].external_id, "252966256")

        fake_sb = _FakeSupabaseClient()
        storage = SupabaseStorage(client=fake_sb, batch_size=10)
        storage.upsert_products([rec1, rec2])
        self.assertEqual(storage.db_write_count, 1)


class TestCategoryGenderAndSocksQuality(unittest.TestCase):
    def test_etekli_elbise_classified_as_dress_never_skirt(self) -> None:
        self.assertEqual(
            classify_clothing_category_from_title("Kloş Etekli ve Boyundan Askılı Elbise"),
            "dress",
        )
        self.assertEqual(
            classify_clothing_category_from_title("Pileli Etekli Midi Elbise"),
            "dress",
        )
        self.assertEqual(
            classify_clothing_category_from_title("Pileli Midi Etek"),
            "skirt",
        )
        self.assertIsNone(
            classify_clothing_category_from_title("Petek Dokulu Triko Kazak")
        )

    def test_yargici_locked_to_women_even_when_fashfed_marks_erkek(self) -> None:
        self.assertEqual(
            infer_brand_locked_gender(
                "YARGICI Regular Ceket Yaka Uzun Kol Palto",
                url="https://www.fashfed.com/urun/yargici-regular-ceket-yaka-uzun-kol-palto-25kepl5004x-1/",
            ),
            "women",
        )

        registry = load_brand_registry()
        ff_cfg = registry.get_brand("fashfed")
        ff = FashFedScraper(ff_cfg)
        try:
            raw = {
                "pk": "YRG-001",
                "name": "YARGICI Regular Ceket Yaka Uzun Kol Palto",
                "price": "4.999,00 TL",
                "retail_price": "7.999,00 TL",
                "absolute_url": "/urun/yargici-regular-ceket-yaka-uzun-kol-palto-25kepl5004x-1/",
                "attributes": {
                    "integration_cinsiyet": "Erkek",
                    "integration_brand_link": "https://www.fashfed.com/yargici/",
                },
            }
            cand = ff._build_candidate_from_raw(raw, section_gender="men")
            self.assertIsNotNone(cand)
            assert cand is not None
            self.assertEqual(cand.gender, "women")

            norm = normalize_candidate(cand)
            self.assertIsNotNone(norm)
            assert norm is not None
            self.assertEqual(norm.gender, "women")
        finally:
            ff.close()

    def test_socks_and_hosiery_excluded_without_blocking_sock_boots(self) -> None:
        excluded_cases = [
            {"title": "Erkek Dikişsiz 3'lü Bambu Uzun Çorap"},
            {"title": "Kadın 5'li Pamuklu Patik Çorap"},
            {"title": "Babet Çorabı 3'lü Paket"},
            {"title": "Unisex Sneaker Çorabı 2'li"},
            {"title": "İnce Külotlu Çorap"},
            {"title": "Ribbed Cotton Crew Socks 5-Pack"},
            {"title": "Regular Fit Temel Ürün", "url": "https://www.defacto.com.tr/erkek-corap-123"},
        ]
        for case in excluded_cases:
            with self.subTest(excluded=case):
                self.assertTrue(is_excluded_hosiery_or_socks(**case))
                self.assertTrue(is_excluded_catalog_product(**case))

        # Gerçek ayakkabı/bot ürünleri ("çorap bot", "sock boot") elenmemeli
        allowed_cases = [
            {"title": "Topuklu Çorap Bot"},
            {"title": "Siyah Triko Çorap Çizme"},
            {"title": "Pointed Toe Sock Boots"},
            {"title": "Nike Dunk Low Retro Sneaker"},
        ]
        for case in allowed_cases:
            with self.subTest(allowed=case):
                self.assertFalse(is_excluded_hosiery_or_socks(**case))
                self.assertFalse(is_excluded_catalog_product(**case))

        # normalize_candidate doğrudan None döndürmeli
        sock_cand = ProductCandidate(
            brand="defacto",
            external_id="DF-SOCK-1",
            title="Erkek Sneaker Çorabı 3'lü",
            gender="men",
            product_url="https://www.defacto.com.tr/erkek-sneaker-corabi-1",
            list_price="199.99",
            current_price="99.99",
            sizes=[{"size": "41-44", "status": "in_stock"}],
        )
        self.assertIsNone(normalize_candidate(sock_cand))


class TestDeFactoAndHMFixes(unittest.TestCase):
    def test_defacto_title_casing_glitches_and_messy_sizes(self) -> None:
        self.assertEqual(
            fix_turkish_title_casing_glitches("Pedro Slım Fıt Jean"),
            "Pedro Slim Fit Jean",
        )
        self.assertEqual(
            fix_turkish_title_casing_glitches("Wıde Straight Yüksek Bel Jean"),
            "Wide Straight Yüksek Bel Jean",
        )
        self.assertEqual(
            fix_turkish_title_casing_glitches("Basıc Pamuklu Kısa Kollu Baskılı Tişört"),
            "Basic Pamuklu Kısa Kollu Baskılı Tişört",
        )
        # Gerçek Türkçe kelimeler korunmalı
        self.assertEqual(
            fix_turkish_title_casing_glitches("Kırmızı Kısa Kollu Yıkamalı Kışlık Ceket"),
            "Kırmızı Kısa Kollu Yıkamalı Kışlık Ceket",
        )

        # DeFacto ve Zara parantezli beden normalizasyonu
        self.assertEqual(normalize_clothing_size("S (US S)"), "S")
        self.assertEqual(normalize_clothing_size("M (US M)"), "M")
        self.assertEqual(normalize_clothing_size("XL (US XL)"), "XL")
        self.assertEqual(normalize_clothing_size("40 - BOY 32"), "40/32")
        self.assertEqual(normalize_clothing_size("Beden 34 - Boy 32"), "34/32")
        self.assertEqual(normalize_clothing_size("39-42"), "39-42")
        self.assertEqual(normalize_clothing_size("39 - 42"), "39-42")
        self.assertEqual(normalize_clothing_size("ONE SIZE"), "ONE SIZE")
        self.assertEqual(normalize_clothing_size("Standart Beden"), "ONE SIZE")
        self.assertEqual(normalize_size_label("40 - BOY 32", category_type="mixed"), "40/32")

    def test_hm_search_stock_enum_and_image_width_optimization(self) -> None:
        # H&M api.hm.com: stock=2 -> in_stock (critical DEĞİL!), stock=1 -> critical, stock=0 -> out_of_stock
        s_in = parse_hm_search_size_entry({"id": "002", "label": "S", "stock": 2})
        s_low = parse_hm_search_size_entry({"id": "003", "label": "M", "stock": 1})
        s_oos = parse_hm_search_size_entry({"id": "006", "label": "XXL", "stock": 0})

        self.assertIsNotNone(s_in)
        self.assertEqual((s_in.size, s_in.status, s_in.qty), ("S", "in_stock", None))
        self.assertIsNotNone(s_low)
        self.assertEqual((s_low.size, s_low.status, s_low.qty), ("M", "critical", None))
        self.assertIsNotNone(s_oos)
        self.assertEqual((s_oos.size, s_oos.status, s_oos.qty), ("XXL", "out_of_stock", 0))

        # H&M görsel boyutlandırma: image.hm.com -> imwidth=768, lp2.hm.com değişmez
        raw_hm = "https://image.hm.com/assets/hm/0e/bb/0ebbe36cfbfbab9efe5deace8ec0edb6fa1637d7.jpg"
        self.assertEqual(
            optimize_hm_image_url(raw_hm),
            f"{raw_hm}?imwidth=768",
        )
        # Mevcut imwidth varsa koru
        already = f"{raw_hm}?imwidth=657"
        self.assertEqual(optimize_hm_image_url(already), already)
        # Diğer alan adları değişmez
        lp2 = "https://lp2.hm.com/hmgoepprod/hm-m-101.jpg"
        self.assertEqual(optimize_hm_image_url(lp2), lp2)

        # HMScraper._build_candidate uçtan uca kontrol
        registry = load_brand_registry()
        hm_cfg = registry.get_brand("hm")
        hm = HMScraper(hm_cfg)
        try:
            cand = hm._build_candidate(
                {
                    "id": "1342225001",
                    "productName": "Rüzgar Geçirmez Pofuduk Yelek",
                    "url": "/tr_tr/productpage.1342225001.html",
                    "productImage": raw_hm,
                    "prices": [
                        {"price": 999.0, "priceType": "redPrice"},
                        {"price": 1799.0, "priceType": "whitePrice"},
                    ],
                    "sizes": [
                        {"id": "002", "label": "S", "stock": 2},
                        {"id": "003", "label": "M", "stock": 1},
                        {"id": "004", "label": "L", "stock": 0},
                    ],
                },
                section_gender="men",
            )
            self.assertIsNotNone(cand)
            assert cand is not None
            self.assertEqual(cand.image_url, f"{raw_hm}?imwidth=768")
            self.assertEqual(
                [(s.size, s.status) for s in cand.sizes],
                [("S", "in_stock"), ("M", "critical"), ("L", "out_of_stock")],
            )
        finally:
            hm.close()


if __name__ == "__main__":
    unittest.main()
