# Faz 4: Marka Tarayıcıları — Grup 1 ve 2 (`inditex` & `eren`)

**Final Aşaması:** D-b | **Önkoşul:** Faz 3 | **Girdi:** `scraper/` çekirdek modülleri, `config/brands.json`

## Hedef
`inditex` (Zara, Pull&Bear, Bershka, Lefties, Massimo Dutti) ve `eren` (Eren/FashFed) gruplarındaki 6 marka tarayıcısını geliştirip `run_id` ve `complete|partial|failed` kayıtlarıyla Supabase'e akıtmak.

## TODO Listesi
- [ ] `inditex` ortak API istemcisini oluştur ve 5 marka adaptörünü (Zara, Pull&Bear, Bershka, Lefties, Massimo Dutti) `config/brands.json` üzerinden bağla.
- [ ] `eren` (Eren/FashFed) API/HTTP adaptörünü geliştir.
- [ ] Her adaptörde `--section all` ile yetişkin kategorilerini çekip `is_kids_product()`, `interleave_by_gender()`, beden bazlı stok ve fiyat geçmişi kurallarından geçir.
- [ ] Her marka için küçük birer deterministik örnek yanıt (fixture) dosyasını `scraper/tests/fixtures/` altına kaydet.
- [ ] 6 marka için 210 sn bütçe içinde yerel tarama ve toplu Supabase upsert doğrulaması yap; bir marka hata verdiğinde diğerlerinin devam ettiğini doğrula.

## Tamamlanma Ölçütü
- `inditex` (5) ve `eren` (1) markaları `--section all` ile yetişkin ürünleri `(brand, external_id)` anahtarıyla Supabase'e yazıyor.
- Her marka 210 sn yumuşak bütçeye uyuyor, `scrape_runs` içinde `complete|partial|failed` kaydı bırakıyor ve hata izolasyonu çalışıyor.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:** *(Faz bitiminde doldurulacak)*
- **Doğrulama Komutu & Sonucu:** *(Çalıştırılan komut + çıktı özeti + commit SHA)*
- **Sonraki Faza Devreden Karar:** *(Varsa açık not veya sabitlenen sözleşme)*
