# Faz 5: Marka Tarayıcıları — Grup 3, 4 ve 5 ve Güvenli Pasifleştirme

**Final Aşaması:** D-b | **Önkoşul:** Faz 4 | **Girdi:** `scraper/` çekirdeği, `config/brands.json`

## Hedef
Kalan 3 gruptaki 14 markayı üç bağımsız doğrulama bloğu hâlinde tamamlamak, giyim/ayakkabı bedenlerini normalize etmek ve yalnızca tam (`complete`) tarama sonrası pasifleştirme kuralını devreye almak.

## TODO Listesi
- [ ] **Blok A (`mango/trendyol` — 4 marka):** Mango, Mango Outlet, TrendyolMilla, TrendyolMan adaptörlerini + her biri için örnek fixture dosyasını yaz ve blok bazında doğrula.
- [ ] **Blok B (`independent_clothing` — 4 marka):** DeFacto, H&M, Mavi, Jack & Jones adaptörlerini + fixture dosyalarını yaz ve blok bazında doğrula.
- [ ] **Blok C (`independent_shoes` — 6 marka):** Barçın, Sportive, In Street, SneaksUp, Adidas Outlet, Puma Outlet adaptörlerini + fixture dosyalarını yaz ve blok bazında doğrula.
- [ ] Giyim (XS–XXL) ve ayakkabı (EU numara) beden normalizasyonunu tüm 20 marka genelinde tek standartta birleştir.
- [ ] Güvenli pasifleştirme kuralını uygula: görülmeyen ürünler **yalnızca** aynı markanın `status = 'complete'` taraması sonrası pasifleştirilsin; `partial` veya `failed` koşulda doğrulanmış kayıtlar yazılsın, görülmeyen mevcut kayıtlar korunsun.

## Tamamlanma Ölçütü
- 5 gruptaki 20 markanın tamamı CLI ile marka ve grup bazında çalışıyor; her marka kendi fixture'ına sahip.
- Detay istek dağılımı `interleave_by_gender()` ile cinsiyetler arasında dengeli; `partial` koşulda mevcut ürünlerin yanlışlıkla pasifleştirilmediği testle doğrulandı.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:** *(Faz bitiminde doldurulacak)*
- **Doğrulama Komutu & Sonucu:** *(Çalıştırılan komut + çıktı özeti + commit SHA)*
- **Sonraki Faza Devreden Karar:** *(Varsa açık not veya sabitlenen sözleşme)*
