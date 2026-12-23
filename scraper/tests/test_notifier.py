"""Faz 7 — `scraper/notifier.py` ağsız birim ve entegrasyon testleri.

Doğrulanan sözleşmeler:
- İki farklı tercihli aboneliğin aynı katalog/olay kümesinden kendi tercihlerine göre
  farklı bildirimler alması (`men+unisex`, `women+unisex`, beden, marka, `min_discount`).
- `(event_id, subscription_id)` benzersizliğiyle tekrar çalıştırmalarda 0 mükerrer bildirim.
- HTTP `404` / `410` yanıtlarında ölü aboneliklerin otomatik pasifleştirilmesi ve
  sağlıklı aboneliklerin korunması.
- Log ve JSON çıktılarında push `endpoint`/anahtar sızıntısı olmaması.
- Katalog (`products`) tablosuna 0 yazım ve tüm sorgularda 0 `select('*')`.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timezone
from decimal import Decimal
import io
import json
import logging
from pathlib import Path
import re
from types import SimpleNamespace
from typing import Any
import unittest
from unittest.mock import patch

from scraper.notifier import (
    InMemoryNotifierStorage,
    ProductSnapshot,
    PushSendResult,
    PushSubscription,
    PyWebPushSender,
    SupabaseNotifierStorage,
    VerifiedProductEvent,
    build_push_payload,
    expand_subscription_genders,
    mask_endpoint,
    match_event_to_subscription,
    notify_pending_events,
    run_cli,
)


class FakePushSender:
    """Deterministik bellek-içi Web Push gönderici."""

    def __init__(
        self,
        responses_by_sub_id: Mapping[str, PushSendResult] | None = None,
    ) -> None:
        self.responses_by_sub_id = dict(responses_by_sub_id or {})
        self.sent_calls: list[tuple[str, dict[str, Any]]] = []

    def send(
        self,
        subscription: PushSubscription,
        payload: Mapping[str, Any],
    ) -> PushSendResult:
        self.sent_calls.append((subscription.id, dict(payload)))
        return self.responses_by_sub_id.get(
            subscription.id,
            PushSendResult(ok=True, http_status=201),
        )


def _sample_catalog_and_events() -> tuple[
    dict[str, ProductSnapshot],
    list[VerifiedProductEvent],
]:
    t0 = datetime(2026, 12, 15, 10, 0, tzinfo=timezone.utc)
    products = {
        "prod-zara-men": ProductSnapshot(
            id="prod-zara-men",
            brand="zara",
            title="Zara Erkek Yün Ceket",
            gender="men",
            category_type="clothing",
            product_url="https://www.zara.com/tr/tr/erkek-ceket-p1001.html",
            current_price=Decimal("750.00"),
            in_stock_sizes=("M", "L"),
            critical_sizes=(),
            is_active=True,
        ),
        "prod-zara-unisex": ProductSnapshot(
            id="prod-zara-unisex",
            brand="zara",
            title="Zara Unisex Oversize Sweatshirt",
            gender="unisex",
            category_type="clothing",
            product_url="https://www.zara.com/tr/tr/unisex-sweatshirt-p1002.html",
            current_price=Decimal("800.00"),
            in_stock_sizes=("S", "L"),
            critical_sizes=(),
            is_active=True,
        ),
        "prod-mango-women": ProductSnapshot(
            id="prod-mango-women",
            brand="mango",
            title="Mango Kadın Trençkot",
            gender="women",
            category_type="clothing",
            product_url="https://shop.mango.com/tr/kadin/trenckot-p2001",
            current_price=Decimal("1700.00"),
            in_stock_sizes=("S", "M"),
            critical_sizes=(),
            is_active=True,
        ),
        "prod-adidas-shoe": ProductSnapshot(
            id="prod-adidas-shoe",
            brand="adidas_outlet",
            title="Adidas Ultraboost Outlet",
            gender="men",
            category_type="shoes",
            product_url="https://www.adidas.com.tr/tr/outlet/ultraboost-p3001",
            current_price=Decimal("2400.00"),
            in_stock_sizes=("42", "43"),
            critical_sizes=("42",),
            is_active=True,
        ),
        "prod-zara-men-xl-only": ProductSnapshot(
            id="prod-zara-men-xl-only",
            brand="zara",
            title="Zara Erkek Kaban (Yalnız XL)",
            gender="men",
            category_type="clothing",
            product_url="https://www.zara.com/tr/tr/erkek-kaban-p1003.html",
            current_price=Decimal("1400.00"),
            in_stock_sizes=("XL",),
            critical_sizes=(),
            is_active=True,
        ),
    }

    events = [
        VerifiedProductEvent(
            id="ev-1-zara-men-25",
            product_id="prod-zara-men",
            run_id="run-1",
            event_type="price_drop",
            brand="zara",
            gender="men",
            old_price=Decimal("1000.00"),
            new_price=Decimal("750.00"),
            discount_rate=Decimal("25.00"),
            dedupe_key="price_drop:zara:1001:750.00",
            created_at=t0,
        ),
        VerifiedProductEvent(
            id="ev-2-zara-unisex-20",
            product_id="prod-zara-unisex",
            run_id="run-1",
            event_type="price_drop",
            brand="zara",
            gender="unisex",
            old_price=Decimal("1000.00"),
            new_price=Decimal("800.00"),
            discount_rate=Decimal("20.00"),
            dedupe_key="price_drop:zara:1002:800.00",
            created_at=t0,
        ),
        VerifiedProductEvent(
            id="ev-3-mango-women-15",
            product_id="prod-mango-women",
            run_id="run-1",
            event_type="price_drop",
            brand="mango",
            gender="women",
            old_price=Decimal("2000.00"),
            new_price=Decimal("1700.00"),
            discount_rate=Decimal("15.00"),
            dedupe_key="price_drop:mango:2001:1700.00",
            created_at=t0,
        ),
        VerifiedProductEvent(
            id="ev-4-adidas-critical-42",
            product_id="prod-adidas-shoe",
            run_id="run-1",
            event_type="critical_stock",
            brand="adidas_outlet",
            gender="men",
            discount_rate=Decimal("0.00"),
            affected_sizes=("42",),
            dedupe_key="critical_stock:adidas_outlet:3001:42",
            created_at=t0,
        ),
        VerifiedProductEvent(
            id="ev-5-zara-men-15-low-disc",
            product_id="prod-zara-men",
            run_id="run-1",
            event_type="price_drop",
            brand="zara",
            gender="men",
            old_price=Decimal("1000.00"),
            new_price=Decimal("850.00"),
            discount_rate=Decimal("15.00"),
            dedupe_key="price_drop:zara:1001:850.00",
            created_at=t0,
        ),
        VerifiedProductEvent(
            id="ev-6-zara-men-30-xl-only",
            product_id="prod-zara-men-xl-only",
            run_id="run-1",
            event_type="price_drop",
            brand="zara",
            gender="men",
            old_price=Decimal("2000.00"),
            new_price=Decimal("1400.00"),
            discount_rate=Decimal("30.00"),
            dedupe_key="price_drop:zara:1003:1400.00",
            created_at=t0,
        ),
    ]
    return products, events


class TestNotifierMatchingAndDeduplication(unittest.TestCase):
    def test_expand_subscription_genders_rule(self) -> None:
        self.assertEqual(expand_subscription_genders(("men",)), frozenset({"men", "unisex"}))
        self.assertEqual(expand_subscription_genders(("women",)), frozenset({"women", "unisex"}))
        self.assertEqual(
            expand_subscription_genders(("men", "unisex")),
            frozenset({"men", "unisex"}),
        )
        self.assertEqual(
            expand_subscription_genders(("all",)),
            frozenset({"men", "women", "unisex"}),
        )
        self.assertEqual(
            expand_subscription_genders(()),
            frozenset({"men", "women", "unisex"}),
        )
        self.assertEqual(expand_subscription_genders(("unisex",)), frozenset({"unisex"}))

    def test_two_different_subscriptions_receive_tailored_notifications(self) -> None:
        products, events = _sample_catalog_and_events()

        sub_men = PushSubscription(
            id="sub-men-a",
            endpoint="https://fcm.googleapis.com/fcm/send/secret-token-men-a",
            p256dh="BOr_p256dh_key_men_a_1234567890",
            auth="auth_key_men_a",
            genders=("men",),
            sizes=("L", "EU 42"),
            brands=("zara", "adidas_outlet"),
            min_discount=20,
        )
        sub_women = PushSubscription(
            id="sub-women-b",
            endpoint="https://web.push.apple.com/secret-token-women-b",
            p256dh="BOr_p256dh_key_women_b_1234567890",
            auth="auth_key_women_b",
            genders=("women",),
            sizes=("S", "38"),
            brands=(),
            min_discount=10,
        )

        storage = InMemoryNotifierStorage(
            events=events,
            products=products,
            subscriptions=[sub_men, sub_women],
        )
        sender = FakePushSender()

        summary = notify_pending_events(storage, sender)

        by_sub: dict[str, list[str]] = {"sub-men-a": [], "sub-women-b": []}
        for sub_id, payload in sender.sent_calls:
            by_sub[sub_id].append(payload["event_id"])

        # Sub A (men + unisex, L/42, zara+adidas_outlet, >=20%):
        # ev-1 (zara men 25% L), ev-2 (zara unisex 20% L), ev-4 (adidas men critical 42)
        self.assertEqual(
            by_sub["sub-men-a"],
            ["ev-1-zara-men-25", "ev-2-zara-unisex-20", "ev-4-adidas-critical-42"],
        )
        # Sub B (women + unisex, S/38, tüm markalar, >=10%):
        # ev-2 (zara unisex 20% S), ev-3 (mango women 15% S)
        self.assertEqual(
            by_sub["sub-women-b"],
            ["ev-2-zara-unisex-20", "ev-3-mango-women-15"],
        )

        self.assertEqual(summary.sent_count, 5)
        self.assertEqual(summary.matched_pairs, 5)
        self.assertEqual(summary.already_delivered_skipped, 0)
        self.assertEqual(summary.failed_count, 0)
        self.assertEqual(summary.deactivated_count, 0)
        # Katalog (`products`) üzerinde 0 yazım garantisi
        self.assertEqual(storage.products_write_count, 0)

    def test_empty_sizes_and_event_type_toggles(self) -> None:
        products, events = _sample_catalog_and_events()
        sub_all_sizes_price_only = PushSubscription(
            id="sub-price-only",
            endpoint="https://updates.push.services.mozilla.com/wpush/v2/secret-moz-1",
            p256dh="p256dh_price_only",
            auth="auth_price_only",
            genders=("men", "women", "unisex"),
            sizes=(),
            brands=("adidas_outlet", "zara"),
            min_discount=25,
            notify_price_drop=True,
            notify_critical_stock=False,
        )

        # ev-6 has XL only and 30% -> matches because sizes=() means all sizes!
        matched_xl, sizes_xl = match_event_to_subscription(
            events[5], products["prod-zara-men-xl-only"], sub_all_sizes_price_only
        )
        self.assertTrue(matched_xl)
        self.assertEqual(sizes_xl, ("XL",))

        # ev-4 is critical_stock -> blocked because notify_critical_stock=False
        matched_crit, _ = match_event_to_subscription(
            events[3], products["prod-adidas-shoe"], sub_all_sizes_price_only
        )
        self.assertFalse(matched_crit)

    def test_rejects_inactive_product_and_invalid_events(self) -> None:
        inactive_product = ProductSnapshot(
            id="prod-inactive",
            brand="zara",
            title="Pasif Ürün",
            gender="men",
            category_type="clothing",
            product_url="https://www.zara.com/tr/tr/pasif",
            current_price=Decimal("500.00"),
            in_stock_sizes=("M",),
            is_active=False,
        )
        http_product = ProductSnapshot(
            id="prod-http",
            brand="zara",
            title="Güvensiz Link",
            gender="men",
            category_type="clothing",
            product_url="http://www.zara.com/tr/tr/unsafe",
            current_price=Decimal("500.00"),
            in_stock_sizes=("M",),
            is_active=True,
        )
        valid_event = VerifiedProductEvent(
            id="ev-ok",
            product_id="prod-inactive",
            event_type="price_drop",
            brand="zara",
            gender="men",
            old_price=Decimal("700.00"),
            new_price=Decimal("500.00"),
            discount_rate=Decimal("28.57"),
            dedupe_key="k1",
        )
        bogus_event = VerifiedProductEvent(
            id="ev-bad",
            product_id="prod-inactive",
            event_type="price_drop",
            brand="zara",
            gender="men",
            old_price=Decimal("500.00"),
            new_price=Decimal("500.00"),
            discount_rate=Decimal("0.00"),
            dedupe_key="k2",
        )
        sub = PushSubscription(
            id="sub-1",
            endpoint="https://fcm.googleapis.com/fcm/send/tok1",
            p256dh="k",
            auth="a",
        )

        self.assertEqual(match_event_to_subscription(valid_event, inactive_product, sub), (False, ()))
        self.assertEqual(match_event_to_subscription(valid_event, http_product, sub), (False, ()))
        self.assertEqual(match_event_to_subscription(bogus_event, inactive_product, sub), (False, ()))

    def test_rerunning_same_events_produces_zero_duplicate_notifications(self) -> None:
        products, events = _sample_catalog_and_events()
        sub = PushSubscription(
            id="sub-dedupe",
            endpoint="https://fcm.googleapis.com/fcm/send/secret-dedupe-token",
            p256dh="p256dh_dedupe",
            auth="auth_dedupe",
            genders=("men", "women", "unisex"),
            sizes=(),
            brands=(),
            min_discount=10,
        )
        storage = InMemoryNotifierStorage(
            events=events,
            products=products,
            subscriptions=[sub],
        )
        sender = FakePushSender()

        first = notify_pending_events(storage, sender)
        self.assertEqual(first.sent_count, 6)
        self.assertEqual(len(sender.sent_calls), 6)

        # 2. Normal tekrar çalıştırma: tüm olaylar notified_at işaretli -> 0 gönderim
        second = notify_pending_events(storage, sender)
        self.assertEqual(second.events_scanned, 0)
        self.assertEqual(second.sent_count, 0)
        self.assertEqual(len(sender.sent_calls), 6)

        # 3. Zorunlu yeniden oynatma (notified_at yazılmadan çökme senaryosu):
        #    notification_deliveries (event_id, subscription_id) benzersizliği
        #    sayesinde 0 mükerrer bildirim!
        replay = notify_pending_events(storage, sender, include_notified=True)
        self.assertEqual(replay.events_scanned, 6)
        self.assertEqual(replay.matched_pairs, 6)
        self.assertEqual(replay.already_delivered_skipped, 6)
        self.assertEqual(replay.sent_count, 0)
        self.assertEqual(len(sender.sent_calls), 6)

    def test_http_404_and_410_deactivate_dead_subscriptions_and_mask_logs(self) -> None:
        products, events = _sample_catalog_and_events()
        target_events = [events[0], events[1]]  # 2 zara men/unisex events

        secret_404 = "SUPER_SECRET_ENDPOINT_PATH_404_TOKEN"
        secret_410 = "SUPER_SECRET_ENDPOINT_PATH_410_TOKEN"
        secret_500 = "SUPER_SECRET_ENDPOINT_PATH_500_TOKEN"

        sub_404 = PushSubscription(
            id="sub-404",
            endpoint=f"https://fcm.googleapis.com/fcm/send/{secret_404}",
            p256dh="p256dh_404",
            auth="auth_404",
            genders=("men",),
            brands=("zara",),
        )
        sub_410 = PushSubscription(
            id="sub-410",
            endpoint=f"https://web.push.apple.com/{secret_410}",
            p256dh="p256dh_410",
            auth="auth_410",
            genders=("men",),
            brands=("zara",),
        )
        sub_500 = PushSubscription(
            id="sub-500",
            endpoint=f"https://updates.push.services.mozilla.com/wpush/v2/{secret_500}",
            p256dh="p256dh_500",
            auth="auth_500",
            genders=("men",),
            brands=("zara",),
        )
        sub_ok = PushSubscription(
            id="sub-ok",
            endpoint="https://fcm.googleapis.com/fcm/send/healthy-secret-token",
            p256dh="p256dh_ok",
            auth="auth_ok",
            genders=("men",),
            brands=("zara",),
        )

        storage = InMemoryNotifierStorage(
            events=target_events,
            products=products,
            subscriptions=[sub_404, sub_410, sub_500, sub_ok],
        )
        sender = FakePushSender(
            {
                "sub-404": PushSendResult(ok=False, http_status=404, error_code="HTTP_404"),
                "sub-410": PushSendResult(ok=False, http_status=410, error_code="HTTP_410"),
                "sub-500": PushSendResult(ok=False, http_status=503, error_code="HTTP_503"),
                "sub-ok": PushSendResult(ok=True, http_status=201),
            }
        )

        with self.assertLogs("indirim_radari.notifier", level=logging.INFO) as captured:
            summary = notify_pending_events(storage, sender)

        # 404 ve 410 otomatik pasifleştirilir
        self.assertFalse(storage.subscriptions["sub-404"].is_active)
        self.assertEqual(storage.deactivated_reasons["sub-404"], "http_404")
        self.assertFalse(storage.subscriptions["sub-410"].is_active)
        self.assertEqual(storage.deactivated_reasons["sub-410"], "http_410")

        # 503 geçici hata ve sağlıklı abonelik aktif kalır
        self.assertTrue(storage.subscriptions["sub-500"].is_active)
        self.assertTrue(storage.subscriptions["sub-ok"].is_active)

        # İlk olayda pasifleştirilen 404/410 abonelikler 2. olayda tekrar çağrılmaz!
        sub_call_counts: dict[str, int] = {}
        for sub_id, _ in sender.sent_calls:
            sub_call_counts[sub_id] = sub_call_counts.get(sub_id, 0) + 1
        self.assertEqual(sub_call_counts["sub-404"], 1)
        self.assertEqual(sub_call_counts["sub-410"], 1)
        self.assertEqual(sub_call_counts["sub-500"], 2)
        self.assertEqual(sub_call_counts["sub-ok"], 2)

        self.assertEqual(summary.deactivated_count, 2)
        self.assertEqual(set(summary.deactivated_subscription_ids), {"sub-404", "sub-410"})
        self.assertEqual(summary.sent_count, 2)
        self.assertEqual(summary.failed_count, 2)

        # Loglarda ham endpoint yolu/belirteci kesinlikle görünmemeli
        joined_logs = "\n".join(captured.output)
        self.assertNotIn(secret_404, joined_logs)
        self.assertNotIn(secret_410, joined_logs)
        self.assertNotIn(secret_500, joined_logs)
        self.assertIn("https://fcm.googleapis.com/[REDACTED]", joined_logs)
        self.assertIn("https://web.push.apple.com/[REDACTED]", joined_logs)

    def test_dry_run_makes_zero_writes_and_zero_pushes(self) -> None:
        products, events = _sample_catalog_and_events()
        sub = PushSubscription(
            id="sub-dry",
            endpoint="https://fcm.googleapis.com/fcm/send/secret-dry-run-token",
            p256dh="p256dh_dry",
            auth="auth_dry",
            genders=("men",),
            brands=("zara",),
        )
        storage = InMemoryNotifierStorage(
            events=events[:2],
            products=products,
            subscriptions=[sub],
        )
        sender = FakePushSender()

        buf = io.StringIO()
        with patch("sys.stdout", buf):
            exit_code, summary = run_cli(["--dry-run", "--json"], storage=storage, sender=sender)

        self.assertEqual(exit_code, 0)
        self.assertTrue(summary.dry_run)
        self.assertEqual(summary.matched_pairs, 2)
        self.assertEqual(summary.sent_count, 0)
        self.assertEqual(len(sender.sent_calls), 0)
        self.assertEqual(storage.db_write_count, 0)
        self.assertEqual(storage.products_write_count, 0)

        parsed_out = json.loads(buf.getvalue())
        self.assertEqual(parsed_out["matched_pairs"], 2)
        self.assertNotIn("secret-dry-run-token", buf.getvalue())

    def test_build_push_payload_format_and_url_safety(self) -> None:
        products, events = _sample_catalog_and_events()
        payload = build_push_payload(
            events[0],
            products["prod-zara-men"],
            ("L",),
            brand_display_name="Zara",
        )
        self.assertEqual(payload["type"], "price_drop")
        self.assertEqual(payload["brand"], "zara")
        self.assertEqual(payload["event_id"], "ev-1-zara-men-25")
        self.assertTrue(payload["url"].startswith("https://"))
        self.assertIn("%25", payload["title"])
        self.assertIn("Beden: L", payload["body"])

        self.assertEqual(
            mask_endpoint("https://fcm.googleapis.com/fcm/send/abc123?foo=bar"),
            "https://fcm.googleapis.com/[REDACTED]",
        )
        self.assertEqual(mask_endpoint(""), "[REDACTED_ENDPOINT]")

    def test_pywebpush_sender_maps_410_without_leaking_secrets(self) -> None:
        from pywebpush import WebPushException

        sub = PushSubscription(
            id="sub-wp",
            endpoint="https://web.push.apple.com/secret-token-xyz",
            p256dh="p256dh_val",
            auth="auth_val",
        )
        sender = PyWebPushSender(
            vapid_private_key="fake-private-key-not-logged",
            vapid_claims_sub="mailto:alerts@example.com",
            dns_resolver=lambda _host: ["17.188.178.203"],
        )

        fake_resp = SimpleNamespace(status_code=410, text="Gone")
        exc = WebPushException("Push failed", response=fake_resp)

        with patch("pywebpush.webpush", side_effect=exc):
            result = sender.send(sub, {"title": "Test", "body": "Body", "url": "/"})

        self.assertFalse(result.ok)
        self.assertEqual(result.http_status, 410)
        self.assertEqual(result.error_code, "HTTP_410")


class _SpyQuery:
    def __init__(self, table_name: str, log: list[tuple[str, str, Any]], data: list[dict[str, Any]]) -> None:
        self._table_name = table_name
        self._log = log
        self._data = data

    def select(self, columns: str) -> "_SpyQuery":
        self._log.append((self._table_name, "select", columns))
        return self

    def insert(self, payload: Any) -> "_SpyQuery":
        self._log.append((self._table_name, "insert", payload))
        return self

    def upsert(self, payload: Any, **kwargs: Any) -> "_SpyQuery":
        self._log.append((self._table_name, "upsert", payload))
        return self

    def update(self, payload: Any) -> "_SpyQuery":
        self._log.append((self._table_name, "update", payload))
        return self

    def delete(self) -> "_SpyQuery":
        self._log.append((self._table_name, "delete", None))
        return self

    def eq(self, *_args: Any, **_kwargs: Any) -> "_SpyQuery":
        return self

    def is_(self, *_args: Any, **_kwargs: Any) -> "_SpyQuery":
        return self

    def in_(self, *_args: Any, **_kwargs: Any) -> "_SpyQuery":
        return self

    def order(self, *_args: Any, **_kwargs: Any) -> "_SpyQuery":
        return self

    def limit(self, *_args: Any, **_kwargs: Any) -> "_SpyQuery":
        return self

    def range(self, *_args: Any, **_kwargs: Any) -> "_SpyQuery":
        return self

    def execute(self) -> SimpleNamespace:
        return SimpleNamespace(data=self._data)


class _SpySupabaseClient:
    def __init__(self, table_data: dict[str, list[dict[str, Any]]]) -> None:
        self.table_data = table_data
        self.calls: list[tuple[str, str, Any]] = []

    def table(self, name: str) -> _SpyQuery:
        return _SpyQuery(name, self.calls, self.table_data.get(name, []))


class TestNotifierSupabaseSafetyInvariants(unittest.TestCase):
    def test_supabase_storage_never_uses_select_star_and_never_writes_products(self) -> None:
        spy_client = _SpySupabaseClient(
            {
                "product_events": [
                    {
                        "id": "ev-supa-1",
                        "product_id": "prod-supa-1",
                        "run_id": "run-supa-1",
                        "event_type": "price_drop",
                        "brand": "zara",
                        "gender": "men",
                        "old_price": "1000.00",
                        "new_price": "700.00",
                        "discount_rate": "30.00",
                        "affected_sizes": [],
                        "dedupe_key": "price_drop:zara:1:700.00",
                        "notified_at": None,
                        "created_at": "2026-12-15T10:00:00+00:00",
                    }
                ],
                "products": [
                    {
                        "id": "prod-supa-1",
                        "brand": "zara",
                        "title": "Zara Ceket",
                        "gender": "men",
                        "category_type": "clothing",
                        "product_url": "https://www.zara.com/tr/tr/ceket",
                        "image_url": None,
                        "currency": "TRY",
                        "current_price": "700.00",
                        "in_stock_sizes": ["L"],
                        "critical_sizes": [],
                        "is_active": True,
                    }
                ],
                "push_subscriptions": [
                    {
                        "id": "sub-supa-1",
                        "endpoint": "https://fcm.googleapis.com/fcm/send/supa-token",
                        "p256dh": "p256dh_supa",
                        "auth": "auth_supa",
                        "genders": ["men"],
                        "sizes": ["L"],
                        "brands": ["zara"],
                        "min_discount": 20,
                        "notify_price_drop": True,
                        "notify_critical_stock": True,
                        "is_active": True,
                    }
                ],
                "notification_deliveries": [{"event_id": "other", "subscription_id": "other"}],
            }
        )
        storage = SupabaseNotifierStorage(client=spy_client)
        sender = FakePushSender()

        summary = notify_pending_events(storage, sender)
        self.assertEqual(summary.sent_count, 1)

        # 1. Hiçbir sorguda select('*') kullanılmamalı
        for table_name, op, arg in spy_client.calls:
            if op == "select":
                self.assertNotIn("*", str(arg), f"{table_name} select('*') yasaktır!")
            # 2. `products` tablosunda ASLA yazım yapılmamalı
            if table_name == "products":
                self.assertEqual(op, "select", f"products tablosuna yazım yasaktır: {op}")

    def test_notifier_source_contains_no_select_star(self) -> None:
        notifier_path = Path(__file__).resolve().parent.parent / "notifier.py"
        content = notifier_path.read_text(encoding="utf-8")
        # Kod satırlarında .select('*') veya .select("*") olmamalı
        code_lines = [
            line for line in content.splitlines()
            if not line.lstrip().startswith("#")
        ]
        code_text = "\n".join(code_lines)
        self.assertIsNone(re.search(r"\.select\(\s*['\"]\*['\"]\s*\)", code_text))

    def test_category_aware_sizes_half_shoes_outerwear_and_pants_waist(self) -> None:
        sub = PushSubscription(
            id="sub-categorized",
            endpoint="https://fcm.googleapis.com/fcm/send/categorized-token",
            p256dh="p256dh_cat",
            auth="auth_cat",
            genders=("men",),
            sizes=("M", "50", "34", "42", "42.5"),
            clothing_sizes=("M",),
            outerwear_sizes=("50",),
            pants_sizes=("34", "42"),
            shoe_sizes=("42,5",),
            brands=(),
            min_discount=15,
        )

        # 1. Buçuklu ayakkabı: 42,5 ve 42 1/2 -> 42.5 ile eşleşmeli
        shoe_comma = ProductSnapshot(
            id="p-shoe-comma",
            brand="sneaksup",
            title="Nike Dunk Sneaker",
            gender="men",
            category_type="shoes",
            product_url="https://www.sneaksup.com/dunk",
            current_price=Decimal("3000.00"),
            in_stock_sizes=("42,5",),
        )
        shoe_frac = ProductSnapshot(
            id="p-shoe-frac",
            brand="barcin",
            title="Adidas Samba Sneaker",
            gender="men",
            category_type="shoes",
            product_url="https://www.barcin.com/samba",
            current_price=Decimal("2800.00"),
            in_stock_sizes=("42 1/2",),
        )
        # 2. 42 ayakkabı, 42 pantolon ile KARIŞMAMALI (shoe_sizes yalnızca 42.5)
        shoe_42 = ProductSnapshot(
            id="p-shoe-42",
            brand="barcin",
            title="New Balance Koşu Ayakkabısı",
            gender="men",
            category_type="shoes",
            product_url="https://www.barcin.com/nb42",
            current_price=Decimal("2900.00"),
            in_stock_sizes=("42",),
        )
        # 3. Kaban EU 50 -> outerwear_sizes=("50",) ile eşleşmeli, Kaban M eşleşmemeli
        coat_50 = ProductSnapshot(
            id="p-coat-50",
            brand="massimodutti",
            title="Yün Kaşe Kaban",
            gender="men",
            category_type="clothing",
            product_url="https://www.massimodutti.com/tr/kaban-50",
            current_price=Decimal("5000.00"),
            in_stock_sizes=("EU 50",),
        )
        coat_m = ProductSnapshot(
            id="p-coat-m",
            brand="massimodutti",
            title="Yün Kaşe Kaban M",
            gender="men",
            category_type="clothing",
            product_url="https://www.massimodutti.com/tr/kaban-m",
            current_price=Decimal("5000.00"),
            in_stock_sizes=("M",),
        )
        # 4. Pantolon 34/32 -> bel 34 ile eşleşmeli; 32/34 eşleşmemeli
        jean_34_32 = ProductSnapshot(
            id="p-jean-34-32",
            brand="mavi",
            title="Slim Fit Jean Pantolon",
            gender="men",
            category_type="clothing",
            product_url="https://www.mavi.com/jean-34-32",
            current_price=Decimal("1200.00"),
            in_stock_sizes=("34/32",),
        )
        jean_32_34 = ProductSnapshot(
            id="p-jean-32-34",
            brand="mavi",
            title="Slim Fit Jean Pantolon 32/34",
            gender="men",
            category_type="clothing",
            product_url="https://www.mavi.com/jean-32-34",
            current_price=Decimal("1200.00"),
            in_stock_sizes=("32/34",),
        )
        pants_42 = ProductSnapshot(
            id="p-pants-42",
            brand="zara",
            title="Kumaş Pantolon",
            gender="men",
            category_type="clothing",
            product_url="https://www.zara.com/tr/pantolon-42",
            current_price=Decimal("1400.00"),
            in_stock_sizes=("42",),
        )

        def make_ev(prod: ProductSnapshot) -> VerifiedProductEvent:
            return VerifiedProductEvent(
                id=f"ev-{prod.id}",
                product_id=prod.id,
                event_type="price_drop",
                brand=prod.brand,
                gender=prod.gender,
                old_price=prod.current_price + Decimal("500.00"),
                new_price=prod.current_price,
                discount_rate=Decimal("20.00"),
                dedupe_key=f"dedupe:{prod.id}",
            )

        self.assertEqual(match_event_to_subscription(make_ev(shoe_comma), shoe_comma, sub), (True, ("42.5",)))
        self.assertEqual(match_event_to_subscription(make_ev(shoe_frac), shoe_frac, sub), (True, ("42.5",)))
        self.assertEqual(match_event_to_subscription(make_ev(shoe_42), shoe_42, sub), (False, ()))
        self.assertEqual(match_event_to_subscription(make_ev(coat_50), coat_50, sub), (True, ("50",)))
        self.assertEqual(match_event_to_subscription(make_ev(coat_m), coat_m, sub), (False, ()))
        self.assertEqual(match_event_to_subscription(make_ev(jean_34_32), jean_34_32, sub), (True, ("34/32",)))
        self.assertEqual(match_event_to_subscription(make_ev(jean_32_34), jean_32_34, sub), (False, ()))
        self.assertEqual(match_event_to_subscription(make_ev(pants_42), pants_42, sub), (True, ("42",)))


if __name__ == "__main__":
    unittest.main()
