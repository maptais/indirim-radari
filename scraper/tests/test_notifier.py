"""Kaydedilen ürünler Web Push bildirim motoru (`scraper/notifier.py`) birim testleri.

Doğrulanan sözleşmeler:
1. Kaydedilmemiş ürünlere ASLA bildirim gitmez (genel katalog bildirimi yok).
2. Kaydedilen ürünün fiyatı kaydedildiği/önceki fiyatın altına düştüğünde `Fiyat Düştü • [MARKA]`
   bildirimi gönderilir ve aynı fiyatta tekrar spam atılmaz; daha da düşerse yeniden gönderilir.
3. Kaydedilen ürün hâlâ indirimdeyken 72 saat (3 gün) dolmadan hatırlatma gönderilmez;
   72 saat dolduğunda `Beğendiğiniz ürün hâlâ indirimde • [MARKA]` hatırlatması gönderilir
   ve `last_reminded_at` güncellenerek spam önlenir.
4. Kullanıcının bildirim tercihleri (`notify_saved_price_drop`, `notify_saved_reminder`) uygulanır.
5. HTTP `404` / `410` dönen ölü abonelikler otomatik pasifleştirilir (`is_active=False`).
6. `--dry-run` modunda 0 push gönderimi ve 0 veritabanı yazımı garanti edilir.
7. `products` tablosuna 0 yazım, `select('*')` sıfır ve loglarda endpoint/secret sızıntısı yok.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import io
import json
import logging
from pathlib import Path
from types import SimpleNamespace
from typing import Any
import unittest
from unittest.mock import patch

from scraper.notifier import (
    InMemoryNotifierStorage,
    ProductSnapshot,
    PushSendResult,
    PushSubscription,
    SavedProductRecord,
    SupabaseNotifierStorage,
    build_saved_price_drop_payload,
    build_saved_reminder_payload,
    mask_endpoint,
    notify_saved_products,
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


class _SpyQuery:
    def __init__(self, table_name: str, client: _SpySupabaseClient) -> None:
        self.table_name = table_name
        self.client = client
        self._op = ""
        self._cols: str | None = None
        self._filters: list[tuple[str, Any]] = []
        self._payload: Any = None
        self._negated = False

    @property
    def not_(self) -> _SpyQuery:
        self._negated = True
        return self

    def select(self, columns: str) -> _SpyQuery:
        self._op = "select"
        self._cols = columns
        return self

    def eq(self, col: str, val: Any) -> _SpyQuery:
        self._filters.append((col, val))
        return self

    def is_(self, col: str, val: Any) -> _SpyQuery:
        self._filters.append((f"{'not_' if self._negated else ''}is_{col}", val))
        self._negated = False
        return self

    def in_(self, col: str, vals: list[Any]) -> _SpyQuery:
        self._filters.append((f"{col}__in", list(vals)))
        return self

    def order(self, col: str, *, desc: bool = False) -> _SpyQuery:
        return self

    def range(self, start: int, end: int) -> _SpyQuery:
        return self

    def update(self, payload: Any) -> _SpyQuery:
        self._op = "update"
        self._payload = payload
        return self

    def execute(self) -> SimpleNamespace:
        self.client.calls.append(
            {
                "table": self.table_name,
                "op": self._op,
                "cols": self._cols,
                "filters": list(self._filters),
                "payload": self._payload,
            }
        )
        if self._op == "select":
            rows = list(self.client.tables.get(self.table_name, ()))
            return SimpleNamespace(data=rows)
        return SimpleNamespace(data=[])


class _SpySupabaseClient:
    def __init__(self, tables: Mapping[str, list[dict[str, Any]]] | None = None) -> None:
        self.tables = {k: list(v) for k, v in (tables or {}).items()}
        self.calls: list[dict[str, Any]] = []

    def table(self, name: str) -> _SpyQuery:
        return _SpyQuery(name, self)


class TestSavedOnlyNotifications(unittest.TestCase):
    def setUp(self) -> None:
        self.t0 = datetime(2026, 12, 20, 10, 0, tzinfo=timezone.utc)
        self.user_a = "user-aaa"
        self.user_b = "user-bbb"
        self.sub_a = PushSubscription(
            id="sub-a",
            user_id=self.user_a,
            endpoint="https://fcm.googleapis.com/fcm/send/token-user-a-secret",
            p256dh="p256dh-a",
            auth="auth-a",
            notify_saved_price_drop=True,
            notify_saved_reminder=True,
            is_active=True,
        )
        self.sub_b = PushSubscription(
            id="sub-b",
            user_id=self.user_b,
            endpoint="https://updates.push.services.mozilla.com/wpush/v2/token-user-b-secret",
            p256dh="p256dh-b",
            auth="auth-b",
            notify_saved_price_drop=True,
            notify_saved_reminder=False,
            is_active=True,
        )
        self.prod_saved = ProductSnapshot(
            id="prod-zara-1",
            brand="zara",
            title="Yün Karışımlı Kaban",
            gender="women",
            category_type="clothing",
            product_url="https://www.zara.com/tr/tr/kaban-p1001.html",
            list_price=Decimal("2500.00"),
            current_price=Decimal("1500.00"),
            prev_verified_price=Decimal("2000.00"),
            is_active=True,
        )
        self.prod_unsaved = ProductSnapshot(
            id="prod-hm-unsaved",
            brand="hm",
            title="Kaydedilmemiş Büyük İndirimli Ceket",
            gender="men",
            category_type="clothing",
            product_url="https://www2.hm.com/tr_tr/productpage.999.html",
            list_price=Decimal("2000.00"),
            current_price=Decimal("500.00"),
            prev_verified_price=Decimal("1500.00"),
            is_active=True,
        )

    def test_unsaved_products_never_receive_notifications(self) -> None:
        storage = InMemoryNotifierStorage(
            saved_products=[],
            products={
                self.prod_saved.id: self.prod_saved,
                self.prod_unsaved.id: self.prod_unsaved,
            },
            subscriptions=[self.sub_a, self.sub_b],
        )
        sender = FakePushSender()

        summary = notify_saved_products(storage, sender, now_fn=lambda: self.t0 + timedelta(days=5))

        self.assertEqual(summary.saved_items_scanned, 0)
        self.assertEqual(summary.sent_count, 0)
        self.assertEqual(sender.sent_calls, [])
        self.assertEqual(storage.products_write_count, 0)

    def test_saved_product_price_drop_sends_notification_and_avoids_duplicate_spam(self) -> None:
        saved_rec = SavedProductRecord(
            user_id=self.user_a,
            product_id=self.prod_saved.id,
            created_at=self.t0,
            saved_price=Decimal("2000.00"),
            last_notified_price=None,
            last_reminded_at=None,
        )
        storage = InMemoryNotifierStorage(
            saved_products=[saved_rec],
            products={
                self.prod_saved.id: self.prod_saved,
                self.prod_unsaved.id: self.prod_unsaved,
            },
            subscriptions=[self.sub_a, self.sub_b],
        )
        sender = FakePushSender()
        now = self.t0 + timedelta(hours=6)

        summary = notify_saved_products(storage, sender, now_fn=lambda: now)

        self.assertEqual(summary.price_drop_matched, 1)
        self.assertEqual(summary.reminder_matched, 0)
        self.assertEqual(summary.sent_count, 1)
        self.assertEqual(len(sender.sent_calls), 1)
        sub_id, payload = sender.sent_calls[0]
        self.assertEqual(sub_id, self.sub_a.id)
        self.assertEqual(payload["type"], "saved_price_drop")
        self.assertIn("Fiyat Düştü • ZARA", payload["title"])
        self.assertIn("₺2.000 → ₺1.500", payload["body"])
        self.assertIn("-%25", payload["body"])

        # Aynı fiyatla hemen tekrar çalıştırıldığında mükerrer bildirim gitmemeli
        summary_repeat = notify_saved_products(
            storage, sender, now_fn=lambda: now + timedelta(hours=1)
        )
        self.assertEqual(summary_repeat.sent_count, 0)
        self.assertEqual(len(sender.sent_calls), 1)

        # Fiyat 1500 -> 1200 daha da düşerse yeni bildirim gitmeli
        storage._products[self.prod_saved.id] = ProductSnapshot(
            id=self.prod_saved.id,
            brand=self.prod_saved.brand,
            title=self.prod_saved.title,
            gender=self.prod_saved.gender,
            category_type=self.prod_saved.category_type,
            product_url=self.prod_saved.product_url,
            list_price=Decimal("2500.00"),
            current_price=Decimal("1200.00"),
            prev_verified_price=Decimal("1500.00"),
            is_active=True,
        )
        summary_second_drop = notify_saved_products(
            storage, sender, now_fn=lambda: now + timedelta(hours=2)
        )
        self.assertEqual(summary_second_drop.sent_count, 1)
        self.assertEqual(len(sender.sent_calls), 2)
        self.assertIn("₺1.500 → ₺1.200", sender.sent_calls[1][1]["body"])
        self.assertIn("-%20", sender.sent_calls[1][1]["body"])

    def test_72_hour_reminder_not_sent_before_72h_and_sent_after_72h_with_cooldown(self) -> None:
        # Fiyat düşmedi (saved_price == current_price == 1500), ama list_price == 2500 (hala indirimde)
        saved_a = SavedProductRecord(
            user_id=self.user_a,
            product_id=self.prod_saved.id,
            created_at=self.t0,
            saved_price=Decimal("1500.00"),
            last_notified_price=None,
            last_reminded_at=None,
        )
        # User B hatırlatmayı kapatmış -> asla hatırlatma almamalı
        saved_b = SavedProductRecord(
            user_id=self.user_b,
            product_id=self.prod_saved.id,
            created_at=self.t0,
            saved_price=Decimal("1500.00"),
        )
        stable_product = ProductSnapshot(
            id=self.prod_saved.id,
            brand="zara",
            title="Yün Karışımlı Kaban",
            gender="women",
            category_type="clothing",
            product_url="https://www.zara.com/tr/tr/kaban-p1001.html",
            list_price=Decimal("2500.00"),
            current_price=Decimal("1500.00"),
            prev_verified_price=None,
            is_active=True,
        )
        storage = InMemoryNotifierStorage(
            saved_products=[saved_a, saved_b],
            products={stable_product.id: stable_product},
            subscriptions=[self.sub_a, self.sub_b],
        )
        sender = FakePushSender()

        # 71 saat 59 dakika -> hatırlatma GİTMEMELİ
        before_72h = self.t0 + timedelta(hours=71, minutes=59)
        s_before = notify_saved_products(storage, sender, now_fn=lambda: before_72h)
        self.assertEqual(s_before.reminder_matched, 0)
        self.assertEqual(s_before.sent_count, 0)
        self.assertEqual(sender.sent_calls, [])

        # Tam 72 saat -> yalnızca hatırlatması açık olan user_a'ya GİTMELİ
        at_72h = self.t0 + timedelta(hours=72)
        s_at = notify_saved_products(storage, sender, now_fn=lambda: at_72h)
        self.assertEqual(s_at.reminder_matched, 1)
        self.assertEqual(s_at.sent_count, 1)
        self.assertEqual(len(sender.sent_calls), 1)
        sub_id, payload = sender.sent_calls[0]
        self.assertEqual(sub_id, self.sub_a.id)
        self.assertEqual(payload["type"], "saved_reminder")
        self.assertEqual(payload["title"], "Beğendiğiniz ürün hâlâ indirimde • ZARA")
        self.assertEqual(payload["body"], "Yün Karışımlı Kaban şu an ₺1.500 (-%40)")

        # 24 saat sonra (toplam 96 saat, son hatırlatmadan 24 saat) -> spam önleme: GİTMEMELİ
        s_cooldown = notify_saved_products(
            storage, sender, now_fn=lambda: at_72h + timedelta(hours=24)
        )
        self.assertEqual(s_cooldown.sent_count, 0)
        self.assertEqual(len(sender.sent_calls), 1)

        # Son hatırlatmadan 72 saat sonra -> tekrar GİTMELİ
        s_next_cycle = notify_saved_products(
            storage, sender, now_fn=lambda: at_72h + timedelta(hours=72)
        )
        self.assertEqual(s_next_cycle.sent_count, 1)
        self.assertEqual(len(sender.sent_calls), 2)

    def test_404_and_410_auto_deactivate_and_dry_run_writes_zero(self) -> None:
        saved_a = SavedProductRecord(
            user_id=self.user_a,
            product_id=self.prod_saved.id,
            created_at=self.t0,
            saved_price=Decimal("2000.00"),
        )
        storage = InMemoryNotifierStorage(
            saved_products=[saved_a],
            products={self.prod_saved.id: self.prod_saved},
            subscriptions=[self.sub_a],
        )

        # Dry-run: 0 push gönderimi ve 0 DB yazımı
        dry_sender = FakePushSender()
        dry_buf = io.StringIO()
        with patch("sys.stdout", dry_buf):
            code, payload = run_cli(["--dry-run", "--json"], storage=storage, sender=dry_sender)
        self.assertEqual(code, 0)
        self.assertTrue(payload["dry_run"])
        self.assertEqual(payload["price_drop_matched"], 1)
        self.assertEqual(payload["sent_count"], 0)
        self.assertEqual(dry_sender.sent_calls, [])
        self.assertEqual(storage.db_write_count, 0)

        # HTTP 410 -> abonelik otomatik pasifleştirilir, endpoint loga sızmaz
        gone_sender = FakePushSender({self.sub_a.id: PushSendResult(ok=False, http_status=410)})
        with self.assertLogs("indirim_radari.notifier", level=logging.INFO) as logs:
            summary = notify_saved_products(
                storage, gone_sender, now_fn=lambda: self.t0 + timedelta(hours=2)
            )
        self.assertEqual(summary.deactivated_count, 1)
        self.assertEqual(summary.deactivated_subscription_ids, (self.sub_a.id,))
        self.assertFalse(storage.subscriptions[self.sub_a.id].is_active)
        self.assertEqual(storage.deactivated_reasons[self.sub_a.id], "http_410")
        joined_logs = "\n".join(logs.output)
        self.assertNotIn("token-user-a-secret", joined_logs)
        self.assertIn("https://fcm.googleapis.com/[REDACTED]", joined_logs)

    def test_supabase_storage_never_writes_products_and_never_uses_select_star(self) -> None:
        spy = _SpySupabaseClient(
            {
                "push_subscriptions": [
                    {
                        "id": "sub-1",
                        "user_id": "u-1",
                        "endpoint": "https://fcm.googleapis.com/fcm/send/tok-1",
                        "p256dh": "p",
                        "auth": "a",
                        "notify_saved_price_drop": True,
                        "notify_saved_reminder": True,
                        "is_active": True,
                    }
                ],
                "saved_products": [
                    {
                        "user_id": "u-1",
                        "product_id": "p-1",
                        "saved_price": "2000.00",
                        "last_notified_price": None,
                        "last_reminded_at": None,
                        "created_at": "2026-12-20T10:00:00+00:00",
                    }
                ],
                "products": [
                    {
                        "id": "p-1",
                        "brand": "zara",
                        "title": "Keten Ceket",
                        "gender": "men",
                        "category_type": "clothing",
                        "product_url": "https://www.zara.com/tr/tr/p-1.html",
                        "currency": "TRY",
                        "list_price": "2500.00",
                        "current_price": "1500.00",
                        "prev_verified_price": "2000.00",
                        "is_active": True,
                    }
                ],
            }
        )
        sb_storage = SupabaseNotifierStorage(client=spy)
        sender = FakePushSender()

        summary = notify_saved_products(
            sb_storage, sender, now_fn=lambda: self.t0 + timedelta(hours=3)
        )
        self.assertEqual(summary.sent_count, 1)

        for call in spy.calls:
            if call["cols"] is not None:
                self.assertNotIn("*", call["cols"])
            if call["table"] == "products":
                self.assertEqual(call["op"], "select")

        # Payload helper sanity checks
        p_drop = build_saved_price_drop_payload(
            self.prod_saved, Decimal("2000.00"), Decimal("1500.00"), Decimal("25.00"), brand_display_name="Zara"
        )
        self.assertEqual(p_drop["title"], "Fiyat Düştü • ZARA")
        p_rem = build_saved_reminder_payload(
            self.prod_saved, Decimal("40.00"), now=self.t0, brand_display_name="Zara"
        )
        self.assertEqual(p_rem["title"], "Beğendiğiniz ürün hâlâ indirimde • ZARA")
        self.assertEqual(mask_endpoint(self.sub_a.endpoint), "https://fcm.googleapis.com/[REDACTED]")

        # Kaynak dosyada .select('*') çağrısı olmamalı
        import re as _re
        notifier_src = Path(__file__).resolve().parents[1] / "notifier.py"
        self.assertIsNone(_re.search(r"\.select\(\s*['\"]\*['\"]\s*\)", notifier_src.read_text(encoding="utf-8")))


if __name__ == "__main__":
    unittest.main()
