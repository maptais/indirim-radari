# İndirim Radarı

20+ giyim ve ayakkabı markasındaki doğrulanmış fiyat düşüşlerini ve kritik beden stoklarını takip eden, Web Push (VAPID) ve iOS Safari PWA destekli tam yığın (Full-Stack) indirim takip platformu.

## Proje Künyesi
- **Kurum:** T.C. Bartın Üniversitesi — Bartın Meslek Yüksekokulu, Elektronik ve Otomasyon Bölümü
- **Program:** Yapay Zekâ Operatörlüğü / Robotik ve Yapay Zekâ Programı (2026–2027)
- **Ders:** Yapay Zekâ Destekli Yazılım Geliştirme Süreçleri (Final Projesi)
- **Danışman:** Öğr. Gör. Celal DEMİR
- **GitHub Deposu:** [https://github.com/maptais/indirim-radari](https://github.com/maptais/indirim-radari)
- **Canlı URL:** Vercel + SSL (Faz 12'de eklenecek)

## Dizin Yapısı
- `web/` — Next.js `16.5.1` (App Router), React `19.3.1`, TypeScript (`strict: true`), Tailwind CSS `4.3.3`
- `scraper/` — Python `3.14.0` modüler marka tarayıcıları, `httpx[http2]==0.28.1`, `supabase==2.34.2`, `pywebpush==2.5.0`
- `config/brands.json` — 5 paralel grup ve 20 marka için tek kaynak kayıt defteri
- `supabase/migrations/` — Sıralı PostgreSQL şema, indeks, view ve RLS migrasyonları
- `.github/workflows/` — 5 paralel gruplu tarama ve CI iş akışları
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
