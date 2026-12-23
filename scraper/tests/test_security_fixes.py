"""Aşama 2 Scraper güvenlik düzeltmeleri için kapsamlı birim ve entegrasyon testleri.

Kapsam:
1. Web Push `endpoint` SSRF koruması (`validate_push_endpoint`, abonelik filtresi, `PyWebPushSender` + `_SafePushSession`)
2. Boş tarama ve ani büyük düşüş (>%50) pasifleştirme koruması (`BaseScraper`, `SupabaseStorage`, `DryRunStorage`, `main.py`)
3. Sayfalama / kategori / `detail_request_limit` kırpmasında `partial` + 0 pasifleştirme (tüm 6 adaptör)
4. `SafeHttpClient` DNS SSRF doğrulaması, `trust_env=False` ve cross-origin redirect header temizliği
5. `is_kids_product` atlama yollarının kapatılması (NFC, detay metadata aktarımı, karma/ayakkabı bedenleri,
   parantezsiz GS/PS/TD, Türkçe ekli, İspanyolca, tekil kız, URL query ve `detail_url`)
6. `sanitize_error_detail`, `mask_endpoint` (`hostname`) ve `sanitize_log_text` gizli belirteç maskelemesi
7. Sıralı (`.order("id", desc=False)`) pasifleştirme sayfalaması ve yarıda kalan chunk tutarlılığı
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime, timezone
from decimal import Decimal
import io
import json
import logging
from pathlib import Path
import tempfile
from types import SimpleNamespace
from typing import Any
import unittest
from unittest.mock import patch

import httpx

from scraper.adapters import (
    BarcinScraper,
    DeFactoScraper,
    FashFedScraper,
    HMScraper,
    MangoScraper,
    TrendyolMillaScraper,
    ZaraScraper,
)
from scraper.base import BaseScraper, sanitize_error_detail
from scraper.config import load_brand_registry
from scraper.http_client import (
    SSRFBlockedError,
    SafeHttpClient,
    is_public_ip_address,
    resolve_and_validate_host,
    validate_allowed_url,
)
from scraper.main import run_cli
from scraper.models import ProductCandidate
from scraper.normalization import (
    fold_turkish_text,
    is_kids_product,
    normalize_candidate,
    normalize_gender,
)
from scraper.notifier import (
    InMemoryNotifierStorage,
    ProductSnapshot,
    PushEndpointBlockedError,
    PushSubscription,
    PyWebPushSender,
    SupabaseNotifierStorage,
    VerifiedProductEvent,
    _SafePushSession,
    mask_endpoint,
    match_event_to_subscription,
    notify_pending_events,
    sanitize_log_text,
    validate_push_endpoint,
)
from scraper.storage import (
    DEACTIVATE_LOOKUP_COLUMNS,
    DeactivationGuardTriggeredError,
    DeactivationPartialError,
    DryRunStorage,
    SupabaseStorage,
)
from scraper.tests.test_cli_and_storage import _FakeSupabaseClient
from scraper.tests.test_notifier import FakePushSender, _SpySupabaseClient


class TestFix1WebPushEndpointSSRF(unittest.TestCase):
    def test_validate_push_endpoint_allows_official_providers_with_public_ip(self) -> None:
        public_resolver = lambda _host: ["142.250.185.10"]
        allowed_endpoints = [
            "https://fcm.googleapis.com/fcm/send/token-123",
            "https://fcm.googleapis.com:443/fcm/send/token-123",
            "https://updates.push.services.mozilla.com/wpush/v2/tok",
            "https://push.services.mozilla.com/wpush/v1/tok",
            "https://android.googleapis.com/gcm/send/tok",
            "https://web.push.apple.com/QAA-token",
            "https://api.development.push.apple.com/3/device/tok",
            "https://wns2-par02p.notify.windows.com/w/?token=abc",
        ]
        for endpoint in allowed_endpoints:
            with self.subTest(endpoint=endpoint):
                self.assertEqual(
                    validate_push_endpoint(endpoint, resolver=public_resolver),
                    endpoint,
                )

    def test_validate_push_endpoint_blocks_scheme_port_creds_controls_and_unlisted_hosts(self) -> None:
        public_resolver = lambda _host: ["142.250.185.10"]
        bad_endpoints = [
            "",
            "   ",
            "http://fcm.googleapis.com/fcm/send/tok",
            "ftp://fcm.googleapis.com/file",
            "https://fcm.googleapis.com:8443/fcm/send/tok",
            "https://user:pass@fcm.googleapis.com/fcm/send/tok",
            "https://fcm.googleapis.com/fcm/send/tok\r\nX-Inject: 1",
            "https://fcm.googleapis.com/fcm/send/tok with space",
            "https://127.0.0.1/push",
            "https://169.254.169.254/latest/meta-data/",
            "https://[::1]/push",
            "https://localhost/push",
            "https://internal.local/push",
            "https://evil.example.com/push",
            "https://fcm.googleapis.com.evil.com/push",
            "https://push.apple.com/bare-not-allowed",
            "https://notify.windows.com/bare-not-allowed",
            "https://evilpush.apple.com/push",
            "https://evilnotify.windows.com/push",
        ]
        for bad in bad_endpoints:
            with self.subTest(endpoint=bad):
                with self.assertRaises(PushEndpointBlockedError):
                    validate_push_endpoint(bad, resolver=public_resolver)

    def test_validate_push_endpoint_blocks_private_loopback_link_local_reserved_multicast_ips(self) -> None:
        bad_ip_lists = [
            ["127.0.0.1"],
            ["10.0.0.1"],
            ["172.16.0.5"],
            ["192.168.1.10"],
            ["169.254.169.254"],
            ["0.0.0.0"],
            ["224.0.0.1"],
            ["240.0.0.1"],
            ["100.64.0.1"],
            ["::1"],
            ["fe80::1"],
            ["fc00::1"],
            ["ff02::1"],
            ["::"],
            ["::ffff:127.0.0.1"],
            ["::ffff:169.254.169.254"],
            # Karışık yanıt: biri public, diğeri private -> reddedilmeli
            ["142.250.185.10", "127.0.0.1"],
            # Boş DNS yanıtı -> fail-closed
            [],
        ]
        for ips in bad_ip_lists:
            with self.subTest(ips=ips):
                with self.assertRaises(PushEndpointBlockedError):
                    validate_push_endpoint(
                        "https://fcm.googleapis.com/fcm/send/tok",
                        resolver=lambda _h, res=ips: res,
                    )

    def test_subscription_loading_and_matching_filter_out_ssrf_endpoints(self) -> None:
        event = VerifiedProductEvent(
            id="ev-1",
            product_id="p-1",
            event_type="price_drop",
            brand="zara",
            gender="men",
            old_price=Decimal("1000.00"),
            new_price=Decimal("700.00"),
            discount_rate=Decimal("30.00"),
            dedupe_key="k1",
            created_at=datetime(2026, 12, 23, 10, 0, tzinfo=timezone.utc),
        )
        product = ProductSnapshot(
            id="p-1",
            brand="zara",
            title="Zara Ceket",
            gender="men",
            category_type="clothing",
            product_url="https://www.zara.com/tr/tr/ceket-p1.html",
            current_price=Decimal("700.00"),
            in_stock_sizes=("M",),
            is_active=True,
        )
        bad_sub = PushSubscription(
            id="sub-ssrf",
            endpoint="http://169.254.169.254/latest/meta-data/",
            p256dh="k",
            auth="a",
        )
        good_sub = PushSubscription(
            id="sub-ok",
            endpoint="https://fcm.googleapis.com/fcm/send/ok-tok",
            p256dh="k",
            auth="a",
        )

        # match_event_to_subscription katmanında engelleme
        self.assertEqual(match_event_to_subscription(event, product, bad_sub), (False, ()))

        # InMemoryNotifierStorage yükleme katmanında engelleme
        storage = InMemoryNotifierStorage(
            events=[event],
            products={"p-1": product},
            subscriptions=[bad_sub, good_sub],
        )
        sender = FakePushSender()
        with self.assertLogs("indirim_radari.notifier", level=logging.WARNING):
            summary = notify_pending_events(storage, sender)
        self.assertEqual(summary.active_subscriptions, 1)
        self.assertEqual(summary.sent_count, 1)
        self.assertEqual([s for s, _ in sender.sent_calls], ["sub-ok"])

        # SupabaseNotifierStorage yükleme katmanında engelleme
        spy_client = _SpySupabaseClient(
            {
                "push_subscriptions": [
                    {
                        "id": "sub-evil",
                        "endpoint": "https://evil.internal/hook",
                        "p256dh": "k",
                        "auth": "a",
                        "is_active": True,
                    },
                    {
                        "id": "sub-good",
                        "endpoint": "https://updates.push.services.mozilla.com/wpush/v2/good",
                        "p256dh": "k",
                        "auth": "a",
                        "is_active": True,
                    },
                ]
            }
        )
        sb_storage = SupabaseNotifierStorage(client=spy_client)
        with self.assertLogs("indirim_radari.notifier", level=logging.WARNING):
            loaded = sb_storage.fetch_active_subscriptions()
        self.assertEqual([s.id for s in loaded], ["sub-good"])

    def test_pywebpush_sender_blocks_ssrf_before_webpush_and_enforces_safe_session(self) -> None:
        bad_sub = PushSubscription(
            id="sub-rebinding",
            endpoint="https://fcm.googleapis.com/fcm/send/tok-secret",
            p256dh="p256dh_val",
            auth="auth_val",
        )
        # DNS private IP döndürdüğünde webpush hiç çağrılmamalı
        sender_blocked = PyWebPushSender(
            vapid_private_key="priv-key",
            vapid_claims_sub="mailto:alerts@example.com",
            dns_resolver=lambda _h: ["127.0.0.1"],
        )
        with patch("pywebpush.webpush") as mock_wp:
            with self.assertLogs("indirim_radari.notifier", level=logging.WARNING) as logs:
                result = sender_blocked.send(bad_sub, {"title": "t"})
        mock_wp.assert_not_called()
        self.assertFalse(result.ok)
        self.assertEqual(result.error_code, "PUSH_ENDPOINT_BLOCKED")
        self.assertNotIn("tok-secret", "\n".join(logs.output))

        # Geçerli public IP'de özel _SafePushSession (trust_env=False, allow_redirects=False) geçirilmeli
        sender_ok = PyWebPushSender(
            vapid_private_key="priv-key",
            vapid_claims_sub="mailto:alerts@example.com",
            dns_resolver=lambda _h: ["142.250.185.10"],
        )
        captured_kwargs: dict[str, Any] = {}

        def _fake_webpush(**kwargs: Any) -> SimpleNamespace:
            captured_kwargs.update(kwargs)
            return SimpleNamespace(status_code=201)

        with patch("pywebpush.webpush", side_effect=_fake_webpush):
            ok_res = sender_ok.send(bad_sub, {"title": "t"})
        self.assertTrue(ok_res.ok)
        session = captured_kwargs.get("requests_session")
        self.assertIsInstance(session, _SafePushSession)
        assert isinstance(session, _SafePushSession)
        self.assertFalse(session.trust_env)

        # _SafePushSession allow_redirects=True verilse bile False'a zorlamalı
        with patch("requests.Session.request", return_value=SimpleNamespace(status_code=302)) as mock_req:
            session.post("https://fcm.googleapis.com/fcm/send/x", allow_redirects=True)
            _, req_kwargs = mock_req.call_args
            self.assertIs(req_kwargs["allow_redirects"], False)


class TestFix2And3And7DeactivationAndTruncationGuards(unittest.TestCase):
    def test_sudden_large_drop_guard_cancels_deactivation_and_marks_partial(self) -> None:
        registry = load_brand_registry()
        mango_cfg = registry.get_brand("mango")

        # 12 aktif ürün var; tarama yalnızca 2'sini gördü (10/12 = %83.3 > %50) -> pasifleştirme iptal!
        active_rows = [
            {
                "id": f"uuid-mng-{i:03d}",
                "brand": "mango",
                "external_id": f"MNG-{i:03d}",
                "is_active": True,
                "last_seen_run_id": "prev-run",
            }
            for i in range(1, 13)
        ]

        class _SmallSubsetScraper(BaseScraper):
            def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
                for i in (1, 2):
                    yield ProductCandidate(
                        brand="mango",
                        external_id=f"MNG-{i:03d}",
                        title=f"Yetişkin Ceket {i}",
                        gender="men",
                        product_url=f"https://shop.mango.com/tr/p/mng-{i:03d}",
                        current_price="999.00",
                        sizes=[{"size": "M", "status": "in_stock", "qty": 5}],
                    )

        fake_sb = _FakeSupabaseClient(active_products=active_rows)
        storage = SupabaseStorage(client=fake_sb, batch_size=5)
        scraper = _SmallSubsetScraper(mango_cfg)
        try:
            res = scraper.run(storage, section="all", run_id="run-drop-guard")
        finally:
            scraper.close()

        self.assertEqual(res.run.status, "partial")
        self.assertEqual(res.run.error_code, "EXCESSIVE_DEACTIVATION_DROP")
        self.assertEqual(res.run.deactivated_count, 0)
        self.assertEqual(res.run.upserted_count, 2)
        update_calls = [c for c in fake_sb.calls if c["table"] == "products" and c["op"] == "update"]
        self.assertEqual(update_calls, [])
        self.assertTrue(all(r["is_active"] for r in fake_sb.active_products))

        # Aynı eşik DryRunStorage üzerinde de geçerli olmalı
        dry = DryRunStorage()
        dry.seed_existing_rows(
            "mango",
            [
                {
                    "id": f"uuid-{i}",
                    "brand": "mango",
                    "external_id": f"MNG-{i:03d}",
                    "current_price": "999.00",
                    "is_active": True,
                    "last_seen_run_id": "prev-run",
                }
                for i in range(1, 13)
            ],
        )
        with self.assertRaises(DeactivationGuardTriggeredError) as ctx:
            dry.deactivate_unseen_products("mango", "run-drop-dry", ["MNG-001", "MNG-002"])
        self.assertEqual(ctx.exception.reason_code, "EXCESSIVE_DEACTIVATION_DROP")
        self.assertEqual(dry.planned_deactivations, {})

    def test_main_cli_missing_brand_in_fixture_marks_partial_and_preserves_actives(self) -> None:
        dry = DryRunStorage()
        dry.seed_existing_rows(
            "zara",
            [
                {
                    "id": "uuid-zr-1",
                    "brand": "zara",
                    "external_id": "ZR-EXISTING-1",
                    "current_price": "1200.00",
                    "is_active": True,
                    "last_seen_run_id": "old-run",
                }
            ],
        )
        with tempfile.TemporaryDirectory() as tmpdir:
            fixture_path = Path(tmpdir) / "empty_brand.json"
            fixture_path.write_text(json.dumps({"brands": {}}), encoding="utf-8")
            buf = io.StringIO()
            with patch("sys.stdout", buf):
                code, summary = run_cli(
                    ["--brand", "zara", "--dry-run", "--fixture", str(fixture_path)],
                    storage=dry,
                )
        self.assertEqual(code, 0)
        self.assertEqual(summary["runs"][0]["status"], "partial")
        self.assertEqual(summary["runs"][0]["error_code"], "EMPTY_SCRAPE_RESULT")
        self.assertEqual(summary["runs"][0]["deactivated"], 0)
        self.assertEqual(dry.planned_deactivations, {})

    def test_detail_request_limit_truncation_marks_partial_and_skips_deactivation(self) -> None:
        registry = load_brand_registry()
        mango_cfg = registry.get_brand("mango")

        class _ThreeItemsScraper(BaseScraper):
            def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
                for idx, gender in enumerate(("men", "women", "unisex"), start=1):
                    yield ProductCandidate(
                        brand="mango",
                        external_id=f"M-{idx}",
                        title=f"Yetişkin Ürün {idx}",
                        gender=gender,
                        product_url=f"https://shop.mango.com/tr/p/m-{idx}",
                        current_price="500.00",
                        sizes=[{"size": "M", "status": "in_stock", "qty": 5}],
                    )

        fake_sb = _FakeSupabaseClient(
            active_products=[
                {
                    "id": "uuid-old",
                    "brand": "mango",
                    "external_id": "M-OLD",
                    "is_active": True,
                    "last_seen_run_id": "prev-run",
                }
            ]
        )
        storage = SupabaseStorage(client=fake_sb)
        scraper = _ThreeItemsScraper(mango_cfg, detail_request_limit=1)
        try:
            res = scraper.run(storage, section="all", run_id="run-trunc-detail")
        finally:
            scraper.close()

        self.assertEqual(res.run.status, "partial")
        self.assertEqual(res.run.error_code, "SCRAPE_TRUNCATED")
        self.assertEqual(res.run.scraped_count, 1)
        self.assertEqual(res.run.deactivated_count, 0)
        self.assertTrue(fake_sb.active_products[0]["is_active"])

    def test_inditex_max_categories_truncation_marks_partial_and_skips_deactivation(self) -> None:
        registry = load_brand_registry()
        zara_cfg = registry.get_brand("zara")

        def handler(request: httpx.Request) -> httpx.Response:
            path = request.url.path
            if path.endswith("/categories"):
                return httpx.Response(
                    200,
                    json={
                        "categories": [
                            {
                                "id": 100,
                                "name": "Erkek",
                                "sectionName": "MAN",
                                "subcategories": [
                                    {"id": 101, "name": "Ceket", "sectionName": "MAN"},
                                    {"id": 102, "name": "Pantolon", "sectionName": "MAN"},
                                ],
                            }
                        ]
                    },
                )
            if "/category/101/products" in path:
                return httpx.Response(
                    200,
                    json={
                        "products": [
                            {
                                "id": "ZR-101",
                                "name": "Erkek Ceket",
                                "sectionName": "MAN",
                                "price": 120000,
                                "sizes": [{"name": "M", "availability": "in_stock"}],
                            }
                        ]
                    },
                )
            if "/products-details" in path:
                return httpx.Response(
                    200,
                    json=[
                        {
                            "id": "ZR-101",
                            "name": "Erkek Ceket",
                            "price": 120000,
                            "sizes": [{"name": "M", "availability": "in_stock"}],
                        }
                    ],
                )
            return httpx.Response(404)

        dry = DryRunStorage()
        dry.seed_existing_rows(
            "zara",
            [
                {
                    "id": "uuid-zr-old",
                    "brand": "zara",
                    "external_id": "ZR-OLD",
                    "current_price": "900.00",
                    "is_active": True,
                    "last_seen_run_id": "old-run",
                }
            ],
        )
        http = SafeHttpClient(zara_cfg.allowed_domains, transport=httpx.MockTransport(handler), http2=False)
        scraper = ZaraScraper(zara_cfg, http_client=http, max_categories_per_gender=1)
        try:
            res = scraper.run(dry, section="all")
        finally:
            scraper.close()
            http.close()

        self.assertEqual(res.run.status, "partial")
        self.assertEqual(res.run.error_code, "SCRAPE_TRUNCATED")
        self.assertEqual(res.run.deactivated_count, 0)
        self.assertEqual(dry.planned_deactivations, {})

    def test_pagination_adapters_mark_partial_when_max_pages_per_gender_truncates(self) -> None:
        registry = load_brand_registry()
        adapter_cases: list[tuple[str, type[BaseScraper], dict[str, Any]]] = [
            (
                "fashfed",
                FashFedScraper,
                {
                    "products": [
                        {
                            "pk": "FF-1",
                            "name": "Erkek Sneaker",
                            "price": "1999.00",
                            "absolute_url": "/urun/ff-1/",
                            "variants": [{"size": "42", "in_stock": True, "stock": 5}],
                        }
                    ],
                    "next": "/erkek/?format=json&page=2",
                },
            ),
            (
                "mango",
                MangoScraper,
                {
                    "garments": [
                        {
                            "garmentId": "MG-1",
                            "name": "Erkek Gömlek",
                            "price": {"salePrice": 999.0},
                            "sizes": [{"label": "M", "available": True, "stock": 5}],
                        }
                    ],
                    "nextPage": "/services/catalog/v1/tr/men?page=2",
                },
            ),
            (
                "trendyolmilla",
                TrendyolMillaScraper,
                {
                    "result": {
                        "products": [
                            {
                                "id": "TM-1",
                                "name": "Kadın Elbise",
                                "price": {"discountedPrice": 799.0},
                                "allVariants": [{"attributeValue": "M", "inStock": True, "quantity": 5}],
                            }
                        ],
                        "nextPage": "/discovery-web-searchgw-service/v2/api/infinite-scroll/trendyolmilla-kadin-x-b101476-g1?pi=2",
                    }
                },
            ),
            (
                "defacto",
                DeFactoScraper,
                {
                    "products": [
                        {
                            "ProductId": "DF-1",
                            "ProductName": "Erkek Tişört",
                            "ProductPriceInclTax": 399.0,
                            "ProductSizes": [{"SizeName": "M", "IsInStock": True, "Stock": 5}],
                        }
                    ],
                    "nextPage": "/api/catalog/erkek?page=2",
                },
            ),
            (
                "barcin",
                BarcinScraper,
                {
                    "products": [
                        {
                            "pk": "BC-1",
                            "name": "Erkek Koşu Ayakkabısı",
                            "price": "2499.00",
                            "variants": [{"size": "42", "in_stock": True, "stock": 5}],
                        }
                    ],
                    "next": "/erkek-ayakkabi/?format=json&page=2",
                },
            ),
        ]

        for slug, cls, listing_payload in adapter_cases:
            with self.subTest(brand=slug):
                cfg = registry.get_brand(slug)
                first_call = {"done": False}

                def handler(request: httpx.Request) -> httpx.Response:
                    if not first_call["done"]:
                        first_call["done"] = True
                        return httpx.Response(200, json=listing_payload)
                    return httpx.Response(200, json={})

                dry = DryRunStorage()
                dry.seed_existing_rows(
                    slug,
                    [
                        {
                            "id": f"uuid-{slug}-old",
                            "brand": slug,
                            "external_id": f"{slug.upper()}-OLD",
                            "current_price": "500.00",
                            "is_active": True,
                            "last_seen_run_id": "prev-run",
                        }
                    ],
                )
                http = SafeHttpClient(cfg.allowed_domains, transport=httpx.MockTransport(handler), http2=False)
                scraper = cls(cfg, http_client=http, max_pages_per_gender=1)
                try:
                    res = scraper.run(dry, section="all")
                finally:
                    scraper.close()
                    http.close()

                self.assertEqual(res.run.status, "partial")
                self.assertEqual(res.run.error_code, "SCRAPE_TRUNCATED")
                self.assertEqual(res.run.deactivated_count, 0)
                self.assertEqual(dry.planned_deactivations, {})

    def test_deactivate_unseen_products_orders_by_id_and_reports_partial_chunk_failure(self) -> None:
        # 1. .order("id", desc=False) doğrulaması
        fake_sb = _FakeSupabaseClient(
            active_products=[
                {"id": "uuid-3", "brand": "zara", "external_id": "ZR-3", "is_active": True, "last_seen_run_id": "old"},
                {"id": "uuid-1", "brand": "zara", "external_id": "ZR-1", "is_active": True, "last_seen_run_id": "old"},
                {"id": "uuid-2", "brand": "zara", "external_id": "ZR-2", "is_active": True, "last_seen_run_id": "old"},
            ]
        )
        storage = SupabaseStorage(client=fake_sb, batch_size=2)
        count = storage.deactivate_unseen_products("zara", "run-now", ["ZR-1", "ZR-2"])
        self.assertEqual(count, 1)

        select_calls = [
            c for c in fake_sb.calls
            if c["table"] == "products" and c["op"] == "select" and c["select_cols"] == DEACTIVATE_LOOKUP_COLUMNS
        ]
        self.assertEqual(len(select_calls), 1)
        self.assertEqual(select_calls[0]["orders"], [("id", False)])

        # 2. Chunk ortasında hata olursa DeactivationPartialError ve BaseScraper'da tutarlı deactivated_count
        registry = load_brand_registry()
        zara_cfg = registry.get_brand("zara")

        class _FlakyUpdateSupabaseClient(_FakeSupabaseClient):
            def __init__(self, active_products: list[dict[str, Any]]) -> None:
                super().__init__(active_products=active_products)
                self._update_attempts = 0

            def table(self, name: str) -> Any:
                base_query = super().table(name)
                parent = self
                orig_execute = base_query.execute

                def wrapped_execute() -> Any:
                    if base_query.table_name == "products" and base_query._op == "update":
                        parent._update_attempts += 1
                        if parent._update_attempts == 2:
                            raise RuntimeError("DB timeout on chunk 2 Bearer secret_jwt_token")
                    return orig_execute()

                base_query.execute = wrapped_execute  # type: ignore[method-assign]
                return base_query

        flaky_sb = _FlakyUpdateSupabaseClient(
            active_products=[
                {"id": "uuid-1", "brand": "zara", "external_id": "ZR-SEEN-1", "is_active": True, "last_seen_run_id": "old"},
                {"id": "uuid-2", "brand": "zara", "external_id": "ZR-SEEN-2", "is_active": True, "last_seen_run_id": "old"},
                {"id": "uuid-3", "brand": "zara", "external_id": "ZR-OLD-1", "is_active": True, "last_seen_run_id": "old"},
                {"id": "uuid-4", "brand": "zara", "external_id": "ZR-OLD-2", "is_active": True, "last_seen_run_id": "old"},
            ]
        )

        class _TwoSeenScraper(BaseScraper):
            def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
                for ext_id in ("ZR-SEEN-1", "ZR-SEEN-2"):
                    yield ProductCandidate(
                        brand="zara",
                        external_id=ext_id,
                        title="Yetişkin Ceket",
                        gender="men",
                        product_url=f"https://www.zara.com/tr/tr/{ext_id.lower()}.html",
                        current_price="999.00",
                        sizes=[{"size": "M", "status": "in_stock", "qty": 5}],
                    )

        flaky_storage = SupabaseStorage(client=flaky_sb, batch_size=1)
        scraper = _TwoSeenScraper(zara_cfg)
        try:
            res = scraper.run(flaky_storage, section="all", run_id="run-partial-chunk")
        finally:
            scraper.close()

        self.assertEqual(res.run.status, "failed")
        self.assertEqual(res.run.error_code, "DEACTIVATION_PARTIAL_ERROR")
        # İlk chunk DB'de pasifleştirildiği için 0 yerine gerçek sayı (1) raporlanmalı
        self.assertEqual(res.run.deactivated_count, 1)
        self.assertNotIn("secret_jwt_token", res.run.error_detail or "")


class TestFix4SafeHttpClientDNSAndRedirects(unittest.TestCase):
    def test_is_public_ip_and_resolve_and_validate_host(self) -> None:
        self.assertTrue(is_public_ip_address("93.184.216.34"))
        self.assertTrue(is_public_ip_address("2606:2800:220:1:248:1893:25c8:1946"))
        for private_ip in (
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "192.168.0.1",
            "169.254.169.254",
            "0.0.0.0",
            "100.64.0.1",
            "224.0.0.1",
            "::1",
            "fe80::1",
            "fe80::1%eth0",
            "fc00::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
            "not-an-ip",
        ):
            with self.subTest(ip=private_ip):
                self.assertFalse(is_public_ip_address(private_ip))

        self.assertEqual(
            resolve_and_validate_host("www.zara.com", resolver=lambda _h: ["93.184.216.34"]),
            ("93.184.216.34",),
        )
        with self.assertRaises(SSRFBlockedError):
            validate_allowed_url(
                "https://www.zara.com/tr/",
                ["www.zara.com"],
                resolve_dns=True,
                dns_resolver=lambda _h: ["127.0.0.1"],
            )

    def test_safe_http_client_sets_trust_env_false_and_enforces_dns_on_real_and_injected_resolver(self) -> None:
        # Gerçek transport (transport=None): trust_env=False ve _verify_dns=True zorunlu
        with SafeHttpClient(["www.zara.com"], http2=False) as real_client:
            self.assertFalse(real_client._client._trust_env)
            self.assertTrue(real_client._verify_dns)

        # MockTransport + dns_resolver ile DNS SSRF engeli (redirect dahil)
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.host == "www.zara.com":
                return httpx.Response(302, headers={"location": "https://static.zara.net/img.jpg"})
            return httpx.Response(200, json={"ok": True})

        def evil_redirect_dns(host: str) -> list[str]:
            if host == "www.zara.com":
                return ["93.184.216.34"]
            return ["169.254.169.254"]

        with SafeHttpClient(
            ["www.zara.com", "static.zara.net"],
            transport=httpx.MockTransport(handler),
            dns_resolver=evil_redirect_dns,
            http2=False,
        ) as client:
            with self.assertRaises(SSRFBlockedError):
                client.get("https://www.zara.com/start")

    def test_safe_http_client_strips_sensitive_headers_on_cross_origin_redirect_only(self) -> None:
        seen_headers: list[tuple[str, dict[str, str]]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            seen_headers.append(
                (
                    str(request.url),
                    {k.lower(): v for k, v in request.headers.items()},
                )
            )
            if str(request.url) == "https://www.zara.com/same-origin":
                return httpx.Response(302, headers={"location": "/same-target"})
            if str(request.url) == "https://www.zara.com/cross-origin":
                return httpx.Response(302, headers={"location": "https://static.zara.net/asset"})
            return httpx.Response(200, json={"ok": True})

        with SafeHttpClient(
            ["www.zara.com", "static.zara.net"],
            transport=httpx.MockTransport(handler),
            headers={"Cookie": "default_cookie=secret"},
            http2=False,
        ) as client:
            # 1. Aynı origin yönlendirmede başlıklar korunur
            resp_same = client.get(
                "https://www.zara.com/same-origin",
                headers={
                    "Authorization": "Bearer secret-tok",
                    "Proxy-Authorization": "Basic abc",
                    "X-Custom": "keep-me",
                },
            )
            self.assertEqual(resp_same.status_code, 200)
            self.assertEqual(seen_headers[1][0], "https://www.zara.com/same-target")
            self.assertEqual(seen_headers[1][1].get("authorization"), "Bearer secret-tok")
            self.assertEqual(seen_headers[1][1].get("proxy-authorization"), "Basic abc")
            self.assertEqual(seen_headers[1][1].get("cookie"), "default_cookie=secret")
            self.assertEqual(seen_headers[1][1].get("x-custom"), "keep-me")

            seen_headers.clear()

            # 2. Farklı origin yönlendirmede Authorization, Proxy-Authorization ve Cookie temizlenir
            resp_cross = client.get(
                "https://www.zara.com/cross-origin",
                headers={
                    "Authorization": "Bearer secret-tok",
                    "Proxy-Authorization": "Basic abc",
                    "Cookie": "req_cookie=secret2",
                    "X-Custom": "keep-me",
                },
            )
            self.assertEqual(resp_cross.status_code, 200)
            self.assertEqual(seen_headers[1][0], "https://static.zara.net/asset")
            self.assertNotIn("authorization", seen_headers[1][1])
            self.assertNotIn("proxy-authorization", seen_headers[1][1])
            self.assertNotIn("cookie", seen_headers[1][1])
            self.assertEqual(seen_headers[1][1].get("x-custom"), "keep-me")


class TestFix5KidsFilterHardening(unittest.TestCase):
    def test_nfd_turkish_and_spanish_folding_catches_kids(self) -> None:
        # NFD ayrıştırılmış Türkçe harfler
        self.assertEqual(fold_turkish_text("C\u0327OCUK"), "cocuk")
        self.assertEqual(fold_turkish_text("I\u0307LKOKUL"), "ilkokul")
        self.assertTrue(is_kids_product("C\u0327OCUK MONT"))
        self.assertTrue(is_kids_product("I\u0307LKOKUL C\u0327ANTASI"))

        # İspanyolca terimler
        for sp_case in (
            {"title": "Camiseta Niño Algodón"},
            {"title": "Vestido Niña Verano"},
            {"title": "Pelele Bebé"},
            {"title": "Chaqueta Infantil"},
            {"title": "Basic Shirt", "url": "https://www.zara.com/tr/tr/nino/shirt-p1.html"},
            {"title": "Basic Dress", "category": "Moda Infantil / Vestidos"},
        ):
            with self.subTest(case=sp_case):
                self.assertTrue(is_kids_product(**sp_case))

    def test_mixed_kids_sizes_shoe_eu_range_and_unparenthesized_gs_ps_td(self) -> None:
        # Tek bir açık yaş/ay çocuk bedeni içeren karma liste
        self.assertTrue(is_kids_product("Tişört", sizes=["9-10 yaş", "11-12 yaş", "XS"]))
        self.assertTrue(is_kids_product("Tulum", sizes=["6-9M", "S"]))
        self.assertTrue(is_kids_product("Mont", sizes=["98-104 cm", "XS"]))

        # Ayakkabı EU çocuk aralığı (16-35)
        self.assertTrue(
            is_kids_product("Spor Ayakkabı", category_type="shoes", sizes=["28", "30", "32", "34"])
        )
        self.assertTrue(
            is_kids_product("Sneaker", category_type="shoes", sizes=["32", "34", "35"])
        )
        self.assertTrue(
            is_kids_product("Klasik Sneaker", sizes=["29", "30", "31"])
        )

        # Parantezsiz GS / PS / TD
        self.assertTrue(is_kids_product("Nike Air Force 1 GS"))
        self.assertTrue(is_kids_product("Nike Dunk Low PS"))
        self.assertTrue(is_kids_product("Puma RS-X TD Sneaker"))

        # Yetişkin yanlış-pozitif korumaları
        self.assertFalse(
            is_kids_product("Kadın Sneaker", category_type="shoes", sizes=["35", "36", "37", "38"])
        )
        self.assertFalse(
            is_kids_product("Kadın Pantolon", category_type="clothing", sizes=["32", "34", "36"])
        )
        self.assertFalse(
            is_kids_product("Erkek Denim Jean", category_type="clothing", sizes=["29/32", "30/32", "32/32"])
        )
        self.assertFalse(is_kids_product("Galatasaray GS Forma", gender="men"))
        self.assertFalse(is_kids_product("Standart STD Kemer", gender="men"))

    def test_turkish_inflected_standalone_kiz_query_params_and_detail_url(self) -> None:
        kids_cases = [
            {"title": "Çocuklara Özel Kapüşonlu Mont"},
            {"title": "Bebekler İçin Pamuklu Takım"},
            {"title": "Basic Elbise", "category": "Kız / Elbise"},
            {"title": "Basic Mont", "url": "https://www.zara.com/tr/tr/cocuklar/mont-p1.html"},
            {"title": "Basic Elbise", "url": "https://www.defacto.com.tr/kiz/elbise-123"},
            {"title": "Basic Tişört", "url": "https://www.mavi.com/p/123?gender=kids"},
            {"title": "Basic Tişört", "url": "https://www.mavi.com/p/123?section=cocuk"},
            # product_url temizken detail_url içinde çocuk sinyali
            {
                "title": "Basic Ceket",
                "url": "https://www.zara.com/tr/tr/p1.html",
                "detail_url": "https://www.zara.com/tr/tr/kids/detail-p1.json",
            },
            {
                "title": "Basic Ceket",
                "url": "https://www.mavi.com/p/123",
                "detail_url": "https://www.mavi.com/api/v1/products/123?gender=kids",
            },
        ]
        for case in kids_cases:
            with self.subTest(case=case):
                self.assertTrue(is_kids_product(**case))

        # Yetişkin URL query parametrelerinde yanlış-pozitif olmamalı
        self.assertFalse(
            is_kids_product(
                "Oversize Kazak",
                gender="women",
                url="https://www.mavi.com/kadin/kazak?color=bebek-mavisi&fit=boyfriend",
            )
        )

        # normalize_candidate ve normalize_gender da detail_url'yi denetlemeli
        cand = ProductCandidate(
            brand="zara",
            external_id="ZR-D-1",
            title="Basic Ceket",
            gender="men",
            product_url="https://www.zara.com/tr/tr/p1.html",
            detail_url="https://www.zara.com/tr/tr/kids/p1.json",
            current_price="900.00",
        )
        self.assertIsNone(normalize_candidate(cand))
        self.assertIsNone(
            normalize_gender("men", url=cand.product_url, detail_url=cand.detail_url)
        )

    def test_detail_enrichment_propagates_kids_metadata_across_adapters(self) -> None:
        registry = load_brand_registry()
        adapter_detail_cases: list[tuple[str, type[BaseScraper], dict[str, Any], dict[str, Any]]] = [
            (
                "mango",
                MangoScraper,
                {
                    "garments": [
                        {
                            "garmentId": "MG-K1",
                            "name": "Pamuklu Sweatshirt",
                            "price": {"salePrice": 500.0},
                        }
                    ]
                },
                {
                    "garment": {
                        "garmentId": "MG-K1",
                        "name": "Pamuklu Sweatshirt",
                        "gender": "kids",
                        "category": "Niño / Sudaderas",
                        "price": {"salePrice": 500.0},
                        "sizes": [{"label": "M", "available": True, "stock": 5}],
                    }
                },
            ),
            (
                "trendyolmilla",
                TrendyolMillaScraper,
                {
                    "result": {
                        "products": [
                            {
                                "id": "TM-K1",
                                "name": "Basic Elbise",
                                "price": {"discountedPrice": 400.0},
                            }
                        ]
                    }
                },
                {
                    "result": {
                        "id": "TM-K1",
                        "name": "Kız Çocuk Basic Elbise",
                        "categoryName": "Kız / Elbise",
                        "price": {"discountedPrice": 400.0},
                        "allVariants": [{"attributeValue": "M", "inStock": True, "quantity": 5}],
                    }
                },
            ),
            (
                "hm",
                HMScraper,
                {
                    "products": [
                        {
                            "articleCode": "HM-K1",
                            "title": "Pamuklu Tişört",
                            "price": "300.00",
                        }
                    ]
                },
                {
                    "availability": ["001"],
                    "fewPieceLeft": [],
                    "department": "Kids",
                    "sizes": [{"name": "M", "sizeCode": "001"}],
                },
            ),
            (
                "barcin",
                BarcinScraper,
                {
                    "products": [
                        {
                            "pk": "BC-K1",
                            "name": "Nike Air Force 1",
                            "price": "2200.00",
                        }
                    ]
                },
                {
                    "product": {
                        "pk": "BC-K1",
                        "name": "Nike Air Force 1 GS",
                        "price": "2200.00",
                        "variants": [{"size": "36", "in_stock": True, "stock": 4}],
                    }
                },
            ),
        ]

        for slug, cls, list_payload, detail_payload in adapter_detail_cases:
            with self.subTest(brand=slug):
                cfg = registry.get_brand(slug)
                state = {"list_sent": False}

                def handler(request: httpx.Request) -> httpx.Response:
                    url_str = str(request.url)
                    if any(k in url_str for k in ("MG-K1", "TM-K1", "HM-K1", "BC-K1")):
                        return httpx.Response(200, json=detail_payload)
                    if not state["list_sent"]:
                        state["list_sent"] = True
                        return httpx.Response(200, json=list_payload)
                    return httpx.Response(200, json={})

                dry = DryRunStorage()
                http = SafeHttpClient(cfg.allowed_domains, transport=httpx.MockTransport(handler), http2=False)
                scraper = cls(cfg, http_client=http)
                try:
                    res = scraper.run(dry, section="all")
                finally:
                    scraper.close()
                    http.close()

                # Detay aşamasında gelen çocuk sinyali 2. kontrolde yakalanıp elenmeli!
                self.assertEqual(res.run.scraped_count, 0)
                self.assertEqual(res.run.skipped_kids_count, 1)


class TestFix6SecretRedaction(unittest.TestCase):
    def test_sanitize_error_detail_masks_bearer_jwt_apikey_secret_and_vapid(self) -> None:
        jwt = ".".join(
            [
                "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
                "eyJyb2xlIjoic2VydmljZV9yb2xlIn0",
                "super_secret_sig_999",
            ]
        )
        exc = RuntimeError(
            f"HTTP 401 Authorization: Bearer {jwt} "
            f"apikey=sb_secret_key_12345 "
            f"vapid_private_key=MY_VAPID_PRIV_KEY "
            f"token=tok_xyz987 "
            f"https://user:pass@api.example.com/v1?secret=query_secret"
        )
        sanitized = sanitize_error_detail(exc)
        for leaked in (jwt, "super_secret_sig_999", "sb_secret_key_12345", "MY_VAPID_PRIV_KEY", "tok_xyz987", "user:pass", "query_secret"):
            self.assertNotIn(leaked, sanitized)

    def test_mask_endpoint_uses_hostname_and_strips_credentials(self) -> None:
        masked = mask_endpoint("https://user:supersecret@fcm.googleapis.com:443/fcm/send/tok123?k=v")
        self.assertEqual(masked, "https://fcm.googleapis.com/[REDACTED]")
        self.assertNotIn("user", masked)
        self.assertNotIn("supersecret", masked)
        self.assertNotIn("tok123", masked)

    def test_sanitize_log_text_masks_urls_and_secrets(self) -> None:
        jwt = ".".join(
            [
                "eyJhbGciOiJFUzI1NiJ9",
                "eyJzdWIiOiJtYWlsdG86dGVzdCJ9",
                "vapid_sig_secret",
            ]
        )
        raw = (
            f"Push failed endpoint=https://u:p@fcm.googleapis.com/fcm/send/secret_tok "
            f"Authorization: vapid t={jwt}, k=PUBLICKEY "
            f"apikey=sb_key_999"
        )
        cleaned = sanitize_log_text(raw)
        for leaked in ("u:p", "secret_tok", jwt, "vapid_sig_secret", "sb_key_999"):
            self.assertNotIn(leaked, cleaned)
        self.assertIn("https://fcm.googleapis.com/[REDACTED]", cleaned)


if __name__ == "__main__":
    unittest.main()
