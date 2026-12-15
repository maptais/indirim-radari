# Faz 6: Birim Testleri (`unittest` 66+ Taban) ve Uç Durum Doğrulaması

**Final Aşaması:** D-c | **Önkoşul:** Faz 5 | **Girdi:** `scraper/`, `scraper/tests/fixtures/`

## Hedef
Harici ağa bağımlı olmadan çalışan en az 66 testlik kapsamlı `unittest` tabanını doğrulamak/tamamlamak ve tüm veri, bütçe, hata ve adaptör uç durumlarını regresyon güvencesine almak.

## TODO Listesi
- [ ] Varsa mevcut `unittest` paketinin çalışma dizinini ve test sayısını doğrula; sıfırdan/eksik kalan testleri tamamlayarak en az 66 testlik tabana ulaş (sonraki fazların ekleyeceği testler bu tabanın üstüne eklenir).
- [ ] `is_kids_product()` (pozitif/negatif yanlış-pozitif koruması) ve `interleave_by_gender()` (3 dolu kategori fark ≤ 1 + tükenen kategoriden bütçe devri) testlerini yaz.
- [ ] Gerçek indirim (ilk gözlem, 1000→800 düşüş, aynı fiyat tekrarı), kritik stok (`unknown` stok, tükenmiş beden engeli), `complete` vs `partial` pasifleştirme ve beden normalizasyonu testlerini ekle.
- [ ] Sahte saatli 210 sn bütçe kesintisi, HTTP 429/5xx, zaman aşımı ve bozuk JSON yanıtları için mock dayanıklılık testleri yaz.
- [ ] 20 marka adaptörünün her biri için `scraper/tests/fixtures/` üzerinden en az bir deterministik parser testi ekle ve standart komutu (`python -m unittest discover -s scraper/tests`) belgele.

## Tamamlanma Ölçütü
- `python -m unittest discover -s scraper/tests` komutu ağsız ortamda keşfedilen tüm testlerden (≥ 66/66) %100 yeşil geçiyor.
- Keşfedilen test sayısı, çalışma dizini ve komut çıktısı faz çıkış kaydına işlendi.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:** *(Faz bitiminde doldurulacak)*
- **Doğrulama Komutu & Sonucu:** *(Çalıştırılan komut + çıktı özeti + commit SHA)*
- **Sonraki Faza Devreden Karar:** *(Varsa açık not veya sabitlenen sözleşme)*
