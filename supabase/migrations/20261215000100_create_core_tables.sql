-- ============================================================================
-- Faz 2 / Migrasyon 1: Cekirdek Tablolar, Kisitlar ve Tetikleyiciler
-- Hedef: Supabase Managed PostgreSQL 17.x
-- Referans: config/brands.json (schema_version 1.0.0 — 5 grup, 20 marka)
-- ============================================================================

-- 1. Supabase disi yerel PostgreSQL test ortamlarinda standart rollerin
--    bulunmasini sagla (Supabase projesinde roller mevcut oldugu icin no-op).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
  END IF;
END
$$;

-- 2. Yardimci dogrulama ve tetikleyici fonksiyonlari
--    Beden bazli stok JSONB sema dogrulamasi:
--    Her oge: {"size": "<non-empty>", "status": "in_stock|critical|out_of_stock|unknown", "qty": <int|null>}
CREATE OR REPLACE FUNCTION public.is_valid_sizes_jsonb(payload jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = pg_catalog, public
AS $$
DECLARE
  item jsonb;
  v_size text;
  v_status text;
  v_qty_type text;
  v_qty numeric;
BEGIN
  IF jsonb_typeof(payload) <> 'array' THEN
    RETURN false;
  END IF;

  FOR item IN SELECT value FROM jsonb_array_elements(payload)
  LOOP
    IF jsonb_typeof(item) <> 'object' THEN
      RETURN false;
    END IF;

    IF jsonb_typeof(item -> 'size') <> 'string' THEN
      RETURN false;
    END IF;
    v_size := btrim(item ->> 'size');
    IF v_size = '' OR length(v_size) > 32 THEN
      RETURN false;
    END IF;

    IF jsonb_typeof(item -> 'status') <> 'string' THEN
      RETURN false;
    END IF;
    v_status := item ->> 'status';
    IF v_status NOT IN ('in_stock', 'critical', 'out_of_stock', 'unknown') THEN
      RETURN false;
    END IF;

    IF item ? 'qty' THEN
      v_qty_type := jsonb_typeof(item -> 'qty');
      IF v_qty_type NOT IN ('null', 'number') THEN
        RETURN false;
      END IF;

      IF v_qty_type = 'number' THEN
        v_qty := (item ->> 'qty')::numeric;
        IF v_qty < 0 OR v_qty <> trunc(v_qty) THEN
          RETURN false;
        END IF;
        -- Stok durumu 'unknown' ise sayisal adet tasimamali
        IF v_status = 'unknown' THEN
          RETURN false;
        END IF;
        -- Tukenmis bedende stok adedi 0 disinda olamaz
        IF v_status = 'out_of_stock' AND v_qty <> 0 THEN
          RETURN false;
        END IF;
        -- Stokta veya kritik bedende adet verilmisse 0 olamaz
        IF v_status IN ('in_stock', 'critical') AND v_qty = 0 THEN
          RETURN false;
        END IF;
      END IF;
    END IF;
  END LOOP;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- products.sizes JSONB degistiginde hizli filtreleme sütunlarini otomatik esitle
CREATE OR REPLACE FUNCTION public.sync_product_stock_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  SELECT
    COALESCE(
      ARRAY(
        SELECT DISTINCT btrim(elem ->> 'size')
        FROM jsonb_array_elements(NEW.sizes) AS elem
        WHERE (elem ->> 'status') IN ('in_stock', 'critical')
        ORDER BY 1
      ),
      '{}'::text[]
    ),
    COALESCE(
      ARRAY(
        SELECT DISTINCT btrim(elem ->> 'size')
        FROM jsonb_array_elements(NEW.sizes) AS elem
        WHERE (elem ->> 'status') = 'critical'
        ORDER BY 1
      ),
      '{}'::text[]
    )
  INTO NEW.in_stock_sizes, NEW.critical_sizes;

  NEW.has_critical_stock := cardinality(NEW.critical_sizes) > 0;

  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := now();
  END IF;

  RETURN NEW;
END;
$$;

-- 3. products tablosu
--    - (brand, external_id) benzersiz cakisma anahtari (upsert hedefi)
--    - Gercek dogrulanmis indirim orani (discount_rate) ile magaza liste
--      fiyat indirimi (list_discount_rate) kesin olarak ayrilir.
CREATE TABLE public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand text NOT NULL,
  external_id text NOT NULL,
  title text NOT NULL,
  gender text NOT NULL,
  category_type text NOT NULL DEFAULT 'clothing',
  product_url text NOT NULL,
  image_url text,
  currency text NOT NULL DEFAULT 'TRY',
  list_price numeric(12, 2),
  current_price numeric(12, 2) NOT NULL,
  prev_verified_price numeric(12, 2),
  prev_price_at timestamptz,
  discount_rate numeric(5, 2) GENERATED ALWAYS AS (
    CASE
      WHEN prev_verified_price IS NOT NULL
        AND prev_verified_price > 0
        AND current_price < prev_verified_price
      THEN LEAST(
        100.00::numeric(5, 2),
        GREATEST(
          0.00::numeric(5, 2),
          ROUND(((prev_verified_price - current_price) / prev_verified_price) * 100.0, 2)::numeric(5, 2)
        )
      )
      ELSE 0.00::numeric(5, 2)
    END
  ) STORED,
  list_discount_rate numeric(5, 2) GENERATED ALWAYS AS (
    CASE
      WHEN list_price IS NOT NULL
        AND list_price > 0
        AND current_price < list_price
      THEN LEAST(
        100.00::numeric(5, 2),
        GREATEST(
          0.00::numeric(5, 2),
          ROUND(((list_price - current_price) / list_price) * 100.0, 2)::numeric(5, 2)
        )
      )
      ELSE 0.00::numeric(5, 2)
    END
  ) STORED,
  sizes jsonb NOT NULL DEFAULT '[]'::jsonb,
  in_stock_sizes text[] NOT NULL DEFAULT '{}'::text[],
  critical_sizes text[] NOT NULL DEFAULT '{}'::text[],
  has_critical_stock boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  last_seen_run_id uuid,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_products_brand_external_id UNIQUE (brand, external_id),
  CONSTRAINT chk_products_brand CHECK (
    brand IN (
      'zara', 'pullandbear', 'bershka', 'lefties', 'massimodutti',
      'fashfed',
      'mango', 'mango_outlet', 'trendyolmilla', 'trendyolman',
      'defacto', 'hm', 'mavi', 'jackjones',
      'barcin', 'sportive', 'instreet', 'sneaksup', 'adidas_outlet', 'puma_outlet'
    )
  ),
  CONSTRAINT chk_products_external_id_nonempty CHECK (btrim(external_id) <> ''),
  CONSTRAINT chk_products_title_nonempty CHECK (btrim(title) <> ''),
  CONSTRAINT chk_products_gender CHECK (gender IN ('men', 'women', 'unisex')),
  CONSTRAINT chk_products_category_type CHECK (category_type IN ('clothing', 'shoes', 'mixed')),
  CONSTRAINT chk_products_product_url_https CHECK (product_url ~ '^https://[^[:space:]]+$'),
  CONSTRAINT chk_products_image_url_https CHECK (image_url IS NULL OR image_url ~ '^https://[^[:space:]]+$'),
  CONSTRAINT chk_products_currency CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT chk_products_list_price_positive CHECK (list_price IS NULL OR list_price > 0),
  CONSTRAINT chk_products_current_price_positive CHECK (current_price > 0),
  CONSTRAINT chk_products_prev_verified_price_positive CHECK (prev_verified_price IS NULL OR prev_verified_price > 0),
  CONSTRAINT chk_products_prev_price_pair CHECK (
    (prev_verified_price IS NULL AND prev_price_at IS NULL)
    OR (prev_verified_price IS NOT NULL AND prev_price_at IS NOT NULL)
  ),
  CONSTRAINT chk_products_sizes_valid CHECK (public.is_valid_sizes_jsonb(sizes))
);

CREATE TRIGGER trg_products_sync_stock_fields
  BEFORE INSERT OR UPDATE ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_product_stock_fields();

-- 4. scrape_runs tablosu
--    Ham hata detaylari (error_detail) yalnizca sunucu tarafinda saklanir;
--    anon erisimine tamamen kapalidir (public_scrape_status view'ina dahil edilmez).
CREATE TABLE public.scrape_runs (
  run_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_name text NOT NULL,
  brand text NOT NULL,
  status text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz NOT NULL DEFAULT now(),
  duration_ms integer NOT NULL DEFAULT 0,
  scraped_count integer NOT NULL DEFAULT 0,
  upserted_count integer NOT NULL DEFAULT 0,
  deactivated_count integer NOT NULL DEFAULT 0,
  events_created_count integer NOT NULL DEFAULT 0,
  skipped_kids_count integer NOT NULL DEFAULT 0,
  budget_exhausted boolean NOT NULL DEFAULT false,
  error_code text,
  error_detail text,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_scrape_runs_group_name CHECK (
    group_name IN (
      'inditex',
      'eren',
      'mango/trendyol',
      'independent_clothing',
      'independent_shoes'
    )
  ),
  CONSTRAINT chk_scrape_runs_brand CHECK (
    brand IN (
      'zara', 'pullandbear', 'bershka', 'lefties', 'massimodutti',
      'fashfed',
      'mango', 'mango_outlet', 'trendyolmilla', 'trendyolman',
      'defacto', 'hm', 'mavi', 'jackjones',
      'barcin', 'sportive', 'instreet', 'sneaksup', 'adidas_outlet', 'puma_outlet'
    )
  ),
  CONSTRAINT chk_scrape_runs_status CHECK (status IN ('complete', 'partial', 'failed')),
  CONSTRAINT chk_scrape_runs_time_order CHECK (finished_at >= started_at),
  CONSTRAINT chk_scrape_runs_counts_nonnegative CHECK (
    duration_ms >= 0
    AND scraped_count >= 0
    AND upserted_count >= 0
    AND deactivated_count >= 0
    AND events_created_count >= 0
    AND skipped_kids_count >= 0
  ),
  CONSTRAINT chk_scrape_runs_error_code_format CHECK (
    error_code IS NULL
    OR (length(error_code) <= 64 AND error_code ~ '^[A-Z0-9_]+$')
  )
);

-- 5. product_events tablosu
--    Yalnizca dogrulanmis fiyat dususu ('price_drop') ve ilk kritik stok
--    gecisi ('critical_stock') olaylarini kaydeder.
CREATE TABLE public.product_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products (id) ON DELETE CASCADE,
  run_id uuid,
  event_type text NOT NULL,
  brand text NOT NULL,
  gender text NOT NULL,
  old_price numeric(12, 2),
  new_price numeric(12, 2),
  discount_rate numeric(5, 2) NOT NULL DEFAULT 0.00,
  affected_sizes text[] NOT NULL DEFAULT '{}'::text[],
  dedupe_key text NOT NULL,
  notified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_product_events_dedupe_key UNIQUE (dedupe_key),
  CONSTRAINT chk_product_events_type CHECK (event_type IN ('price_drop', 'critical_stock')),
  CONSTRAINT chk_product_events_brand CHECK (
    brand IN (
      'zara', 'pullandbear', 'bershka', 'lefties', 'massimodutti',
      'fashfed',
      'mango', 'mango_outlet', 'trendyolmilla', 'trendyolman',
      'defacto', 'hm', 'mavi', 'jackjones',
      'barcin', 'sportive', 'instreet', 'sneaksup', 'adidas_outlet', 'puma_outlet'
    )
  ),
  CONSTRAINT chk_product_events_gender CHECK (gender IN ('men', 'women', 'unisex')),
  CONSTRAINT chk_product_events_prices_positive CHECK (
    (old_price IS NULL OR old_price > 0)
    AND (new_price IS NULL OR new_price > 0)
  ),
  CONSTRAINT chk_product_events_discount_range CHECK (discount_rate >= 0 AND discount_rate <= 100),
  CONSTRAINT chk_product_events_dedupe_nonempty CHECK (btrim(dedupe_key) <> ''),
  CONSTRAINT chk_product_events_payload CHECK (
    (
      event_type = 'price_drop'
      AND old_price IS NOT NULL
      AND new_price IS NOT NULL
      AND new_price < old_price
      AND discount_rate > 0
    )
    OR (
      event_type = 'critical_stock'
      AND cardinality(affected_sizes) > 0
    )
  )
);

-- 6. push_subscriptions tablosu
--    Sahiplik belirteci yalnizca SHA-256 hex ozeti (owner_token_hash) olarak tutulur.
--    Cinsiyet/beden/marka/min_discount tercihleri yalnizca notifier.py'yi filtreler.
CREATE TABLE public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  owner_token_hash text NOT NULL,
  genders text[] NOT NULL DEFAULT ARRAY['men', 'women', 'unisex']::text[],
  sizes text[] NOT NULL DEFAULT '{}'::text[],
  brands text[] NOT NULL DEFAULT '{}'::text[],
  min_discount smallint NOT NULL DEFAULT 0,
  notify_price_drop boolean NOT NULL DEFAULT true,
  notify_critical_stock boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  deactivated_reason text,
  last_test_push_at timestamptz,
  last_notified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_push_subscriptions_endpoint UNIQUE (endpoint),
  CONSTRAINT chk_push_subscriptions_endpoint_https CHECK (endpoint ~ '^https://[^[:space:]]+$'),
  CONSTRAINT chk_push_subscriptions_p256dh_nonempty CHECK (btrim(p256dh) <> ''),
  CONSTRAINT chk_push_subscriptions_auth_nonempty CHECK (btrim(auth) <> ''),
  CONSTRAINT chk_push_subscriptions_owner_hash_sha256 CHECK (
    length(owner_token_hash) = 64 AND owner_token_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT chk_push_subscriptions_genders CHECK (
    genders <@ ARRAY['men', 'women', 'unisex']::text[]
  ),
  CONSTRAINT chk_push_subscriptions_brands CHECK (
    brands <@ ARRAY[
      'zara', 'pullandbear', 'bershka', 'lefties', 'massimodutti',
      'fashfed',
      'mango', 'mango_outlet', 'trendyolmilla', 'trendyolman',
      'defacto', 'hm', 'mavi', 'jackjones',
      'barcin', 'sportive', 'instreet', 'sneaksup', 'adidas_outlet', 'puma_outlet'
    ]::text[]
  ),
  CONSTRAINT chk_push_subscriptions_min_discount CHECK (min_discount BETWEEN 0 AND 100),
  CONSTRAINT chk_push_subscriptions_deactivated_reason CHECK (
    deactivated_reason IS NULL
    OR deactivated_reason IN ('user_unsubscribed', 'http_404', 'http_410', 'manual')
  )
);

CREATE TRIGGER trg_push_subscriptions_updated_at
  BEFORE UPDATE ON public.push_subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 7. notification_deliveries tablosu
--    (event_id, subscription_id) benzersiz tekillestirme anahtari ile
--    ayni tarama/olay yeniden islenirken mukerrer bildirimi DB katmaninda engeller.
CREATE TABLE public.notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.product_events (id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL REFERENCES public.push_subscriptions (id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'sent',
  http_status smallint,
  error_code text,
  sent_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_notification_deliveries_event_subscription UNIQUE (event_id, subscription_id),
  CONSTRAINT chk_notification_deliveries_status CHECK (status IN ('pending', 'sent', 'failed', 'gone')),
  CONSTRAINT chk_notification_deliveries_http_status CHECK (
    http_status IS NULL OR http_status BETWEEN 100 AND 599
  ),
  CONSTRAINT chk_notification_deliveries_error_code_format CHECK (
    error_code IS NULL
    OR (length(error_code) <= 64 AND error_code ~ '^[A-Z0-9_]+$')
  )
);
