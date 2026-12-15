-- ============================================================================
-- Faz 2 / Migrasyon 2: 10.000+ Urun Olcegi Indeksleri
-- Hedef: Supabase Managed PostgreSQL 17.x
-- Kural: .cursor/rules/02-performans-ve-hiz.mdc (sayfalama oncesi filtreleme + kararli siralama)
-- ============================================================================

-- 1. products — Zorunlu bilesik ve destekleyici indeksler (10.000+ urun olcegi)

-- Varsayilan indirim akisi: aktif urunler, gercek indirim orani azalan, kararli id sirasi
CREATE INDEX idx_products_active_discount_id
  ON public.products (is_active, discount_rate DESC, id ASC);

-- Marka + cinsiyet + aktiflik bilesik filtresi
CREATE INDEX idx_products_brand_gender_active
  ON public.products (brand, gender, is_active);

-- En son guncellenen urunler siralamasi (kararli id esitlik bozucu ile)
CREATE INDEX idx_products_updated_at_desc
  ON public.products (updated_at DESC, id ASC);

-- Kismi bilesik indeks: yalnizca aktif katalogda cinsiyet bazli indirim siralamasi
CREATE INDEX idx_products_active_gender_discount_id
  ON public.products (gender, discount_rate DESC, id ASC)
  WHERE is_active = true;

-- Kismi bilesik indeks: yalnizca aktif katalogda marka bazli indirim siralamasi
CREATE INDEX idx_products_active_brand_discount_id
  ON public.products (brand, discount_rate DESC, id ASC)
  WHERE is_active = true;

-- Kismi bilesik indeks: yalnizca aktif katalogda marka + cinsiyet + indirim siralamasi
CREATE INDEX idx_products_active_brand_gender_discount_id
  ON public.products (brand, gender, discount_rate DESC, id ASC)
  WHERE is_active = true;

-- Kismi bilesik indeks: kritik stok filtresi / siralamasi
CREATE INDEX idx_products_active_critical_discount_id
  ON public.products (has_critical_stock, discount_rate DESC, id ASC)
  WHERE is_active = true;

-- GIN indeksi: stokta olan beden filtresi (in_stock_sizes && ARRAY['M', 'L'])
CREATE INDEX idx_products_in_stock_sizes_gin
  ON public.products USING GIN (in_stock_sizes)
  WHERE is_active = true;

-- GIN tam metin arama indeksi: eklenti bagimsiz hizli baslik aramasi
CREATE INDEX idx_products_title_fts_gin
  ON public.products USING GIN (to_tsvector('simple', title))
  WHERE is_active = true;

-- Complete tarama sonrasi gorulmeyen urunlerin hizli pasiflestirilmesi
CREATE INDEX idx_products_brand_last_seen_run
  ON public.products (brand, last_seen_run_id)
  WHERE is_active = true;

-- 2. product_events indeksleri (notifier.py + olay gecmisi)

-- Islenmemis dogrulanmis olaylarin sirali okunmasi
CREATE INDEX idx_product_events_unnotified
  ON public.product_events (created_at ASC, id ASC)
  WHERE notified_at IS NULL;

-- Urun bazli olay gecmisi
CREATE INDEX idx_product_events_product_created
  ON public.product_events (product_id, created_at DESC);

-- Tarama calismasi bazli olay takibi
CREATE INDEX idx_product_events_run_id
  ON public.product_events (run_id)
  WHERE run_id IS NOT NULL;

-- 3. push_subscriptions indeksleri (notifier.py + sahiplik dogrulamasi)

-- Aktif aboneliklerin hizli listelenmesi
CREATE INDEX idx_push_subscriptions_active_id
  ON public.push_subscriptions (id)
  WHERE is_active = true;

-- Sunucu tarafi sahiplik belirteci (owner_token_hash) dogrulamasi
CREATE INDEX idx_push_subscriptions_owner_token_hash
  ON public.push_subscriptions (owner_token_hash);

-- Aktif aboneliklerde cinsiyet tercih eslestirmesi
CREATE INDEX idx_push_subscriptions_active_genders_gin
  ON public.push_subscriptions USING GIN (genders)
  WHERE is_active = true;

-- 4. notification_deliveries indeksleri
--    Not: uq_notification_deliveries_event_subscription (event_id, subscription_id)
--    benzersiz indeksi Migrasyon 1'de otomatik olusturulmustur.

CREATE INDEX idx_notification_deliveries_subscription_sent
  ON public.notification_deliveries (subscription_id, sent_at DESC);

-- 5. scrape_runs indeksleri (/status ozeti ve grup takibi)

-- Marka basina en son taramayi (DISTINCT ON (brand)) indeksle getirmek icin
CREATE INDEX idx_scrape_runs_brand_finished
  ON public.scrape_runs (brand, finished_at DESC, run_id DESC);

-- Grup bazli son tarama ozetleri
CREATE INDEX idx_scrape_runs_group_finished
  ON public.scrape_runs (group_name, finished_at DESC);
