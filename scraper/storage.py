"""Toplu (batch) Supabase yazım katmanı ve 0-yazım garantili `--dry-run` deposu."""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from datetime import datetime
from decimal import Decimal
import os
from typing import Any, Protocol
import uuid

from scraper.models import (
    ExistingProductState,
    ProductEventRecord,
    ProductUpsertRecord,
    ScrapeRunRecord,
)

# `02-performans-ve-hiz.mdc` gereği asla `select('*')` kullanılmaz.
EXISTING_PRODUCT_COLUMNS = (
    "id,brand,external_id,current_price,prev_verified_price,"
    "prev_price_at,critical_sizes,sizes,is_active,last_seen_run_id"
)
DEACTIVATE_LOOKUP_COLUMNS = "id,external_id,last_seen_run_id"
DEFAULT_BATCH_SIZE = 200
DEACTIVATE_PAGE_SIZE = 1000


def _chunked(items: Sequence[Any], batch_size: int) -> Iterable[Sequence[Any]]:
    size = max(1, int(batch_size))
    for idx in range(0, len(items), size):
        yield items[idx : idx + size]


def _parse_iso_datetime(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value
    if isinstance(value, str) and value.strip():
        normalized = value.strip()
        if normalized.endswith("Z"):
            normalized = normalized[:-1] + "+00:00"
        return datetime.fromisoformat(normalized)
    return None


def parse_existing_state_row(row: Mapping[str, Any]) -> ExistingProductState:
    """Supabase veya fixture satırından `ExistingProductState` oluşturur."""
    raw_current = row.get("current_price")
    if raw_current is None:
        raise ValueError(f"Mevcut ürün satırında current_price eksik: {row.get('external_id')!r}")
    raw_prev = row.get("prev_verified_price")
    raw_critical = row.get("critical_sizes") or ()
    raw_sizes = row.get("sizes") or ()

    raw_last_seen_run = row.get("last_seen_run_id")
    return ExistingProductState(
        id=str(row["id"]) if row.get("id") is not None else None,
        brand=str(row["brand"]).strip().lower(),
        external_id=str(row["external_id"]).strip(),
        current_price=Decimal(str(raw_current)),
        prev_verified_price=Decimal(str(raw_prev)) if raw_prev is not None else None,
        prev_price_at=_parse_iso_datetime(row.get("prev_price_at")),
        critical_sizes=tuple(str(s) for s in raw_critical if isinstance(s, str) and s.strip()),
        sizes=tuple(item for item in raw_sizes if isinstance(item, dict)),
        is_active=bool(row.get("is_active", True)),
        last_seen_run_id=str(raw_last_seen_run).strip() if raw_last_seen_run else None,
    )


class StorageProtocol(Protocol):
    """Scraper depolama katmanı sözleşmesi (canlı Supabase ve dry-run ortak arayüzü)."""

    is_dry_run: bool
    db_write_count: int
    push_send_count: int

    def fetch_existing_products(
        self,
        brand: str,
        external_ids: Sequence[str],
    ) -> dict[str, ExistingProductState]:
        ...

    def upsert_products(
        self,
        records: Sequence[ProductUpsertRecord],
    ) -> dict[str, str]:
        ...

    def insert_product_events(
        self,
        events: Sequence[ProductEventRecord],
    ) -> int:
        ...

    def deactivate_unseen_products(
        self,
        brand: str,
        active_run_id: str,
        seen_external_ids: Sequence[str],
    ) -> int:
        ...

    def record_scrape_run(
        self,
        run: ScrapeRunRecord,
    ) -> None:
        ...


class DryRunStorage:
    """`--dry-run` modu için 0 DB yazımı ve 0 push gönderimi garanti eden bellek-içi depo."""

    def __init__(
        self,
        existing_by_brand: Mapping[str, Mapping[str, ExistingProductState]] | None = None,
    ) -> None:
        self.is_dry_run: bool = True
        self.db_write_count: int = 0
        self.push_send_count: int = 0
        self._existing_by_brand: dict[str, dict[str, ExistingProductState]] = {
            brand.strip().lower(): dict(items)
            for brand, items in (existing_by_brand or {}).items()
        }
        self.planned_upserts: list[ProductUpsertRecord] = []
        self.planned_events: list[ProductEventRecord] = []
        self.planned_runs: list[ScrapeRunRecord] = []
        self.planned_deactivations: dict[str, list[str]] = {}

    def seed_existing_rows(self, brand: str, rows: Iterable[Mapping[str, Any]]) -> None:
        """Fixture veya test için başlangıç ürün durumlarını bellek-içi olarak yükler."""
        slug = brand.strip().lower()
        bucket = self._existing_by_brand.setdefault(slug, {})
        for raw in rows:
            row = dict(raw)
            row.setdefault("brand", slug)
            state = parse_existing_state_row(row)
            bucket[state.external_id] = state

    def fetch_existing_products(
        self,
        brand: str,
        external_ids: Sequence[str],
    ) -> dict[str, ExistingProductState]:
        bucket = self._existing_by_brand.get(brand.strip().lower(), {})
        return {ext_id: bucket[ext_id] for ext_id in external_ids if ext_id in bucket}

    def upsert_products(
        self,
        records: Sequence[ProductUpsertRecord],
    ) -> dict[str, str]:
        # Dry-run modunda asla gerçek DB yazımı yapılmaz (db_write_count = 0 kalır).
        id_map: dict[str, str] = {}
        for record in records:
            self.planned_upserts.append(record)
            existing = self._existing_by_brand.get(record.brand, {}).get(record.external_id)
            if existing is not None and existing.id:
                id_map[record.external_id] = existing.id
            else:
                id_map[record.external_id] = str(
                    uuid.uuid5(uuid.NAMESPACE_URL, f"{record.brand}:{record.external_id}")
                )
        return id_map

    def insert_product_events(
        self,
        events: Sequence[ProductEventRecord],
    ) -> int:
        # Dry-run modunda 0 DB yazımı ve 0 push gönderimi garanti edilir.
        seen_keys = {ev.dedupe_key for ev in self.planned_events}
        accepted = 0
        for ev in events:
            if ev.dedupe_key in seen_keys:
                continue
            seen_keys.add(ev.dedupe_key)
            self.planned_events.append(ev)
            accepted += 1
        return accepted

    def deactivate_unseen_products(
        self,
        brand: str,
        active_run_id: str,
        seen_external_ids: Sequence[str],
    ) -> int:
        # Dry-run modunda gerçek DB yazımı yapılmaz (db_write_count = 0 kalır);
        # yalnızca pasifleştirilmesi planlanan görülmeyen aktif ürünler kaydedilir.
        slug = brand.strip().lower()
        seen_set = {str(ext_id).strip() for ext_id in seen_external_ids if str(ext_id).strip()}
        bucket = self._existing_by_brand.get(slug, {})
        to_deactivate = [
            ext_id
            for ext_id, state in bucket.items()
            if state.is_active
            and ext_id not in seen_set
            and state.last_seen_run_id != active_run_id
        ]
        if to_deactivate:
            planned = self.planned_deactivations.setdefault(slug, [])
            for ext_id in to_deactivate:
                if ext_id not in planned:
                    planned.append(ext_id)
        return len(to_deactivate)

    def record_scrape_run(
        self,
        run: ScrapeRunRecord,
    ) -> None:
        self.planned_runs.append(run)


class SupabaseStorage:
    """Supabase PostgreSQL üzerine toplu (batch) yazım yapan sunucu-tarafı depo.

    Yalnızca `SUPABASE_URL` ve `SUPABASE_SERVICE_ROLE_KEY` ortam değişkenlerini kullanır;
    gizli anahtarları asla loglamaz ve sorgularda `select('*')` kullanmaz.
    """

    def __init__(
        self,
        client: Any | None = None,
        *,
        batch_size: int = DEFAULT_BATCH_SIZE,
    ) -> None:
        self.is_dry_run: bool = False
        self.db_write_count: int = 0
        self.push_send_count: int = 0
        self.batch_size: int = max(1, int(batch_size))
        self._client: Any = client if client is not None else self._create_client_from_env()

    @staticmethod
    def _create_client_from_env() -> Any:
        try:
            from dotenv import load_dotenv

            load_dotenv(override=False)
        except ImportError:
            pass

        supabase_url = os.environ.get("SUPABASE_URL", "").strip()
        service_role_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()

        if not supabase_url or not service_role_key:
            raise RuntimeError(
                "Canlı veritabanı yazımı için SUPABASE_URL ve SUPABASE_SERVICE_ROLE_KEY "
                "ortam değişkenleri tanımlı olmalıdır (çevrimdışı test için --dry-run kullanın)."
            )

        from supabase import create_client

        return create_client(supabase_url, service_role_key)

    def fetch_existing_products(
        self,
        brand: str,
        external_ids: Sequence[str],
    ) -> dict[str, ExistingProductState]:
        unique_ids = list(dict.fromkeys(ext_id for ext_id in external_ids if ext_id))
        if not unique_ids:
            return {}

        states: dict[str, ExistingProductState] = {}
        slug = brand.strip().lower()
        for chunk in _chunked(unique_ids, self.batch_size):
            response = (
                self._client.table("products")
                .select(EXISTING_PRODUCT_COLUMNS)
                .eq("brand", slug)
                .in_("external_id", list(chunk))
                .execute()
            )
            rows = getattr(response, "data", None) or []
            for row in rows:
                state = parse_existing_state_row(row)
                states[state.external_id] = state
        return states

    def upsert_products(
        self,
        records: Sequence[ProductUpsertRecord],
    ) -> dict[str, str]:
        if not records:
            return {}

        id_map: dict[str, str] = {}
        for chunk in _chunked(list(records), self.batch_size):
            payload = [record.to_db_row() for record in chunk]
            response = (
                self._client.table("products")
                .upsert(payload, on_conflict="brand,external_id")
                .execute()
            )
            self.db_write_count += len(payload)
            rows = getattr(response, "data", None) or []
            for row in rows:
                ext_id = row.get("external_id")
                prod_id = row.get("id")
                if ext_id is not None and prod_id is not None:
                    id_map[str(ext_id)] = str(prod_id)
        return id_map

    def insert_product_events(
        self,
        events: Sequence[ProductEventRecord],
    ) -> int:
        if not events:
            return 0

        deduped: list[ProductEventRecord] = []
        seen_keys: set[str] = set()
        for ev in events:
            if ev.dedupe_key in seen_keys:
                continue
            seen_keys.add(ev.dedupe_key)
            deduped.append(ev)

        inserted = 0
        for chunk in _chunked(deduped, self.batch_size):
            payload = [ev.to_db_row() for ev in chunk]
            response = (
                self._client.table("product_events")
                .upsert(payload, on_conflict="dedupe_key", ignore_duplicates=True)
                .execute()
            )
            self.db_write_count += len(payload)
            rows = getattr(response, "data", None)
            inserted += len(rows) if isinstance(rows, list) else len(payload)
        return inserted

    def deactivate_unseen_products(
        self,
        brand: str,
        active_run_id: str,
        seen_external_ids: Sequence[str],
    ) -> int:
        """Yalnızca `complete` tarama sonrası ilgili markanın görülmeyen aktif ürünlerini pasifleştirir.

        `select('*')` kullanmaz; yalnızca `id,external_id,last_seen_run_id` sütunlarını okuyup
        `is_active = True` olup bu `active_run_id` içinde görülmeyen ürünleri toplu `update`
        ile `is_active = False` yapar.
        """
        slug = brand.strip().lower()
        seen_set = {str(ext_id).strip() for ext_id in seen_external_ids if str(ext_id).strip()}

        unseen_ids: list[str] = []
        seen_unseen: set[str] = set()
        offset = 0

        while True:
            query = (
                self._client.table("products")
                .select(DEACTIVATE_LOOKUP_COLUMNS)
                .eq("brand", slug)
                .eq("is_active", True)
            )
            if hasattr(query, "range"):
                query = query.range(offset, offset + DEACTIVATE_PAGE_SIZE - 1)
            response = query.execute()
            rows = getattr(response, "data", None) or []

            for row in rows:
                ext_id = str(row.get("external_id") or "").strip()
                if not ext_id or ext_id in seen_set or ext_id in seen_unseen:
                    continue
                row_run_id = str(row.get("last_seen_run_id") or "").strip()
                if row_run_id == active_run_id:
                    continue
                seen_unseen.add(ext_id)
                unseen_ids.append(ext_id)

            if len(rows) < DEACTIVATE_PAGE_SIZE:
                break
            offset += DEACTIVATE_PAGE_SIZE

        if not unseen_ids:
            return 0

        deactivated = 0
        for chunk in _chunked(unseen_ids, self.batch_size):
            response = (
                self._client.table("products")
                .update({"is_active": False})
                .eq("brand", slug)
                .eq("is_active", True)
                .in_("external_id", list(chunk))
                .execute()
            )
            rows = getattr(response, "data", None)
            updated = len(rows) if isinstance(rows, list) else len(chunk)
            deactivated += updated
            self.db_write_count += updated
        return deactivated

    def record_scrape_run(
        self,
        run: ScrapeRunRecord,
    ) -> None:
        self._client.table("scrape_runs").insert(run.to_db_row()).execute()
        self.db_write_count += 1
