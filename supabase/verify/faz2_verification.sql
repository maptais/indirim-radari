-- ============================================================================
-- Faz 2 Dogrulama Betigi (Supabase SQL Editor veya psql ile tek seferde calistir)
-- NOT: Tum testler tek bir BEGIN ... ROLLBACK blogu icinde kosar; canli/test
--      veritabaninda hicbir sentetik kayit birakmaz.
-- ============================================================================

-- 0. Kesin PostgreSQL alt surumunu kaydet (Faz 2 cikis kaydi icin)
SELECT version() AS postgres_version;

BEGIN;

-- ============================================================================
-- 1. Tablo, View, Indeks ve RLS Varlik Kontrolleri
-- ============================================================================
DO $$
DECLARE
  v_rls_disabled integer;
  v_has_error_detail boolean;
  v_view_options text[];
BEGIN
  -- 5 cekirdek tablonun tamaminda RLS acik olmali
  SELECT COUNT(*)
  INTO v_rls_disabled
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

  IF v_rls_disabled <> 5 THEN
    RAISE EXCEPTION 'RLS beklenen 5 tabloda acik degil (bulunan: %)', v_rls_disabled;
  END IF;

  -- public_scrape_status view'i error_detail sutununu ASLA icermemeli
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'public_scrape_status'
      AND column_name = 'error_detail'
  ) INTO v_has_error_detail;

  IF v_has_error_detail THEN
    RAISE EXCEPTION 'GUVENLIK HATASI: public_scrape_status error_detail sutununu aciga cikariyor!';
  END IF;

  -- public_scrape_status view'i security_invoker=true ile tanimli olmali
  SELECT c.reloptions
  INTO v_view_options
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'public_scrape_status';

  IF v_view_options IS NULL OR NOT ('security_invoker=true' = ANY(v_view_options)) THEN
    RAISE EXCEPTION 'GUVENLIK HATASI: public_scrape_status security_invoker=true degil (options: %)', v_view_options;
  END IF;

  RAISE NOTICE '[OK] 5 tabloda RLS aktif, public_scrape_status guvenli ve security_invoker=true.';
END
$$;

-- ============================================================================
-- 2. Sema Kisitlari, Gercek Indirim Hesabi, Stok JSONB ve Tekillestirme Testleri
-- ============================================================================
DO $$
DECLARE
  v_prod_id uuid;
  v_run_id uuid := gen_random_uuid();
  v_event_id uuid;
  v_sub_id uuid;
  v_discount numeric(5, 2);
  v_list_discount numeric(5, 2);
  v_in_stock text[];
  v_has_critical boolean;
BEGIN
  -- 2a. Gecerli urun ekleme (ilk gozlem: prev_verified_price NULL -> discount_rate = 0)
  INSERT INTO public.products (
    brand, external_id, title, gender, category_type,
    product_url, image_url, list_price, current_price,
    sizes, is_active, last_seen_run_id
  ) VALUES (
    'zara', 'test-ext-001', 'Keten Gomlek', 'men', 'clothing',
    'https://www.zara.com/tr/keten-gomlek-p001.html',
    'https://static.zara.net/photos/test-001.jpg',
    1500.00, 1000.00,
    '[{"size":"M","status":"in_stock","qty":10},{"size":"L","status":"critical","qty":2},{"size":"XL","status":"out_of_stock","qty":0},{"size":"S","status":"unknown","qty":null}]'::jsonb,
    true, v_run_id
  )
  RETURNING id, discount_rate, list_discount_rate, in_stock_sizes, has_critical_stock
  INTO v_prod_id, v_discount, v_list_discount, v_in_stock, v_has_critical;

  IF v_discount <> 0.00 THEN
    RAISE EXCEPTION 'Ilk gozlemde discount_rate 0.00 olmali, bulunan: %', v_discount;
  END IF;
  IF v_list_discount <> 33.33 THEN
    RAISE EXCEPTION 'list_discount_rate 33.33 olmali, bulunan: %', v_list_discount;
  END IF;
  IF v_in_stock <> ARRAY['L', 'M']::text[] OR v_has_critical <> true THEN
    RAISE EXCEPTION 'Stok tetikleyicisi hatali: in_stock=%, has_critical=%', v_in_stock, v_has_critical;
  END IF;

  -- 2b. Dogrulanmis gercek fiyat dususu (1000 -> 800 TL = %20.00)
  UPDATE public.products
  SET prev_verified_price = 1000.00,
      prev_price_at = now() - interval '1 hour',
      current_price = 800.00
  WHERE id = v_prod_id
  RETURNING discount_rate INTO v_discount;

  IF v_discount <> 20.00 THEN
    RAISE EXCEPTION 'Gercek indirim orani 20.00 olmali, bulunan: %', v_discount;
  END IF;

  -- 2c. (brand, external_id) benzersiz cakisma testi
  BEGIN
    INSERT INTO public.products (
      brand, external_id, title, gender, product_url, current_price
    ) VALUES (
      'zara', 'test-ext-001', 'Mukerrer', 'men', 'https://www.zara.com/tr/dup', 500.00
    );
    RAISE EXCEPTION 'Beklenen unique_violation olusmadi!';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- 2d. http:// urun baglantisi reddedilmeli
  BEGIN
    INSERT INTO public.products (
      brand, external_id, title, gender, product_url, current_price
    ) VALUES (
      'zara', 'test-http-bad', 'Guvensiz Link', 'men', 'http://www.zara.com/tr/bad', 500.00
    );
    RAISE EXCEPTION 'http:// baglantisi reddedilmedi!';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  -- 2e. Gecersiz stok JSONB (unknown durumunda sayisal qty) reddedilmeli
  BEGIN
    INSERT INTO public.products (
      brand, external_id, title, gender, product_url, current_price, sizes
    ) VALUES (
      'zara', 'test-bad-size', 'Bozuk Stok', 'men', 'https://www.zara.com/tr/bad-size', 500.00,
      '[{"size":"M","status":"unknown","qty":5}]'::jsonb
    );
    RAISE EXCEPTION 'unknown + sayisal qty reddedilmedi!';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  -- 2f. product_events + push_subscriptions + notification_deliveries tekillestirme
  INSERT INTO public.product_events (
    product_id, run_id, event_type, brand, gender,
    old_price, new_price, discount_rate, affected_sizes, dedupe_key
  ) VALUES (
    v_prod_id, v_run_id, 'price_drop', 'zara', 'men',
    1000.00, 800.00, 20.00, ARRAY['L', 'M'], 'price_drop:' || v_prod_id || ':1000->800'
  )
  RETURNING id INTO v_event_id;

  INSERT INTO public.push_subscriptions (
    endpoint, p256dh, auth, owner_token_hash, genders, sizes, brands, min_discount
  ) VALUES (
    'https://fcm.googleapis.com/fcm/send/test-endpoint-001',
    'BTestP256dhKeyValue',
    'TestAuthSecret',
    repeat('a', 64),
    ARRAY['men', 'unisex'],
    ARRAY['M', 'L'],
    ARRAY['zara'],
    15
  )
  RETURNING id INTO v_sub_id;

  INSERT INTO public.notification_deliveries (event_id, subscription_id, status, http_status)
  VALUES (v_event_id, v_sub_id, 'sent', 201);

  -- Ayni (event_id, subscription_id) ikinci kez eklenememeli
  BEGIN
    INSERT INTO public.notification_deliveries (event_id, subscription_id, status, http_status)
    VALUES (v_event_id, v_sub_id, 'sent', 201);
    RAISE EXCEPTION 'Mukerrer notification_deliveries engellenmedi!';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- min_discount > 100 reddedilmeli
  BEGIN
    INSERT INTO public.push_subscriptions (
      endpoint, p256dh, auth, owner_token_hash, min_discount
    ) VALUES (
      'https://fcm.googleapis.com/fcm/send/test-endpoint-bad',
      'key', 'auth', repeat('b', 64), 101
    );
    RAISE EXCEPTION 'min_discount > 100 reddedilmedi!';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  -- scrape_runs ornek kaydi (ham error_detail iceriyor)
  INSERT INTO public.scrape_runs (
    run_id, group_name, brand, status, duration_ms,
    scraped_count, upserted_count, error_code, error_detail
  ) VALUES (
    v_run_id, 'inditex', 'zara', 'partial', 209500,
    420, 415, 'SOFT_BUDGET_REACHED', 'INTERNAL_STACK_TRACE_SHOULD_NEVER_LEAK'
  );

  -- Pasif urun ekle (anon gorememeli)
  INSERT INTO public.products (
    brand, external_id, title, gender, product_url, current_price, is_active
  ) VALUES (
    'zara', 'test-inactive-001', 'Pasif Urun', 'women', 'https://www.zara.com/tr/pasif', 499.00, false
  );

  RAISE NOTICE '[OK] Tum sema kisitlari, gercek indirim hesabi, stok JSONB ve tekillestirme dogrulandi.';
END
$$;

-- ============================================================================
-- 3. anon RLS ve Yetki Reddetme Senaryolari
-- ============================================================================
DO $$
DECLARE
  v_active_seen integer;
  v_inactive_seen integer;
  v_status_seen integer;
BEGIN
  EXECUTE 'SET LOCAL ROLE anon';

  -- 3a. anon yalnizca aktif products okuyabilmeli
  SELECT COUNT(*) INTO v_active_seen
  FROM public.products
  WHERE external_id = 'test-ext-001';

  SELECT COUNT(*) INTO v_inactive_seen
  FROM public.products
  WHERE external_id = 'test-inactive-001';

  IF v_active_seen <> 1 OR v_inactive_seen <> 0 THEN
    RAISE EXCEPTION 'anon products RLS hatasi: active_seen=%, inactive_seen=%', v_active_seen, v_inactive_seen;
  END IF;

  -- 3b. anon public_scrape_status view'ini okuyabilmeli
  SELECT COUNT(*) INTO v_status_seen
  FROM public.public_scrape_status
  WHERE brand = 'zara' AND status = 'partial' AND active_product_count >= 1;

  IF v_status_seen <> 1 THEN
    RAISE EXCEPTION 'anon public_scrape_status okuma hatasi: bulunan=%', v_status_seen;
  END IF;

  -- 3c. anon products yazma -> REDDEDILMELI
  BEGIN
    INSERT INTO public.products (brand, external_id, title, gender, product_url, current_price)
    VALUES ('zara', 'anon-hack', 'Hack', 'men', 'https://www.zara.com/tr/hack', 10.00);
    RAISE EXCEPTION 'GUVENLIK HATASI: anon products INSERT basarili oldu!';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- 3d. anon push_subscriptions okuma -> REDDEDILMELI
  BEGIN
    PERFORM 1 FROM public.push_subscriptions LIMIT 1;
    RAISE EXCEPTION 'GUVENLIK HATASI: anon push_subscriptions SELECT basarili oldu!';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- 3e. anon push_subscriptions yazma -> REDDEDILMELI
  BEGIN
    INSERT INTO public.push_subscriptions (endpoint, p256dh, auth, owner_token_hash)
    VALUES ('https://fcm.googleapis.com/fcm/send/anon-hack', 'k', 'a', repeat('c', 64));
    RAISE EXCEPTION 'GUVENLIK HATASI: anon push_subscriptions INSERT basarili oldu!';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- 3f. anon ham scrape_runs okuma -> REDDEDILMELI
  BEGIN
    PERFORM 1 FROM public.scrape_runs LIMIT 1;
    RAISE EXCEPTION 'GUVENLIK HATASI: anon scrape_runs SELECT basarili oldu!';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- 3g. anon product_events okuma -> REDDEDILMELI
  BEGIN
    PERFORM 1 FROM public.product_events LIMIT 1;
    RAISE EXCEPTION 'GUVENLIK HATASI: anon product_events SELECT basarili oldu!';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- 3h. anon notification_deliveries okuma -> REDDEDILMELI
  BEGIN
    PERFORM 1 FROM public.notification_deliveries LIMIT 1;
    RAISE EXCEPTION 'GUVENLIK HATASI: anon notification_deliveries SELECT basarili oldu!';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  EXECUTE 'RESET ROLE';
  RAISE NOTICE '[OK] Tum anon RLS ve yetki reddetme senaryolari gecti.';
END
$$;

-- ============================================================================
-- 4. 10.000 Sentetik Urun Olceginde Indeks Kullanimi (EXPLAIN ANALYZE)
-- ============================================================================
INSERT INTO public.products (
  brand,
  external_id,
  title,
  gender,
  category_type,
  product_url,
  image_url,
  list_price,
  current_price,
  prev_verified_price,
  prev_price_at,
  sizes,
  is_active,
  updated_at
)
SELECT
  (ARRAY[
    'zara', 'pullandbear', 'bershka', 'lefties', 'massimodutti',
    'fashfed',
    'mango', 'mango_outlet', 'trendyolmilla', 'trendyolman',
    'defacto', 'hm', 'mavi', 'jackjones',
    'barcin', 'sportive', 'instreet', 'sneaksup', 'adidas_outlet', 'puma_outlet'
  ])[1 + (g % 20)] AS brand,
  'synth-' || g::text AS external_id,
  'Sentetik Urun #' || g::text AS title,
  (ARRAY['men', 'women', 'unisex'])[1 + (g % 3)] AS gender,
  CASE WHEN (g % 20) >= 14 THEN 'shoes' ELSE 'clothing' END AS category_type,
  'https://www.zara.com/tr/urun-' || g::text AS product_url,
  'https://static.zara.net/img-' || g::text || '.jpg' AS image_url,
  1200.00::numeric(12, 2) AS list_price,
  (1000.00 - ((g % 60) * 10.00))::numeric(12, 2) AS current_price,
  CASE WHEN (g % 3) = 0 THEN 1000.00::numeric(12, 2) ELSE NULL END AS prev_verified_price,
  CASE WHEN (g % 3) = 0 THEN now() - ((g % 72) * interval '1 hour') ELSE NULL END AS prev_price_at,
  CASE
    WHEN (g % 5) = 0 THEN '[{"size":"M","status":"critical","qty":1},{"size":"L","status":"in_stock","qty":8}]'::jsonb
    WHEN (g % 5) = 1 THEN '[{"size":"S","status":"in_stock","qty":5},{"size":"M","status":"out_of_stock","qty":0}]'::jsonb
    WHEN (g % 5) = 2 THEN '[{"size":"42","status":"in_stock","qty":4},{"size":"43","status":"critical","qty":2}]'::jsonb
    ELSE '[{"size":"L","status":"in_stock","qty":12},{"size":"XL","status":"unknown","qty":null}]'::jsonb
  END AS sizes,
  (g % 10) <> 0 AS is_active,
  now() - ((g % 5000) * interval '1 minute') AS updated_at
FROM generate_series(1, 10000) AS g;

ANALYZE public.products;

-- Gercek istemci (anon + RLS) sorgu planlarini olcmek icin anon rolune gec
SET LOCAL ROLE anon;

-- 4a. Varsayilan indirim akisi (beklenen: Index Scan on idx_products_active_discount_id)
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, brand, title, gender, current_price, prev_verified_price, discount_rate, has_critical_stock
FROM public.products
WHERE is_active = true
ORDER BY discount_rate DESC, id ASC
LIMIT 24;

-- 4b. Marka + cinsiyet filtreli ilk sayfa (beklenen: Index Scan on idx_products_active_brand_gender_discount_id)
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, brand, title, gender, current_price, discount_rate
FROM public.products
WHERE is_active = true
  AND brand = 'zara'
  AND gender = 'women'
ORDER BY discount_rate DESC, id ASC
LIMIT 24;

-- 4c. Stokta olan beden filtreli sorgu (beklenen: Bitmap Index Scan on idx_products_in_stock_sizes_gin)
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, brand, title, gender, current_price, discount_rate, in_stock_sizes
FROM public.products
WHERE is_active = true
  AND in_stock_sizes && ARRAY['42']::text[]
ORDER BY discount_rate DESC, id ASC
LIMIT 24;

-- 4d. En son guncellenenler siralamasi (beklenen: Index Scan on idx_products_updated_at_desc)
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, brand, title, updated_at
FROM public.products
WHERE is_active = true
ORDER BY updated_at DESC, id ASC
LIMIT 24;

-- Temizlik: tum sentetik verileri geri al
ROLLBACK;
