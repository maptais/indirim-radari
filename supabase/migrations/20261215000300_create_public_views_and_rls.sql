-- ============================================================================
-- Faz 2 / Migrasyon 3: Guvenli public_scrape_status View'i ve RLS Politikalari
-- Hedef: Supabase Managed PostgreSQL 17.x
-- Kural: .cursor/rules/01-guvenlik.mdc
--   - Tum tablolarda RLS zorunlu.
--   - anon yalnizca products (is_active = true) ve public_scrape_status okuyabilir.
--   - Ham scrape_runs (error_detail dahil), push_subscriptions, product_events ve
--     notification_deliveries anon erisimine tamamen kapalidir.
-- ============================================================================

-- 1. PostgREST disinda tutulan ozel sema ve guvenli ozet fonksiyonu
--    public_scrape_status view'i security_invoker = true ile calisir; ham
--    scrape_runs tablosuna anon'un hicbir dogrudan yetkisi yoktur.
CREATE SCHEMA IF NOT EXISTS private;

REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO anon, authenticated, service_role;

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
    ORDER BY sr.brand, sr.finished_at DESC, sr.run_id DESC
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

-- 2. public_scrape_status View'i (yalnizca guvenli ozet sutunlari; error_detail HARIC)
--    security_invoker = true + security_barrier = true ile Supabase Security Advisor uyumlu.
CREATE OR REPLACE VIEW public.public_scrape_status
WITH (security_invoker = true, security_barrier = true)
AS
SELECT
  s.run_id,
  s.group_name,
  s.brand,
  s.status,
  s.started_at,
  s.finished_at,
  s.duration_ms,
  s.scraped_count,
  s.upserted_count,
  s.deactivated_count,
  s.events_created_count,
  s.budget_exhausted,
  s.error_code,
  s.active_product_count
FROM private.get_public_scrape_status() AS s;

-- 3. Tum tablolarda Row Level Security (RLS) etkinlestir
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scrape_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_deliveries ENABLE ROW LEVEL SECURITY;

-- 4. En az yetki ilkesi (Least Privilege): once PUBLIC/anon/authenticated yetkilerini sifirla
REVOKE ALL ON TABLE public.products FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.scrape_runs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.product_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.push_subscriptions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.notification_deliveries FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.public_scrape_status FROM PUBLIC, anon, authenticated;

-- Yardimci tetikleyici ve dogrulama fonksiyonlarinin yetkilerini sinirla
REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_product_stock_fields() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_valid_sizes_jsonb(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO service_role;
GRANT EXECUTE ON FUNCTION public.sync_product_stock_fields() TO service_role;
GRANT EXECUTE ON FUNCTION public.is_valid_sizes_jsonb(jsonb) TO service_role;

-- Supabase disi yerel PostgreSQL 17 testleri icin public sema USAGE yetkisi
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- anon ve authenticated yalnizca products ve public_scrape_status okuyabilir
GRANT SELECT ON TABLE public.products TO anon, authenticated;
GRANT SELECT ON TABLE public.public_scrape_status TO anon, authenticated;

-- service_role sunucu tarafi (scraper, notifier, yetkilendirilmis API rotalari) icin tam yetkili
GRANT ALL ON TABLE public.products TO service_role;
GRANT ALL ON TABLE public.scrape_runs TO service_role;
GRANT ALL ON TABLE public.product_events TO service_role;
GRANT ALL ON TABLE public.push_subscriptions TO service_role;
GRANT ALL ON TABLE public.notification_deliveries TO service_role;
GRANT SELECT ON TABLE public.public_scrape_status TO service_role;

-- 5. RLS Politikalari

-- products: anon/authenticated yalnizca aktif urunleri okuyabilir; yazma yasak.
CREATE POLICY products_select_active_public
  ON public.products
  FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

CREATE POLICY products_all_service_role
  ON public.products
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- scrape_runs: anon/authenticated icin HICBIR politika yok (tamamen kapali).
CREATE POLICY scrape_runs_all_service_role
  ON public.scrape_runs
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- product_events: anon/authenticated icin HICBIR politika yok (tamamen kapali).
CREATE POLICY product_events_all_service_role
  ON public.product_events
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- push_subscriptions: anon/authenticated icin HICBIR politika yok (tamamen kapali).
CREATE POLICY push_subscriptions_all_service_role
  ON public.push_subscriptions
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- notification_deliveries: anon/authenticated icin HICBIR politika yok (tamamen kapali).
CREATE POLICY notification_deliveries_all_service_role
  ON public.notification_deliveries
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
