# Faz 7: PWA Altyapısı, Web Push (VAPID) ve `notifier.py`

**Final Aşaması:** D-b / D-c | **Önkoşul:** Faz 2 ve Faz 6 | **Girdi:** `web/public/`, `web/app/api/push/`, `scraper/notifier.py`

## Hedef
iOS Safari 16.4+ uyumlu PWA altyapısını, sahiplik doğrulamalı Web Push abonelik API'sini ve mükerrer bildirimi önleyen `notifier.py` motorunu geliştirmek.

## TODO Listesi
- [ ] `manifest.json`, ikonlar, iOS meta etiketleri ve `public/sw.js` (push alma + tıklamada ürün URL'sini açma) dosyalarını oluştur.
- [ ] Next.js push abonelik API rotalarını (`POST/PATCH/DELETE` ve oran sınırlı `POST /test`) yaz: girdi doğrulaması, sunucu kaynaklı `owner_token_hash` sahiplik kontrolü (HttpOnly çerez/yönetim belirteci) ve loglardan endpoint/anahtar temizleme uygula.
- [ ] `notifier.py` motorunu geliştir: yalnız doğrulanmış `product_events` kayıtlarını aktif abonelik tercihleriyle (`gender` + `unisex` eşleşme kuralı, stokta olan beden, marka, `min_discount`) eşleştir; katalog verisine dokunma.
- [ ] `notification_deliveries` tablosuyla `(event_id, subscription_id)` benzersizliği sağla; aynı tarama yeniden işlense bile ikinci bildirim gönderme.
- [ ] HTTP 404/410 dönen abonelikleri otomatik pasifleştir; sahiplik reddi, iki farklı aboneliğin farklı bildirim alması ve mükerrer gönderim engeli için birim/entegrasyon testleri ekle (66+ tabanın üstüne).

## Tamamlanma Ölçütü
- İki ayrı cihaz/abonelik testinde sahip güncelleme/silme/test-push işlemlerini yapabiliyor, diğer cihaz reddediliyor.
- İki farklı tercihli abonelik aynı katalogdan kendi tercihine uygun farklı bildirim alıyor; tekrar çalıştırmada 0 mükerrer bildirim oluşuyor.
- 404/410 yanıtlarında ölü abonelik otomatik pasifleştiriliyor ve genişleyen `unittest` paketi %100 geçiyor.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:** *(Faz bitiminde doldurulacak)*
- **Doğrulama Komutu & Sonucu:** *(Çalıştırılan komut + çıktı özeti + commit SHA)*
- **Sonraki Faza Devreden Karar:** *(Varsa açık not veya sabitlenen sözleşme)*
