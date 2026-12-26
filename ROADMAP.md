# İndirim Radarı — 12 Fazlı Geliştirme Yol Haritası

**Kurum:** T.C. Bartın Üniversitesi — Bartın Meslek Yüksekokulu, Elektronik ve Otomasyon Bölümü  
**Program:** Yapay Zekâ Operatörlüğü / Robotik ve Yapay Zekâ Programı (2026–2027)  
**Ders:** Yapay Zekâ Destekli Yazılım Geliştirme Süreçleri (Final Projesi)  
**Danışman:** Öğr. Gör. Celal DEMİR  
**Canlı URL:** [https://indirim.pratikisler.com.tr](https://indirim.pratikisler.com.tr) (Vercel + SSL)  
**GitHub Deposu:** [https://github.com/maptais/indirim-radari](https://github.com/maptais/indirim-radari)

---

## 1. Proje Aşama Durumu (Final Proje Dosyası A–F)

| Aşama | Kapsam | Durum |
| :---: | :--- | :--- |
| **A** | Proje dosyası, kapak sayfası, klasör hiyerarşisi ve dokümantasyon yapısı | **Tamamlandı** |
| **B** | `PROJE_MAKALESI.md` (problem tanımı, çözüm mimarisi, hedef kitle, kazanımlar) | **Tamamlandı** |
| **C** | Yol Haritası (`ROADMAP.md`, `roadmap/faz-1..12.md`, `.cursor/rules/*`) ve GitHub akışı | **Tamamlandı (C-a..e aktif, düzenli faz commit geçmişi işlendi)** |
| **D** | Fazların sırayla çalıştırılması, yerel kurulum, hesap/UI iyileştirmeleri ve fonksiyonel testler | **Tamamlandı (Faz 1–11)** |
| **E** | Production build, `.env`, güvenlik/WCAG 2.2 AA/performans kapıları ve DB migrasyonları | **Tamamlandı (Faz 11)** |
| **F** | Canlı sunucu dağıtımı (Vercel + SSL), alan adı, gerçek cihaz iOS PWA testi ve künye eşleme | **Devam Ediyor (Canlı dağıtım & SSL aktif; gerçek iPhone iOS 16.4+ push testi ve final commit SHA kaydı kaldı)** |

---

## 2. C Bölümü Ölçütleri ve Karşılık Gelen Dosyalar

| Ölçüt | Değerlendirme Kriteri | Durum | Karşılandığı Dosya(lar) |
| :---: | :--- | :--- | :--- |
| **C-a** | Yol haritası faz faz TODO tarzında `.md` dosyası olarak hazırlanmış mı? | **Hazır** | `ROADMAP.md`, `roadmap/faz-1.md` – `roadmap/faz-12.md` |
| **C-b** | Teknolojiler ve sürümleri net olarak belirlenmiş mi? | **Tamamlandı (Faz 1'de sabitlendi)** | `ROADMAP.md` (Bölüm 3), `roadmap/faz-1.md`, `web/package.json`, `scraper/requirements.txt` |
| **C-c** | Token dostu mu? Her faz bağlam şişmesini önlemek için ayrı dosyaya ayrılmış mı? | **Hazır** | `roadmap/faz-1.md` – `roadmap/faz-12.md` + kapsama duyarlı `.cursor/rules/*.mdc` |
| **C-d** | 4 mühendislik ilkesi (Güvenlik, Performans/Hız, UX, Front-End Kalitesi) ayrıntılı öncelenmiş mi? | **Hazır** | `.cursor/rules/01-guvenlik.mdc`, `02-performans-ve-hiz.mdc`, `03-kullanici-deneyimi-ux.mdc`, `04-frontend-tasarim-kalitesi.mdc` |
| **C-e** | Proje GitHub'a yüklenmiş ve geliştirmeler düzenli olarak GitHub üzerinden yapılıyor mu? | **Adım 1 Tamamlandı (Faz 1–12 commit geçmişi devam ediyor)** | (1) Depo açılışı & ilk commit: Faz 1 (`https://github.com/maptais/indirim-radari`) · (2) Düzenli faz commit/PR geçmişi: Faz 1–12 & teslim künyesi |

> **C-e Takip Kuralı:** C-e iki adımda kapanır: (1) Kullanıcı GitHub deposunu açıp ilk commit'i attığında `ROADMAP.md`, `README.md` ve Final Proje Dosyası kapak sayfası aynı depo URL'siyle eşitlenir; (2) düzenli geliştirme kanıtı her faz sonunda atılan ayrı commit/PR geçmişiyle sağlanır.

---

## 3. Teknoloji Yığını ve Sürümleri

Tüm paket, çalışma zamanı, GitHub Actions SHA/tag, Vercel runtime ve Web Push standart/paket sürümleri **Faz 1 (`C-b`)** kapsamında kurulum ve doğrulama ile kilitlenmiştir.

| Katman | Teknoloji | Tür | Sürüm / Kayıt Bilgisi | Kullanım Amacı |
| :--- | :--- | :--- | :--- | :--- |
| **Web Çatısı** | Next.js (App Router) | Paket | `16.5.1` (`web/package.json`) | Sunucu/istemci bileşenleri, `loading.tsx`, `<Suspense>`, API rotaları |
| **UI Kütüphanesi** | React | Paket | `19.3.1` (`react`, `react-dom` — `web/package.json`) | Modüler bileşen mimarisi ve reaktif filtreleme |
| **Dil (Web)** | TypeScript | Paket | `5.9.3` (`"strict": true` — `web/tsconfig.json`) | Uçtan uca tip güvenliği |
| **Stil** | Tailwind CSS | Paket | `4.3.3` (`tailwindcss`, `@tailwindcss/turbopack` — `web/package.json`) | Açık/koyu tema, responsive ve mobil-öncelikli editoryal arayüz |
| **Çalışma Zamanı (Web)** | Node.js / npm | Çalışma Zamanı | Node.js `v24.22.1` (`engines.node: "24.x"`), npm `11.19.1` | Yerel geliştirme, `npm ci` ve Vercel uyumu |
| **Tarayıcı Dili** | Python (`unittest` stdlib) | Çalışma Zamanı | Python `3.14.0` (`scraper/venv`, stdlib `unittest`) | Modüler scraper, `notifier.py` ve 66+ testlik `unittest` paketi |
| **HTTP & Tarayıcı Motoru (Scraper)** | `httpx`, `curl_cffi`, `playwright` | Paket | `httpx[http2]==0.28.1`, `curl_cffi==0.17.1`, `playwright==1.66.1`, `beautifulsoup4==4.15.0` (`scraper/requirements.txt`) | 20+ marka API/HTTP istekleri, TLS uyumlu oturum ve dinamik sayfa taraması |
| **Veritabanı** | Supabase (PostgreSQL) | Yönetilen Hizmet | PostgreSQL `17.x` (Supabase varsayılan) · `@supabase/supabase-js@2.120.1` · `supabase==2.34.2` | 5.000–10.000+ ürün kataloğu, fiyat geçmişi, abonelikler ve durum özeti |
| **Otomasyon (CI/CD)** | GitHub Actions | Yönetilen Hizmet | `actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd` (`v6.0.2`) · `actions/setup-python@ece7cb06caefa5fff74198d8649806c4678c61a1` (`v6.3.0`) | `.github/workflows/scrape.yml` — 5 paralel grup, marka başı 210 sn bütçe |
| **Bildirim & PWA** | Web Push API (VAPID) + SW | Standart & Paket | RFC 8291 / RFC 8292 · `pywebpush==2.5.0` (`scraper/requirements.txt`) · `web-push@4.0.0` (`web/package.json`) · Hedef iOS Safari `16.4+` (gerçek cihaz sürümü Faz 12'de işlenir) | iOS Safari "Ana Ekrana Ekle" destekli anlık bildirimler |
| **Barındırma & SSL** | Vercel | Yönetilen Hizmet | Vercel Node.js Runtime `24.x` (`web/package.json` `engines.node`) | `web/` kök dizininden dağıtım, önbellek ve otomatik SSL |

---

## 4. Çekirdek Mimari Kurallar (Özet)

1. **Tek Kaynak Marka Kayıt Defteri (20+ Marka, 5 Grup):** Marka adları ve grup eşlemeleri ortak tek bir yapılandırmadan (`config/brands.json` vb.) CLI, GitHub Actions ve `/status` ekranına beslenir:
   - `inditex` (5): Zara, Pull&Bear, Bershka, Lefties, Massimo Dutti
   - `eren` (1): Eren/FashFed
   - `mango/trendyol` (4): Mango, Mango Outlet, TrendyolMilla, TrendyolMan
   - `independent_clothing` (4): DeFacto, H&M, Mavi, Jack & Jones
   - `independent_shoes` (6): Barçın, Sportive, In Street, SneaksUp, Adidas Outlet, Puma Outlet
2. **Tarama ve Bildirim Ayrımı:** Scraper (`--section all`) her zaman yetişkin `men`, `women`, `unisex` ürünlerini tarar; `is_kids_product()` çocuk ürünlerini eler. `interleave_by_gender()` detay istek bütçesini cinsiyetler arasında eşit dağıtır (3 kategori doluyken ilk N istekte fark en çok 1; tükenen kategorinin bütçesi dolulara aktarılır). `/settings` üzerindeki cinsiyet seçimi yalnızca `notifier.py` bildirimlerini filtreler.
3. **Veri Doğruluğu ve İdempotensi:** Her marka çalışması `run_id` ve `complete|partial|failed` durumu alır; görülmeyen ürünler yalnızca ilgili markanın `complete` taraması sonrası pasifleştirilir. Gerçek indirim (önceki gözlenen fiyata göre doğrulanmış düşüş) ile mağaza liste fiyatı ayrılır; gönderilen bildirimler olay + abonelik anahtarıyla tekilleştirilir.
4. **Uygulama Rotaları, Kişisel Hesap ve Token Dostu Akış (D-a):** Mobil alt gezinme çubuğunda `/`, `/status` ve `/settings` bulunur; masaüstü üst çubuğu ve uygulama rotaları buna ek olarak `/saved` (kaydedilen ürünler), `/login`, `/register` ve `/onboarding` (kategori bazlı beden ve favori marka profil kurulumu) ekranlarını sunar. Her faz yeni bir AI sohbetinde yalnızca ilgili `roadmap/faz-N.md` ve önceki fazın kısa çıkış kaydı verilerek yürütülür; `01-guvenlik.mdc` her zaman, diğer 3 Cursor kuralı ise ilgili dosya bağlama girdiğinde otomatik uygulanır.

---

## 5. 12 Fazlı Uygulama Sırası

| Faz | Dosya | Başlık | Ana Odak | PDF Aşaması |
| :---: | :--- | :--- | :--- | :---: |
| **1** | [`roadmap/faz-1.md`](roadmap/faz-1.md) | Proje İskeleti, Sürüm Sabitleme ve Ortam Kurulumu | Dizinler, `brands.json`, sürüm kilidi, `!.env.example`, Cursor kural testi | C-b / C-e / D |
| **2** | [`roadmap/faz-2.md`](roadmap/faz-2.md) | Supabase Şeması, Fiyat/Stok Modeli, İndeksler ve RLS | Çakışma anahtarı, fiyat geçmişi, abonelik sahipliği, public view, RLS | D / E |
| **3** | [`roadmap/faz-3.md`](roadmap/faz-3.md) | Çekirdek Python Scraper ve Veri Normalizasyonu | `--section all`, 210 sn bütçe, `is_kids_product`, `interleave_by_gender()` | D |
| **4** | [`roadmap/faz-4.md`](roadmap/faz-4.md) | Marka Tarayıcıları — Grup 1 ve 2 (`inditex`, `eren`) | 6 marka adaptörü, kısmi/tam durum kaydı, 210 sn bütçe doğrulaması | D |
| **5** | [`roadmap/faz-5.md`](roadmap/faz-5.md) | Marka Tarayıcıları — Grup 3, 4 ve 5 + Pasifleştirme | 14 marka (3 alt blok), beden normalizasyonu, `complete`-bazlı pasifleştirme | D |
| **6** | [`roadmap/faz-6.md`](roadmap/faz-6.md) | Birim Testleri (`unittest` 66+ Taban) ve Uç Durumlar | Mevcut/yeni 66+ test tabanı, sahte saatli bütçe ve grup fixture testleri | D-c |
| **7** | [`roadmap/faz-7.md`](roadmap/faz-7.md) | PWA Altyapısı, Web Push (VAPID) ve `notifier.py` | Sahiplik korumalı abonelik API, mükerrer bildirim engeli, 404/410 temizlik | D |
| **8** | [`roadmap/faz-8.md`](roadmap/faz-8.md) | GitHub Actions 5 Paralel Grup ve Bağımlı `notify` İşi | `scrape.yml` matris + tek `notify` işi, zaman aşımı hesabı, Secrets, CI | D / E |
| **9** | [`roadmap/faz-9.md`](roadmap/faz-9.md) | Web Arayüzü: Koyu Tema, 3 Sekme İskeleti ve Akış (`/`) | 3 sekme kabuğu, sayfalama öncesi filtreleme, `localStorage`, 10k+ ölçek | D |
| **10** | [`roadmap/faz-10.md`](roadmap/faz-10.md) | Sistem Durumu (`/status`) ve Ayarlar (`/settings`) | Güvenli özet view, bildirim tercihleri, test push ve iOS Safari rehberi | D |
| **11** | [`roadmap/faz-11.md`](roadmap/faz-11.md) | Güvenlik, Ölçülebilir Performans ve Production Hazırlık | p95 ≤ 500 ms ölçümü, temiz `npm ci`/build, boş+yükseltme DB provası | D-c / E |
| **12** | [`roadmap/faz-12.md`](roadmap/faz-12.md) | Canlı Dağıtım (Vercel + SSL), iOS Testi ve Final Teslim | `web/` kök dağıtımı, env eşleme, canlı iOS push, `README`/künye uyumu | F |
