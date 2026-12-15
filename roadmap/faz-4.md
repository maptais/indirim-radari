# Faz 4: Marka Tarayıcıları — Grup 1 ve 2 (`inditex` & `eren`)

**Final Aşaması:** D-b | **Önkoşul:** Faz 3 | **Girdi:** `scraper/` çekirdek modülleri, `config/brands.json`

## Hedef
`inditex` (Zara, Pull&Bear, Bershka, Lefties, Massimo Dutti) ve `eren` (Eren/FashFed) gruplarındaki 6 marka tarayıcısını geliştirip `run_id` ve `complete|partial|failed` kayıtlarıyla Supabase'e akıtmak.

## TODO Listesi
- [x] `inditex` ortak API istemcisini oluştur ve 5 marka adaptörünü (Zara, Pull&Bear, Bershka, Lefties, Massimo Dutti) `config/brands.json` üzerinden bağla.
- [x] `eren` (Eren/FashFed) API/HTTP adaptörünü geliştir.
- [x] Her adaptörde `--section all` ile yetişkin kategorilerini çekip `is_kids_product()`, `interleave_by_gender()`, beden bazlı stok ve fiyat geçmişi kurallarından geçir.
- [x] Her marka için küçük birer deterministik örnek yanıt (fixture) dosyasını `scraper/tests/fixtures/` altına kaydet.
- [x] 6 marka için 210 sn bütçe içinde yerel tarama ve toplu Supabase upsert doğrulaması yap; bir marka hata verdiğinde diğerlerinin devam ettiğini doğrula.

## Tamamlanma Ölçütü
- `inditex` (5) ve `eren` (1) markaları `--section all` ile yetişkin ürünleri `(brand, external_id)` anahtarıyla Supabase'e yazıyor.
- Her marka 210 sn yumuşak bütçeye uyuyor, `scrape_runs` içinde `complete|partial|failed` kaydı bırakıyor ve hata izolasyonu çalışıyor.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:**
  - Yeni: `scraper/adapters/__init__.py` (`FAZ4_ADAPTER_REGISTRY`, `INDITEX_ADAPTERS` ve 6 adaptör dışa aktarımı)
  - Yeni: `scraper/adapters/inditex.py` (`InditexBaseScraper`, `InditexBrandSpec`, `ZaraScraper`, `PullAndBearScraper`, `BershkaScraper`, `LeftiesScraper`, `MassimoDuttiScraper`, `extract_adult_categories`, `parse_inditex_price`, `parse_inditex_size_entry`)
  - Yeni: `scraper/adapters/fashfed.py` (`FashFedScraper`, `infer_fashfed_category_type`, `parse_fashfed_size_entry` — giyim + ayakkabı karma kategori desteği)
  - Güncellenen: `scraper/main.py` (`ADAPTER_REGISTRY` içine 6 Faz 4 adaptörünün kaydı: `zara`, `pullandbear`, `bershka`, `lefties`, `massimodutti`, `fashfed`)
  - Yeni (6 marka deterministik API fixture'ı): `scraper/tests/fixtures/zara.json`, `scraper/tests/fixtures/pullandbear.json`, `scraper/tests/fixtures/bershka.json`, `scraper/tests/fixtures/lefties.json`, `scraper/tests/fixtures/massimodutti.json`, `scraper/tests/fixtures/fashfed.json`
  - Yeni (testler): `scraper/tests/test_inditex_adapters.py`, `scraper/tests/test_fashfed_adapter.py`
  - Güncellenen: `roadmap/faz-4.md`
- **Doğrulama Komutu & Sonucu:**
  - `scraper\venv\Scripts\python.exe -m unittest discover -s scraper/tests -v` → `Ran 40 tests in 3.902s — OK` (`40/40` yeşil: mevcut 26 çekirdek test + 14 yeni Grup 1/2 adaptör, `httpx.MockTransport` SSRF/URL allowlist, çocuk kategori/ürün elemesi, `interleave_by_gender()`, 210 sn `partial` bütçe kesintisi, toplu `SupabaseStorage` upsert ve `bershka` 500 hatasında diğer 4 Inditex markasının `complete` bitirdiği hata izolasyonu testleri).
  - `scraper\venv\Scripts\python.exe -m scraper.main --section all --dry-run --fixture scraper\tests\fixtures\faz3_sample_fixture.json` → Çıkış kodu `0`, `db_writes=0 push_sent=0`, `scraped=5 upserted=5 events=2 skipped_kids=2`.
  - CLI `ADAPTER_REGISTRY` + 6 marka `MockTransport` `--dry-run` doğrulaması (yerel `.env` / canlı `SUPABASE_SERVICE_ROLE_KEY` bulunmadığından çevrimdışı `DryRunStorage` + mock `SupabaseStorage` ile doğrulandı):
    - `--group inditex --dry-run`: 5/5 marka `status=complete`, `scraped=15 upserted=15 events=10 skipped_kids=5 partial=0 failed=0`, `db_writes=0 push_sent=0`.
    - `--group eren --dry-run`: `fashfed` `status=complete`, `scraped=4 upserted=4 events=3 skipped_kids=1 partial=0 failed=0`, `db_writes=0 push_sent=0`.
  - **Commit SHA:** *(Faz 4 değişiklikleri commit edildiğinde eklenecek; mevcut taban: `db3fc79`)*
- **Sonraki Faza Devreden Karar:**
  - **Adaptör Paketi & CLI Kaydı:** Tüm marka adaptörleri `scraper/adapters/` altında modülerleştirilip `scraper/main.py` içindeki `ADAPTER_REGISTRY` sözlüğüne `config/brands.json` slug anahtarlarıyla eklenir. Faz 5'te Blok A (`mango/trendyol` 4 marka), Blok B (`independent_clothing` 4 marka) ve Blok C (`independent_shoes` 6 marka) aynı `BaseScraper` + `SafeHttpClient` + `httpx.MockTransport` fixture desenini izlemelidir.
  - **Beden Normalizasyonu & Karma Kategori:** `FashFedScraper` içindeki giyim/ayakkabı (`clothing`/`shoes`) beden normalizasyonu ve Faz 2 `SizeStock` kuralları (`unknown` → `qty=None`, `out_of_stock` → `qty` `0`/`None`) korunmalı; Faz 5'te 20 markanın tamamında ortak giyim (XS–XXL) ve ayakkabı (EU) beden standardı `scraper/normalization.py` üzerinden birleştirilmelidir.
  - **Pasifleştirme Sınırı:** Faz 4'te `deactivated_count=0` sabit bırakılmıştır; görülmeyen ürünlerin yalnızca `status='complete'` sonrasında pasifleştirilmesi (ve `partial`/`failed` koşulda mevcut ürünlerin korunması) Faz 5 kapsamında `BaseScraper` + `StorageProtocol` (`SupabaseStorage` / `DryRunStorage`) katmanına eklenecektir.
