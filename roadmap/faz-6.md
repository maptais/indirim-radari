# Faz 6: Birim Testleri (`unittest` 66+ Taban) ve Uç Durum Doğrulaması

**Final Aşaması:** D-c | **Önkoşul:** Faz 5 | **Girdi:** `scraper/`, `scraper/tests/fixtures/`

## Hedef
Harici ağa bağımlı olmadan çalışan en az 66 testlik kapsamlı `unittest` tabanını doğrulamak/tamamlamak ve tüm veri, bütçe, hata ve adaptör uç durumlarını regresyon güvencesine almak.

## TODO Listesi
- [x] Varsa mevcut `unittest` paketinin çalışma dizinini ve test sayısını doğrula; sıfırdan/eksik kalan testleri tamamlayarak en az 66 testlik tabana ulaş (sonraki fazların ekleyeceği testler bu tabanın üstüne eklenir).
- [x] `is_kids_product()` (pozitif/negatif yanlış-pozitif koruması) ve `interleave_by_gender()` (3 dolu kategori fark ≤ 1 + tükenen kategoriden bütçe devri) testlerini yaz.
- [x] Gerçek indirim (ilk gözlem, 1000→800 düşüş, aynı fiyat tekrarı), kritik stok (`unknown` stok, tükenmiş beden engeli), `complete` vs `partial` pasifleştirme ve beden normalizasyonu testlerini ekle.
- [x] Sahte saatli 210 sn bütçe kesintisi, HTTP 429/5xx, zaman aşımı ve bozuk JSON yanıtları için mock dayanıklılık testleri yaz.
- [x] 20 marka adaptörünün her biri için `scraper/tests/fixtures/` üzerinden en az bir deterministik parser testi ekle ve standart komutu (`python -m unittest discover -s scraper/tests`) belgele.

## Tamamlanma Ölçütü
- `python -m unittest discover -s scraper/tests` komutu ağsız ortamda keşfedilen tüm testlerden (≥ 66/66) %100 yeşil geçiyor.
- Keşfedilen test sayısı, çalışma dizini ve komut çıktısı faz çıkış kaydına işlendi.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:**
  - Güncellenen: `scraper/base.py` (`sanitize_error_code()` içinde `json.JSONDecodeError` için açık `"JSON_DECODE_ERROR"` hata kodu eşlemesi)
  - Güncellenen: `scraper/tests/test_normalization.py` (+6 yeni test metodu: genişletilmiş pozitif çocuk/yaş/URL/etiket tespiti, Türkçe/İngilizce yetişkin yanlış-pozitif koruması, Faz 2 `SizeStock` kısıt ihlali reddi, giyim & ayakkabı beden uç durumları/tekilleştirme, `normalize_candidate` HTTPS/fiyat/çocuk reddi)
  - Güncellenen: `scraper/tests/test_interleave.py` (+2 yeni test metodu: boş girdi/bilinmeyen cinsiyet/sıfır-negatif limit ve deterministik sıra + 2 kategori + özel `gender_getter`)
  - Güncellenen: `scraper/tests/test_rules_and_budget.py` (+5 yeni test metodu: mağaza `list_price` indiriminde gerçek düşüş yoksa 0 olay, fiyat artışı sonrası yeni baz ve sonraki düşüşte yeni olay, mükerrer kritik stok engeli, `unknown` `qty=None` + `out_of_stock` kritik engeli & eşzamanlı `price_drop`+`critical_stock`, `ProductEventRecord`/`ProductUpsertRecord` şema değişmezleri)
  - Güncellenen: `scraper/tests/test_safe_deactivation.py` (+2 yeni test metodu: boş görülen listeli `complete` taramada yalnızca hedef markanın aktiflerinin pasifleştirilmesi + farklı marka koruması, `last_seen_run_id == active_run_id` eşleşme koruması)
  - Yeni: `scraper/tests/test_budget_and_resilience.py` (10 yeni test metodu: sahte saatli `FakeClock` ile liste aşaması / tarama öncesi / detay aşaması 210 sn bütçe kesintisi, HTTP `429` `Retry-After` başarılı yeniden deneme & bütçe yetersizliğinde retry engeli, HTTP `500`/`502`/`503` geçici kurtarma & kalıcı `HTTP_5xx` hatası, `ReadTimeout`/`ConnectTimeout` dayanıklılığı, bozuk/boş/HTML JSON gövdesinde `JSON_DECODE_ERROR`, SSRF 302 yönlendirme — dış alan adı/`http://`/IP — engeli ve `TooManyRedirects` sınırı)
  - Yeni: `scraper/tests/test_all_brands_fixtures.py` (21 yeni test metodu: `config/brands.json` içindeki 20 markanın her biri için ayrı `test_fixture_<slug>` deterministik ağsız uçtan uca doğrulama + 20/20 kapsama meta-testi)
  - Güncellenen: `roadmap/faz-6.md`
- **Doğrulama Komutu & Sonucu:**
  - **Çalışma Dizini:** Proje kök dizini (`indirim-radari1/`)
  - **Standart Komut:** `python -m unittest discover -s scraper/tests` (yerel sanal ortamda: `scraper\venv\Scripts\python.exe -m unittest discover -s scraper/tests -v`)
  - **Sonuç:** `Ran 103 tests in 6.035s — OK` (**`103/103`** %100 yeşil, harici ağ erişimi olmadan; Faz 5 `57` test tabanı `+46` yeni tekil test metoduyla `103` testlik regresyon tabanına çıkarıldı, `>= 66` hedefi aşıldı).
  - **Hijyen Denetimi:** `Select-String` ile `scraper/**/*.py` genelinde canlı sorgularda `select('*')` kullanımı `0` olarak doğrulandı; gerçek anahtar/token/çerez bulunmuyor.
  - **Commit SHA:** *(Faz 6 değişiklikleri commit edildiğinde eklenecek; mevcut taban: `db3fc79`)*
- **Sonraki Faza Devreden Karar:**
  - **103 Testlik Deterministik Ağsız Taban Sabitlendi:** Standart test komutu proje kökünden `python -m unittest discover -s scraper/tests` (yerel venv: `scraper\venv\Scripts\python.exe -m unittest discover -s scraper/tests -v`) olarak kilitlendi. Faz 7'de eklenecek `notifier.py` ve abonelik/bildirim testleri bu `103` testlik tabanın üstüne eklenecektir.
  - **JSON Hata Kodu Sözleşmesi:** Bozuk veya geçersiz JSON yanıtlarında `BaseScraper.run()` `status = "failed"`, `error_code = "JSON_DECODE_ERROR"` ve `deactivated_count = 0` üretir.
