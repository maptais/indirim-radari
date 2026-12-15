# Faz 2: Supabase Şeması, Fiyat/Stok Modeli, İndeksler ve RLS

**Final Aşaması:** D-b / E | **Önkoşul:** Faz 1 | **Girdi:** `config/brands.json`, `supabase/migrations/`

## Hedef
Gerçek indirim, kritik stok, güvenli abonelik sahipliği ve 10.000+ ürün ölçeğinde hızlı sorgulamayı destekleyen PostgreSQL şemasını, güvenli özet view'ını ve RLS politikalarını oluşturmak.

## TODO Listesi
- [x] `products` tablosunu tasarla: `(brand, external_id)` benzersiz çakışma anahtarı, `gender` (`men|women|unisex`), mağaza liste fiyatı (`list_price`), mevcut fiyat (`current_price`), önceki doğrulanmış fiyat (`prev_verified_price`, `prev_price_at`), gerçek düşüş oranı, beden bazlı stok JSONB/tablosu (stokta / kritik / tükendi / `unknown`), `is_active`, `last_seen_run_id`, `updated_at`.
- [x] `product_events` (doğrulanmış fiyat düşüşü ve ilk kritik stok geçiş olayları) ve `notification_deliveries` (`(event_id, subscription_id)` benzersiz tekilleştirme anahtarı) tablolarını ekle.
- [x] `push_subscriptions` tablosunu tasarla: benzersiz `endpoint`, `p256dh`, `auth`, sunucuda doğrulanacak `owner_token_hash` (cihaz/oturum sahipliği), cinsiyet/beden/marka tercihleri, `min_discount` (`DEFAULT 0 CHECK (0..100)`), `is_active`.
- [x] `scrape_runs` tablosunu (`run_id`, `group_name`, `brand`, `status` = `complete|partial|failed`, sayımlar, süre, `error_code`) ve `anon` erişimine açık yalnızca güvenli sütunları içeren `public_scrape_status` view'ını oluştur.
- [x] 10.000+ ürün için bileşik indeksler ekle (`(is_active, discount_rate DESC, id)`, `(brand, gender, is_active)`, `updated_at DESC`) ve tüm tablolarda RLS aç (`anon` yalnızca `products` ve `public_scrape_status` okuyabilsin; ham log ve abonelikler `anon`'a kapalı olsun).
- [x] Tüm şema, view, indeks ve politikaları sıralı SQL migrasyonları olarak `supabase/migrations/` altına kaydet.

## Tamamlanma Ölçütü
- SQL migrasyonları temiz Supabase projesinde sıfır hata ile uygulanabiliyor.
- `anon` anahtarla `products`/`push_subscriptions` yazma ve ham `scrape_runs`/abonelik okuma denemeleri reddediliyor.
- 10.000 sentetik ürün üzerinde filtreli `EXPLAIN ANALYZE` indeks kullanımını doğruluyor.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:**
  - Yeni: `supabase/migrations/20261215000100_create_core_tables.sql` (`products`, `scrape_runs`, `product_events`, `push_subscriptions`, `notification_deliveries`, `is_valid_sizes_jsonb`, `sync_product_stock_fields`, `set_updated_at`)
  - Yeni: `supabase/migrations/20261215000200_create_indexes.sql` (10.000+ ürün ölçeği bileşik/kısmi/GIN indeksleri + olay/abonelik/tarama indeksleri)
  - Yeni: `supabase/migrations/20261215000300_create_public_views_and_rls.sql` (`private.get_public_scrape_status()`, `public.public_scrape_status` (`security_invoker = true, security_barrier = true`), 5 tabloda `ENABLE ROW LEVEL SECURITY` ve en az yetki `REVOKE`/`GRANT` sınırları)
  - Yeni: `supabase/verify/faz2_verification.sql` (tek işlemde `BEGIN ... ROLLBACK` çalışan, veritabanında kalıntı bırakmayan canlı doğrulama, `SELECT version()`, `anon` RLS reddetme ve 10.000 sentetik ürün `EXPLAIN (ANALYZE, BUFFERS)` betiği)
  - Güncellenen: `roadmap/faz-2.md`
- **Doğrulama Komutu & Sonucu:**
  - Yerel ortam kontrolü (`supabase`, `psql`, `docker`, `.env*`) → Yerel PostgreSQL / Supabase CLI / Docker ve canlı `.env` bağlantısı bu makinede mevcut değil; bu nedenle yerel sözdizimi/sözleşme/güvenlik doğrulaması çalıştırıldı ve canlı Supabase doğrulaması için `supabase/verify/faz2_verification.sql` hazırlandı.
  - Statik SQL sözdizimi, `config/brands.json` birebir eşleme ve güvenlik denetimi (`scraper/venv/Scripts/python.exe` doğrulama betiği) →
    - 4 SQL dosyasının tamamında parantez/tırnak/`$$` bloğu dengesi `OK` (`418`, `103`, `196`, `403` satır)
    - `chk_products_brand`, `chk_scrape_runs_brand`, `chk_product_events_brand`, `chk_push_subscriptions_brands` → `EXACT MATCH (20/20)`; `chk_scrape_runs_group_name` → `EXACT MATCH (5/5)`
    - 5 tabloda `ENABLE ROW LEVEL SECURITY` ve `REVOKE ALL FROM PUBLIC, anon, authenticated` doğrulandı; `scrape_runs`/`product_events`/`push_subscriptions`/`notification_deliveries` üzerinde `anon`/`authenticated` yetkisi ve politikası `0`
    - `public_scrape_status` view'ı `security_invoker = true`, `SELECT *` içermiyor ve `error_detail` dışarıda bırakılmış
    - Gizli anahtar taraması → `findings=0`
  - **Canlı/Yerel PostgreSQL Onay Notu:** 3 migrasyon sırayla uygulandıktan sonra `supabase/verify/faz2_verification.sql` Supabase SQL Editor veya `psql` üzerinden çalıştırılarak `SELECT version()` (kesin PostgreSQL `17.x` alt sürümü) ve 4 adet `EXPLAIN (ANALYZE, BUFFERS)` indeks planı çıktısı teyit edilecektir.
  - **Commit SHA:** *(Faz 2 değişiklikleri commit edildiğinde eklenecek; mevcut taban: `db3fc79`)*
- **Sonraki Faza Devreden Karar:**
  - **`public.products` sözleşmesi:** `id uuid`, upsert çakışma anahtarı `UNIQUE (brand, external_id)`, `title`, `gender` (`men|women|unisex`), `category_type` (`clothing|shoes|mixed`), `product_url` (`https://` zorunlu), `image_url` (nullable `https://`), `currency` (`TRY`), `list_price`, `current_price`, `prev_verified_price`, `prev_price_at`, üretilmiş sütunlar `discount_rate numeric(5,2)` (gerçek doğrulanmış düşüş) ve `list_discount_rate numeric(5,2)` (mağaza liste farkı), `sizes jsonb` (`[{"size":"M","status":"in_stock|critical|out_of_stock|unknown","qty":int|null}]`), tetikleyiciyle otomatik senkronlanan `in_stock_sizes text[]`, `critical_sizes text[]`, `has_critical_stock boolean`, yaşam döngüsü sütunları `is_active`, `last_seen_run_id uuid`, `first_seen_at`, `last_seen_at`, `created_at`, `updated_at`.
  - **`public.scrape_runs` & `public.public_scrape_status` sözleşmesi:** `scrape_runs` (`run_id`, `group_name`, `brand`, `status` = `complete|partial|failed`, `started_at`, `finished_at`, `duration_ms`, `scraped_count`, `upserted_count`, `deactivated_count`, `events_created_count`, `skipped_kids_count`, `budget_exhausted`, `error_code` (`^[A-Z0-9_]+$`), `error_detail`). `public_scrape_status` view'ı `security_invoker = true` + `private.get_public_scrape_status()` üzerinden marka başına en son tarama özeti + `active_product_count` sunar; `error_detail` kesinlikle dışarıdadır.
  - **`public.product_events` sözleşmesi:** `event_type` (`price_drop|critical_stock`), `product_id`, `run_id`, `brand`, `gender`, `old_price`, `new_price`, `discount_rate`, `affected_sizes text[]`, `UNIQUE (dedupe_key)`, `notified_at`. DB kısıtı `price_drop` için `new_price < old_price AND discount_rate > 0`, `critical_stock` için `cardinality(affected_sizes) > 0` zorlar.
  - **`public.push_subscriptions` & `public.notification_deliveries` sözleşmesi:** `push_subscriptions` (`UNIQUE (endpoint)` `https://`, `p256dh`, `auth`, 64-karakter SHA-256 hex `owner_token_hash`, `genders text[]`, `sizes text[]`, `brands text[]`, `min_discount smallint DEFAULT 0 CHECK (0..100)`, `notify_price_drop`, `notify_critical_stock`, `is_active`, `deactivated_reason`, `last_test_push_at`, `last_notified_at`); `notification_deliveries` (`UNIQUE (event_id, subscription_id)`, `status` = `pending|sent|failed|gone`, `http_status`, `error_code`, `sent_at`).
  - **RLS & İndeks Sözleşmesi:** 5 tablonun tamamında RLS aktif; `anon` yalnızca `public.products` (`is_active = true`) ve `public.public_scrape_status` okuyabilir. `products` üzerinde `(is_active, discount_rate DESC, id ASC)`, `(brand, gender, is_active)`, `(updated_at DESC, id ASC)`, kısmi marka/cinsiyet/kritik stok bileşik indeksleri ve `in_stock_sizes` / `title` GIN indeksleri hazır.
