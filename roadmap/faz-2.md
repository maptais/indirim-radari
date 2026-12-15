# Faz 2: Supabase Şeması, Fiyat/Stok Modeli, İndeksler ve RLS

**Final Aşaması:** D-b / E | **Önkoşul:** Faz 1 | **Girdi:** `config/brands.json`, `supabase/migrations/`

## Hedef
Gerçek indirim, kritik stok, güvenli abonelik sahipliği ve 10.000+ ürün ölçeğinde hızlı sorgulamayı destekleyen PostgreSQL şemasını, güvenli özet view'ını ve RLS politikalarını oluşturmak.

## TODO Listesi
- [ ] `products` tablosunu tasarla: `(brand, external_id)` benzersiz çakışma anahtarı, `gender` (`men|women|unisex`), mağaza liste fiyatı (`list_price`), mevcut fiyat (`current_price`), önceki doğrulanmış fiyat (`prev_verified_price`, `prev_price_at`), gerçek düşüş oranı, beden bazlı stok JSONB/tablosu (stokta / kritik / tükendi / `unknown`), `is_active`, `last_seen_run_id`, `updated_at`.
- [ ] `product_events` (doğrulanmış fiyat düşüşü ve ilk kritik stok geçiş olayları) ve `notification_deliveries` (`(event_id, subscription_id)` benzersiz tekilleştirme anahtarı) tablolarını ekle.
- [ ] `push_subscriptions` tablosunu tasarla: benzersiz `endpoint`, `p256dh`, `auth`, sunucuda doğrulanacak `owner_token_hash` (cihaz/oturum sahipliği), cinsiyet/beden/marka tercihleri, `min_discount` (`DEFAULT 0 CHECK (0..100)`), `is_active`.
- [ ] `scrape_runs` tablosunu (`run_id`, `group_name`, `brand`, `status` = `complete|partial|failed`, sayımlar, süre, `error_code`) ve `anon` erişimine açık yalnızca güvenli sütunları içeren `public_scrape_status` view'ını oluştur.
- [ ] 10.000+ ürün için bileşik indeksler ekle (`(is_active, discount_rate DESC, id)`, `(brand, gender, is_active)`, `updated_at DESC`) ve tüm tablolarda RLS aç (`anon` yalnızca `products` ve `public_scrape_status` okuyabilsin; ham log ve abonelikler `anon`'a kapalı olsun).
- [ ] Tüm şema, view, indeks ve politikaları sıralı SQL migrasyonları olarak `supabase/migrations/` altına kaydet.

## Tamamlanma Ölçütü
- SQL migrasyonları temiz Supabase projesinde sıfır hata ile uygulanabiliyor.
- `anon` anahtarla `products`/`push_subscriptions` yazma ve ham `scrape_runs`/abonelik okuma denemeleri reddediliyor.
- 10.000 sentetik ürün üzerinde filtreli `EXPLAIN ANALYZE` indeks kullanımını doğruluyor.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:** *(Faz bitiminde doldurulacak)*
- **Doğrulama Komutu & Sonucu:** *(Çalıştırılan komut + çıktı özeti + commit SHA)*
- **Sonraki Faza Devreden Karar:** *(Varsa açık not veya sabitlenen sözleşme)*
