"""CLI (--dry-run, --fixture, --group, --brand) ve toplu SupabaseStorage testleri."""

from __future__ import annotations

from collections.abc import Iterable
from contextlib import redirect_stdout
from datetime import datetime, timezone
from decimal import Decimal
import io
import json
from pathlib import Path
import unittest
from typing import Any

from scraper.base import BaseScraper
from scraper.main import run_cli
from scraper.models import (
    ProductCandidate,
    ProductEventRecord,
    ProductUpsertRecord,
    ScrapeRunRecord,
    SizeStock,
)
from scraper.storage import DryRunStorage, EXISTING_PRODUCT_COLUMNS, SupabaseStorage

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "faz3_sample_fixture.json"


class _FailingScraper(BaseScraper):
    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        raise RuntimeError("Simüle edilen ağ hatası https://www.zara.com/api?token=secret123")


class _HealthyScraper(BaseScraper):
    def fetch_listing_candidates(self, section: str = "all") -> Iterable[ProductCandidate]:
        yield ProductCandidate(
            brand=self.brand_config.slug,
            external_id="OK-1",
            title="Sağlıklı Ürün",
            gender="men",
            product_url=f"https://{self.brand_config.allowed_domains[0]}/ok-1",
            list_price="699.00",
            current_price="450.00",
            sizes=[{"size": "M", "status": "in_stock", "qty": 4}],
        )


class _FakeExecuteResponse:
    def __init__(self, data: list[dict[str, Any]]) -> None:
        self.data = data


class _FakeTableQuery:
    def __init__(
        self,
        table_name: str,
        recorder: list[dict[str, Any]],
        active_products: list[dict[str, Any]] | None = None,
    ) -> None:
        self.table_name = table_name
        self.recorder = recorder
        self._active_products = active_products if active_products is not None else []
        self._op: str = ""
        self._payload: Any = None
        self._kwargs: dict[str, Any] = {}
        self._filters: dict[str, Any] = {}
        self._select_cols: str | None = None
        self._range: tuple[int, int] | None = None
        self._orders: list[tuple[str, bool]] = []

    def select(self, columns: str) -> _FakeTableQuery:
        self._op = "select"
        self._select_cols = columns
        return self

    def eq(self, col: str, value: Any) -> _FakeTableQuery:
        self._filters[col] = value
        return self

    def in_(self, col: str, values: list[Any]) -> _FakeTableQuery:
        self._filters[f"{col}__in"] = list(values)
        return self

    def range(self, start: int, end: int) -> _FakeTableQuery:
        self._range = (start, end)
        return self

    def order(self, col: str, *, desc: bool = False) -> _FakeTableQuery:
        self._orders.append((col, desc))
        return self

    def upsert(self, payload: Any, **kwargs: Any) -> _FakeTableQuery:
        self._op = "upsert"
        self._payload = payload
        self._kwargs = kwargs
        return self

    def update(self, payload: Any, **kwargs: Any) -> _FakeTableQuery:
        self._op = "update"
        self._payload = payload
        self._kwargs = kwargs
        return self

    def insert(self, payload: Any, **kwargs: Any) -> _FakeTableQuery:
        self._op = "insert"
        self._payload = payload
        self._kwargs = kwargs
        return self

    def execute(self) -> _FakeExecuteResponse:
        self.recorder.append(
            {
                "table": self.table_name,
                "op": self._op,
                "select_cols": self._select_cols,
                "filters": dict(self._filters),
                "range": self._range,
                "orders": list(self._orders),
                "payload": self._payload,
                "kwargs": self._kwargs,
            }
        )
        if self.table_name == "products" and self._op == "upsert":
            for row in self._payload:
                brand = row["brand"]
                ext_id = row["external_id"]
                matched = False
                for existing in self._active_products:
                    if existing["brand"] == brand and existing["external_id"] == ext_id:
                        existing["is_active"] = row.get("is_active", True)
                        existing["last_seen_run_id"] = row.get("last_seen_run_id")
                        matched = True
                        break
                if not matched:
                    self._active_products.append(
                        {
                            "id": f"uuid-{ext_id}",
                            "brand": brand,
                            "external_id": ext_id,
                            "is_active": row.get("is_active", True),
                            "last_seen_run_id": row.get("last_seen_run_id"),
                        }
                    )
            return _FakeExecuteResponse(
                [
                    {"id": f"uuid-{row['external_id']}", "external_id": row["external_id"]}
                    for row in self._payload
                ]
            )
        if self.table_name == "products" and self._op == "update":
            brand = self._filters.get("brand")
            only_active = self._filters.get("is_active")
            target_ids = set(self._filters.get("external_id__in") or [])
            updated_rows: list[dict[str, Any]] = []
            for row in self._active_products:
                if brand is not None and row["brand"] != brand:
                    continue
                if only_active is not None and bool(row.get("is_active", True)) != only_active:
                    continue
                if target_ids and row["external_id"] not in target_ids:
                    continue
                row.update(self._payload)
                updated_rows.append(dict(row))
            return _FakeExecuteResponse(updated_rows)
        if self.table_name == "products" and self._op == "select":
            if "is_active" in self._filters:
                brand = self._filters.get("brand")
                wanted_active = self._filters["is_active"]
                matched_rows = [
                    {
                        "id": row["id"],
                        "external_id": row["external_id"],
                        "last_seen_run_id": row.get("last_seen_run_id"),
                    }
                    for row in self._active_products
                    if (brand is None or row["brand"] == brand)
                    and bool(row.get("is_active", True)) == wanted_active
                ]
                if self._orders:
                    for col, desc in reversed(self._orders):
                        matched_rows.sort(
                            key=lambda r: str(r.get(col) or ""),
                            reverse=desc,
                        )
                if self._range is not None:
                    start, end = self._range
                    matched_rows = matched_rows[start : end + 1]
                return _FakeExecuteResponse(matched_rows)
            return _FakeExecuteResponse(
                [
                    {
                        "id": "uuid-EXT-1",
                        "brand": "zara",
                        "external_id": "EXT-1",
                        "current_price": "1000.00",
                        "prev_verified_price": None,
                        "prev_price_at": None,
                        "critical_sizes": [],
                        "sizes": [],
                    }
                ]
            )
        if self.table_name == "product_events" and self._op == "upsert":
            return _FakeExecuteResponse(list(self._payload))
        return _FakeExecuteResponse([])


class _FakeSupabaseClient:
    def __init__(self, active_products: list[dict[str, Any]] | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self.active_products: list[dict[str, Any]] = [
            dict(row) for row in (active_products or [])
        ]

    def table(self, name: str) -> _FakeTableQuery:
        return _FakeTableQuery(name, self.calls, self.active_products)


class TestCLIAndDryRun(unittest.TestCase):
    def test_cli_dry_run_with_sample_fixture_writes_zero_db_and_zero_push(self) -> None:
        buf = io.StringIO()
        with redirect_stdout(buf):
            code, summary = run_cli(
                ["--section", "all", "--dry-run", "--fixture", str(FIXTURE_PATH)]
            )

        output = buf.getvalue()
        self.assertEqual(code, 0)
        self.assertTrue(summary["dry_run"])
        self.assertEqual(summary["db_writes"], 0)
        self.assertEqual(summary["push_sent"], 0)
        self.assertEqual(summary["brands_executed"], 2)
        self.assertEqual(summary["totals"]["scraped"], 5)
        self.assertEqual(summary["totals"]["upserted"], 5)
        self.assertEqual(summary["totals"]["events"], 2)
        self.assertEqual(summary["totals"]["skipped_kids"], 2)
        self.assertIn("db_writes=0 push_sent=0", output)
        self.assertIn("price_drop [ZR-DROP-001]: 1000.00 -> 800.00 TRY (-%20.00)", output)
        self.assertIn("critical_stock [FF-CRIT-001]: sizes=['42']", output)

    def test_cli_group_brand_and_json_output(self) -> None:
        buf = io.StringIO()
        with redirect_stdout(buf):
            code, _ = run_cli(
                [
                    "--section",
                    "all",
                    "--brand",
                    "fashfed",
                    "--dry-run",
                    "--fixture",
                    str(FIXTURE_PATH),
                    "--json",
                ]
            )
        self.assertEqual(code, 0)
        parsed = json.loads(buf.getvalue())
        self.assertEqual(parsed["brands_executed"], 1)
        self.assertEqual(parsed["runs"][0]["brand"], "fashfed")
        self.assertEqual(parsed["db_writes"], 0)
        self.assertEqual(parsed["push_sent"], 0)

    def test_error_isolation_across_brands_and_sanitized_error_detail(self) -> None:
        storage = DryRunStorage()
        buf = io.StringIO()
        with redirect_stdout(buf):
            code, summary = run_cli(
                ["--section", "all", "--group", "inditex", "--dry-run"],
                adapters={
                    "zara": _FailingScraper,
                    "pullandbear": _HealthyScraper,
                },
                storage=storage,
            )

        self.assertEqual(code, 1)
        self.assertEqual(summary["brands_executed"], 2)
        runs_by_brand = {r.brand: r for r in storage.planned_runs}
        self.assertEqual(runs_by_brand["zara"].status, "failed")
        self.assertEqual(runs_by_brand["zara"].error_code, "RUNTIME_ERROR")
        # Sorgu parametresindeki gizli token error_detail içinde temizlenmiş olmalı
        self.assertNotIn("secret123", runs_by_brand["zara"].error_detail or "")
        self.assertEqual(runs_by_brand["pullandbear"].status, "complete")
        self.assertEqual(runs_by_brand["pullandbear"].upserted_count, 1)


class TestSupabaseBatchStorage(unittest.TestCase):
    def test_batch_select_upsert_events_and_scrape_run(self) -> None:
        fake_client = _FakeSupabaseClient()
        storage = SupabaseStorage(client=fake_client, batch_size=2)
        now = datetime(2026, 12, 15, 12, 0, 0, tzinfo=timezone.utc)

        existing = storage.fetch_existing_products("zara", ["EXT-1", "EXT-2", "EXT-3"])
        self.assertIn("EXT-1", existing)
        select_calls = [c for c in fake_client.calls if c["op"] == "select"]
        self.assertEqual(len(select_calls), 2)
        for call in select_calls:
            self.assertEqual(call["select_cols"], EXISTING_PRODUCT_COLUMNS)
            self.assertNotIn("*", call["select_cols"])

        upserts = [
            ProductUpsertRecord(
                brand="zara",
                external_id=f"EXT-{i}",
                title=f"Ürün {i}",
                gender="women",
                category_type="clothing",
                product_url=f"https://www.zara.com/tr/p/{i}",
                image_url=None,
                currency="TRY",
                list_price=Decimal("1000.00"),
                current_price=Decimal("800.00"),
                prev_verified_price=Decimal("1000.00"),
                prev_price_at=now,
                sizes=(SizeStock("M", "critical", 2),),
                is_active=True,
                last_seen_run_id="run-batch-1",
                last_seen_at=now,
            )
            for i in range(1, 4)
        ]
        id_map = storage.upsert_products(upserts)
        self.assertEqual(len(id_map), 3)
        upsert_calls = [c for c in fake_client.calls if c["table"] == "products" and c["op"] == "upsert"]
        self.assertEqual(len(upsert_calls), 2)
        self.assertEqual(upsert_calls[0]["kwargs"]["on_conflict"], "brand,external_id")

        ev = ProductEventRecord(
            event_type="price_drop",
            brand="zara",
            external_id="EXT-1",
            gender="women",
            run_id="run-batch-1",
            dedupe_key="price_drop:zara:EXT-1:1000.00->800.00:2026-12-15",
            product_id=id_map["EXT-1"],
            old_price=Decimal("1000.00"),
            new_price=Decimal("800.00"),
            discount_rate=Decimal("20.00"),
        )
        # Aynı dedupe_key ile çift olay gönderilse bile 1 kez yazılır
        inserted = storage.insert_product_events([ev, ev])
        self.assertEqual(inserted, 1)
        event_calls = [c for c in fake_client.calls if c["table"] == "product_events"]
        self.assertEqual(len(event_calls), 1)
        self.assertEqual(event_calls[0]["kwargs"]["on_conflict"], "dedupe_key")
        self.assertTrue(event_calls[0]["kwargs"]["ignore_duplicates"])

        run = ScrapeRunRecord(
            run_id="run-batch-1",
            group_name="inditex",
            brand="zara",
            status="complete",
            started_at=now,
            finished_at=now,
            duration_ms=1200,
            scraped_count=3,
            upserted_count=3,
            events_created_count=1,
        )
        storage.record_scrape_run(run)
        run_calls = [c for c in fake_client.calls if c["table"] == "scrape_runs"]
        self.assertEqual(len(run_calls), 1)
        self.assertEqual(run_calls[0]["op"], "insert")


if __name__ == "__main__":
    unittest.main()
