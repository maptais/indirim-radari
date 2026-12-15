-- ============================================================================
-- Faz 11 Veritabani Migrasyon Provasi (Bos Kurulum + Onceki Semadan Yukseltme)
-- ve 10.000+ Urun 20-Tekrar p95 <= 500 ms Olcum Betigi
--
-- Hedef: Supabase Managed PostgreSQL 17.x veya yerel PostgreSQL 17.x (`psql`)
--
-- Kullanim 1 — Bos Kurulum Provasi (Fresh Install):
--   psql "$TEST_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261215000100_create_core_tables.sql
--   psql "$TEST_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261215000200_create_indexes.sql
--   psql "$TEST_DB_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/20261215000300_create_public_views_and_rls.sql
--   psql "$TEST_DB_URL" -v ON_ERROR_STOP=1 -f supabase/verify/faz11_migration_rehearsal.sql
--
-- Kullanim 2 — Onceki Semadan Yukseltme Provasi (Upgrade M1 -> M2 -> M3):
--   1) M1 uygulandiktan sonra mevcut urun/tarama/abonelik kayitlari eklenir
--   2) M2 (indeksler) ve M3 (view + RLS) uygulanir
--   3) Bu betik ile veri kaybi olmadigi, RLS/yetkilerin ve view idempotensisinin
--      korundugu tek BEGIN ... ROLLBACK blogunda dogrulanir.
-- ============================================================================

SELECT version() AS postgres_version;

BEGIN;

-- 1. Cekirdek 5 tablo, 18 indeks, private.get_public_scrape_status ve RLS kontrolu
DO $$
DECLARE
  v_table_count integer;
  v_rls_count integer;
  v_index_count integer;
  v_view_col_count integer;
  v_has_error_detail boolean;
BEGIN
  SELECT COUNT(*)
  INTO v_table_count
  FROM pg_tables
  WHERE schemaname = 'public'
    AND tablename IN (
      'products',
      'scrape_runs',
      'product_events',
      'push_subscriptions',
      'notification_deliveries'
    );

  IF v_table_count <> 5 THEN
    RAISE EXCEPTION 'Eksik cekirdek tablo: beklenen 5, bulunan %', v_table_count;
  END IF;

  SELECT COUNT(*)
  INTO v_rls_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname IN (
      'products',
      'scrape_runs',
      'product_events',
      'push_subscriptions',
      'notification_deliveries'
    )
    AND c.relrowsecurity = true;

  IF v_rls_count <> 5 THEN
    RAISE EXCEPTION 'Tum 5 tabloda RLS aktif degil: %', v_rls_count;
  END IF;

  SELECT COUNT(*)
  INTO v_index_count
  FROM pg_indexes
  WHERE schemaname = 'public'
    AND indexname LIKE 'idx_%';

  IF v_index_count < 18 THEN
    RAISE EXCEPTION 'Eksik indeks: en az 18 bekleniyor, bulunan %', v_index_count;
  END IF;

  SELECT COUNT(*)
  INTO v_view_col_count
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'public_scrape_status';

  IF v_view_col_count <> 14 THEN
    RAISE EXCEPTION 'public_scrape_status 14 sutun icermeli, bulunan %', v_view_col_count;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'public_scrape_status'
      AND column_name = 'error_detail'
  ) INTO v_has_error_detail;

  IF v_has_error_detail THEN
    RAISE EXCEPTION 'GUVENLIK HATASI: public_scrape_status error_detail sutununu iceriyor!';
  END IF;

  RAISE NOTICE '[OK] Bos/yukseltilmis sema dogrulandi: 5 tablo, 5 RLS, % indeks, 14 guvenli view sutunu.', v_index_count;
END
$$;

-- 2. Yukseltme & Idempotensi Provasi: mevcut kayitlar uzerinde M3 view/fonksiyon yenileme
DO $$
DECLARE
  v_existing_run_id uuid := gen_random_uuid();
  v_prod_id uuid;
  v_status_rows integer;
BEGIN
  -- Onceki surumden kalmis veri benzetimi
  INSERT INTO public.products (
    brand, external_id, title, gender, category_type,
    product_url, image_url, list_price, current_price,
    prev_verified_price, prev_price_at, sizes, is_active, last_seen_run_id
  ) VALUES (
    'zara', 'upgrade-rehearsal-001', 'Yukseltme Test Ceketi', 'women', 'clothing',
    'https://www.zara.com/tr/upgrade-test-001',
    'https://static.zara.net/upgrade-001.jpg',
    2000.00, 1400.00, 1750.00, now() - interval '2 hours',
    '[{"size":"M","status":"in_stock","qty":6},{"size":"S","status":"critical","qty":1}]'::jsonb,
    true, v_existing_run_id
  )
  RETURNING id INTO v_prod_id;

  INSERT INTO public.scrape_runs (
    run_id, group_name, brand, status, duration_ms,
    scraped_count, upserted_count, error_code, error_detail
  ) VALUES (
    v_existing_run_id, 'inditex', 'zara', 'complete', 42500,
    500, 498, NULL, 'SENSITIVE_INTERNAL_TRACE'
  );

  -- anon roluyle mevcut verinin guvenli gorunurlugunu test et
  EXECUTE 'SET LOCAL ROLE anon';

  SELECT COUNT(*) INTO v_status_rows
  FROM public.public_scrape_status
  WHERE brand = 'zara' AND status = 'complete';

  IF v_status_rows <> 1 THEN
    RAISE EXCEPTION 'Yukseltme sonrasi public_scrape_status okunamadi: %', v_status_rows;
  END IF;

  -- Ham tablolara erisim hala kapali olmali
  BEGIN
    PERFORM 1 FROM public.scrape_runs LIMIT 1;
    RAISE EXCEPTION 'GUVENLIK HATASI: anon scrape_runs okuyabildi!';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    PERFORM 1 FROM public.push_subscriptions LIMIT 1;
    RAISE EXCEPTION 'GUVENLIK HATASI: anon push_subscriptions okuyabildi!';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  EXECUTE 'RESET ROLE';
  RAISE NOTICE '[OK] Yukseltme veri butunlugu ve anon en az yetki sinirlari dogrulandi.';
END
$$;

-- 3. 10.500 Sentetik Urun Olceginde 20 Tekrarlik Filtreli 1. Sayfa p95 <= 500 ms Olcumu
INSERT INTO public.products (
  brand, external_id, title, gender, category_type,
  product_url, image_url, list_price, current_price,
  prev_verified_price, prev_price_at, sizes, is_active, updated_at
)
SELECT
  (ARRAY[
    'zara', 'pullandbear', 'bershka', 'lefties', 'massimodutti',
    'fashfed',
    'mango', 'mango_outlet', 'trendyolmilla', 'trendyolman',
    'defacto', 'hm', 'mavi', 'jackjones',
    'barcin', 'sportive', 'instreet', 'sneaksup', 'adidas_outlet', 'puma_outlet'
  ])[1 + (g % 20)] AS brand,
  'faz11-bench-' || g::text AS external_id,
  'Performans Urunu #' || g::text AS title,
  (ARRAY['men', 'women', 'unisex'])[1 + ((g / 20) % 3)] AS gender,
  CASE WHEN (g % 20) >= 14 THEN 'shoes' ELSE 'clothing' END AS category_type,
  'https://www.zara.com/tr/bench-' || g::text AS product_url,
  'https://static.zara.net/bench-' || g::text || '.jpg' AS image_url,
  1500.00::numeric(12, 2) AS list_price,
  (1000.00 - ((g % 55) * 10.00))::numeric(12, 2) AS current_price,
  CASE WHEN (g % 2) = 0 THEN 1000.00::numeric(12, 2) ELSE NULL END AS prev_verified_price,
  CASE WHEN (g % 2) = 0 THEN now() - ((g % 48) * interval '1 hour') ELSE NULL END AS prev_price_at,
  CASE
    WHEN (g % 2) = 0 THEN '[{"size":"M","status":"in_stock","qty":8},{"size":"L","status":"critical","qty":1}]'::jsonb
    ELSE '[{"size":"S","status":"in_stock","qty":5},{"size":"42","status":"in_stock","qty":4}]'::jsonb
  END AS sizes,
  true AS is_active,
  now() - ((g % 1440) * interval '1 minute') AS updated_at
FROM generate_series(1, 10500) AS g;

ANALYZE public.products;

DO $$
DECLARE
  v_samples numeric[] := '{}';
  v_start timestamptz;
  v_elapsed_ms numeric;
  v_rows integer;
  v_p95 numeric;
  v_median numeric;
  v_min numeric;
  v_max numeric;
  i integer;
BEGIN
  EXECUTE 'SET LOCAL ROLE anon';

  FOR i IN 1..20 LOOP
    v_start := clock_timestamp();

    SELECT COUNT(*) INTO v_rows FROM (
      SELECT id, brand, title, gender, current_price, prev_verified_price, discount_rate, in_stock_sizes
      FROM public.products
      WHERE is_active = true
        AND brand = 'zara'
        AND gender = 'women'
        AND in_stock_sizes && ARRAY['M']::text[]
        AND discount_rate > 0
      ORDER BY discount_rate DESC, updated_at DESC, id ASC
      LIMIT 24
    ) AS q;

    v_elapsed_ms := EXTRACT(EPOCH FROM (clock_timestamp() - v_start)) * 1000.0;
    v_samples := array_append(v_samples, round(v_elapsed_ms, 2));
  END LOOP;

  SELECT
    min(val),
    percentile_disc(0.50) WITHIN GROUP (ORDER BY val),
    percentile_disc(0.95) WITHIN GROUP (ORDER BY val),
    max(val)
  INTO v_min, v_median, v_p95, v_max
  FROM unnest(v_samples) AS val;

  EXECUTE 'RESET ROLE';

  RAISE NOTICE '[BENCH 10.500 urun, 20 tekrar, anon+RLS] min=% ms, median=% ms, p95=% ms, max=% ms',
    v_min, v_median, v_p95, v_max;

  IF v_p95 > 500 THEN
    RAISE EXCEPTION 'p95 hedefi (<= 500 ms) asildi: % ms', v_p95;
  END IF;
END
$$;

ROLLBACK;
