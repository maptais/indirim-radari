# Faz 1: Proje İskeleti, Sürüm Sabitleme ve Ortam Kurulumu

**Final Aşaması:** C-b / C-e / D-b | **Önkoşul:** A ve B aşamaları tamamlanmış olmalı | **Girdi:** `ROADMAP.md`, `.cursor/rules/*.mdc`

## Hedef
Proje klasör yapısını ve ortak 20+ marka kayıt defterini kurmak; `ROADMAP.md` Bölüm 3'teki tüm `Doğrulanacak` sürümleri kilitlemek; güvenli `.env.example` akışını ve Cursor kural kapsamlarını doğrulamak.

## TODO Listesi
- [ ] Kök dizinde `web/`, `scraper/`, `supabase/migrations/`, `config/brands.json` (5 grup, 20 marka tek kaynak), `.github/workflows/` ve `.cursor/rules/` yapısını oluştur.
- [ ] `web/` altında Next.js (App Router), React, TypeScript (`strict: true`) ve Tailwind CSS kur; `scraper/` altında Python `venv`, seçilen HTTP istemcisi ve `requirements.txt` dosyasını oluştur.
- [ ] Paket, çalışma zamanı (Node/npm/Python), Supabase, GitHub Actions referansı, Vercel Node runtime ve Web Push bilgilerini doğrulayarak `ROADMAP.md` Bölüm 3 tablosunu güncelle.
- [ ] `.gitignore` içine `.env*` ve hemen altına `!.env.example` ekle; boş değerli `.env.example` (`SUPABASE_*`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_CLAIMS_SUB`) oluştur ve repoda gizli anahtar taraması yap.
- [ ] Cursor'da bir SQL migrasyonu, bir scraper dosyası ve bir TSX ekranı açarak `01-guvenlik.mdc`'nin her zaman, diğer 3 kuralın ise yalnız ilgili dosyalarda etkinleştiğini doğrula.
- [ ] (C-e Adım 1) Kullanıcı GitHub deposunu açtığında uzak depoyu bağla, ilk commit'i gönder; `ROADMAP.md`, `README.md` ve kapak künyesini depo URL'siyle eşitle.

## Tamamlanma Ölçütü
- `web/` geliştirme sunucusu ve Python `venv` hatasız başlıyor; `ROADMAP.md` Bölüm 3'te kilitlenmemiş paket/runtime kalmadı.
- `.env.example` git tarafından izleniyor, gerçek `.env*` dosyaları dışlanıyor ve gizli anahtar taraması sıfır bulgu veriyor.
- 4 Cursor kuralının dosya bazlı kapsamı doğrulandı.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:** *(Faz bitiminde doldurulacak)*
- **Doğrulama Komutu & Sonucu:** *(Çalıştırılan komut + çıktı özeti + commit SHA)*
- **Sonraki Faza Devreden Karar:** *(Varsa açık not veya sabitlenen sözleşme)*
