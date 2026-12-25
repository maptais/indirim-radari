"""İndirim Radarı Scraper CLI giriş noktası (`python -m scraper.main`)."""

from __future__ import annotations

import argparse
from collections.abc import Sequence
import json
import sys
from typing import Any

from scraper.adapters import ALL_ADAPTER_REGISTRY
from scraper.base import BaseScraper
from scraper.config import BrandConfig, BrandRegistry, load_brand_registry
from scraper.fixture_scraper import FixtureScraper, load_fixture_file
from scraper.models import ScrapeExecutionResult
from scraper.storage import DryRunStorage, StorageProtocol, SupabaseStorage

# Tüm 5 grup (Faz 4 + Faz 5) marka adaptör kayıt sözlüğü.
ADAPTER_REGISTRY: dict[str, type[BaseScraper]] = {
    **ALL_ADAPTER_REGISTRY,
}


def build_argument_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m scraper.main",
        description="İndirim Radarı çekirdek tarayıcı CLI",
    )
    parser.add_argument(
        "--section",
        choices=("all",),
        default="all",
        help="Taranacak yetişkin bölüm kapsamı (her zaman 'all').",
    )
    parser.add_argument(
        "--group",
        default=None,
        help="config/brands.json içindeki grup kimliği (örn. inditex, eren, mango/trendyol).",
    )
    parser.add_argument(
        "--brand",
        default=None,
        help="config/brands.json içindeki tekil marka slug'ı (örn. zara, fashfed).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="0 veritabanı yazımı ve 0 push gönderimi ile simülasyon modunda çalıştır.",
    )
    parser.add_argument(
        "--fixture",
        default=None,
        help="Çevrimdışı örnek/test verisi içeren JSON fixture dosya yolu.",
    )
    parser.add_argument(
        "--config",
        default=None,
        help="Alternatif brands.json yapılandırma dosyası yolu.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        dest="json_output",
        help="Çıktıyı makinece okunabilir JSON biçiminde yazdır.",
    )
    return parser


def run_cli(
    argv: Sequence[str] | None = None,
    *,
    adapters: dict[str, type[BaseScraper]] | None = None,
    storage: StorageProtocol | None = None,
) -> tuple[int, dict[str, Any]]:
    """CLI argümanlarını işler, seçilen markaları çalıştırır ve `(exit_code, summary)` döner."""
    parser = build_argument_parser()
    args = parser.parse_args(argv)

    registry: BrandRegistry = load_brand_registry(args.config)
    target_brands: list[BrandConfig] = registry.resolve_brands(
        group=args.group,
        brand=args.brand,
        enabled_only=True,
    )

    fixture = load_fixture_file(args.fixture) if args.fixture else None

    if storage is not None:
        active_storage: StorageProtocol = storage
    elif args.dry_run:
        dry_storage = DryRunStorage()
        if fixture is not None:
            for slug, rows in fixture.existing_state.items():
                dry_storage.seed_existing_rows(slug, rows)
        active_storage = dry_storage
    else:
        active_storage = SupabaseStorage()

    adapter_map = ADAPTER_REGISTRY if adapters is None else adapters

    results: list[ScrapeExecutionResult] = []
    skipped_unregistered: list[str] = []

    for brand_cfg in target_brands:
        scraper: BaseScraper | None = None
        if fixture is not None:
            if brand_cfg.slug not in fixture.brands:
                if args.brand is None and args.group is None:
                    continue
                raw_items: list[dict[str, Any]] = []
            else:
                raw_items = fixture.brands[brand_cfg.slug]
            scraper = FixtureScraper(brand_cfg, raw_items)
        else:
            adapter_cls = adapter_map.get(brand_cfg.slug)
            if adapter_cls is None:
                skipped_unregistered.append(brand_cfg.slug)
                continue
            scraper = adapter_cls(brand_cfg)

        try:
            result = scraper.run(active_storage, section=args.section)
            results.append(result)
        finally:
            scraper.close()

    summary: dict[str, Any] = {
        "section": args.section,
        "group": args.group,
        "brand": args.brand,
        "dry_run": active_storage.is_dry_run,
        "fixture": args.fixture,
        "brands_executed": len(results),
        "skipped_unregistered": skipped_unregistered,
        "db_writes": active_storage.db_write_count,
        "push_sent": active_storage.push_send_count,
        "totals": {
            "scraped": sum(r.run.scraped_count for r in results),
            "upserted": sum(r.run.upserted_count for r in results),
            "deactivated": sum(r.run.deactivated_count for r in results),
            "events": sum(r.run.events_created_count for r in results),
            "skipped_kids": sum(r.run.skipped_kids_count for r in results),
            "partial_runs": sum(1 for r in results if r.run.status == "partial"),
            "failed_runs": sum(1 for r in results if r.run.status == "failed"),
        },
        "runs": [
            {
                "brand": r.run.brand,
                "group": r.run.group_name,
                "run_id": r.run.run_id,
                "status": r.run.status,
                "scraped": r.run.scraped_count,
                "upserted": r.run.upserted_count,
                "deactivated": r.run.deactivated_count,
                "events": r.run.events_created_count,
                "skipped_kids": r.run.skipped_kids_count,
                "budget_exhausted": r.run.budget_exhausted,
                "detail_order_genders": list(r.detail_order_genders),
                "event_details": [
                    {
                        "event_type": ev.event_type,
                        "external_id": ev.external_id,
                        "old_price": str(ev.old_price) if ev.old_price is not None else None,
                        "new_price": str(ev.new_price) if ev.new_price is not None else None,
                        "discount_rate": str(ev.discount_rate),
                        "affected_sizes": list(ev.affected_sizes),
                        "dedupe_key": ev.dedupe_key,
                    }
                    for ev in r.events
                ],
                "error_code": r.run.error_code,
            }
            for r in results
        ],
    }

    if args.json_output:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        _print_human_summary(summary)

    has_failed = summary["totals"]["failed_runs"] > 0
    return (1 if has_failed else 0), summary


def _print_human_summary(summary: dict[str, Any]) -> None:
    mode = "DRY-RUN" if summary["dry_run"] else "LIVE"
    print(
        f"[indirim-radari] mode={mode} section={summary['section']} "
        f"brands={summary['brands_executed']} db_writes={summary['db_writes']} "
        f"push_sent={summary['push_sent']}"
    )
    for run in summary["runs"]:
        err_suffix = f" error_code={run['error_code']}" if run.get("error_code") else ""
        print(
            f"  - {run['brand']} ({run['group']}): status={run['status']} "
            f"scraped={run['scraped']} upserted={run['upserted']} "
            f"deactivated={run['deactivated']} "
            f"events={run['events']} skipped_kids={run['skipped_kids']} "
            f"budget_exhausted={run['budget_exhausted']}{err_suffix}"
        )
        for ev in run["event_details"]:
            if ev["event_type"] == "price_drop":
                print(
                    f"      * price_drop [{ev['external_id']}]: "
                    f"{ev['old_price']} -> {ev['new_price']} TRY (-%{ev['discount_rate']})"
                )
            else:
                print(
                    f"      * critical_stock [{ev['external_id']}]: "
                    f"sizes={ev['affected_sizes']}"
                )
    if summary["skipped_unregistered"]:
        print(
            "  - Kayıtlı adaptörü olmayan markalar atlandı: "
            + ", ".join(summary["skipped_unregistered"])
        )
    totals = summary["totals"]
    print(
        f"[özet] scraped={totals['scraped']} upserted={totals['upserted']} "
        f"deactivated={totals['deactivated']} "
        f"events={totals['events']} skipped_kids={totals['skipped_kids']} "
        f"partial={totals['partial_runs']} failed={totals['failed_runs']}"
    )


def main(argv: Sequence[str] | None = None) -> int:
    exit_code, _ = run_cli(argv)
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
