# Faz 3: Çekirdek Python Scraper Mimarisi ve Veri Normalizasyonu

**Final Aşaması:** D-b | **Önkoşul:** Faz 2 | **Girdi:** `config/brands.json`, Faz 2 şema migrasyonları

## Hedef
Ortak `BaseScraper` çekirdeğini, 210 sn yumuşak zaman bütçesi yönetimini, `is_kids_product()` ve `interleave_by_gender()` kurallarını, gerçek indirim/kritik stok olay üretimini ve fixture destekli `--dry-run` CLI'yi geliştirmek.

## TODO Listesi
- [x] Ortak `BaseScraper` ve HTTP istemci katmanını yaz: marka başında süre başlat, 210 sn yumuşak eşiğe yaklaşırken yeni istek/retry başlatmayı durdur, toplanan veriyi kaydet ve durumu `partial` işaretle.
- [x] Yetişkin normalizasyon katmanını ekle: `men`, `women`, `unisex` eşlemesi ve çocuk/bebek/junior ürünlerini %100 eleyen `is_kids_product()` filtresi.
- [x] `interleave_by_gender()` fonksiyonunu uygula: 3 kategori doluyken ilk N detay isteğinde cinsiyet farkı en çok 1 olsun; tükenen kategorinin bütçesi kalan dolu kategorilere devredilsin.
- [x] Gerçek indirim ve kritik stok kural motorunu yaz: ilk gözlemde yalnız kayıt oluştur; önceki doğrulanmış fiyattan düşüşte (örn. 1000→800 TL = %20) tek seferlik olay üret; aynı fiyat tekrarında olay üretme; stok adedi bilinmiyorsa `unknown` kaydet ve tükenmiş beden için kritik stok olayı üretme.
- [x] `--section all`, `--group`, `--brand`, `--dry-run` ve `--fixture` parametrelerini destekleyen CLI giriş noktasını (`scraper/main.py`) ve toplu Supabase `upsert` + `scrape_runs` kayıt modülünü ekle.

## Tamamlanma Ölçütü
- Örnek fixture ile `python -m scraper.main --section all --dry-run --fixture ...` komutu Faz 4'e bağımlı olmadan standart çıktı üretiyor ve 0 DB yazımı / 0 push gönderimi yapıyor.
- `is_kids_product()` çocuk ürünlerini eliyor; `interleave_by_gender()` detay istek dağılımında dengeli sıra üretiyor.
- Sahte saatli testte 210 sn eşiğinde tarayıcı `partial` durumla veri kaybetmeden durup sıradaki markaya geçiyor.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:**
  - Yeni: `scraper/__init__.py` (paket dışa aktarımları)
  - Yeni: `scraper/models.py` (`SizeStock`, `ProductCandidate`, `NormalizedProduct`, `ExistingProductState`, `ProductUpsertRecord`, `ProductEventRecord`, `ScrapeRunRecord`, `ScrapeExecutionResult` — Faz 2 DB kısıtlarıyla birebir uyumlu)
  - Yeni: `scraper/config.py` (`load_brand_registry`, `BrandRegistry`, `BrandConfig`, `GroupConfig` — `config/brands.json` tek kaynak doğrulayıcısı ve `--group`/`--brand` çözücüsü)
  - Yeni: `scraper/budget.py` (`SoftBudgetTimer`, `BudgetExhaustedError` — enjekte edilebilir `clock` destekli 210 sn yumuşak bütçe yöneticisi)
  - Yeni: `scraper/http_client.py` (`SafeHttpClient`, `validate_allowed_url`, `SSRFBlockedError` — yalnız `https://` + birebir `allowed_domains` SSRF koruması, yönlendirme adımı doğrulaması ve bütçe bitiminde yeni istek/retry engeli)
  - Yeni: `scraper/normalization.py` (`is_kids_product`, `normalize_gender`, `normalize_size_label`, `normalize_size_stock`, `normalize_sizes`, `normalize_candidate`, `interleave_by_gender`)
  - Yeni: `scraper/rules.py` (`calculate_discount_rate`, `evaluate_product_rules`, `build_price_drop_dedupe_key`, `build_critical_stock_dedupe_key`)
  - Yeni: `scraper/storage.py` (`StorageProtocol`, `DryRunStorage` [0 DB yazımı / 0 push garantili], `SupabaseStorage` [toplu `upsert(on_conflict="brand,external_id")`, `product_events` `on_conflict="dedupe_key"`, `scrape_runs`, asgari sütun seçimi])
  - Yeni: `scraper/base.py` (`BaseScraper`, `sanitize_error_code`, `sanitize_error_detail`)
  - Yeni: `scraper/fixture_scraper.py` (`FixtureScraper`, `load_fixture_file`)
  - Yeni: `scraper/main.py` (`python -m scraper.main` CLI: `--section all`, `--group`, `--brand`, `--dry-run`, `--fixture`, `--config`, `--json` ve `ADAPTER_REGISTRY`)
  - Yeni: `scraper/tests/fixtures/faz3_sample_fixture.json` (örnek Faz 3 fixture dosyası)
  - Yeni: `scraper/tests/__init__.py`, `scraper/tests/test_config_and_ssrf.py`, `scraper/tests/test_normalization.py`, `scraper/tests/test_interleave.py`, `scraper/tests/test_rules_and_budget.py`, `scraper/tests/test_cli_and_storage.py`
  - Güncellenen: `roadmap/faz-3.md`
- **Doğrulama Komutu & Sonucu:**
  - `scraper\venv\Scripts\python.exe -m scraper.main --section all --dry-run --fixture scraper\tests\fixtures\faz3_sample_fixture.json` →
    - Çıkış kodu `0`, `mode=DRY-RUN section=all brands=2 db_writes=0 push_sent=0`
    - `zara (inditex)`: `status=complete scraped=4 upserted=4 events=1 skipped_kids=1` (`price_drop [ZR-DROP-001]: 1000.00 -> 800.00 TRY (-%20.00)`)
    - `fashfed (eren)`: `status=complete scraped=1 upserted=1 events=1 skipped_kids=1` (`critical_stock [FF-CRIT-001]: sizes=['42']`)
    - `[özet] scraped=5 upserted=5 events=2 skipped_kids=2 partial=0 failed=0`
  - `scraper\venv\Scripts\python.exe -m unittest discover -s scraper/tests -v` → `Ran 26 tests in 1.350s — OK` (`26/26` yeşil: SSRF alan adı/yönlendirme koruması, `is_kids_product()` pozitif & yanlış-pozitif koruması, `interleave_by_gender()` 3-kategori fark ≤ 1 + bütçe devri, gerçek indirim/kritik stok kural motoru, sahte saatli 210 sn `partial` kesintisi + sıradaki markaya geçiş, CLI `--dry-run`/`--fixture`/`--group`/`--brand` ve toplu `SupabaseStorage` mock testleri).
  - **Commit SHA:** *(Faz 3 değişiklikleri commit edildiğinde eklenecek; mevcut taban: `db3fc79`)*
- **Sonraki Faza Devreden Karar:**
  - **Adaptör Sözleşmesi (`BaseScraper`):** Faz 4 (`inditex` 5 marka + `eren`/`fashfed` 1 marka) ve Faz 5 adaptörleri `scraper.base.BaseScraper` sınıfından türetilip `fetch_listing_candidates(section="all")` (generator destekli) ve isteğe bağlı `enrich_product_detail(candidate)` yöntemlerini uygulayacak, tüm HTTP çağrılarını `self.http` (`SafeHttpClient`) üzerinden yaparak `allowed_domains` SSRF ve 210 sn yumuşak bütçe korumalarını otomatik devralacaktır.
  - **CLI Adaptör Kaydı:** Yeni marka adaptörleri `scraper/main.py` içindeki `ADAPTER_REGISTRY: dict[str, type[BaseScraper]]` sözlüğüne `config/brands.json` slug anahtarlarıyla (`zara`, `pullandbear`, `bershka`, `lefties`, `massimodutti`, `fashfed`, vb.) bağlanacaktır.
  - **Depolama & Olay Sözleşmesi:** `SupabaseStorage` `products` için `on_conflict="brand,external_id"`, `product_events` için `on_conflict="dedupe_key", ignore_duplicates=True` ile 200'lük yığınlar hâlinde yazar; `scrape_runs` kayıtlarında `status` (`complete|partial|failed`), `budget_exhausted` ve `^[A-Z0-9_]+$` biçimli `error_code` sabitlenmiştir. `--dry-run` modunda `DryRunStorage` 0 DB yazımı ve 0 push gönderimi garanti eder.
  - **Beden & Stok Sözleşmesi:** `normalize_size_stock()` / `normalize_sizes()` çıktıları Faz 2 `public.is_valid_sizes_jsonb` kısıtına tam uyumludur (`unknown` → `qty=None`; `out_of_stock` → `qty` 0/`None`; ilk gözlemde 0 olay; `out_of_stock`/`unknown` için asla `critical_stock` olayı üretilmez).
