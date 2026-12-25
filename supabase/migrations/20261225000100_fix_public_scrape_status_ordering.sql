-- ============================================================================
-- Migrasyon 6: public_scrape_status En Guncel Tarama Siralamasi Duzeltmesi
-- Hedef: Supabase Managed PostgreSQL 17.x
-- Sorun:
--   `scrape_runs.started_at` ve `finished_at` istemci/tarayici saatinden yazildigi
--   icin yerel makine saati ileride olan eski bir tarama (orn. 25 Ara 15:45),
--   daha sonra gercek UTC saatinde calisan GitHub Actions taramasini
--   `ORDER BY finished_at DESC` siralamasinda golgeliyordu.
-- Cozum:
--   Sunucu tarafi eklenme zamani (`created_at DESC`) birincil siralama anahtari
--   yapilir; ayni islem/saniye icindeki esitliklerde `finished_at DESC`,
--   `started_at DESC`, `run_id DESC` uygulanir. Mevcut RLS ve en az yetki
--   politikasi (`error_detail` haric 14 guvenli sutun) aynen korunur.
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_scrape_runs_brand_created_finished
  ON public.scrape_runs (brand, created_at DESC, finished_at DESC, started_at DESC, run_id DESC);

CREATE OR REPLACE FUNCTION private.get_public_scrape_status()
RETURNS TABLE (
  run_id uuid,
  group_name text,
  brand text,
  status text,
  started_at timestamptz,
  finished_at timestamptz,
  duration_ms integer,
  scraped_count integer,
  upserted_count integer,
  deactivated_count integer,
  events_created_count integer,
  budget_exhausted boolean,
  error_code text,
  active_product_count bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH latest_runs AS (
    SELECT DISTINCT ON (sr.brand)
      sr.run_id,
      sr.group_name,
      sr.brand,
      sr.status,
      sr.started_at,
      sr.finished_at,
      sr.duration_ms,
      sr.scraped_count,
      sr.upserted_count,
      sr.deactivated_count,
      sr.events_created_count,
      sr.budget_exhausted,
      sr.error_code
    FROM public.scrape_runs AS sr
    ORDER BY
      sr.brand,
      sr.created_at DESC,
      sr.finished_at DESC,
      sr.started_at DESC,
      sr.run_id DESC
  ),
  active_counts AS (
    SELECT
      p.brand,
      COUNT(*)::bigint AS active_product_count
    FROM public.products AS p
    WHERE p.is_active = true
    GROUP BY p.brand
  )
  SELECT
    lr.run_id,
    lr.group_name,
    lr.brand,
    lr.status,
    lr.started_at,
    lr.finished_at,
    lr.duration_ms,
    lr.scraped_count,
    lr.upserted_count,
    lr.deactivated_count,
    lr.events_created_count,
    lr.budget_exhausted,
    lr.error_code,
    COALESCE(ac.active_product_count, 0::bigint) AS active_product_count
  FROM latest_runs AS lr
  LEFT JOIN active_counts AS ac
    ON ac.brand = lr.brand;
$$;

REVOKE ALL ON FUNCTION private.get_public_scrape_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.get_public_scrape_status() TO anon, authenticated, service_role;
