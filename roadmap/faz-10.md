# Faz 10: Sistem Durumu (`/status`) ve Ayarlar (`/settings`) Ekranları

**Final Aşaması:** D-b / D-c | **Önkoşul:** Faz 7 ve Faz 9 | **Girdi:** `web/app/status/`, `web/app/settings/`, `public_scrape_status` view'ı

## Hedef
Güvenli özet verisiyle çalışan Sistem Durumu (`/status`) ekranını ve kullanıcı dostu Web Push tercih/iOS rehber ekranını (`/settings`) tamamlamak.

## TODO Listesi
- [x] `/status` sayfasında `public_scrape_status` view'ı ve özet ürün istatistiklerini `Promise.all` ile çekip 5 grup ve 20 marka için son tarama zamanı, aktif ürün sayısı, süre ve `complete|partial|failed` durumlarını göster (ham log/stack trace gösterme).
- [x] `/settings` sayfasında abonelik tercih formunu (cinsiyet, bedenler, favori markalar, `min_discount`) uygula; kişiye özel abonelik yanıtlarını paylaşılan önbellekten (`no-store`) hariç tut.
- [x] `/settings` cinsiyet seçiminin kataloğu gizlemediğini, yalnızca Web Push bildirimlerini (`notifier.py`) filtrelediğini açıklayan net bilgi notu ekle.
- [x] Bildirim izni yönetimi, iOS Safari 16.4+ adım adım rehberi (**Paylaş → Ana Ekrana Ekle → Ana ekrandaki uygulama ikonundan aç → Bildirimleri Etkinleştir**) ve oran sınırlı 'Test Bildirimi Gönder' akışını ekle.
- [x] Başarı, izin reddi, desteklenmeyen tarayıcı ve ağ hatası için anlaşılır Türkçe geri bildirimler (toast/alert) ekle.

## Tamamlanma Ölçütü
- `/status` yalnızca güvenli özet sütunlarını gösteriyor ve `Promise.all` ile hızlı yükleniyor.
- `/settings` tercihleri sahiplik doğrulamalı API'ye kaydediliyor, `/` akış filtresinden bağımsız çalışıyor ve test bildirimi tetiklenebiliyor.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:**
  - Yeni (Sistem Durumu Veri & Önbellek Katmanı): `web/src/lib/status/types.ts`, `web/src/lib/status/repository.ts`, `web/src/lib/status/server.ts`
  - Yeni (Sistem Durumu Arayüzü): `web/src/components/status/StatusRefreshButton.tsx`, `web/src/components/status/StatusView.tsx`
  - Güncellenen (Sistem Durumu Rotası & İskelet): `web/src/app/status/page.tsx`, `web/src/app/status/loading.tsx`
  - Yeni (Web Push İstemci Katmanı & Ayarlar Arayüzü): `web/src/lib/push/client.ts`, `web/src/components/settings/IosPwaGuideCard.tsx`, `web/src/components/settings/SettingsClient.tsx`
  - Güncellenen (Ayarlar Rotası & İskelet): `web/src/app/settings/page.tsx`, `web/src/app/settings/loading.tsx`
  - Yeni & Güncellenen (Deterministik Testler & Çıkış Kaydı): `web/tests/status-settings.test.ts`, `web/tsconfig.test.json`, `web/package.json`, `roadmap/faz-10.md`
- **Doğrulama Komutu & Sonucu:**
  - Web Tip Kontrolü (`web/`): `npx tsc --noEmit` → **`0` hata** (exit code `0`).
  - Web Deterministik Test Paketi (`web/`): `npm test` (`tsc -p tsconfig.test.json && node --test .next/test-build/tests/push-api.test.js .next/test-build/tests/catalog.test.js .next/test-build/tests/status-settings.test.js`) → **`17/17 pass, 0 fail`** (Faz 7 `4` Push API + Faz 9 `6` katalog/localStorage/güvenlik + Faz 10 `7` yeni `/status` & `/settings` testi: 5 grup/20 marka eksiksiz gruplama, `Promise.all` eşzamanlılık doğrulaması, eksik taramalı markaların `no_data` güvenli boş durumu, `error_detail`/stack trace sıfır sızıntısı, `urlBase64ToUint8Array` dönüşümü, iOS Safari/standalone/desteklenmeyen ortam tespiti, tercih normalizasyonu, tüm `/api/push/*` isteklerinde `cache: "no-store"` + `credentials: "same-origin"` politikası, `429 Retry-After` ve `410` pasifleştirme işleme, 4 adımlı iOS rehberi ve cinsiyet/katalog ayrımı, `/` `indirim_radari_feed_filters_v1` `localStorage` ayrımı, otomatik `Notification.requestPermission()` engeli, `select('*')` ve `dangerouslySetInnerHTML` sıfır kullanımı).
  - Web Lint (`web/`): `npm run lint` → **`0` hata, `0` uyarı**.
  - Web Üretim Derlemesi (`web/`): `npm run build` → **`Compiled successfully`** (`Next.js 16.5.1 Turbopack`, `Cache Components enabled`, `Partial Prefetching enabled`; `/` ve `/status` **`Revalidate: 1m · Expire: 5m`**, `/settings` statik kabuk + istemci `no-store` `/api/push/*` akışı temiz derlendi).
  - Python `unittest` (proje kökünden): `scraper\venv\Scripts\python.exe -m unittest discover -s scraper/tests` → **`Ran 128 tests in 2.773s — OK`** (**`128/128`** %100 yeşil).
  - **Commit SHA:** *(Faz 10 değişiklikleri commit edildiğinde eklenecek; mevcut taban: `db3fc79`)*
- **Sonraki Faza Devreden Karar:**
  - **`/status` Güvenli Özet ve Önbellekleme Sözleşmesi:** `/status` yalnızca `public_scrape_status` view'ındaki güvenli 14 sütunu (`PUBLIC_SCRAPE_STATUS_COLUMNS`, `error_detail` HARİÇ) ve `products` `head: true` özet sayılarını `Promise.all` ile çeker; `"use cache"` + `cacheLife({ stale: 60, revalidate: 60, expire: 300 })` + `cacheTag("scrape-status")` kullanır.
  - **`/settings` Cihaza Özel `no-store` ve İzolasyon Sözleşmesi:** `web/src/lib/push/client.ts` tüm `/api/push/*` isteklerini `cache: "no-store"` ve `credentials: "same-origin"` ile yürütür, `localStorage` (`indirim_radari_feed_filters_v1`) anahtarına asla dokunmaz ve `Notification.requestPermission()` yalnızca kullanıcı "Bildirimleri Etkinleştir" düğmesine bastığında tetiklenir.
  - **Faz 11 Güvenlik & Performans Denetim Hazırlığı:** 3 sekmenin tamamı (`/`, `/status`, `/settings`), `loading.tsx` + `<Suspense>` sınırları, Web Push sahiplik akışı ve `17` web + `128` Python testi yeşil taban olarak Faz 11 güvenlik başlıkları (CSP, `X-Content-Type-Options`, `Referrer-Policy`), 10.000+ ürün p95 ≤ 500 ms ölçümü, temiz `npm ci`/build ve boş + yükseltme DB migrasyon provasına hazırdır.
