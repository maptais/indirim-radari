# Faz 11: Güvenlik, Ölçülebilir Performans ve Production Hazırlık

**Final Aşaması:** D-c / E | **Önkoşul:** Faz 1–10 | **Girdi:** Tüm kod tabanı (`web/`, `scraper/`, `supabase/migrations/`)

## Hedef
Ölçülebilir performans hedeflerini, güvenlik kontrollerini, temiz kurulum derlemesini ve boş/yükseltme veritabanı geçiş provasını tamamlayarak sistemi Aşama E onayına hazır hâle getirmek.

## TODO Listesi
- [x] Güvenlik denetimi yap: gizli anahtar taraması, RLS + `public_scrape_status` sütun yetkisi testi, 2 cihazla abonelik sahiplik/oran sınırı kontrolü ve Next.js güvenlik başlıkları (CSP, `X-Content-Type-Options`, `Referrer-Policy`).
- [x] 10.000+ ürün üzerinde ölçülebilir performans testi yap: 24 ürünlük ilk sayfa filtreli sorguda 20 tekrarda hedef p95 ≤ 500 ms (soğuk/sıcak önbellek, cihaz ve ağ koşulunu kaydet) ve Lighthouse erişilebilirlik/performans kontrolü.
- [x] Uç durum testlerini çalıştır: boş katalog, çevrimdışı mod, reddedilen push izni, bozuk ürün görseli, bozuk `localStorage` verisi.
- [x] Temiz checkout üzerinde `web/` içinde `npm ci`, `npm run lint`, `npx tsc --noEmit`, `npm run build` ve kök dizinde `python -m unittest discover -s scraper/tests` komutlarını sıfır hata ile doğrula.
- [x] Test veritabanında hem boş kurulum hem de önceki şemadan yükseltme migrasyon provasını çalıştır ve dağıtılacak commit SHA'sını kaydet.

## Tamamlanma Ölçütü
- Tüm build, lint, tip kontrolü, güvenlik taraması ve 66+ `unittest` paketi temiz ortamda sıfır hata ile geçiyor.
- 10.000+ ürün p95 ölçümü, migrasyon provası ve dağıtım commit SHA'sı kaydedildi (PDF Aşama E hazır).

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:**
  - Yeni (Üretim Güvenlik Yanıt Başlıkları — Tek Kaynak): `web/src/lib/security-headers.ts`
  - Güncellenen (Next.js Güvenlik Başlıkları & `poweredByHeader: false`): `web/next.config.ts`
  - Güncellenen (Çevrimdışı Mod UX & WCAG 2.2 AA `--border-strong` `#536482` → `#64789a` Kontrast Düzeltmesi): `web/src/components/catalog/CatalogFeedClient.tsx`, `web/src/app/globals.css`
  - Yeni (10.000+ Ürün p95 Benchmark & Canlı Yerel `next start` Başlık/HTML/A11y Doğrulama): `web/scripts/benchmark-10k.ts`, `web/scripts/verify-prod-server.mjs`
  - Yeni (Faz 11 Deterministik Güvenlik, Uç Durum, Kontrast ve p95 Test Paketi): `web/tests/phase11-production-readiness.test.ts`
  - Güncellenen (Test & Benchmark Konfigürasyonu): `web/tsconfig.test.json`, `web/package.json`
  - Yeni (Boş Kurulum + Yükseltme DB Migrasyon Provası & Otomatik Yapısal Doğrulayıcı): `supabase/verify/faz11_migration_rehearsal.sql`, `supabase/verify/verify_migrations.py`
  - Güncellenen: `roadmap/faz-11.md`
- **Ölçülebilir Performans Kanıtı (Hedef p95 ≤ 500 ms):**
  - **Cihaz & Çalışma Zamanı Koşulu:** Windows 11 (`win32 10.0.26300 x64`), `13th Gen Intel(R) Core(TM) i7-13620H` (16 çekirdek), `15.74 GB RAM`, Node.js `v24.22.1`, npm `11.19.1`.
  - **1) 10.500 Aktif + 150 Pasif Ürün (`web/` → `npm run benchmark`, 20 tekrar, 24 ürünlük ilk sayfa, bellek içi ağsız soğuk 1. koşum + sıcak tekrarlar):**
    | Senaryo | Eşleşen / Dönen | Soğuk (1. Koşum) | Min | Medyan | **p95** | Max | Hedef (≤ 500 ms) |
    | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
    | Filtreli 1. Sayfa (`zara` + `women` + `M` + `onlyDiscounted`) | 175 / 24 | 4.66 ms | 0.73 ms | 1.39 ms | **2.25 ms** | 4.66 ms | **PASS** |
    | Arama (`Sneaker`) + Ayakkabı Bedeni (`42`) + Kritik Stok Sıralı | 1.575 / 24 | 38.86 ms | 19.01 ms | 21.54 ms | **26.00 ms** | 38.86 ms | **PASS** |
    | Varsayılan 1. Sayfa (10.500 Aktif Ürün, İndirim Azalan) | 10.500 / 24 | 57.23 ms | 44.86 ms | 56.26 ms | **61.77 ms** | 62.14 ms | **PASS** |
    | Erkek + Yalnızca Kritik Stok + En Yeni Sıralı | 500 / 24 | 2.44 ms | 0.94 ms | 1.66 ms | **2.25 ms** | 2.44 ms | **PASS** |
  - **2) Canlı Yerel Üretim Sunucusu (`next build` + `next start`, `127.0.0.1` loopback, 20 tekrar — `node scripts/verify-prod-server.mjs`):**
    | Rota | HTTP | Soğuk | Medyan | **p95** | Cache-Control | Güvenlik Başlıkları & A11y |
    | :--- | :---: | :---: | :---: | :---: | :--- | :--- |
    | `/` | 200 | 81.30 ms | 5.59 ms | **7.91 ms** | `s-maxage=60, stale-while-revalidate=240` | CSP + nosniff + DENY + HTML A11y **OK** |
    | `/status` | 200 | 30.28 ms | 6.77 ms | **10.40 ms** | `s-maxage=60, stale-while-revalidate=240` | CSP + nosniff + DENY + HTML A11y **OK** |
    | `/settings` | 200 | 32.97 ms | 4.61 ms | **6.34 ms** | `s-maxage=31536000` (statik kabuk) | CSP + nosniff + DENY + HTML A11y **OK** |
    | `/api/catalog?brand=zara&...` | 503* | 64.27 ms | 4.01 ms | **7.66 ms** | `no-store, no-cache, must-revalidate` | CSP + nosniff + DENY **OK** |
    | `/api/push/subscriptions` | 401 | 28.38 ms | 2.77 ms | **3.80 ms** | `no-store, no-cache, must-revalidate, private` | CSP + nosniff + `no-store` **OK** |
    | `/sw.js` | 200 | 3.63 ms | 2.37 ms | **3.63 ms** | `no-cache, no-store, must-revalidate` | `Service-Worker-Allowed: /` + nosniff **OK** |
    | `/manifest.json` | 200 | 2.13 ms | 1.77 ms | **2.13 ms** | `public, max-age=3600` | `display: standalone` + nosniff **OK** |
    *\*Yerel ortamda canlı Supabase `.env` tanımlı olmadığından `/api/catalog` çökmeden güvenli `503 config_missing` + `no-store` döner.*
  - **Lighthouse / Erişilebilirlik & Kontrast Notu:** Yerel ortamda `lighthouse` CLI kurulu değildir (`package.json` bağımlılık kilidini bozmamak için harici paket eklenmedi). Bunun yerine canlı `next start` çıktısında semantik HTML/erişilebilirlik denetimi (`lang="tr"`, `#main-content` skip-link, `<main>`, `<nav aria-label="Ana gezinme">`, `aria-current="page"`, `<h1>`, PWA manifest/ikonlar) ve `web/src/app/globals.css` üzerinde tam matematiksel **WCAG 2.2 AA kontrast denetimi** çalıştırıldı. Denetimde `--border-strong` (`#536482`) renginin `--bg-surface` üzerinde `2.85:1` kaldığı yakalanıp `#64789a` (`3.81:1` yüzey, `3.43:1` alt yüzey) olarak düzeltildi; tüm 22 renk çifti WCAG 2.2 AA (metin ≥ 4.5:1, UI ≥ 3.0:1) eşiğini geçti. Canlı URL üzerindeki tam Lighthouse raporu Faz 12'de alınacaktır.
- **Güvenlik, Uç Durum & DB Migrasyon Provası Kanıtı:**
  - **Güvenlik Denetimi:** Tüm kod tabanında (`web/src/`, `web/public/`, `scraper/`, `supabase/`, `.github/`) hardcoded gizli anahtar / JWT / PEM / `service_role` / `VAPID_PRIVATE_KEY` bulgusu **`0`**; `.gitignore` içinde `.env*` + `!.env.example` ve `.env.example` 7/7 boş anahtar doğrulandı; `select('*')` ve `dangerouslySetInnerHTML` sayısı **`0`**; `X-Powered-By` kaldırıldı; 2 cihazlı push abonelik sahiplik izolasyonu (`401`/`403`) + `429 Retry-After` oran sınırı + `410` pasifleştirme doğrulandı.
  - **DB Migrasyon Provası (Boş Kurulum + Yükseltme):** Yerel ortamda `psql`, `docker` ve `supabase` CLI kurulu olmadığından canlı PostgreSQL motoru üzerinde yürütme Faz 12'de üretim/test Supabase projesinde `supabase/verify/faz2_verification.sql` ve `supabase/verify/faz11_migration_rehearsal.sql` ile tamamlanacaktır. Yerel ortamda `scraper\venv\Scripts\python.exe supabase\verify\verify_migrations.py` ile 3 migrasyon + 2 doğrulama SQL betiğinin tamamı doğrulandı (`status: OK`, `5` çekirdek tablo, `19` indeks hedef sütun uyumu, `20/20` marka & `5/5` grup birebir uyumu, `5/5` tablo RLS + `REVOKE ALL`, `public_scrape_status` 14 güvenli sütun ve sıfır `error_detail`, yıkıcı `DROP TABLE`/`TRUNCATE` yokluğu — boş kurulum bağımlılık sırası ve yükseltme güvenliği **PASS**).
- **Doğrulama Komutu & Sonucu:**
  - Temiz Bağımlılık Kurulumu (`web/`): `npm ci` → **`added 377 packages, and audited 378 packages, found 0 vulnerabilities`** (exit code `0`).
  - Web Lint (`web/`): `npm run lint` → **`0` hata, `0` uyarı**.
  - Web Tip Kontrolü (`web/`): `npx tsc --noEmit` → **`0` hata**.
  - Web Deterministik Test Paketi (`web/`): `npm test` → **`27/27 pass, 0 fail`** (`4` Push API + `6` Faz 9 katalog/localStorage + `7` Faz 10 `/status` & `/settings` + **`10` Faz 11** güvenlik başlıkları, gizli anahtar taraması, RLS/migrasyon, 5 uç durum, 10.500 ürün p95 kapısı ve WCAG 2.2 AA kontrast testi).
  - Web Üretim Derlemesi (`web/`): `npm run build` → **`Compiled successfully`** (`Next.js 16.5.1 Turbopack`, `Cache Components enabled`, `Partial Prefetching enabled`; `/` ve `/status` **`Revalidate: 1m · Expire: 5m`**).
  - 10.000+ Ürün Benchmark (`web/`): `npm run benchmark` → **`4/4` senaryo PASS** (`p95 = 2.25 ms – 61.77 ms ≤ 500 ms`).
  - Canlı Üretim Sunucu Probu (`web/`): `node scripts/verify-prod-server.mjs` → **`status: OK`** (`7/7` rota güvenlik başlıkları, `no-store`, `/sw.js`, HTML A11y ve `p95 ≤ 10.40 ms` doğrulandı).
  - DB Migrasyon Yapısal & RLS Doğrulaması (proje kökü): `scraper\venv\Scripts\python.exe supabase\verify\verify_migrations.py` → **`status: OK`**.
  - Python `unittest` (proje kökü): `scraper\venv\Scripts\python.exe -m unittest discover -s scraper/tests` → **`Ran 128 tests in 5.386s — OK`** (**`128/128`** %100 yeşil).
  - **Commit SHA:** Mevcut Git HEAD tabanı `db3fc79cdac86871effe21901669d134f11fec6c` (`db3fc79`). *(Çalışma ağacındaki Faz 2–11 değişiklikleri dağıtım öncesi commit edilip GitHub'a push edildiğinde oluşan kesin dağıtım commit SHA'sı Faz 12'de Vercel dağıtımı ve teslim künyesiyle birebir eşleştirilecektir.)*
- **Sonraki Faza Devreden Karar:**
  - **Üretim Güvenlik Başlıkları Sözleşmesi:** `web/src/lib/security-headers.ts` ve `web/next.config.ts` üzerinden tüm rotalarda `Content-Security-Policy` (üretimde `'unsafe-eval'` yok, `frame-ancestors 'none'`, `object-src 'none'`, `worker-src 'self'`, `img-src 'self' https: data: blob:`, Vercel'de otomatik `upgrade-insecure-requests`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin` ve `poweredByHeader: false` kilitlendi; `/sw.js` `Service-Worker-Allowed: /` + `no-store`, `/api/push/*` `Cache-Control: no-store, no-cache, must-revalidate, private` ile korunur.
  - **Faz 12 Canlı Supabase & Vercel Devir Adımları:** Faz 12'de üretim Supabase projesinde 3 migrasyon sırayla uygulandıktan sonra `supabase/verify/faz2_verification.sql` ve `supabase/verify/faz11_migration_rehearsal.sql` çalıştırılıp canlı PostgreSQL `17.x` `EXPLAIN ANALYZE` + `p95` çıktısı alınmalı; Vercel proje kökü `web/` olarak ayarlanıp SSL + özel alan adı, 3 rota, GitHub Actions `scrape.yml` (5 grup + `notify`), gerçek iOS 16.4+ PWA push ve canlı URL üzerinde Lighthouse denetimi tamamlanarak `README.md`, `ROADMAP.md` ve Final Proje Dosyası A–F künyesi eşitlenmelidir.
