# Faz 7: PWA Altyapısı, Web Push (VAPID) ve `notifier.py`

**Final Aşaması:** D-b / D-c | **Önkoşul:** Faz 2 ve Faz 6 | **Girdi:** `web/public/`, `web/app/api/push/`, `scraper/notifier.py`

## Hedef
iOS Safari 16.4+ uyumlu PWA altyapısını, sahiplik doğrulamalı Web Push abonelik API'sini ve mükerrer bildirimi önleyen `notifier.py` motorunu geliştirmek.

## TODO Listesi
- [x] `manifest.json`, ikonlar, iOS meta etiketleri ve `public/sw.js` (push alma + tıklamada ürün URL'sini açma) dosyalarını oluştur.
- [x] Next.js push abonelik API rotalarını (`POST/PATCH/DELETE` ve oran sınırlı `POST /test`) yaz: girdi doğrulaması, sunucu kaynaklı `owner_token_hash` sahiplik kontrolü (HttpOnly çerez/yönetim belirteci) ve loglardan endpoint/anahtar temizleme uygula.
- [x] `notifier.py` motorunu geliştir: yalnız doğrulanmış `product_events` kayıtlarını aktif abonelik tercihleriyle (`gender` + `unisex` eşleşme kuralı, stokta olan beden, marka, `min_discount`) eşleştir; katalog verisine dokunma.
- [x] `notification_deliveries` tablosuyla `(event_id, subscription_id)` benzersizliği sağla; aynı tarama yeniden işlense bile ikinci bildirim gönderme.
- [x] HTTP 404/410 dönen abonelikleri otomatik pasifleştir; sahiplik reddi, iki farklı aboneliğin farklı bildirim alması ve mükerrer gönderim engeli için birim/entegrasyon testleri ekle (66+ tabanın üstüne).

## Tamamlanma Ölçütü
- İki ayrı cihaz/abonelik testinde sahip güncelleme/silme/test-push işlemlerini yapabiliyor, diğer cihaz reddediliyor.
- İki farklı tercihli abonelik aynı katalogdan kendi tercihine uygun farklı bildirim alıyor; tekrar çalıştırmada 0 mükerrer bildirim oluşuyor.
- 404/410 yanıtlarında ölü abonelik otomatik pasifleştiriliyor ve genişleyen `unittest` paketi %100 geçiyor.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:**
  - Yeni (PWA): `web/public/manifest.json`, `web/public/sw.js`, `web/public/icons/icon-192x192.png`, `web/public/icons/icon-512x512.png`, `web/public/icons/icon-maskable-512x512.png`, `web/public/apple-touch-icon.png`
  - Güncellenen (PWA Meta & Test Script): `web/src/app/layout.tsx`, `web/src/app/globals.css`, `web/package.json`
  - Yeni (Web Push API & Sunucu Katmanı): `web/src/lib/push/constants.ts`, `web/src/lib/push/redact.ts`, `web/src/lib/push/auth.ts`, `web/src/lib/push/validation.ts`, `web/src/lib/push/rate-limit.ts`, `web/src/lib/push/repository.ts`, `web/src/lib/push/sender.ts`, `web/src/lib/push/handlers.ts`, `web/src/app/api/push/subscriptions/route.ts`, `web/src/app/api/push/subscriptions/[id]/route.ts`, `web/src/app/api/push/test/route.ts`
  - Yeni (Python Bildirim Motoru): `scraper/notifier.py`
  - Yeni (Testler): `scraper/tests/test_notifier.py`, `web/tests/push-api.test.ts`, `web/tsconfig.test.json`
  - Güncellenen: `roadmap/faz-7.md`
- **Doğrulama Komutu & Sonucu:**
  - Python `unittest` (proje kökünden): `scraper\venv\Scripts\python.exe -m unittest discover -s scraper/tests -v` → **`Ran 114 tests in 4.786s — OK`** (**`114/114`** %100 yeşil; Faz 6 `103` tabanına `+11` yeni bildirim/tekilleştirme/404-410/güvenlik testi eklendi).
  - Web Tip Kontrolü (`web/`): `npx tsc --noEmit` → **`0` hata** (exit code `0`).
  - Web Push API & PWA Testleri (`web/`): `npm test` (`tsc -p tsconfig.test.json && node --test .next/test-build/tests/push-api.test.js`) → **`4/4 pass, 0 fail`** (iki cihaz sahiplik/reddi, `timingSafeEqual`, `401`/`403`, `429` oran sınırı, `410` pasifleştirme, `Cache-Control: no-store`, şema doğrulaması, log maskeleme, 20/20 `brands.json` ve PWA bütünlüğü).
  - Web Lint (`web/`): `npm run lint` → **`0` hata, `0` uyarı**.
  - Web Üretim Derlemesi (`web/`): `npm run build` → **`Compiled successfully`**, tüm dinamik API rotaları (`/api/push/subscriptions`, `/api/push/subscriptions/[id]`, `/api/push/test`) ve iOS PWA meta etiketleri (`apple-mobile-web-app`, `manifest`, `apple-touch-icon`) doğrulandı.
  - Hijyen Denetimi: `scraper/` ve `web/src/` genelinde `select('*')` sayısı `0`; loglarda push `endpoint`, çerez ve anahtar maskelemesi doğrulandı.
  - **Commit SHA:** *(Faz 7 değişiklikleri commit edildiğinde eklenecek; mevcut taban: `db3fc79`)*
- **Sonraki Faza Devreden Karar:**
  - **Python Bildirim CLI Sözleşmesi (Faz 8 `notify` İşi):** `python -m scraper.notifier` (isteğe bağlı `--dry-run`, `--limit N`, `--run-id UUID`, `--json`); ortam değişkenleri `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_CLAIMS_SUB` (`VAPID_SUBJECT` geriye dönük yedek olarak desteklenir).
  - **Mükerrer Bildirim & 404/410 Garantisi:** `notification_deliveries` üzerinde `(event_id, subscription_id)` atomik rezervasyonu (`ignore_duplicates=True`) ve HTTP `404`/`410` otomatik pasifleştirme (`is_active=False`, `deactivated_reason='http_404'|'http_410'`) sabitlendi; `products` tablosu bildirim motoru için kesinlikle salt-okunurdur.
  - **Web Push Abonelik API Sözleşmesi (Faz 10 `/settings`):** `GET/POST/PATCH/DELETE /api/push/subscriptions`, `GET/PATCH/DELETE /api/push/subscriptions/[id]` ve oran sınırlı `POST /api/push/test` rotaları `ir_push_owner` `HttpOnly; SameSite=Lax` çerezi (veya `X-Push-Owner-Token` başlığı) + `crypto.timingSafeEqual` SHA-256 `owner_token_hash` kontrolü ve `Cache-Control: no-store` ile sabitlendi; `web-push@4.0.0` adlandırılmış ESM aktarımı (`sendNotification`) kullanır.
  - **114 Testlik Python Tabanı + 4 Testlik Web Push Paketi:** Faz 8 CI iş akışı (`.github/workflows/ci.yml`) proje kökünden `python -m unittest discover -s scraper/tests` (`114/114`) komutunu koşacaktır.
