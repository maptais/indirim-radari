# Faz 1: Proje İskeleti, Sürüm Sabitleme ve Ortam Kurulumu

**Final Aşaması:** C-b / C-e / D-b | **Önkoşul:** A ve B aşamaları tamamlanmış olmalı | **Girdi:** `ROADMAP.md`, `.cursor/rules/*.mdc`

## Hedef
Proje klasör yapısını ve ortak 20+ marka kayıt defterini kurmak; `ROADMAP.md` Bölüm 3'teki tüm `Doğrulanacak` sürümleri kilitlemek; güvenli `.env.example` akışını ve Cursor kural kapsamlarını doğrulamak.

## TODO Listesi
- [x] Kök dizinde `web/`, `scraper/`, `supabase/migrations/`, `config/brands.json` (5 grup, 20 marka tek kaynak), `.github/workflows/` ve `.cursor/rules/` yapısını oluştur.
- [x] `web/` altında Next.js (App Router), React, TypeScript (`strict: true`) ve Tailwind CSS kur; `scraper/` altında Python `venv`, seçilen HTTP istemcisi ve `requirements.txt` dosyasını oluştur.
- [x] Paket, çalışma zamanı (Node/npm/Python), Supabase, GitHub Actions referansı, Vercel Node runtime ve Web Push bilgilerini doğrulayarak `ROADMAP.md` Bölüm 3 tablosunu güncelle.
- [x] `.gitignore` içine `.env*` ve hemen altına `!.env.example` ekle; boş değerli `.env.example` (`SUPABASE_*`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_CLAIMS_SUB`) oluştur ve repoda gizli anahtar taraması yap.
- [x] Cursor'da bir SQL migrasyonu, bir scraper dosyası ve bir TSX ekranı açarak `01-guvenlik.mdc`'nin her zaman, diğer 3 kuralın ise yalnız ilgili dosyalarda etkinleştiğini doğrula. *(Glob eşleşmesi programatik olarak doğrulandı; Cursor IDE arayüzünden son görsel onay adımı çıkış kaydında/yanıtta verilmiştir.)*
- [x] (C-e Adım 1) Kullanıcı GitHub deposunu açtığında uzak depoyu bağla, ilk commit'i gönder; `ROADMAP.md`, `README.md` ve kapak künyesini depo URL'siyle eşitle. *(Uzak depo `https://github.com/maptais/indirim-radari` bağlandı; `ROADMAP.md` ve `README.md` künyeleri eşitlendi ve `main` dalı push edildi.)*

## Tamamlanma Ölçütü
- `web/` geliştirme sunucusu ve Python `venv` hatasız başlıyor; `ROADMAP.md` Bölüm 3'te kilitlenmemiş paket/runtime kalmadı.
- `.env.example` git tarafından izleniyor, gerçek `.env*` dosyaları dışlanıyor ve gizli anahtar taraması sıfır bulgu veriyor.
- 4 Cursor kuralının dosya bazlı kapsamı doğrulandı.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:**
  - Yeni: `README.md`, `config/brands.json`, `.gitignore`, `.env.example`, `scraper/requirements.txt`, `supabase/migrations/.gitkeep`, `.github/workflows/.gitkeep`, `web/` (Next.js `16.5.1` App Router + React `19.3.1` + TypeScript `5.9.3` `strict: true` + Tailwind CSS `4.3.3` + `@supabase/supabase-js@2.120.1` + `web-push@4.0.0` + `zod@4.6.7` + `@types/web-push` + `web/.gitignore` `!.env.example` eki)
  - Güncellenen: `ROADMAP.md` (Bölüm 2 `C-b` durumu & Bölüm 3 sürüm tablosu), `roadmap/faz-1.md`
  - Yerel (git dışı): `scraper/venv/` (Python `3.14.0`), `web/node_modules/`
- **Doğrulama Komutu & Sonucu:**
  - `node -v; npm -v; python --version` → `v24.22.1`, `11.19.1`, `Python 3.14.0`
  - `scraper\venv\Scripts\python.exe` modül + `config/brands.json` kontrolü → `Python=3.14.0 httpx=0.28.1 supabase=2.34.2 pywebpush=ok dotenv=ok`, `brands.json OK: groups=5 brands=20`
  - `web/` tip ve lint kontrolü (`tsc --noEmit` + `npm run lint`) → `TSC_OK`, ESLint çıkış kodu `0`
  - `web/` geliştirme sunucusu açılış ve HTTP doğrulaması (`next dev -p 3105 -H 127.0.0.1`) → `Ready in 572ms`, `NEXT_DEV_HTTP=200 BYTES=15921`
  - `git check-ignore -v .env .env.local .env.production web/.env.local scraper/.env .env.example scraper/venv web/node_modules` → `.env*` / `scraper/venv` / `web/node_modules` dışlandı; `.env.example` `!.env.example` ile izlemede kaldı
  - Gizli anahtar taraması (35 dosya) → `findings=0`
  - `.cursor/rules/*.mdc` kapsam testi → `supabase/migrations/*.sql` (`01`, `02`), `scraper/main.py` (`01`, `02`), `scraper/notifier.py` (`01`, `02`, `03`), `web/src/app/page.tsx` (`01`, `02`, `03`, `04`), `config/brands.json` (`01`)
  - **Uzak Depo & Push (C-e Adım 1):** `origin` → `https://github.com/maptais/indirim-radari.git` (`main` dalı Faz 1 commit'i ile uzak depoya gönderildi)
- **Sonraki Faza Devreden Karar:**
  - Tek kaynak marka kayıt defteri `config/brands.json` (`schema_version: "1.0.0"`, `soft_budget_seconds: 210`, 5 grup: `inditex`, `eren`, `mango/trendyol`, `independent_clothing`, `independent_shoes`, 20 marka slug'ı + `allowed_domains` SSRF izin listesi) Faz 2–12 genelinde sözleşme olarak sabitlendi.
  - Web tarafı Next.js `16.5.1` (`src/` dizini, App Router, `strict: true`, `engines.node: "24.x"`), `@supabase/supabase-js@2.120.1`, `web-push@4.0.0`, `zod@4.6.7`; scraper tarafı Python `3.14.0`, `httpx[http2]==0.28.1`, `supabase==2.34.2`, `pywebpush==2.5.0`, `python-dotenv==1.2.4` ile kilitlendi.
  - Faz 2'de `supabase/migrations/` altına sıralı SQL migrasyonları eklenirken marka slug'ları ve grup adları `config/brands.json` ile birebir uyumlu tutulmalı ve Supabase projesinin kesin PostgreSQL alt sürümü (`SELECT version()`) Faz 2 çıkış kaydına işlenmelidir.
