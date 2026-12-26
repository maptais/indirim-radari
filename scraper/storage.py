"""Toplu (batch) Supabase yazım katmanı ve 0-yazım garantili `--dry-run` deposu."""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from datetime import datetime
from decimal import Decimal
import logging
import os
from typing import Any, Protocol
import uuid

from scraper.models import (
    ExistingProductState,
    ProductEventRecord,
    ProductUpsertRecord,
    ScrapeRunRecord,
)
from scraper.normalization import canonicalize_product_url

logger = logging.getLogger("indirim_radari.storage")

# `02-performans-ve-hiz.mdc` gereği asla `select('*')` kullanılmaz.
EXISTING_PRODUCT_COLUMNS = (
    "id,brand,external_id,current_price,prev_verified_price,"
    "prev_price_at,critical_sizes,sizes,is_active,last_seen_run_id"
)
DEACTIVATE_LOOKUP_COLUMNS = "id,external_id,last_seen_run_id"
RECENT_SCRAPE_RUNS_COLUMNS = "status,error_code,scraped_count"
DEFAULT_BATCH_SIZE = 200
DEACTIVATE_PAGE_SIZE = 1000
DEFAULT_DEACTIVATION_MIN_ACTIVE_COUNT = 10
DEFAULT_DEACTIVATION_MAX_DROP_RATIO = 0.50
CONFIRMED_DROP_MIN_PRIOR_RUNS = 2


class DeactivationGuardTriggeredError(RuntimeError):
    """Boş tarama veya olağandışı büyük düşüş nedeniyle pasifleştirme iptal edildiğinde yükseltilir."""

    def __init__(
        self,
        *,
        brand: str,
        active_count: int,
        unseen_count: int,
        reason_code: str,
        message: str | None = None,
    ) -> None:
        self.brand = brand
        self.active_count = active_count
        self.unseen_count = unseen_count
        self.reason_code = reason_code
        super().__init__(
            message
            or (
                f"Güvenli pasifleştirme koruması tetiklendi ({reason_code}): "
                f"brand={brand}, active={active_count}, unseen={unseen_count}"
            )
        )


class DeactivationPartialError(RuntimeError):
    """Parçalı (chunked) pasifleştirme ortasında hata oluştuğunda DB durumunu tutarlı raporlar."""

    def __init__(
        self,
        *,
        brand: str,
        deactivated_so_far: int,
        total_planned: int,
        cause: Exception,
    ) -> None:
        self.brand = brand
        self.deactivated_so_far = deactivated_so_far
        self.total_planned = total_planned
        self.cause = cause
        super().__init__(
            f"Pasifleştirme yarım kaldı: brand={brand}, "
            f"deactivated={deactivated_so_far}/{total_planned}, cause={cause}"
        )


def _check_deactivation_guards(
    *,
    brand: str,
    seen_set: set[str],
    seen_in_run_count: int,
    effective_active_count: int,
    unseen_count: int,
    min_active_for_drop_guard: int,
    max_drop_ratio: float,
    allow_confirmed_drop: bool = False,
    allow_empty_confirmed: bool = False,
) -> None:
    """Boş sonuç ve olağandışı büyük düşüş korumalarını pasifleştirme öncesi uygular."""
    if unseen_count <= 0:
        return
    if not seen_set and seen_in_run_count == 0:
        if allow_empty_confirmed:
            return
        raise DeactivationGuardTriggeredError(
            brand=brand,
            active_count=effective_active_count,
            unseen_count=unseen_count,
            reason_code="EMPTY_SCRAPE_RESULT",
        )
    if (
        not allow_confirmed_drop
        and min_active_for_drop_guard > 0
        and effective_active_count >= min_active_for_drop_guard
        and (unseen_count / effective_active_count) > max_drop_ratio
    ):
        raise DeactivationGuardTriggeredError(
            brand=brand,
            active_count=effective_active_count,
            unseen_count=unseen_count,
            reason_code="EXCESSIVE_DEACTIVATION_DROP",
        )


def deduplicate_upsert_records(
    records: Sequence[ProductUpsertRecord],
) -> list[ProductUpsertRecord]:
    """Upsert yığınını `(brand, external_id)` ve `(brand, canonical_url)` bazında deterministik tekilleştirir."""
    if len(records) <= 1:
        return list(records)

    by_ext_key: dict[tuple[str, str], ProductUpsertRecord] = {}
    for rec in records:
        key = (rec.brand.strip().lower(), rec.external_id.strip())
        if key not in by_ext_key:
            by_ext_key[key] = rec

    deduped: list[ProductUpsertRecord] = []
    seen_urls: set[tuple[str, str]] = set()
    for rec in by_ext_key.values():
        canon_url = canonicalize_product_url(rec.product_url)
        if canon_url:
            url_key = (rec.brand.strip().lower(), canon_url)
            if url_key in seen_urls:
                continue
            seen_urls.add(url_key)
        deduped.append(rec)
    return deduped


def is_confirmed_catalog_drop_from_runs(
    recent_runs: Sequence[Mapping[str, Any]],
    current_seen_count: int,
    *,
    min_prior_runs: int = CONFIRMED_DROP_MIN_PRIOR_RUNS,
) -> bool:
    """Ardışık önceki taramalar aynı düşük ürün bandında ani düşüş korumasına takıldıysa düşüşü doğrular.

    Tekil geçici ağ/API hatalarında koruma devrede kalır; ancak sezon indirimi bitişi gibi
    kalıcı katalog daralmalarında 3. ardışık sağlıklı taramada kilitlenmeyi çözer.
    """
    if current_seen_count <= 0 or len(recent_runs) < min_prior_runs:
        return False

    for row in recent_runs[:min_prior_runs]:
        if str(row.get("error_code") or "").strip().upper() != "EXCESSIVE_DEACTIVATION_DROP":
            return False
        raw_scraped = row.get("scraped_count")
        if not isinstance(raw_scraped, int) or raw_scraped <= 0:
            return False
        tolerance = max(10, int(round(max(raw_scraped, current_seen_count) * 0.40)))
        if abs(raw_scraped - current_seen_count) > tolerance:
            return False
    return True


def is_confirmed_no_discounts_from_runs(
    recent_runs: Sequence[Mapping[str, Any]],
    *,
    min_prior_runs: int = CONFIRMED_DROP_MIN_PRIOR_RUNS,
) -> bool:
    """Ardışık önceki taramalar `NO_ACTIVE_DISCOUNTS` (0 ürün) doğruladıysa eski aktiflerin temizlenmesine izin verir."""
    if len(recent_runs) < min_prior_runs:
        return False
    for row in recent_runs[:min_prior_runs]:
        if str(row.get("error_code") or "").strip().upper() != "NO_ACTIVE_DISCOUNTS":
            return False
        raw_scraped = row.get("scraped_count")
        if not isinstance(raw_scraped, int) or raw_scraped != 0:
            return False
    return True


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
        deduped_records = deduplicate_upsert_records(records)
        id_map: dict[str, str] = {}
        for record in deduped_records:
            self.planned_upserts.append(record)
            existing = self._existing_by_brand.get(record.brand, {}).get(record.external_id)
            if existing is not None and existing.id:
                id_map[record.external_id] = existing.id
            else:
                id_map[record.external_id] = str(
                    uuid.uuid5(uuid.NAMESPACE_URL, f"{record.brand}:{record.external_id}")
                )
        return id_map

    def fetch_recent_scrape_runs(
        self,
        brand: str,
        *,
        limit: int = 3,
    ) -> list[dict[str, Any]]:
        slug = brand.strip().lower()
        matching = [r for r in reversed(self.planned_runs) if r.brand.strip().lower() == slug]
        return [
            {
                "status": r.status,
                "error_code": r.error_code,
                "scraped_count": r.scraped_count,
            }
            for r in matching[: max(1, int(limit))]
        ]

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
        *,
        min_active_for_drop_guard: int = DEFAULT_DEACTIVATION_MIN_ACTIVE_COUNT,
        max_drop_ratio: float = DEFAULT_DEACTIVATION_MAX_DROP_RATIO,
        allow_confirmed_drop: bool = False,
        allow_empty_confirmed: bool = False,
    ) -> int:
        # Dry-run modunda gerçek DB yazımı yapılmaz (db_write_count = 0 kalır);
        # yalnızca pasifleştirilmesi planlanan görülmeyen aktif ürünler kaydedilir.
        slug = brand.strip().lower()
        seen_set = {str(ext_id).strip() for ext_id in seen_external_ids if str(ext_id).strip()}
        bucket = self._existing_by_brand.get(slug, {})

        active_ids: set[str] = set()
        seen_in_run_count = 0
        to_deactivate: list[str] = []
        for ext_id, state in bucket.items():
            if not state.is_active:
                continue
            active_ids.add(ext_id)
            if ext_id in seen_set or state.last_seen_run_id == active_run_id:
                seen_in_run_count += 1
                continue
            to_deactivate.append(ext_id)

        effective_active_count = len(active_ids | seen_set)
        _check_deactivation_guards(
            brand=slug,
            seen_set=seen_set,
            seen_in_run_count=seen_in_run_count,
            effective_active_count=effective_active_count,
            unseen_count=len(to_deactivate),
            min_active_for_drop_guard=min_active_for_drop_guard,
            max_drop_ratio=max_drop_ratio,
            allow_confirmed_drop=allow_confirmed_drop,
            allow_empty_confirmed=allow_empty_confirmed,
        )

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

        deduped_records = deduplicate_upsert_records(records)
        id_map: dict[str, str] = {}
        for chunk in _chunked(deduped_records, self.batch_size):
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

    def fetch_recent_scrape_runs(
        self,
        brand: str,
        *,
        limit: int = 3,
    ) -> list[dict[str, Any]]:
        """Son birkaç `scrape_runs` kaydını yalnızca 3 sütunla okur (asla `select('*')` yok)."""
        slug = brand.strip().lower()
        try:
            query = (
                self._client.table("scrape_runs")
                .select(RECENT_SCRAPE_RUNS_COLUMNS)
                .eq("brand", slug)
                .order("started_at", desc=True)
            )
            if hasattr(query, "limit"):
                query = query.limit(max(1, int(limit)))
            elif hasattr(query, "range"):
                query = query.range(0, max(0, int(limit) - 1))
            response = query.execute()
            rows = getattr(response, "data", None) or []
            return [dict(r) for r in rows if isinstance(r, Mapping)]
        except Exception as exc:  # noqa: BLE001
            logger.debug("Son scrape_runs okunamadı (%s): %s", slug, type(exc).__name__)
            return []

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
        *,
        min_active_for_drop_guard: int = DEFAULT_DEACTIVATION_MIN_ACTIVE_COUNT,
        max_drop_ratio: float = DEFAULT_DEACTIVATION_MAX_DROP_RATIO,
        allow_confirmed_drop: bool = False,
        allow_empty_confirmed: bool = False,
    ) -> int:
        """Yalnızca `complete` tarama sonrası ilgili markanın görülmeyen aktif ürünlerini pasifleştirir.

        `select('*')` kullanmaz; yalnızca `id,external_id,last_seen_run_id` sütunlarını
        deterministik `.order("id", desc=False)` sıralamasıyla okuyup boş sonuç ve olağandışı
        düşüş eşiklerini doğruladıktan sonra `is_active = False` güncellemesi yapar.
        """
        slug = brand.strip().lower()
        seen_set = {str(ext_id).strip() for ext_id in seen_external_ids if str(ext_id).strip()}

        active_ids: set[str] = set()
        seen_in_run_count = 0
        unseen_ids: list[str] = []
        seen_unseen: set[str] = set()
        offset = 0

        while True:
            query = (
                self._client.table("products")
                .select(DEACTIVATE_LOOKUP_COLUMNS)
                .eq("brand", slug)
                .eq("is_active", True)
                .order("id", desc=False)
            )
            if hasattr(query, "range"):
                query = query.range(offset, offset + DEACTIVATE_PAGE_SIZE - 1)
            response = query.execute()
            rows = getattr(response, "data", None) or []

            for row in rows:
                ext_id = str(row.get("external_id") or "").strip()
                if not ext_id or ext_id in active_ids:
                    continue
                active_ids.add(ext_id)
                row_run_id = str(row.get("last_seen_run_id") or "").strip()
                if ext_id in seen_set or row_run_id == active_run_id:
                    seen_in_run_count += 1
                    continue
                if ext_id not in seen_unseen:
                    seen_unseen.add(ext_id)
                    unseen_ids.append(ext_id)

            if len(rows) < DEACTIVATE_PAGE_SIZE:
                break
            offset += DEACTIVATE_PAGE_SIZE

        if not unseen_ids:
            return 0

        effective_active_count = len(active_ids | seen_set)
        _check_deactivation_guards(
            brand=slug,
            seen_set=seen_set,
            seen_in_run_count=seen_in_run_count,
            effective_active_count=effective_active_count,
            unseen_count=len(unseen_ids),
            min_active_for_drop_guard=min_active_for_drop_guard,
            max_drop_ratio=max_drop_ratio,
            allow_confirmed_drop=allow_confirmed_drop,
            allow_empty_confirmed=allow_empty_confirmed,
        )

        deactivated = 0
        try:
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
        except Exception as exc:
            if deactivated > 0:
                raise DeactivationPartialError(
                    brand=slug,
                    deactivated_so_far=deactivated,
                    total_planned=len(unseen_ids),
                    cause=exc,
                ) from exc
            raise
        return deactivated

    def record_scrape_run(
        self,
        run: ScrapeRunRecord,
    ) -> None:
        self._client.table("scrape_runs").insert(run.to_db_row()).execute()
        self.db_write_count += 1
