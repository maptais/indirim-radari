"""Yetişkin normalizasyonu, is_kids_product() ve Faz 2 uyumlu sizes JSONB testleri."""

from __future__ import annotations

from decimal import Decimal
import unittest
from typing import Any

from scraper.models import ProductCandidate, SizeStock
from scraper.normalization import (
    is_kids_product,
    normalize_candidate,
    normalize_clothing_size,
    normalize_gender,
    normalize_shoe_size,
    normalize_size_label,
    normalize_size_stock,
    normalize_sizes,
)


def assert_matches_faz2_sizes_jsonb_constraint(items: list[dict[str, Any]]) -> None:
    """Faz 2 `public.is_valid_sizes_jsonb(jsonb)` SQL fonksiyonunun Python karşılığı."""
    assert isinstance(items, list)
    for item in items:
        assert isinstance(item, dict)
        size = item.get("size")
        assert isinstance(size, str) and 1 <= len(size.strip()) <= 32
        status = item.get("status")
        assert status in ("in_stock", "critical", "out_of_stock", "unknown")
        if "qty" in item and item["qty"] is not None:
            qty = item["qty"]
            assert isinstance(qty, int) and not isinstance(qty, bool) and qty >= 0
            assert status != "unknown"
            if status == "out_of_stock":
                assert qty == 0
            if status in ("in_stock", "critical"):
                assert qty > 0


class TestKidsFilter(unittest.TestCase):
    def test_detects_turkish_and_english_kids_products(self) -> None:
        kids_cases = [
            {"title": "Kız Çocuk Kapüşonlu Sweatshirt"},
            {"title": "Erkek Çocuk Pamuklu Tişört"},
            {"title": "Yenidoğan Bebek Tulum"},
            {"title": "Basic Tişört 6-7 Yaş"},
            {"title": "Pamuklu Zıbın 3-6 Ay"},
            {"title": "Nike Air Force 1 (GS)"},
            {"title": "Adidas Gazelle Junior"},
            {"title": "Puma RS-X (TD) Sneaker"},
            {"title": "Oversize Sweatshirt", "category": "Genç Kız / Üst Giyim"},
            {"title": "Denim Ceket", "url": "https://www.zara.com/tr/tr/kids/ceket-p1.html"},
            {"title": "Spor Ayakkabı", "url": "https://www.barcin.com/cocuk/ayakkabi-123"},
            {"title": "Basic Kazak", "gender": "boys"},
            {"title": "Tişört", "sizes": [{"size": "4-5 yaş"}, {"size": "6-7 yaş"}]},
            {"title": "Mont", "sizes": [{"size": "98-104 cm"}, {"size": "110-116 cm"}]},
        ]
        for case in kids_cases:
            with self.subTest(case=case):
                self.assertTrue(is_kids_product(**case))

    def test_does_not_false_positive_on_adult_turkish_and_english_terms(self) -> None:
        adult_cases = [
            {"title": "Uzun Boy Yün Kaban", "gender": "women"},
            {"title": "Midi Boy Saten Elbise", "gender": "kadın"},
            {"title": "Kısa Boy Trençkot", "gender": "women"},
            {"title": "Bilek Boy Chino Pantolon", "gender": "erkek"},
            {"title": "Boyfriend Fit Yüksek Bel Jean", "gender": "women"},
            {"title": "Girlfriend Fit Denim Pantolon", "gender": "women"},
            {"title": "Mini Pileli Etek", "gender": "women"},
            {"title": "Mini Siyah Elbise", "gender": "kadın"},
            {"title": "Bebek Mavisi Oversize Kazak", "gender": "unisex"},
            {"title": "Baby Blue Pamuklu Gömlek", "gender": "men"},
            {"title": "Babydoll V Yaka Bluz", "gender": "women"},
            {
                "title": "Klasik Beyaz Sneaker",
                "gender": "unisex",
                "url": "https://www.fashfed.com/unisex/klasik-beyaz-sneaker-42",
                "sizes": [{"size": "41"}, {"size": "42"}, {"size": "43"}],
            },
        ]
        for case in adult_cases:
            with self.subTest(case=case):
                self.assertFalse(is_kids_product(**case))

    def test_is_kids_product_detects_url_segments_age_ranges_and_junior_tags(self) -> None:
        extended_kids_cases = [
            {"title": "ÇOCUK KAPÜŞONLU MONT"},
            {"title": "İLKOKUL SIRT ÇANTASI"},
            {"title": "YENİDOĞAN PAMUKLU TAKIM"},
            {"title": "Zara Mini Triko Hırka"},
            {"title": "Mango Mini Keten Gömlek"},
            {"title": "Nike Dunk Low (PS)"},
            {"title": "Jordan 1 Mid (BG)"},
            {"title": "Adidas Stan Smith (JR)"},
            {"title": "Sweatshirt 2-3 yaş"},
            {"title": "Eşofman 8 yaş"},
            {"title": "Hoodie 10-12 yrs"},
            {"title": "Romper 0-3 ay"},
            {"title": "Basic Tişört", "category": "Genç Erkek / Üst Giyim"},
            {"title": "Kot Pantolon", "tags": ["indirim", "kids"]},
            {"title": "Sneaker", "url": "https://www.adidas.com.tr/tr/outlet/junior/ayakkabi-1"},
            {"title": "Tişört", "url": "https://www.hm.com/tr_tr/bebek/tulum-1.html"},
            {"title": "Gömlek", "url": "https://www.defacto.com.tr/kiz-cocuk/gomlek-9"},
            {"title": "Elbise", "url": "https://www.mango.com/tr/girls/elbise-2"},
            {"title": "Ceket", "url": "https://www.mavi.com/boys/ceket-5"},
            {"title": "Kaban", "sizes": ["4-5Y", "6-7Y", "8-9Y"]},
            {"title": "Tulum", "sizes": [{"size": "6-9M"}, {"size": "9-12M"}]},
            {"title": "Mont", "sizes": [{"size": "122-128 cm"}, {"size": "134-140 cm"}]},
            {"title": "Kazak", "gender": "Kız Bebek"},
        ]
        for case in extended_kids_cases:
            with self.subTest(case=case):
                self.assertTrue(is_kids_product(**case))

    def test_is_kids_product_adult_false_positive_protection_extended(self) -> None:
        adult_false_positive_cases = [
            {"title": "Maxi Boy Pileli Etek", "gender": "women"},
            {"title": "Tam Boy Kaşe Kaban", "gender": "women"},
            {"title": "Diz Boy Kalem Etek", "gender": "kadın"},
            {"title": "Orta Boy Omuz Çantası", "gender": "unisex"},
            {"title": "Büyük Boy Seyahat Çantası", "gender": "unisex"},
            {"title": "Küçük Boy Deri Cüzdan", "gender": "men"},
            {"title": "Tek Boy Kemer", "gender": "men"},
            {"title": "Standart Boy Chino", "gender": "erkek"},
            {"title": "Normal Boy Regular Jean", "gender": "men"},
            {"title": "Crop Boy Triko Kazak", "gender": "women"},
            {"title": "Mini Boy Şort Etek", "gender": "women"},
            {"title": "Tomboy Kesim Denim Ceket", "gender": "women"},
            {"title": "Cowboy Süet Bot", "gender": "women"},
            {"title": "Bebek Pembesi Keten Gömlek", "gender": "women"},
            {"title": "Bebek Sarısı Pamuklu Tişört", "gender": "unisex"},
            {"title": "Bebek Yeşili Oversize Sweatshirt", "gender": "men"},
            {"title": "Baby Pink Ribbed Top", "gender": "women"},
            {"title": "Baby Yellow Linen Shirt", "gender": "women"},
            {"title": "Baby Doll Midi Elbise", "gender": "women"},
            {
                "title": "Boyfriend Jean",
                "gender": "women",
                "url": "https://www.mavi.com/kadin/boyfriend-jean-101",
            },
            {
                "title": "Uzun Boy Trençkot",
                "gender": "women",
                "url": "https://www.zara.com/tr/tr/kadin/uzun-boy-trenckot-p123.html",
            },
            {
                "title": "Bebek Mavisi Kazak",
                "gender": "unisex",
                "url": "https://www.mango.com/tr/unisex/bebek-mavisi-kazak-p45",
            },
            {
                "title": "Mini Etek",
                "gender": "women",
                "url": "https://www.bershka.com/tr/kadin/mini-etek-c0p12.html",
                "sizes": [{"size": "XS"}, {"size": "S"}, {"size": "M"}],
            },
        ]
        for case in adult_false_positive_cases:
            with self.subTest(case=case):
                self.assertFalse(is_kids_product(**case))


class TestGenderAndSizeNormalization(unittest.TestCase):
    def test_normalize_gender_adult_and_kids_rejection(self) -> None:
        self.assertEqual(normalize_gender("Kadın"), "women")
        self.assertEqual(normalize_gender("BAYAN"), "women")
        self.assertEqual(normalize_gender("Erkek"), "men")
        self.assertEqual(normalize_gender("mens"), "men")
        self.assertEqual(normalize_gender("Unisex"), "unisex")
        self.assertEqual(normalize_gender("Kadın/Erkek"), "unisex")
        self.assertIsNone(normalize_gender("Çocuk"))
        self.assertIsNone(normalize_gender("kids"))
        self.assertIsNone(normalize_gender("bebek"))

    def test_size_stock_matches_faz2_constraints(self) -> None:
        unknown_stock = normalize_size_stock("m", status="unknown", qty=None)
        self.assertEqual(unknown_stock.size, "M")
        self.assertEqual(unknown_stock.status, "unknown")
        self.assertIsNone(unknown_stock.qty)

        # Bilinmeyen stokta adet yoksa unknown/None döner
        missing_info = normalize_size_stock("std")
        self.assertEqual(missing_info.size, "ONE SIZE")
        self.assertEqual(missing_info.status, "unknown")
        self.assertIsNone(missing_info.qty)

        # qty == 0 çelişkisi out_of_stock olarak düzeltilir
        contradiction = normalize_size_stock("L", status="critical", qty=0)
        self.assertEqual(contradiction.status, "out_of_stock")
        self.assertEqual(contradiction.qty, 0)

        # Kritik eşik altındaki adet critical olur
        low_stock = normalize_size_stock("EU 42,5", status="in_stock", qty=2, category_type="shoes")
        self.assertEqual(low_stock.size, "42.5")
        self.assertEqual(low_stock.status, "critical")
        self.assertEqual(low_stock.qty, 2)

        # Toplu normalize ve Faz 2 SQL kısıt doğrulaması
        normalized = normalize_sizes(
            [
                {"size": "s", "status": "in_stock", "qty": 10},
                {"size": "m", "status": "low_on_stock"},
                {"size": "l", "status": "out_of_stock", "qty": 0},
                {"size": "2xl", "status": "unknown", "qty": None},
            ]
        )
        as_dicts = [item.to_dict() for item in normalized]
        assert_matches_faz2_sizes_jsonb_constraint(as_dicts)
        self.assertEqual([d["size"] for d in as_dicts], ["S", "M", "L", "XXL"])
        self.assertEqual([d["status"] for d in as_dicts], ["in_stock", "critical", "out_of_stock", "unknown"])

    def test_unified_clothing_and_shoe_size_normalization(self) -> None:
        clothing_cases = [
            ("3xs", "XXXS"),
            ("2XS", "XXS"),
            ("x-small", "XS"),
            ("Small", "S"),
            ("Medium", "M"),
            ("Large", "L"),
            ("x-large", "XL"),
            ("2XL", "XXL"),
            ("3XL", "XXXL"),
            ("4XL", "XXXXL"),
            ("STD", "ONE SIZE"),
            ("Tek Beden", "ONE SIZE"),
            ("Standart", "ONE SIZE"),
            ("TU", "ONE SIZE"),
            ("XS / S", "XS-S"),
            ("S/M", "S-M"),
            ("XL/2XL", "XL-XXL"),
            ("M (38)", "M"),
            ("2XL (TR 44)", "XXL"),
            ("Beden: L", "L"),
            ("W32 L32", "32/32"),
            ("W30/L32", "30/32"),
            ("32W 34L", "32/34"),
            ("32-32", "32/32"),
            ("34/32", "34/32"),
            ("W 32", "W32"),
            ("EU 38", "38"),
            ("TR 40", "40"),
            ("42 EU", "42"),
            ("EU 36-38", "36-38"),
        ]
        for raw, expected in clothing_cases:
            with self.subTest(clothing_raw=raw):
                self.assertEqual(normalize_clothing_size(raw), expected)
                self.assertEqual(normalize_size_label(raw, category_type="clothing"), expected)

        shoe_cases = [
            ("EU 42", "42"),
            ("42 EU", "42"),
            ("EUR 42,0", "42"),
            ("TR 43", "43"),
            ("42 Numara", "42"),
            ("42,5", "42.5"),
            ("EU 42.5", "42.5"),
            ("42 1/2", "42.5"),
            ("42-1/2", "42.5"),
            ("42½", "42.5"),
            ("42 2/3", "42 2/3"),
            ("EU 42 2/3", "42 2/3"),
            ("42-2/3", "42 2/3"),
            ("42⅔", "42 2/3"),
            ("42.67", "42 2/3"),
            ("43 1/3", "43 1/3"),
            ("EUR 43⅓", "43 1/3"),
            ("EU 42-43", "42-43"),
            ("42/43", "42-43"),
            ("STD", "ONE SIZE"),
            ("2XL", "XXL"),
        ]
        for raw, expected in shoe_cases:
            with self.subTest(shoe_raw=raw):
                self.assertEqual(normalize_shoe_size(raw), expected)
                self.assertEqual(normalize_size_label(raw, category_type="shoes"), expected)

        # Karma (`mixed`) kategoride hem giyim hem ayakkabı bedenleri tek standartta çözülür
        self.assertEqual(normalize_size_label("W32 L32", category_type="mixed"), "32/32")
        self.assertEqual(normalize_size_label("2XL", category_type="mixed"), "XXL")
        self.assertEqual(normalize_size_label("EU 42 2/3", category_type="mixed"), "42 2/3")
        self.assertEqual(normalize_size_label("42,5", category_type="mixed"), "42.5")

        # Faz 2 SizeStock kısıtları tüm yeni beden biçimlerinde korunur
        mixed_batch = normalize_sizes(
            [
                {"size": "EU 42 2/3", "status": "in_stock", "qty": 2},
                {"size": "42½", "status": "unknown", "qty": None},
                {"size": "43 1/3", "status": "out_of_stock", "qty": 0},
                {"size": "44 EU", "status": "in_stock", "qty": 9},
            ],
            category_type="shoes",
        )
        as_shoe_dicts = [item.to_dict() for item in mixed_batch]
        assert_matches_faz2_sizes_jsonb_constraint(as_shoe_dicts)
        self.assertEqual(
            [(d["size"], d["status"], d["qty"]) for d in as_shoe_dicts],
            [
                ("42 2/3", "critical", 2),
                ("42.5", "unknown", None),
                ("43 1/3", "out_of_stock", 0),
                ("44", "in_stock", 9),
            ],
        )

    def test_size_stock_rejects_faz2_constraint_violations(self) -> None:
        invalid_kwargs = [
            {"size": "", "status": "in_stock", "qty": 1},
            {"size": "   ", "status": "in_stock", "qty": 1},
            {"size": "X" * 33, "status": "in_stock", "qty": 1},
            {"size": "M", "status": "available", "qty": 1},
            {"size": "M", "status": "unknown", "qty": 0},
            {"size": "M", "status": "unknown", "qty": 3},
            {"size": "M", "status": "out_of_stock", "qty": 1},
            {"size": "M", "status": "out_of_stock", "qty": -1},
            {"size": "M", "status": "in_stock", "qty": 0},
            {"size": "M", "status": "critical", "qty": 0},
            {"size": "M", "status": "in_stock", "qty": -5},
            {"size": "M", "status": "in_stock", "qty": True},
            {"size": "M", "status": "in_stock", "qty": 1.5},
        ]
        for kwargs in invalid_kwargs:
            with self.subTest(kwargs=kwargs):
                with self.assertRaises(ValueError):
                    SizeStock(**kwargs)

    def test_normalize_clothing_size_edge_cases_and_bounds(self) -> None:
        self.assertEqual(normalize_clothing_size("3xs"), "XXXS")
        self.assertEqual(normalize_clothing_size("5XL"), "XXXXXL")
        self.assertEqual(normalize_clothing_size("2X"), "XXL")
        self.assertEqual(normalize_clothing_size("Free Size"), "ONE SIZE")
        self.assertEqual(normalize_clothing_size("O/S"), "ONE SIZE")
        self.assertEqual(normalize_clothing_size("W32 L32"), "32/32")
        self.assertEqual(normalize_clothing_size("W30-L34"), "30/34")
        self.assertEqual(normalize_clothing_size("EU 38"), "38")
        self.assertEqual(normalize_clothing_size("FR 36"), "36")
        self.assertEqual(normalize_clothing_size("XS-S"), "XS-S")
        self.assertLessEqual(len(normalize_clothing_size("CUSTOM-" + "A" * 40)), 32)
        with self.assertRaises(ValueError):
            normalize_clothing_size("   ")

    def test_normalize_shoe_size_edge_cases_and_deduplication(self) -> None:
        self.assertEqual(normalize_shoe_size("EU 42"), "42")
        self.assertEqual(normalize_shoe_size("42.00"), "42")
        self.assertEqual(normalize_shoe_size("42,50"), "42.5")
        self.assertEqual(normalize_shoe_size("42½"), "42.5")
        self.assertEqual(normalize_shoe_size("42 2/3"), "42 2/3")
        self.assertEqual(normalize_shoe_size("43 1/3"), "43 1/3")
        self.assertEqual(normalize_shoe_size("42-43"), "42-43")

        # Aynı bedenin birden fazla varyasyonu tekilleştirilirken daha güçlü stok durumu kazanır
        deduped = normalize_sizes(
            [
                {"size": "EU 42,5", "status": "unknown", "qty": None},
                {"size": "42½", "status": "out_of_stock", "qty": 0},
                {"size": "42.5", "status": "critical", "qty": None},
                {"size": "42 1/2", "status": "critical", "qty": 2},
                {"size": "EU 43", "status": "out_of_stock", "qty": 0},
                {"size": "43 EU", "status": "in_stock", "qty": 7},
            ],
            category_type="shoes",
        )
        assert_matches_faz2_sizes_jsonb_constraint([item.to_dict() for item in deduped])
        self.assertEqual(
            [(item.size, item.status, item.qty) for item in deduped],
            [("42.5", "critical", 2), ("43", "in_stock", 7)],
        )

    def test_normalize_candidate_rejects_non_https_urls_invalid_prices_and_kids(self) -> None:
        base_kwargs = {
            "brand": "zara",
            "external_id": "ZR-99",
            "title": "Yetişkin Yün Ceket",
            "gender": "men",
            "product_url": "https://www.zara.com/tr/tr/ceket-p99.html",
            "image_url": "https://static.zara.net/p99.jpg",
            "current_price": "1.299,90 TL",
            "list_price": "1.599,90 TL",
            "sizes": [{"size": "M", "status": "in_stock", "qty": 4}],
        }
        ok = normalize_candidate(ProductCandidate(**base_kwargs))
        self.assertIsNotNone(ok)
        assert ok is not None
        self.assertEqual(ok.current_price, Decimal("1299.90"))
        self.assertEqual(ok.list_price, Decimal("1599.90"))

        # http:// product_url reddedilir
        self.assertIsNone(
            normalize_candidate(
                ProductCandidate(**{**base_kwargs, "product_url": "http://www.zara.com/tr/p99"})
            )
        )
        # javascript: product_url reddedilir
        self.assertIsNone(
            normalize_candidate(
                ProductCandidate(**{**base_kwargs, "product_url": "javascript:alert(1)"})
            )
        )
        # Sıfır veya negatif fiyat reddedilir
        self.assertIsNone(
            normalize_candidate(ProductCandidate(**{**base_kwargs, "current_price": "0"}))
        )
        self.assertIsNone(
            normalize_candidate(ProductCandidate(**{**base_kwargs, "current_price": "-100"}))
        )
        # Çocuk başlığı veya çocuk cinsiyeti reddedilir
        self.assertIsNone(
            normalize_candidate(
                ProductCandidate(**{**base_kwargs, "title": "Erkek Çocuk Ceket"})
            )
        )
        self.assertIsNone(
            normalize_candidate(ProductCandidate(**{**base_kwargs, "gender": "kids"}))
        )
        # http:// image_url güvenli şekilde None'a düşer (ürün düşmez)
        with_http_img = normalize_candidate(
            ProductCandidate(**{**base_kwargs, "image_url": "http://static.zara.net/p99.jpg"})
        )
        self.assertIsNotNone(with_http_img)
        assert with_http_img is not None
        self.assertIsNone(with_http_img.image_url)


if __name__ == "__main__":
    unittest.main()
