# Faz 5: Marka Tarayıcıları — Grup 3, 4 ve 5 ve Güvenli Pasifleştirme

**Final Aşaması:** D-b | **Önkoşul:** Faz 4 | **Girdi:** `scraper/` çekirdeği, `config/brands.json`

## Hedef
Kalan 3 gruptaki 14 markayı üç bağımsız doğrulama bloğu hâlinde tamamlamak, giyim/ayakkabı bedenlerini normalize etmek ve yalnızca tam (`complete`) tarama sonrası pasifleştirme kuralını devreye almak.

## TODO Listesi
- [x] **Blok A (`mango/trendyol` — 4 marka):** Mango, Mango Outlet, TrendyolMilla, TrendyolMan adaptörlerini + her biri için örnek fixture dosyasını yaz ve blok bazında doğrula.
- [x] **Blok B (`independent_clothing` — 4 marka):** DeFacto, H&M, Mavi, Jack & Jones adaptörlerini + fixture dosyalarını yaz ve blok bazında doğrula.
- [x] **Blok C (`independent_shoes` — 6 marka):** Barçın, Sportive, In Street, SneaksUp, Adidas Outlet, Puma Outlet adaptörlerini + fixture dosyalarını yaz ve blok bazında doğrula.
- [x] Giyim (XS–XXL) ve ayakkabı (EU numara) beden normalizasyonunu tüm 20 marka genelinde tek standartta birleştir.
- [x] Güvenli pasifleştirme kuralını uygula: görülmeyen ürünler **yalnızca** aynı markanın `status = 'complete'` taraması sonrası pasifleştirilsin; `partial` veya `failed` koşulda doğrulanmış kayıtlar yazılsın, görülmeyen mevcut kayıtlar korunsun.

## Tamamlanma Ölçütü
- 5 gruptaki 20 markanın tamamı CLI ile marka ve grup bazında çalışıyor; her marka kendi fixture'ına sahip.
- Detay istek dağılımı `interleave_by_gender()` ile cinsiyetler arasında dengeli; `partial` koşulda mevcut ürünlerin yanlışlıkla pasifleştirilmediği testle doğrulandı.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:**
  - Güncellenen: `scraper/normalization.py` (`normalize_clothing_size`, `normalize_shoe_size`, genişletilmiş `normalize_size_label` — tüm 20 marka genelinde `XXXS`–`XXXXXL`, `2XL`→`XXL`, `STD`/`Tek Beden`/`TU`→`ONE SIZE`, birleşik harf aralıkları `XS-S`/`XL-XXL`, denim bel/boy `W32 L32`→`32/32`, TR/EU sayısal giyim `EU 38`→`38` ve EU ayakkabı `EU 42`→`42`, `42,5`/`42½`→`42.5`, `42⅔`/`EU 42 2/3`→`42 2/3`, `43⅓`→`43 1/3`, `42/43`→`42-43`)
  - Güncellenen: `scraper/adapters/fashfed.py` (karma kategori ayakkabı deseninin kesirli EU numaralarla uyumu)
  - Yeni (Blok A — `mango/trendyol`, 4 marka): `scraper/adapters/mango.py` (`MangoBaseScraper`, `MangoScraper`, `MangoOutletScraper`, `parse_mango_size_entry`), `scraper/adapters/trendyol.py` (`TrendyolBaseScraper`, `TrendyolMillaScraper`, `TrendyolManScraper`, `parse_trendyol_variant_entry`)
  - Yeni (Blok B — `independent_clothing`, 4 marka): `scraper/adapters/independent_clothing.py` (`IndependentClothingBaseScraper`, `DeFactoScraper`, `HMScraper`, `MaviScraper`, `JackJonesScraper`, `parse_clothing_size_entry`)
  - Yeni (Blok C — `independent_shoes`, 6 marka): `scraper/adapters/independent_shoes.py` (`IndependentShoesBaseScraper`, `BarcinScraper`, `SportiveScraper`, `InStreetScraper`, `SneaksUpScraper`, `AdidasOutletScraper`, `PumaOutletScraper`, `parse_shoe_size_entry`)
  - Güncellenen: `scraper/adapters/__init__.py` (`BLOCK_A_ADAPTERS`, `BLOCK_B_ADAPTERS`, `BLOCK_C_ADAPTERS`, `FAZ5_ADAPTER_REGISTRY`, `ALL_ADAPTER_REGISTRY` — 20/20 marka) ve `scraper/main.py` (`ADAPTER_REGISTRY` 20/20 kayıt + `deactivated` özeti)
  - Güncellenen: `scraper/models.py` (`ExistingProductState.is_active`, `last_seen_run_id`), `scraper/storage.py` (`StorageProtocol.deactivate_unseen_products`, `DryRunStorage.deactivate_unseen_products`, `SupabaseStorage.deactivate_unseen_products` — `select('*')` kullanmadan `DEACTIVATE_LOOKUP_COLUMNS = "id,external_id,last_seen_run_id"` ile toplu pasifleştirme) ve `scraper/base.py` (yalnızca `status == "complete"` sonrası pasifleştirme; `partial` ve `failed` durumda doğrulanan kayıtların yazılıp görülmeyen aktif ürünlerin korunması)
  - Yeni (14 deterministik marka fixture dosyası — toplam 20/20): `scraper/tests/fixtures/{mango,mango_outlet,trendyolmilla,trendyolman,defacto,hm,mavi,jackjones,barcin,sportive,instreet,sneaksup,adidas_outlet,puma_outlet}.json`
  - Güncellenen & Yeni (testler): `scraper/tests/test_normalization.py`, `scraper/tests/test_cli_and_storage.py`, `scraper/tests/test_block_a_mango_trendyol.py`, `scraper/tests/test_block_b_independent_clothing.py`, `scraper/tests/test_block_c_independent_shoes.py`, `scraper/tests/test_safe_deactivation.py`
  - Güncellenen: `roadmap/faz-5.md`
- **Doğrulama Komutu & Sonucu:**
  - `scraper\venv\Scripts\python.exe -m unittest discover -s scraper/tests -v` → `Ran 57 tests in 5.084s — OK` (`57/57` yeşil: mevcut 40 test + 17 yeni test — ortak giyim/ayakkabı beden normalizasyonu, Blok A 4 marka, Blok B 4 marka, Blok C 6 marka + 20/20 `ADAPTER_REGISTRY` & fixture doğrulaması, SSRF/allowlist, 210 sn `partial` kesinti, grup hata izolasyonu ve `complete` vs `partial`/`failed` güvenli pasifleştirme kanıtları).
  - `scraper\venv\Scripts\python.exe -m scraper.main --section all --dry-run --fixture scraper\tests\fixtures\faz3_sample_fixture.json` → Çıkış kodu `0`, `db_writes=0 push_sent=0`, `scraped=5 upserted=5 deactivated=0 events=2 skipped_kids=2 partial=0 failed=0`.
  - `scraper\venv\Scripts\python.exe -c "from scraper.config import load_brand_registry; from scraper.main import ADAPTER_REGISTRY; ..."` → `total_brands: 20 registered: 20 all_match: True`.
  - **Commit SHA:** *(Faz 5 değişiklikleri commit edildiğinde eklenecek; mevcut taban: `db3fc79`)*
- **Sonraki Faza Devreden Karar:**
  - **20/20 Adaptör ve Fixture Tamamlandı:** 5 gruptaki tüm 20 marka `ADAPTER_REGISTRY` içinde kayıtlıdır ve her biri `scraper/tests/fixtures/<slug>.json` altında deterministik mock yanıt + `existing_state` içerir. Faz 6'da tüm 20 marka için harici ağsız tekil parser/fixture testleri ve bozuk JSON / HTTP 429-5xx / zaman aşımı dayanıklılık testleri bu tabanın üzerine eklenerek `>= 66` test tabanına ulaşılacaktır (mevcut taban: `57` test).
  - **Ortak Beden Standardı:** Tüm adaptörler `scraper/normalization.py` içindeki `normalize_size_label` (`normalize_clothing_size` / `normalize_shoe_size`) + `normalize_size_stock` üzerinden Faz 2 `is_valid_sizes_jsonb` kısıtını (`unknown` → `qty=None`, `out_of_stock` → `qty` `0`/`None`) korur.
  - **Güvenli Pasifleştirme Sözleşmesi:** `deactivate_unseen_products(brand, active_run_id, seen_external_ids)` yalnızca `status == "complete"` (`not budget_exhausted` ve hatasız) koşulunda çalışır; `partial` ve `failed` durumlarda doğrulanan kayıtlar yazılır, görülmeyen mevcut aktif kayıtlar kesinlikle pasifleştirilmez (`deactivated_count == 0`).
