# Faz 10: Sistem Durumu (`/status`) ve Ayarlar (`/settings`) Ekranları

**Final Aşaması:** D-b / D-c | **Önkoşul:** Faz 7 ve Faz 9 | **Girdi:** `web/app/status/`, `web/app/settings/`, `public_scrape_status` view'ı

## Hedef
Güvenli özet verisiyle çalışan Sistem Durumu (`/status`) ekranını ve kullanıcı dostu Web Push tercih/iOS rehber ekranını (`/settings`) tamamlamak.

## TODO Listesi
- [ ] `/status` sayfasında `public_scrape_status` view'ı ve özet ürün istatistiklerini `Promise.all` ile çekip 5 grup ve 20 marka için son tarama zamanı, aktif ürün sayısı, süre ve `complete|partial|failed` durumlarını göster (ham log/stack trace gösterme).
- [ ] `/settings` sayfasında abonelik tercih formunu (cinsiyet, bedenler, favori markalar, `min_discount`) uygula; kişiye özel abonelik yanıtlarını paylaşılan önbellekten (`no-store`) hariç tut.
- [ ] `/settings` cinsiyet seçiminin kataloğu gizlemediğini, yalnızca Web Push bildirimlerini (`notifier.py`) filtrelediğini açıklayan net bilgi notu ekle.
- [ ] Bildirim izni yönetimi, iOS Safari 16.4+ adım adım rehberi (**Paylaş → Ana Ekrana Ekle → Ana ekrandaki uygulama ikonundan aç → Bildirimleri Etkinleştir**) ve oran sınırlı 'Test Bildirimi Gönder' akışını ekle.
- [ ] Başarı, izin reddi, desteklenmeyen tarayıcı ve ağ hatası için anlaşılır Türkçe geri bildirimler (toast/alert) ekle.

## Tamamlanma Ölçütü
- `/status` yalnızca güvenli özet sütunlarını gösteriyor ve `Promise.all` ile hızlı yükleniyor.
- `/settings` tercihleri sahiplik doğrulamalı API'ye kaydediliyor, `/` akış filtresinden bağımsız çalışıyor ve test bildirimi tetiklenebiliyor.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:** *(Faz bitiminde doldurulacak)*
- **Doğrulama Komutu & Sonucu:** *(Çalıştırılan komut + çıktı özeti + commit SHA)*
- **Sonraki Faza Devreden Karar:** *(Varsa açık not veya sabitlenen sözleşme)*
