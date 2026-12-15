# Faz 11: Güvenlik, Ölçülebilir Performans ve Production Hazırlık

**Final Aşaması:** D-c / E | **Önkoşul:** Faz 1–10 | **Girdi:** Tüm kod tabanı (`web/`, `scraper/`, `supabase/migrations/`)

## Hedef
Ölçülebilir performans hedeflerini, güvenlik kontrollerini, temiz kurulum derlemesini ve boş/yükseltme veritabanı geçiş provasını tamamlayarak sistemi Aşama E onayına hazır hâle getirmek.

## TODO Listesi
- [ ] Güvenlik denetimi yap: gizli anahtar taraması, RLS + `public_scrape_status` sütun yetkisi testi, 2 cihazla abonelik sahiplik/oran sınırı kontrolü ve Next.js güvenlik başlıkları (CSP, `X-Content-Type-Options`, `Referrer-Policy`).
- [ ] 10.000+ ürün üzerinde ölçülebilir performans testi yap: 24 ürünlük ilk sayfa filtreli sorguda 20 tekrarda hedef p95 ≤ 500 ms (soğuk/sıcak önbellek, cihaz ve ağ koşulunu kaydet) ve Lighthouse erişilebilirlik/performans kontrolü.
- [ ] Uç durum testlerini çalıştır: boş katalog, çevrimdışı mod, reddedilen push izni, bozuk ürün görseli, bozuk `localStorage` verisi.
- [ ] Temiz checkout üzerinde `web/` içinde `npm ci`, `npm run lint`, `npx tsc --noEmit`, `npm run build` ve kök dizinde `python -m unittest discover -s scraper/tests` komutlarını sıfır hata ile doğrula.
- [ ] Test veritabanında hem boş kurulum hem de önceki şemadan yükseltme migrasyon provasını çalıştır ve dağıtılacak commit SHA'sını kaydet.

## Tamamlanma Ölçütü
- Tüm build, lint, tip kontrolü, güvenlik taraması ve 66+ `unittest` paketi temiz ortamda sıfır hata ile geçiyor.
- 10.000+ ürün p95 ölçümü, migrasyon provası ve dağıtım commit SHA'sı kaydedildi (PDF Aşama E hazır).

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:** *(Faz bitiminde doldurulacak)*
- **Doğrulama Komutu & Sonucu:** *(Çalıştırılan komut + çıktı özeti + commit SHA)*
- **Sonraki Faza Devreden Karar:** *(Varsa açık not veya sabitlenen sözleşme)*
