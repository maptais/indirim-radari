# İndirim Radarı

20+ giyim ve ayakkabı markasındaki doğrulanmış fiyat düşüşlerini ve kritik beden stoklarını takip eden, kişisel hesap/profil eşleştirmeli, Web Push (VAPID) ve iOS Safari PWA destekli tam yığın (Full-Stack) indirim takip platformu.

## Proje Künyesi
- **Kurum:** T.C. Bartın Üniversitesi — Bartın Meslek Yüksekokulu, Elektronik ve Otomasyon Bölümü
- **Program:** Yapay Zekâ Operatörlüğü / Robotik ve Yapay Zekâ Programı (2026–2027)
- **Ders:** Yapay Zekâ Destekli Yazılım Geliştirme Süreçleri (Final Projesi)
- **Danışman:** Öğr. Gör. Celal DEMİR
- **GitHub Deposu:** [https://github.com/maptais/indirim-radari](https://github.com/maptais/indirim-radari)
- **Canlı URL:** [https://indirim.pratikisler.com.tr](https://indirim.pratikisler.com.tr) (Vercel + SSL)

## Öne Çıkan Özellikler ve Rotalar
- **İndirim Akışı (`/`):** URL sorgu parametreleriyle senkronize gelişmiş filtreleme (kategori/alt kategori, çoklu marka, çoklu beden, fiyat aralığı ₺, minimum indirim %, yalnızca gerçek fiyat düşüşü, kritik stok/son adet), sıralama, numaralı sayfalama ve açık/koyu tema desteği.
- **Kaydedilenler (`/saved`):** Beğenilen ürünlerin yer işaretiyle kaydedilmesi, cihazlar arası senkronizasyon, ek fiyat düşüşü bildirimi ve 3 günde bir indirim hatırlatması takibi.
- **Kişisel Hesap & Kurulum (`/login`, `/register`, `/onboarding`):** Supabase Auth tabanlı e-posta/şifre girişi, şifre sıfırlama bağlantısı ve kategori bazlı beden (üst giyim, dış giyim, pantolon, ayakkabı) + favori marka kurulumu.
- **Sistem Durumu (`/status`):** 5 paralel tarama grubu ve 20 marka (16 aktif + 4 pasif) için son çalışma süresi, aktif ürün indeksi ve güvenli sağlık özeti (`public_scrape_status`).
- **Ayarlar & Bildirimler (`/settings`):** Profil yönetimi, tema seçici (Açık / Koyu), kaydedilen ürünlere özel Web Push (VAPID) bildirim tercihleri, test bildirimi ve 4 adımlı iOS Safari 16.4+ PWA kurulum rehberi.

## Dizin Yapısı
- `web/` — Next.js `16.5.1` (App Router), React `19.3.1`, TypeScript (`strict: true`), Tailwind CSS `4.3.3`, `web-push@4.0.0`
- `scraper/` — Python `3.14.0` modüler marka tarayıcıları, `httpx[http2]==0.28.1`, `curl_cffi==0.17.1`, `playwright==1.66.1`, `beautifulsoup4==4.15.0`, `supabase==2.34.2`, `pywebpush==2.5.0`
- `config/brands.json` — 5 paralel grup ve 20 marka için tek kaynak kayıt defteri
- `supabase/migrations/` — Sıralı PostgreSQL şema, indeks, view ve RLS migrasyonları
- `.github/workflows/` — 5 paralel gruplu tarama, bildirim (`notify`) ve CI iş akışları
- `roadmap/` & `ROADMAP.md` — 12 fazlı geliştirme yol haritası

## Hızlı Kurulum (Yerel Geliştirme)
1. `.env.example` dosyasını yerel ortamınıza kopyalayıp değerleri doldurun (gerçek `.env*` dosyaları `.gitignore` ile dışlanır).
2. Web uygulaması:
   ```bash
   cd web
   npm ci
   npm run dev
   ```
3. Python scraper ortamı:
   ```bash
   python -m venv scraper/venv
   scraper/venv/Scripts/python -m pip install -r scraper/requirements.txt
   ```

Ayrıntılı mimari kurallar, sabitlenmiş paket sürümleri ve faz bazlı ilerleme için [`ROADMAP.md`](./ROADMAP.md) dosyasına bakın.
