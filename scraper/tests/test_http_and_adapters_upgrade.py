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
from scraper.adapters.inditex import INDITEX_BRAND_SPECS, ZaraScraper
from scraper.adapters.trendyol import (
    extract_trendyol_detail_variants,
    extract_trendyol_ssr_products,
)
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

        # H&M plpList + redPrice/whitePrice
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


if __name__ == "__main__":
    unittest.main()
