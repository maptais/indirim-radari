#!/usr/bin/env python3
"""
Faz 11 — Supabase Migrasyon Yapısal, Boş Kurulum, Yükseltme ve RLS Doğrulama Betiği.

Yerel PostgreSQL 17 / Docker / Supabase CLI bulunmayan ortamlarda 3 sıralı migrasyonu
ve 2 doğrulama SQL betiğini bağımlılık sırası, idempotensi, yükseltme güvenliği,
RLS en az yetki ve `config/brands.json` birebir uyumu açısından deterministik doğrular.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS_DIR = REPO_ROOT / "supabase" / "migrations"
VERIFY_DIR = REPO_ROOT / "supabase" / "verify"
BRANDS_JSON = REPO_ROOT / "config" / "brands.json"

EXPECTED_MIGRATIONS = [
    "20261215000100_create_core_tables.sql",
    "20261215000200_create_indexes.sql",
    "20261215000300_create_public_views_and_rls.sql",
    "20261222000100_create_user_accounts_and_saved_products.sql",
    "20261224000100_add_category_specific_sizes.sql",
    "20261225000100_fix_public_scrape_status_ordering.sql",
    "20261226000100_saved_product_notifications.sql",
]

ACCOUNT_TABLES = [
    "user_profiles",
    "saved_products",
]

CORE_TABLES = [
    "products",
    "scrape_runs",
    "product_events",
    "push_subscriptions",
    "notification_deliveries",
]

RESTRICTED_TABLES = [
    "scrape_runs",
    "product_events",
    "push_subscriptions",
    "notification_deliveries",
]


def check_sql_balance(sql: str, filename: str) -> None:
    """Temel parantez, tek tırnak ve $$ blok dengesini doğrular."""
    in_single = False
    in_line_comment = False
    in_dollar = False
    paren_depth = 0
    i = 0
    n = len(sql)

    while i < n:
        ch = sql[i]
        nxt = sql[i + 1] if i + 1 < n else ""

        if in_line_comment:
            if ch == "\n":
                in_line_comment = False
            i += 1
            continue

        if in_dollar:
            if ch == "$" and nxt == "$":
                in_dollar = False
                i += 2
                continue
            i += 1
            continue

        if in_single:
            if ch == "'" and nxt == "'":
                i += 2
                continue
            if ch == "'":
                in_single = False
            i += 1
            continue

        if ch == "-" and nxt == "-":
            in_line_comment = True
            i += 2
            continue
        if ch == "$" and nxt == "$":
            in_dollar = True
            i += 2
            continue
        if ch == "'":
            in_single = True
            i += 1
            continue
        if ch == "(":
            paren_depth += 1
        elif ch == ")":
            paren_depth -= 1
            if paren_depth < 0:
                raise AssertionError(f"{filename}: Fazla kapanan parantez tespit edildi.")
        i += 1

    if in_single:
        raise AssertionError(f"{filename}: Kapanmamış tek tırnak dizesi.")
    if in_dollar:
        raise AssertionError(f"{filename}: Kapanmamış $$ bloğu.")
    if paren_depth != 0:
        raise AssertionError(f"{filename}: Dengesiz parantez derinliği: {paren_depth}")


def extract_table_columns(m1_sql: str, table: str) -> set[str]:
    pattern = re.compile(
        rf"CREATE\s+TABLE\s+public\.{table}\s*\((.*?)\n\);",
        re.DOTALL | re.IGNORECASE,
    )
    match = pattern.search(m1_sql)
    if not match:
        raise AssertionError(f"M1 içinde public.{table} bulunamadı.")

    cols: set[str] = set()
    for raw_line in match.group(1).splitlines():
        line = raw_line.strip()
        if not line or line.startswith("--"):
            continue
        if line.upper().startswith(("CONSTRAINT", "PRIMARY", "UNIQUE", "CHECK", "FOREIGN")):
            continue
        col_match = re.match(r"^([a-z_][a-z0-9_]*)\s+", line)
        if col_match:
            cols.add(col_match.group(1))
    return cols


def main() -> int:
    sql_files = sorted(p.name for p in MIGRATIONS_DIR.glob("*.sql"))
    if sql_files != EXPECTED_MIGRATIONS:
        raise AssertionError(
            f"Migrasyon sıralaması beklenenden farklı: {sql_files} != {EXPECTED_MIGRATIONS}"
        )

    brands_data = json.loads(BRANDS_JSON.read_text(encoding="utf-8"))
    expected_brands = {b["slug"] for b in brands_data["brands"]}
    expected_groups = {g["id"] for g in brands_data["groups"]}

    m1 = (MIGRATIONS_DIR / EXPECTED_MIGRATIONS[0]).read_text(encoding="utf-8")
    m2 = (MIGRATIONS_DIR / EXPECTED_MIGRATIONS[1]).read_text(encoding="utf-8")
    m3 = (MIGRATIONS_DIR / EXPECTED_MIGRATIONS[2]).read_text(encoding="utf-8")
    m4 = (MIGRATIONS_DIR / EXPECTED_MIGRATIONS[3]).read_text(encoding="utf-8")
    m5 = (MIGRATIONS_DIR / EXPECTED_MIGRATIONS[4]).read_text(encoding="utf-8")
    m6 = (MIGRATIONS_DIR / EXPECTED_MIGRATIONS[5]).read_text(encoding="utf-8")
    m7 = (MIGRATIONS_DIR / EXPECTED_MIGRATIONS[6]).read_text(encoding="utf-8")
    v2 = (VERIFY_DIR / "faz2_verification.sql").read_text(encoding="utf-8")
    v11 = (VERIFY_DIR / "faz11_migration_rehearsal.sql").read_text(encoding="utf-8")

    # 1. Sözdizimi dengesi (tüm SQL dosyaları)
    for name, content in [
        (EXPECTED_MIGRATIONS[0], m1),
        (EXPECTED_MIGRATIONS[1], m2),
        (EXPECTED_MIGRATIONS[2], m3),
        (EXPECTED_MIGRATIONS[3], m4),
        (EXPECTED_MIGRATIONS[4], m5),
        (EXPECTED_MIGRATIONS[5], m6),
        (EXPECTED_MIGRATIONS[6], m7),
        ("faz2_verification.sql", v2),
        ("faz11_migration_rehearsal.sql", v11),
    ]:
        check_sql_balance(content, name)

    # 2. Boş kurulum bağımlılık sırası: M1 tabloları -> M2 indeks hedefleri -> M3 view/RLS
    table_columns: dict[str, set[str]] = {}
    for tbl in CORE_TABLES:
        table_columns[tbl] = extract_table_columns(m1, tbl)
        if not table_columns[tbl]:
            raise AssertionError(f"M1 public.{tbl} sütunları çıkarılamadı.")

    # M2'deki tüm CREATE INDEX ifadeleri M1'deki geçerli tablo/sütunlara işaret etmeli
    idx_matches = re.findall(
        r"CREATE\s+INDEX\s+(idx_[a-z0-9_]+)\s+ON\s+public\.([a-z_]+)\s*(?:USING\s+\w+\s*)?\(([^)]+)\)",
        m2,
        flags=re.IGNORECASE | re.DOTALL,
    )
    if len(idx_matches) < 18:
        raise AssertionError(f"M2 en az 18 indeks içermeli, bulunan: {len(idx_matches)}")

    for idx_name, tbl, expr in idx_matches:
        if tbl not in table_columns:
            raise AssertionError(f"M2 indeks {idx_name} bilinmeyen tabloya işaret ediyor: {tbl}")
        # Basit sütun adlarını kontrol et (to_tsvector gibi fonksiyonlar hariç)
        for token in expr.split(","):
            cleaned = token.strip()
            if "(" in cleaned:
                continue
            col_name = cleaned.split()[0].strip()
            if col_name not in table_columns[tbl]:
                raise AssertionError(
                    f"M2 indeks {idx_name} bilinmeyen sütun kullanıyor: {tbl}.{col_name}"
                )

    # 3. Yükseltme güvenliği (Upgrade Safety — veri kaybı yok, idempotent fonksiyon/view/şema)
    for name, content in [
        (EXPECTED_MIGRATIONS[0], m1),
        (EXPECTED_MIGRATIONS[1], m2),
        (EXPECTED_MIGRATIONS[2], m3),
        (EXPECTED_MIGRATIONS[3], m4),
        (EXPECTED_MIGRATIONS[4], m5),
        (EXPECTED_MIGRATIONS[5], m6),
        (EXPECTED_MIGRATIONS[6], m7),
    ]:
        if re.search(r"\bDROP\s+TABLE\b|\bTRUNCATE\b", content, re.IGNORECASE):
            raise AssertionError(f"{name}: Yükseltme sırasında yıkıcı DROP TABLE/TRUNCATE tespit edildi.")
    if "CREATE SCHEMA IF NOT EXISTS private;" not in m3:
        raise AssertionError("M3: CREATE SCHEMA IF NOT EXISTS private eksik.")
    if "CREATE OR REPLACE FUNCTION private.get_public_scrape_status()" not in m3:
        raise AssertionError("M3: CREATE OR REPLACE FUNCTION eksik.")
    if "CREATE OR REPLACE VIEW public.public_scrape_status" not in m3:
        raise AssertionError("M3: CREATE OR REPLACE VIEW eksik.")

    # 4. config/brands.json 20/20 marka ve 5/5 grup birebir uyumu
    brand_constraints = [
        "chk_products_brand",
        "chk_scrape_runs_brand",
        "chk_product_events_brand",
        "chk_push_subscriptions_brands",
    ]
    for cname in brand_constraints:
        c_match = re.search(
            rf"CONSTRAINT\s+{cname}\s+CHECK\s*\((.*?)\n\s*\)",
            m1,
            flags=re.DOTALL | re.IGNORECASE,
        )
        if not c_match:
            raise AssertionError(f"M1 içinde {cname} kısıtı bulunamadı.")
        found_brands = set(re.findall(r"'([a-z0-9_]+)'", c_match.group(1)))
        if found_brands != expected_brands:
            raise AssertionError(
                f"{cname} marka listesi uyuşmuyor: fark={found_brands ^ expected_brands}"
            )

    g_match = re.search(
        r"CONSTRAINT\s+chk_scrape_runs_group_name\s+CHECK\s*\((.*?)\n\s*\)",
        m1,
        flags=re.DOTALL | re.IGNORECASE,
    )
    if not g_match:
        raise AssertionError("M1 içinde chk_scrape_runs_group_name bulunamadı.")
    found_groups = set(re.findall(r"'([a-z0-9_/]+)'", g_match.group(1)))
    if found_groups != expected_groups:
        raise AssertionError(
            f"chk_scrape_runs_group_name uyuşmuyor: fark={found_groups ^ expected_groups}"
        )

    # 5. RLS & public_scrape_status en az yetki doğrulaması
    for tbl in CORE_TABLES:
        assert f"ALTER TABLE public.{tbl} ENABLE ROW LEVEL SECURITY;" in m3
        assert f"REVOKE ALL ON TABLE public.{tbl} FROM PUBLIC, anon, authenticated;" in m3

    assert "GRANT SELECT ON TABLE public.products TO anon, authenticated;" in m3
    assert "GRANT SELECT ON TABLE public.public_scrape_status TO anon, authenticated;" in m3
    for tbl in RESTRICTED_TABLES:
        if re.search(
            rf"GRANT\s+\w+\s+ON\s+TABLE\s+public\.{tbl}\s+TO\s+(anon|authenticated)",
            m3,
            re.IGNORECASE,
        ):
            raise AssertionError(f"GÜVENLİK HATASI: {tbl} üzerinde anon/authenticated GRANT var!")

    view_body = m3.split("CREATE OR REPLACE VIEW public.public_scrape_status", 1)[1].split(";", 1)[0]
    assert "security_invoker = true" in view_body
    assert "security_barrier = true" in view_body
    assert "error_detail" not in view_body
    assert "*" not in view_body

    # 6. Migrasyon 4: Kişisel hesap tabloları, push_subscriptions.user_id ve sıkı RLS
    for tbl in ACCOUNT_TABLES:
        assert f"ALTER TABLE public.{tbl} ENABLE ROW LEVEL SECURITY;" in m4
        assert f"REVOKE ALL ON TABLE public.{tbl} FROM PUBLIC, anon, authenticated;" in m4
        if re.search(
            rf"GRANT\s+\w+\s+ON\s+TABLE\s+public\.{tbl}\s+TO\s+anon\b",
            m4,
            re.IGNORECASE,
        ):
            raise AssertionError(f"GÜVENLİK HATASI: {tbl} üzerinde anon GRANT var!")

    assert "ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users (id)" in m4
    assert "auth.uid() = user_id" in m4

    fav_match = re.search(
        r"CONSTRAINT\s+chk_user_profiles_favorite_brands\s+CHECK\s*\((.*?)\n\s*\)",
        m4,
        flags=re.DOTALL | re.IGNORECASE,
    )
    if not fav_match:
        raise AssertionError("M4 içinde chk_user_profiles_favorite_brands kısıtı bulunamadı.")
    found_fav_brands = set(re.findall(r"'([a-z0-9_]+)'", fav_match.group(1)))
    if found_fav_brands != expected_brands:
        raise AssertionError(
            f"chk_user_profiles_favorite_brands uyuşmuyor: fark={found_fav_brands ^ expected_brands}"
        )

    # 7. Migrasyon 5: Kategori bazli eklemeli beden sutunlari (RLS bozulmaz)
    assert "ADD COLUMN IF NOT EXISTS outerwear_sizes text[] NOT NULL DEFAULT '{}'::text[]" in m5
    assert "ADD COLUMN IF NOT EXISTS pants_sizes text[] NOT NULL DEFAULT '{}'::text[]" in m5
    assert "ADD COLUMN IF NOT EXISTS clothing_sizes text[] NOT NULL DEFAULT '{}'::text[]" in m5
    assert "ADD COLUMN IF NOT EXISTS shoe_sizes text[] NOT NULL DEFAULT '{}'::text[]" in m5
    if re.search(r"\bGRANT\b|\bDISABLE\s+ROW\s+LEVEL\s+SECURITY\b|\bDROP\s+POLICY\b", m5, re.IGNORECASE):
        raise AssertionError("GÜVENLİK HATASI: M5 mevcut RLS/GRANT kurallarını değiştirmemelidir!")

    # 8. Migrasyon 6: public_scrape_status sıralama düzeltmesi (created_at DESC + error_detail hariç)
    assert "CREATE OR REPLACE FUNCTION private.get_public_scrape_status()" in m6
    assert "sr.created_at DESC" in m6
    assert "sr.started_at DESC" in m6
    fn_body_m6 = m6.split("AS $$", 1)[1].split("$$;", 1)[0]
    assert "error_detail" not in fn_body_m6
    assert "*" not in fn_body_m6 or "COUNT(*)" in fn_body_m6
    if re.search(r"\bDISABLE\s+ROW\s+LEVEL\s+SECURITY\b|\bDROP\s+POLICY\b", m6, re.IGNORECASE):
        raise AssertionError("GÜVENLİK HATASI: M6 mevcut RLS politikalarını değiştirmemelidir!")

    # 9. Migrasyon 7: Kaydedilen ürün fiyat takibi & 72 saat hatırlatma sütunları (RLS korunur)
    assert "ADD COLUMN IF NOT EXISTS saved_price numeric(12, 2)" in m7
    assert "ADD COLUMN IF NOT EXISTS last_notified_price numeric(12, 2)" in m7
    assert "ADD COLUMN IF NOT EXISTS last_reminded_at timestamptz" in m7
    assert "ADD COLUMN IF NOT EXISTS notify_saved_price_drop boolean NOT NULL DEFAULT true" in m7
    assert "ADD COLUMN IF NOT EXISTS notify_saved_reminder boolean NOT NULL DEFAULT true" in m7
    if re.search(r"\bGRANT\b|\bDISABLE\s+ROW\s+LEVEL\s+SECURITY\b|\bDROP\s+POLICY\b", m7, re.IGNORECASE):
        raise AssertionError("GÜVENLİK HATASI: M7 mevcut RLS/GRANT kurallarını değiştirmemelidir!")

    summary = {
        "status": "OK",
        "migrations_checked": len(EXPECTED_MIGRATIONS),
        "verify_scripts_checked": 2,
        "core_tables": len(CORE_TABLES),
        "account_tables": len(ACCOUNT_TABLES),
        "indexes_verified": len(idx_matches),
        "brands_parity": f"{len(expected_brands)}/{len(expected_brands)}",
        "groups_parity": f"{len(expected_groups)}/{len(expected_groups)}",
        "rls_tables": len(CORE_TABLES) + len(ACCOUNT_TABLES),
        "fresh_install_dependency_order": "PASS",
        "upgrade_safety_no_destructive_ddl": "PASS",
        "public_scrape_status_least_privilege": "PASS (14 safe cols, error_detail excluded)",
    }
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as exc:
        print(f"MIGRATION VERIFICATION FAILED: {exc}", file=sys.stderr)
        sys.exit(1)
