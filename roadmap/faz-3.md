# Faz 3: Çekirdek Python Scraper Mimarisi ve Veri Normalizasyonu

**Final Aşaması:** D-b | **Önkoşul:** Faz 2 | **Girdi:** `config/brands.json`, Faz 2 şema migrasyonları

## Hedef
Ortak `BaseScraper` çekirdeğini, 210 sn yumuşak zaman bütçesi yönetimini, `is_kids_product()` ve `interleave_by_gender()` kurallarını, gerçek indirim/kritik stok olay üretimini ve fixture destekli `--dry-run` CLI'yi geliştirmek.

## TODO Listesi
- [ ] Ortak `BaseScraper` ve HTTP istemci katmanını yaz: marka başında süre başlat, 210 sn yumuşak eşiğe yaklaşırken yeni istek/retry başlatmayı durdur, toplanan veriyi kaydet ve durumu `partial` işaretle.
- [ ] Yetişkin normalizasyon katmanını ekle: `men`, `women`, `unisex` eşlemesi ve çocuk/bebek/junior ürünlerini %100 eleyen `is_kids_product()` filtresi.
- [ ] `interleave_by_gender()` fonksiyonunu uygula: 3 kategori doluyken ilk N detay isteğinde cinsiyet farkı en çok 1 olsun; tükenen kategorinin bütçesi kalan dolu kategorilere devredilsin.
- [ ] Gerçek indirim ve kritik stok kural motorunu yaz: ilk gözlemde yalnız kayıt oluştur; önceki doğrulanmış fiyattan düşüşte (örn. 1000→800 TL = %20) tek seferlik olay üret; aynı fiyat tekrarında olay üretme; stok adedi bilinmiyorsa `unknown` kaydet ve tükenmiş beden için kritik stok olayı üretme.
- [ ] `--section all`, `--group`, `--brand`, `--dry-run` ve `--fixture` parametrelerini destekleyen CLI giriş noktasını (`scraper/main.py`) ve toplu Supabase `upsert` + `scrape_runs` kayıt modülünü ekle.

## Tamamlanma Ölçütü
- Örnek fixture ile `python -m scraper.main --section all --dry-run --fixture ...` komutu Faz 4'e bağımlı olmadan standart çıktı üretiyor ve 0 DB yazımı / 0 push gönderimi yapıyor.
- `is_kids_product()` çocuk ürünlerini eliyor; `interleave_by_gender()` detay istek dağılımında dengeli sıra üretiyor.
- Sahte saatli testte 210 sn eşiğinde tarayıcı `partial` durumla veri kaybetmeden durup sıradaki markaya geçiyor.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:** *(Faz bitiminde doldurulacak)*
- **Doğrulama Komutu & Sonucu:** *(Çalıştırılan komut + çıktı özeti + commit SHA)*
- **Sonraki Faza Devreden Karar:** *(Varsa açık not veya sabitlenen sözleşme)*
