# Faz 9: Web Arayüzü: Koyu Tema, 3 Sekme İskeleti ve İndirim Akışı (`/`) 

**Final Aşaması:** D-b | **Önkoşul:** Faz 2 ve Faz 7 | **Girdi:** `web/`, Faz 2 `products` şeması ve indeksleri

## Hedef
Koyu temalı, mobil-öncelikli 3 sekmeli uygulama kabuğunu (`/`, `/status`, `/settings`) ve 10.000+ üründe sayfalama öncesi filtreleme yapan hızlı İndirim Akışı (`/`) sayfasını oluşturmak.

## TODO Listesi
- [x] Koyu tema tasarım token'larını, erişilebilir kontrastı ve iOS safe-area uyumlu 3 sekmeli sabit alt gezinme çubuğunu (`aria-current="page"` ile `/`, `/status`, `/settings` iskelet rotaları) kur.
- [x] Her rota için `loading.tsx` iskelet ekranları, `<Suspense>` sınırları ve bağımsız sorgular için `Promise.all` + katalog önbellekleme (`revalidate` TTL) uygula.
- [x] İndirim Akışı (`/`) sorgularında yalnızca kartın gerektirdiği minimum sütunları seç; filtreleri (cinsiyet, stokta olan beden, marka, arama, indirim/kritik stok sıralaması) **sayfalama öncesinde** tüm katalog üzerinde kararlı sıralamayla çalıştır.
- [x] Kişisel görünüm filtrelerini ayrı bir `localStorage` anahtarında sakla; bozuk veride güvenli varsayılana dön ve filtre sıfırlamanın `/settings` push tercihlerine dokunmadığını garanti et.
- [x] Ürün kartlarında sabit oranlı görsel, yedek görsel, gerçek indirim rozeti, kritik stok etiketi ve boş/hata durumları için anlaşılır Türkçe mesajlar sun.

## Tamamlanma Ölçütü
- 10.000+ sentetik üründe yalnızca 2. sayfada yer alan ürün, filtre uygulandığında ilk sayfada birinci sonuç olarak geliyor.
- 3 sekme arasında anlık geçiş sağlanıyor; 360px mobil ve masaüstü kırılımlarında yatay taşma yok.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:**
  - Yeni (Marka Kayıt Defteri & Katalog Veri/Önbellek/Depolama Katmanı): `web/src/lib/brands.ts`, `web/src/lib/catalog/types.ts`, `web/src/lib/catalog/sanitize.ts`, `web/src/lib/catalog/repository.ts`, `web/src/lib/catalog/server.ts`, `web/src/lib/catalog/storage.ts`, `web/src/app/api/catalog/route.ts`
  - Yeni (3 Sekmeli Kabuk, İskelet Ekranları & İndirim Akışı Arayüzü): `web/src/components/AppHeader.tsx`, `web/src/components/BottomNav.tsx`, `web/src/components/catalog/CatalogFeedSkeleton.tsx`, `web/src/components/catalog/CatalogFiltersBar.tsx`, `web/src/components/catalog/ProductCard.tsx`, `web/src/components/catalog/CatalogFeedClient.tsx`, `web/src/app/loading.tsx`, `web/src/app/status/page.tsx`, `web/src/app/status/loading.tsx`, `web/src/app/settings/page.tsx`, `web/src/app/settings/loading.tsx`
  - Güncellenen (Koyu Tema Token'ları, PWA Korumalı Kabuk & Test Paketleri): `web/src/app/globals.css`, `web/src/app/layout.tsx`, `web/src/app/page.tsx`, `web/package.json`, `web/tsconfig.test.json`, `roadmap/faz-9.md`
  - Yeni (Deterministik Testler): `web/tests/catalog.test.ts`
- **Doğrulama Komutu & Sonucu:**
  - Web Tip Kontrolü (`web/`): `npx tsc --noEmit` → **`0` hata** (exit code `0`).
  - Web Deterministik Test Paketi (`web/`): `npm test` (`tsc -p tsconfig.test.json && node --test .next/test-build/tests/push-api.test.js .next/test-build/tests/catalog.test.js`) → **`10/10 pass, 0 fail`** (Faz 7'nin `4/4` Web Push testine ek `+6` Faz 9 testi: `10.500` sentetik üründe 2. sayfa ve 8.888. sıra ürünlerinin filtreyle 1. sayfa 1. sonuç olarak gelmesi, kararlı `discount_rate DESC, updated_at DESC, id ASC` sıralama, `Promise.all` eşzamanlılık kanıtı, bozuk `localStorage` dayanıklılığı + `/settings` ayrımı, `https://` URL doğrulama, gerçek/liste indirimi ve bilinmeyen stok ayrımı, `select('*')` ve `dangerouslySetInnerHTML` sıfır kullanımı, `brands.ts` ↔ `config/brands.json` %100 eşleşme, 3 rota `loading.tsx` + `<Suspense>` + `aria-current="page"` + `safe-area-inset-bottom` denetimi).
  - Web Lint (`web/`): `npm run lint` → **`0` hata, `0` uyarı**.
  - Web Üretim Derlemesi (`web/`): `npm run build` → **`Compiled successfully`** (`Next.js 16.5.1 Turbopack`, `Cache Components enabled`, `Partial Prefetching enabled`; `/` rotası **`Revalidate: 1m · Expire: 5m`**, `/status`, `/settings`, `/api/catalog` ve `/api/push/*` temiz üretildi).
  - Python `unittest` (proje kökünden): `scraper\venv\Scripts\python.exe -m unittest discover -s scraper/tests` → **`Ran 128 tests in 4.240s — OK`** (**`128/128`** %100 yeşil).
  - **Commit SHA:** *(Faz 9 değişiklikleri commit edildiğinde eklenecek; mevcut taban: `db3fc79`)*
- **Sonraki Faza Devreden Karar:**
  - **Koyu Tema & 3 Sekmeli Kabuk Sözleşmesi:** Tüm renk/durum token'ları (`--bg-base`, `--bg-surface`, `--bg-subtle`, `--border-subtle`, `--border-strong`, `--text-primary/secondary/muted`, `--accent*`, `--discount-*`, `--critical-*`, `--status-complete/partial/failed-*`) `web/src/app/globals.css` içinde sabitlendi; `/status` ve `/settings` iskelet rotaları + `loading.tsx` dosyaları Faz 10 tarafından doğrudan doldurulacak şekilde hazırlandı.
  - **Next.js 16 `cacheComponents: true` Önbellekleme Kuralı:** Proje `cacheComponents: true` kullandığı için route segment `export const revalidate` yerine `"use cache"` + `cacheLife({ stale, revalidate, expire })` + `cacheTag(...)` kullanılır. Faz 10 `/status` ekranı `public_scrape_status` özetini `"use cache"` + `cacheLife` (`revalidate` TTL) ve `Promise.all` ile önbelleklerken, `/settings` kişiye özel abonelik yanıtları (`/api/push/*`) mevcut `NO_STORE_HEADERS` (`Cache-Control: no-store`) sınırında kalmalıdır.
  - **Yerel Filtre / Bildirim Ayrımı:** `/` kişisel görünüm filtreleri yalnızca `indirim_radari_feed_filters_v1` `localStorage` anahtarını kullanır ve sıfırlama işlemi `localStorage.clear()` çağırmaz; `/settings` ekranı `ir_push_owner` `HttpOnly` çerezi + `/api/push/*` uç noktaları üzerinden tamamen bağımsız çalışır.
  - **Tek Kaynak Marka Kayıt Defteri (`web/src/lib/brands.ts`):** `BRAND_GROUPS` (5 grup) ve `BRAND_CATALOG` (20 marka) `config/brands.json` ile testle kilitlendi; Faz 10 `/status` ve `/settings` ekranları doğrudan bu modülü kullanmalıdır.
