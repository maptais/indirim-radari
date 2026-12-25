"""Yükseltilmiş HTTP/TLS katmanı (`curl_cffi`, warmup, Playwright yedeği, JSON hata teşhisi) ve canlı ayrıştırıcı testleri."""

from __future__ import annotations

from decimal import Decimal
import json
import logging
import unittest

import httpx

from scraper.adapters.fashfed import extract_akinon_rsc_sizes
from scraper.adapters.independent_clothing import (
    DeFactoScraper,
    HMScraper,
    MaviScraper,
    _parse_jackjones_detail_jsonld,
    _parse_jackjones_listing_html,
)
from scraper.adapters.independent_shoes import (
    _parse_instreet_detail_html,
    _parse_instreet_listing_html,
    _parse_puma_detail_spconfig,
    _parse_puma_listing_html,
    _parse_sneaksup_listing_html,
)
from scraper.adapters.inditex import INDITEX_BRAND_SPECS, MassimoDuttiScraper, ZaraScraper, extract_adult_categories
from scraper.adapters.trendyol import (
    TrendyolManScraper,
    extract_trendyol_detail_variants,
    extract_trendyol_ssr_products,
)
from scraper.storage import DryRunStorage
from scraper.base import sanitize_error_code
from scraper.config import load_brand_registry
from scraper.http_client import (
    AntiBotChallengeError,
    JsonDecodeContextError,
    SafeHttpClient,
    detect_antibot_challenge,
    parse_json_response,
)
from scraper import runner as scraper_runner


class TestHttpClientUpgrade(unittest.TestCase):
    def test_detect_antibot_challenge_identifies_vercel_akamai_cloudflare_without_false_positives(self) -> None:
        self.assertEqual(
            detect_antibot_challenge(
                429,
                {"x-vercel-mitigated": "challenge"},
                "<title>Vercel Security Checkpoint</title>",
            ),
            "vercel_security_checkpoint",
        )
        self.assertEqual(
            detect_antibot_challenge(
                200,
                {"content-type": "text/html"},
                '<div id="sec-if-cpt-container"><div class="behavioral-content"></div></div>',
            ),
            "akamai_bot_challenge",
        )
        self.assertEqual(
            detect_antibot_challenge(
                429,
                {"content-type": "application/json"},
                '{"cpr_chlge":"true","t":"334825522"}',
            ),
            "akamai_bot_challenge",
        )
        self.assertEqual(
            detect_antibot_challenge(
                403,
                {"cf-mitigated": "challenge"},
                "<title>Just a moment...</title>",
            ),
            "cloudflare_challenge",
        )
        self.assertIsNone(
            detect_antibot_challenge(
                200,
                {"content-type": "application/json"},
                '{"products": [{"id": 1, "name": "Normal Ürün"}]}',
            )
        )

    def test_sanitize_error_code_maps_antibot_and_json_context_error(self) -> None:
        self.assertEqual(
            sanitize_error_code(
                AntiBotChallengeError("vercel_security_checkpoint", "https://shop.mango.com/tr/", 429)
            ),
            "ANTI_BOT_CHALLENGE",
        )
        req = httpx.Request("GET", "https://www.defacto.com.tr/api/broken")
        resp = httpx.Response(
            200,
            headers={"content-type": "text/html; charset=utf-8"},
            content=b"<!DOCTYPE html><html><body>Unexpected HTML</body></html>",
            request=req,
        )
        with self.assertLogs("indirim_radari.http_client", level=logging.WARNING) as logs:
            with self.assertRaises(JsonDecodeContextError) as ctx:
                parse_json_response(resp)
        self.assertIsInstance(ctx.exception, json.JSONDecodeError)
        self.assertEqual(sanitize_error_code(ctx.exception), "JSON_DECODE_ERROR")
        self.assertIn("HTTP 200", str(ctx.exception))
        self.assertIn("text/html", str(ctx.exception))
        self.assertIn("Unexpected HTML", "\n".join(logs.output))

    def test_safe_http_client_turkish_headers_and_warmup_on_mock_transport(self) -> None:
        seen_headers: list[dict[str, str]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            seen_headers.append({k.lower(): v for k, v in request.headers.items()})
            return httpx.Response(200, json={"ok": True})

        with SafeHttpClient(
            ["www.zara.com"],
            transport=httpx.MockTransport(handler),
            http2=False,
        ) as client:
            self.assertTrue(client.warmup("https://www.zara.com/tr/"))
            data = client.get_json("https://www.zara.com/tr/tr/categories?ajax=true")
            self.assertEqual(data, {"ok": True})

        self.assertEqual(len(seen_headers), 1)
        self.assertIn("tr-TR", seen_headers[0]["accept-language"])
        self.assertIn("application/json", seen_headers[0]["accept"])

    def test_runner_alias_exposes_cli_entrypoint(self) -> None:
        self.assertTrue(callable(scraper_runner.main))
        self.assertTrue(callable(scraper_runner.run_cli))
        self.assertEqual(len(scraper_runner.ADAPTER_REGISTRY), 20)


class TestLiveFormatParsers(unittest.TestCase):
    def test_inditex_specs_updated_for_lefties_and_bershka_tr(self) -> None:
        self.assertEqual(INDITEX_BRAND_SPECS["lefties"].store_id, "94009021")
        self.assertEqual(INDITEX_BRAND_SPECS["lefties"].catalog_id, "90009051")
        self.assertEqual(INDITEX_BRAND_SPECS["bershka"].store_id, "44109521")

        # Inditex v3 nested xmediaItems image extraction
        reg = load_brand_registry()
        zara = ZaraScraper(reg.get_brand("zara"), http_client=SafeHttpClient(reg.get_brand("zara").allowed_domains, transport=httpx.MockTransport(lambda _r: httpx.Response(200, json={})), http2=False))
        try:
            img = zara._resolve_image_url(
                {
                    "detail": {
                        "xmedia": [
                            {
                                "xmediaItems": [
                                    {
                                        "medias": [
                                            {
                                                "extraInfo": {
                                                    "deliveryUrl": "https://static.zara.net/assets/public/sample.jpg"
                                                }
                                            }
                                        ]
                                    }
                                ]
                            }
                        ]
                    }
                }
            )
            self.assertEqual(img, "https://static.zara.net/assets/public/sample.jpg")
        finally:
            zara.close()

    def test_akinon_rsc_sizes_parser(self) -> None:
        rsc_html = (
            r'prefix \"variants\":[{\"attribute_key\":\"integration_beden\",\"options\":['
            r'{\"label\":\"42\",\"in_stock\":true,\"product\":{\"in_stock\":true,\"stock\":2}},'
            r'{\"label\":\"43\",\"in_stock\":false,\"product\":{\"in_stock\":false,\"stock\":0}}'
            r']}] suffix'
        )
        parsed = extract_akinon_rsc_sizes(rsc_html)
        self.assertEqual(len(parsed), 2)
        self.assertEqual(parsed[0]["size"], "42")
        self.assertEqual(parsed[0]["stock"], 2)
        self.assertFalse(parsed[1]["in_stock"])

    def test_trendyol_milla_ssr_products_and_detail_variants_parsers(self) -> None:
        html = (
            '<script>window.__DATA__={"products":[{"id":1209770777,"title":{"name":"Siyah Pantolon","brand":"Trendyolmilla"},'
            '"url":"/trendyolmilla/siyah-pantolon-p-1209770777","media":{"image":"https://cdn.dsmcdn.com/img1.jpg"},'
            '"price":{"sanitizedPrice":{"finalPrice":{"value":319},"strikeThroughPrice":{"value":499}}}}]};</script>'
        )
        prods = extract_trendyol_ssr_products(html)
        self.assertEqual(len(prods), 1)
        self.assertEqual(prods[0]["id"], 1209770777)

        detail_html = (
            '<script>var x={"variants":[{"value":"36","inStock":true},{"value":"38","inStock":false}]};</script>'
        )
        variants = extract_trendyol_detail_variants(detail_html)
        self.assertEqual(len(variants), 2)
        self.assertEqual(variants[0]["value"], "36")

    def test_mavi_sale_price_and_denim_variant_options_and_defacto_template_and_hm_prices(self) -> None:
        reg = load_brand_registry()
        dummy = httpx.MockTransport(lambda _r: httpx.Response(200, json={}))

        # Mavi salePrice + variantOptions denim 32/32
        mavi_cfg = reg.get_brand("mavi")
        mavi = MaviScraper(mavi_cfg, http_client=SafeHttpClient(mavi_cfg.allowed_domains, transport=dummy, http2=False))
        try:
            cur, lst = mavi._extract_prices(
                {"price": {"value": 2299.99}, "salePrice": {"value": 1379.99}}
            )
            self.assertEqual((cur, lst), (Decimal("1379.99"), Decimal("2299.99")))
            szs = mavi._extract_sizes(
                {
                    "variantOptions": [
                        {
                            "stock": {"stockLevel": 2, "stockLevelStatus": "inStock"},
                            "variantOptionQualifiers": [
                                {"qualifier": "size", "value": "32"},
                                {"qualifier": "length", "value": "32"},
                            ],
                        }
                    ]
                }
            )
            self.assertEqual(len(szs), 1)
            self.assertEqual((szs[0].size, szs[0].status, szs[0].qty), ("32/32", "critical", 2))
        finally:
            mavi.close()

        # DeFacto Template + CampaignBadge discount
        df_cfg = reg.get_brand("defacto")
        df = DeFactoScraper(df_cfg, http_client=SafeHttpClient(df_cfg.allowed_domains, transport=dummy, http2=False))
        try:
            items, next_u = df._extract_listing_items(
                {
                    "Data": {
                        "NextDataUrl": "https://www.defacto.com.tr/Catalog/PartialIndexScrollResult?page=2&fx_c1=1",
                        "SearchResponse": {
                            "Template": [
                                {
                                    "columns": [
                                        {
                                            "content": {
                                                "widget": {
                                                    "widgetType": "productCard",
                                                    "widgetContent": {
                                                        "ProductVariantIndex": 3525954,
                                                        "ProductName": "Erkek Çanta",
                                                        "ProductPriceInclTax": 999.99,
                                                        "ProductVariantDiscountedPriceInclTax": 999.99,
                                                        "CampaignBadge": {"DiscountPrice": 899.99},
                                                    },
                                                }
                                            }
                                        }
                                    ]
                                }
                            ]
                        },
                    }
                },
                current_url="https://www.defacto.com.tr/Catalog/PartialIndexScrollResult?page=1&fx_c1=1",
            )
            self.assertEqual(len(items), 1)
            self.assertIn("page=2", next_u or "")
            cur, lst = df._extract_prices(items[0])
            self.assertEqual((cur, lst), (Decimal("899.99"), Decimal("999.99")))
        finally:
            df.close()

        # H&M plpList + redPrice/whitePrice + "NO SIZE" idempotent normalization
        hm_cfg = reg.get_brand("hm")
        hm = HMScraper(hm_cfg, http_client=SafeHttpClient(hm_cfg.allowed_domains, transport=dummy, http2=False))
        try:
            cur, lst = hm._extract_prices(
                {
                    "prices": [
                        {"price": 509.0, "priceType": "redPrice"},
                        {"price": 849.99, "priceType": "whitePrice"},
                    ]
                }
            )
            self.assertEqual((cur, lst), (Decimal("509.00"), Decimal("849.99")))
            no_sz = hm._extract_sizes({"sizes": [{"name": "NO SIZE", "inStock": True}]})
            self.assertEqual(len(no_sz), 1)
            self.assertEqual(no_sz[0].size, "ONE SIZE")
        finally:
            hm.close()

    def test_jackjones_instreet_sneaksup_and_puma_html_parsers(self) -> None:
        # Jack & Jones
        jj_html = (
            '<article class="product-tile-core" id="p-12266535_123">'
            '<a aria-label="Erkek Pantolon sayfasına yönlendirin" href="/tr-tr/product/12266535_123/erkek-pantolon">'
            '<source srcset="https://images.jackjones.com.tr/12266535/img.png 1x">'
            '</a><div class="product-price"><span>1.590,00 TL</span><span>2.290,00 TL</span></div></article>'
        )
        jj_items = _parse_jackjones_listing_html(jj_html, section_gender="men")
        self.assertEqual(len(jj_items), 1)
        self.assertEqual(jj_items[0]["salePrice"], Decimal("1590.00"))
        self.assertEqual(jj_items[0]["originalPrice"], Decimal("2290.00"))

        jj_ld = (
            '<script type="application/ld+json">'
            '{"@type":"ProductGroup","name":"Erkek Pantolon","hasVariant":['
            '{"size":"L","image":"https://images.jackjones.com.tr/a.png","offers":{"price":1590,"availability":"https://schema.org/InStock"}}'
            ']}</script>'
        )
        jj_detail = _parse_jackjones_detail_jsonld(jj_ld)
        self.assertIsNotNone(jj_detail)
        self.assertEqual(jj_detail["sizes"][0]["size"], "L")

        # In Street
        ins_html = (
            '<script type="application/ld+json">'
            '{"@type":"ItemList","itemListElement":[{"@type":"ListItem","item":{"@type":"Product",'
            '"sku":"101118394","name":"Nike Sneaker","url":"https://www.instreet.com.tr/urun/nike-101118394",'
            '"image":"https://floimages.mncdn.com/a.jpg","offers":{"price":4999,"priceCurrency":"TRY"}}}]}</script>'
        )
        ins_items, _ = _parse_instreet_listing_html(
            ins_html, current_url="https://www.instreet.com.tr/ayakkabi?cinsiyet=erkek&sayfa=1", page_num=1
        )
        self.assertEqual(len(ins_items), 1)
        self.assertEqual(ins_items[0]["imageUrl"], "https://floimages.mncdn.com/a.jpg")

        ins_det = _parse_instreet_detail_html(
            r'\"sizes\":[{\"isExist\":true,\"quantity\":2,\"value\":\"42.5\"}]'
        )
        self.assertEqual(ins_det["sizes"][0]["qty"], 2)

        # SneaksUp __NEXT_DATA__
        snk_html = (
            '<script id="__NEXT_DATA__">'
            '{"props":{"pageProps":{"productList":{"products":{"data":[{"variantId":66843,'
            '"productName":"Air Force 1","brandName":"Nike","slug":"nike-af1-p-66843",'
            '"price":{"oldPrice":7499,"newPrice":6374.15,"currencyCode":"TRY"},'
            '"pictures":[{"url":"https://img-phantomsneaksup.sm.mncdn.com/af1.jpg"}],'
            '"variants":[{"specValueName":"42","quantity":2}]}]}}}}}</script>'
        )
        snk_items, _ = _parse_sneaksup_listing_html(snk_html)
        self.assertEqual(len(snk_items), 1)
        self.assertEqual(snk_items[0]["salePrice"], 6374.15)
        self.assertEqual(snk_items[0]["originalPrice"], 7499)

        # Puma HTML + spConfig
        puma_html = (
            '<div class="product-item" data-product-sku="400326_09">'
            '<img data-product-image="" data-src="https://images.puma.com/400326.png"/>'
            '<a class="product-item__name" href="https://tr.puma.com/dribble.html">PUMA DRIBBLE</a>'
            '<span data-price-type="finalPrice" data-price-amount="3184">3.184,00 ₺</span>'
            '<span data-price-type="oldPrice" data-price-amount="4899">4.899,00 ₺</span>'
            '</div>'
        )
        puma_items, _ = _parse_puma_listing_html(puma_html, section_gender="men")
        self.assertEqual(len(puma_items), 1)
        self.assertEqual(puma_items[0]["salePrice"], "3184")
        self.assertEqual(puma_items[0]["originalPrice"], "4899")

        puma_det = _parse_puma_detail_spconfig(
            '"spConfig":{"attributes":{"141":{"code":"size","label":"BEDEN","options":'
            '[{"label":"42","products":["1"]},{"label":"43","products":[]}]}}}'
        )
        self.assertEqual(len(puma_det["variants"]), 2)
        self.assertTrue(puma_det["variants"][0]["inStock"])
        self.assertFalse(puma_det["variants"][1]["inStock"])

    def test_instreet_rsc_fallback_sneaksup_pageindex_and_jackjones_jsonld_fallback(self) -> None:
        # In Street RSC products fallback + page= pagination
        ins_rsc_html = (
            r'<html><body><script>self.__next_f.push([1,"{\"products\":['
            r'{\"brandName\":\"Nike\",\"productId\":\"1\",\"sku\":\"101118394\",\"price\":4000,'
            r'\"discountRate\":20,\"imageUrl\":\"https://floimages.mncdn.com/p1.jpg\",'
            r'\"name\":\"Air Max Erkek\",\"relativeUrl\":\"/urun/nike-air-max-101118394\"}'
            r']}"])</script></body></html>'
        )
        rsc_items, rsc_next = _parse_instreet_listing_html(
            ins_rsc_html,
            current_url="https://www.instreet.com.tr/ayakkabi?cinsiyet=erkek&sayfa=1",
            page_num=1,
        )
        self.assertEqual(len(rsc_items), 1)
        self.assertEqual(rsc_items[0]["sku"], "101118394")
        self.assertEqual(rsc_items[0]["originalPrice"], 5000.0)
        self.assertIsNone(rsc_next)

        # SneaksUp pageIndex=2 pagination when hasNextPage is True
        snk_html = (
            '<script id="__NEXT_DATA__">'
            '{"props":{"pageProps":{"productList":{"products":{"hasNextPage":true,"totalPages":5,'
            '"data":[{"variantId":66843,"productName":"Air Force 1","brandName":"Nike",'
            '"slug":"nike-af1-p-66843","price":{"oldPrice":7499,"newPrice":6374.15,"currencyCode":"TRY"},'
            '"pictures":[{"url":"https://img-phantomsneaksup.sm.mncdn.com/af1.jpg"}],'
            '"variants":[{"specValueName":"42","quantity":2}]}]}}}}}</script>'
        )
        snk_items, snk_next = _parse_sneaksup_listing_html(
            snk_html,
            current_url="https://www.sneaksup.com/erkek-ayakkabi",
            page_num=1,
        )
        self.assertEqual(len(snk_items), 1)
        self.assertEqual(snk_next, "https://www.sneaksup.com/erkek-ayakkabi?pageIndex=2")

        # Jack & Jones JSON-LD ItemList fallback (non-tile DOM)
        jj_ld_html = (
            '<script type="application/ld+json">'
            '{"@type":"ItemList","itemListElement":[{"@type":"ListItem","item":{"@type":"Product",'
            '"sku":"12266535","name":"Erkek Denim Ceket","url":"https://www.jackjones.com.tr/tr-tr/product/12266535/ceket",'
            '"image":"https://images.jackjones.com.tr/12266535.png",'
            '"offers":{"price":1899,"priceCurrency":"TRY"}}}]}</script>'
        )
        jj_items = _parse_jackjones_listing_html(jj_ld_html, section_gender="men")
        self.assertEqual(len(jj_items), 1)
        self.assertEqual(jj_items[0]["salePrice"], Decimal("1899.00"))

    def test_inditex_skips_editorial_and_merges_inline_products_with_product_ids(self) -> None:
        cats_payload = {
            "categories": [
                {
                    "id": 1,
                    "name": "ERKEK",
                    "sectionName": "MAN",
                    "subcategories": [
                        {"id": 10, "name": "-", "sectionName": "MAN"},
                        {"id": 11, "name": "THE SELECTION", "sectionName": "MAN"},
                        {"id": 12, "name": "EDİTORYAL", "sectionName": "MAN"},
                        {"id": 13, "name": "Ceket | Mont", "sectionName": "MAN"},
                    ],
                }
            ]
        }
        targets = extract_adult_categories(cats_payload, max_per_gender=8)
        self.assertEqual([t.category_id for t in targets], ["13"])

        # ITXREST inline 1 product + extra productIds fetched via productsArray
        reg = load_brand_registry()
        md_cfg = reg.get_brand("massimodutti")

        def handler(request: httpx.Request) -> httpx.Response:
            path = request.url.path
            if path.endswith("/category"):
                return httpx.Response(200, json=cats_payload)
            if "/category/13/product" in path:
                return httpx.Response(
                    200,
                    json={
                        "products": [
                            {
                                "id": "1001",
                                "name": "Keten Ceket",
                                "sectionName": "MAN",
                                "price": 250000,
                                "oldPrice": 350000,
                                "sizes": [{"name": "M", "availability": "in_stock"}],
                            }
                        ],
                        "productIds": ["1001", "1002"],
                    },
                )
            if path.endswith("/productsArray"):
                return httpx.Response(
                    200,
                    json={
                        "products": [
                            {
                                "id": "1002",
                                "name": "Yün Kaban",
                                "sectionName": "MAN",
                                "price": 450000,
                                "oldPrice": 600000,
                                "sizes": [{"name": "L", "availability": "in_stock"}],
                            }
                        ]
                    },
                )
            return httpx.Response(404)

        http = SafeHttpClient(md_cfg.allowed_domains, transport=httpx.MockTransport(handler), http2=False)
        sc = MassimoDuttiScraper(md_cfg, http_client=http)
        try:
            res = sc.run(DryRunStorage(), section="all")
        finally:
            sc.close()
            http.close()

        self.assertEqual(res.run.status, "complete")
        self.assertEqual(res.run.scraped_count, 2)

    def test_trendyol_429_backoff_and_graceful_detail_fallback(self) -> None:
        reg = load_brand_registry()
        tm_cfg = reg.get_brand("trendyolman")
        sleeps: list[float] = []
        listing_calls = {"n": 0}
        detail_calls = {"n": 0}

        def handler(request: httpx.Request) -> httpx.Response:
            path = request.url.path
            if "erkek-x-g2" in path:
                listing_calls["n"] += 1
                if listing_calls["n"] == 1:
                    return httpx.Response(429, headers={"Retry-After": "1"}, text="rate limited")
                return httpx.Response(
                    200,
                    json={
                        "result": {
                            "products": [
                                {
                                    "id": "9901",
                                    "name": "Erkek Gömlek",
                                    "price": {"discountedPrice": 599.0, "originalPrice": 899.0},
                                    "imageUrl": "https://cdn.dsmcdn.com/9901.jpg",
                                    "allVariants": [{"attributeValue": "M", "inStock": True, "quantity": 5}],
                                }
                            ]
                        }
                    },
                )
            if "urun-p-9901" in path:
                detail_calls["n"] += 1
                return httpx.Response(429, headers={"Retry-After": "1"}, text="detail 429")
            return httpx.Response(200, json={"result": {"products": []}})

        http = SafeHttpClient(
            tm_cfg.allowed_domains,
            transport=httpx.MockTransport(handler),
            http2=False,
            max_retries=0,
            sleep=sleeps.append,
        )
        sc = TrendyolManScraper(
            tm_cfg,
            http_client=http,
            max_429_retries=2,
            sleep=sleeps.append,
        )
        try:
            res = sc.run(DryRunStorage(), section="all")
        finally:
            sc.close()
            http.close()

        # Liste 429'dan retry ile kurtulur; detay 429 ise tüm taramayı çökertmeden liste verisini korur.
        self.assertEqual(res.run.status, "complete")
        self.assertEqual(res.run.scraped_count, 1)
        self.assertGreaterEqual(listing_calls["n"], 2)
        self.assertGreaterEqual(len(sleeps), 2)

    def test_trendyol_avoids_nested_retries_and_caps_detail_waits(self) -> None:
        reg = load_brand_registry()
        tm_cfg = reg.get_brand("trendyolman")

        # Varsayılan canlı istemci SafeHttpClient(max_retries=0) ile iç içe retry patlamasını engeller.
        default_sc = TrendyolManScraper(tm_cfg, sleep=lambda _s: None)
        try:
            self.assertEqual(default_sc.http.max_retries, 0)
            self.assertEqual(default_sc._live_detail_cap, 4)
            self.assertLessEqual(default_sc._max_429_retries, 2)
        finally:
            default_sc.close()

        # Çok ürünlü listede detay 429 gelince ilk hatada detaylar kapatılır, tüm liste ürünleri korunur.
        sleeps: list[float] = []
        detail_calls = {"n": 0}
        products = [
            {
                "id": str(8000 + i),
                "name": f"Erkek Tişört {i}",
                "price": {"discountedPrice": 399.0 + i, "originalPrice": 599.0 + i},
                "imageUrl": f"https://cdn.dsmcdn.com/{8000 + i}.jpg",
                "allVariants": [{"attributeValue": "L", "inStock": True, "quantity": 5}],
            }
            for i in range(25)
        ]

        def handler(request: httpx.Request) -> httpx.Response:
            if "erkek-x-g2" in request.url.path:
                return httpx.Response(200, json={"result": {"products": products}})
            if "urun-p-" in request.url.path:
                detail_calls["n"] += 1
                return httpx.Response(429, headers={"Retry-After": "30"}, text="rate limited")
            return httpx.Response(200, json={"result": {"products": []}})

        http = SafeHttpClient(
            tm_cfg.allowed_domains,
            transport=httpx.MockTransport(handler),
            http2=False,
            max_retries=0,
            sleep=sleeps.append,
        )
        sc = TrendyolManScraper(tm_cfg, http_client=http, sleep=sleeps.append)
        try:
            res = sc.run(DryRunStorage(), section="all")
        finally:
            sc.close()
            http.close()

        self.assertEqual(res.run.status, "complete")
        self.assertEqual(res.run.scraped_count, 25)
        # Detay 429 beklemesi en fazla 2.0 sn ile sınırlandırılmış olmalı (30 sn Retry-After'a takılmaz).
        self.assertTrue(all(s <= 2.0 for s in sleeps), f"Bekleme sınırı aşıldı: {sleeps}")
        self.assertLessEqual(detail_calls["n"], 2)

    def test_inditex_swatch_rejection_dedup_and_logical_size_order(self) -> None:
        from scraper.adapters.inditex import LeftiesScraper
        from scraper.adapters.fashfed import FashFedScraper
        from scraper.adapters.trendyol import TrendyolMillaScraper
        from scraper.models import logical_size_sort_key

        reg = load_brand_registry()
        lefties_cfg = reg.get_brand("lefties")

        cats_payload = {
            "categories": [
                {
                    "id": 1,
                    "name": "ERKEK",
                    "sectionName": "MAN",
                    "subcategories": [
                        {"id": 10, "name": "Ceket", "sectionName": "MAN"},
                    ],
                }
            ]
        }
        # İlk medya swatch (-R.jpg, orig=r1, clazz=2), ikinci medya gerçek tam boy fotoğraf (-A6.jpg, clazz=1).
        # Ayrıca aynı kanonik URL'ye sahip iki farklı ID (mükerrer) tekilleştirilmelidir.
        products_payload = {
            "products": [
                {
                    "id": "1001",
                    "name": "Suni Süet Pilot Ceket",
                    "sectionName": "MAN",
                    "price": 159900,
                    "oldPrice": 219900,
                    "seo": {"keyword": "suni-suet-pilot-ceket", "seoProductId": "05822551"},
                    "detail": {
                        "xmedia": [
                            {
                                "xmediaItems": [
                                    {
                                        "set": 0,
                                        "medias": [
                                            {
                                                "format": 1,
                                                "clazz": 2,
                                                "extraInfo": {
                                                    "originalName": "r1",
                                                    "deliveryUrl": "https://static.lefties.com/assets/public/x/05822551507-R.jpg",
                                                },
                                            },
                                            {
                                                "format": 2,
                                                "clazz": 1,
                                                "extraInfo": {
                                                    "originalName": "v1",
                                                    "deliveryUrl": "https://static.lefties.com/assets/public/x/05822551507.mp4",
                                                },
                                            },
                                            {
                                                "format": 1,
                                                "clazz": 1,
                                                "extraInfo": {
                                                    "originalName": "a6",
                                                    "deliveryUrl": "https://static.lefties.com/assets/public/x/05822551507-A6.jpg",
                                                },
                                            },
                                        ],
                                    }
                                ]
                            }
                        ]
                    },
                    "sizes": [
                        {"name": "XL", "availability": "in_stock"},
                        {"name": "S", "availability": "in_stock"},
                        {"name": "XXL", "availability": "in_stock"},
                        {"name": "XS", "availability": "in_stock"},
                        {"name": "M", "availability": "in_stock"},
                        {"name": "L", "availability": "in_stock"},
                    ],
                },
                {
                    "id": "1002",
                    "name": "Suni Süet Pilot Ceket",
                    "sectionName": "MAN",
                    "price": 159900,
                    "oldPrice": 219900,
                    "seo": {"keyword": "suni-suet-pilot-ceket", "seoProductId": "05822551"},
                    "imageUrl": "https://static.lefties.com/assets/public/x/05822551507-A6.jpg",
                    "sizes": [{"name": "M", "availability": "in_stock"}],
                },
            ]
        }

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/category"):
                return httpx.Response(200, json=cats_payload)
            if "/category/10/product" in request.url.path:
                return httpx.Response(200, json=products_payload)
            if request.url.path.endswith("/productsArray"):
                return httpx.Response(200, json=products_payload)
            return httpx.Response(404)

        http = SafeHttpClient(lefties_cfg.allowed_domains, transport=httpx.MockTransport(handler), http2=False)
        sc = LeftiesScraper(lefties_cfg, http_client=http)
        try:
            res = sc.run(DryRunStorage(), section="all")
        finally:
            sc.close()
            http.close()

        self.assertEqual(res.run.scraped_count, 1)
        self.assertEqual(
            res.upserts[0].image_url,
            "https://static.lefties.com/assets/public/x/05822551507-A6.jpg",
        )
        # Mantıksal beden sırası
        ordered = sorted(["XL", "S", "XXL", "XS", "M", "L", "3XL", "XXS"], key=logical_size_sort_key)
        self.assertEqual(ordered, ["XXS", "XS", "S", "M", "L", "XL", "XXL", "3XL"])
        ordered_shoes = sorted(["43", "42.5", "42", "42 2/3", "42 1/3", "39"], key=logical_size_sort_key)
        self.assertEqual(ordered_shoes, ["39", "42", "42 1/3", "42.5", "42 2/3", "43"])

        # FashFed başlıkta açık Kadın/Erkek varsa bölüm cinsiyetini düzeltir
        ff_cfg = reg.get_brand("fashfed")
        ff_http = SafeHttpClient(ff_cfg.allowed_domains, transport=httpx.MockTransport(lambda _r: httpx.Response(404)), http2=False)
        ff = FashFedScraper(ff_cfg, http_client=ff_http)
        try:
            c_w = ff._build_candidate_from_raw(
                {"pk": "521771", "name": "Converse Chuck 70 Kadın Mor Sneaker", "price": 3299, "absolute_url": "/urun/converse-chuck-70-unisex-mor-sneaker/"},
                section_gender="men",
            )
            c_m = ff._build_candidate_from_raw(
                {"pk": "911221", "name": "adidas Adizero Erkek Beyaz Ayakkabı", "price": 5999, "absolute_url": "/urun/adidas-adizero-erkek/"},
                section_gender="women",
            )
            self.assertIsNotNone(c_w)
            self.assertEqual(c_w.gender, "women")
            self.assertIsNotNone(c_m)
            self.assertEqual(c_m.gender, "men")
        finally:
            ff.close()
            ff_http.close()

        # TrendyolMilla her zaman women, TrendyolMan her zaman men sabitler
        milla_cfg = reg.get_brand("trendyolmilla")
        milla_http = SafeHttpClient(milla_cfg.allowed_domains, transport=httpx.MockTransport(lambda _r: httpx.Response(404)), http2=False)
        milla = TrendyolMillaScraper(milla_cfg, http_client=milla_http)
        try:
            mc = milla._build_candidate(
                {"id": "123", "name": "Triko Hırka", "gender": {"name": "Erkek"}, "price": {"sellingPrice": 499}},
                section_gender="men",
            )
            self.assertIsNotNone(mc)
            self.assertEqual(mc.gender, "women")
        finally:
            milla.close()
            milla_http.close()

    def test_base_scraper_enforces_five_percent_store_discount_filter(self) -> None:
        from scraper.base import BaseScraper
        from scraper.models import ProductCandidate

        reg = load_brand_registry()
        zara_cfg = reg.get_brand("zara")

        class _MixedDiscountScraper(BaseScraper):
            def fetch_listing_candidates(self, section: str = "all"):
                # 1. Tam fiyatlı (list_price yok) -> elenmeli
                yield ProductCandidate(
                    brand="zara",
                    external_id="FULL-1",
                    title="Normal Fiyatlı Ceket",
                    gender="men",
                    product_url="https://www.zara.com/tr/p/full-1",
                    list_price=None,
                    current_price="1000.00",
                    sizes=[{"size": "M", "status": "in_stock"}],
                )
                # 2. %3 indirim (<%5) -> elenmeli
                yield ProductCandidate(
                    brand="zara",
                    external_id="TINY-2",
                    title="Düşük İndirimli Gömlek",
                    gender="men",
                    product_url="https://www.zara.com/tr/p/tiny-2",
                    list_price="1000.00",
                    current_price="970.00",
                    sizes=[{"size": "M", "status": "in_stock"}],
                )
                # 3. %25 gerçek mağaza indirimi -> kabul edilmeli
                yield ProductCandidate(
                    brand="zara",
                    external_id="REAL-3",
                    title="İndirimli Kaban",
                    gender="women",
                    product_url="https://www.zara.com/tr/p/real-3",
                    list_price="2000.00",
                    current_price="1500.00",
                    sizes=[{"size": "S", "status": "in_stock"}],
                )

        sc = _MixedDiscountScraper(zara_cfg)
        try:
            res = sc.run(DryRunStorage(), section="all")
        finally:
            sc.close()

        self.assertEqual(res.run.status, "complete")
        self.assertEqual([u.external_id for u in res.upserts], ["REAL-3"])
        self.assertEqual(res.upserts[0].list_price, Decimal("2000.00"))
        self.assertEqual(res.upserts[0].current_price, Decimal("1500.00"))

        # Hiç indirimli ürün yoksa hata fırlatmaz (status=partial, NO_ACTIVE_DISCOUNTS)
        class _ZeroDiscountScraper(BaseScraper):
            def fetch_listing_candidates(self, section: str = "all"):
                yield ProductCandidate(
                    brand="zara",
                    external_id="FULL-ONLY",
                    title="Sezon Ürünü",
                    gender="men",
                    product_url="https://www.zara.com/tr/p/full-only",
                    list_price=None,
                    current_price="1200.00",
                    sizes=[{"size": "L", "status": "in_stock"}],
                )

        sc0 = _ZeroDiscountScraper(zara_cfg)
        try:
            res0 = sc0.run(DryRunStorage(), section="all")
        finally:
            sc0.close()

        self.assertEqual(res0.run.status, "partial")
        self.assertEqual(res0.run.error_code, "NO_ACTIVE_DISCOUNTS")
        self.assertEqual(res0.run.scraped_count, 0)


if __name__ == "__main__":
    unittest.main()
