# Faz 12: Canlı Dağıtım (Vercel + SSL), iOS Testi ve Final Teslim Onayı

**Final Aşaması:** F | **Önkoşul:** Faz 11 ve C-e (GitHub deposu + faz commit geçmişi) | **Girdi:** Faz 11 dağıtım commit'i, üretim `.env` listesi

## Hedef
Uygulamayı Vercel (`web/` kök dizini) üzerinde SSL ve özel alan adıyla yayına almak, canlı iOS Safari push ve GitHub Actions taramasını doğrulamak ve teslim belgelerini eşitlemek.

## TODO Listesi
- [ ] Üretim Supabase projesine uyumlu migrasyonları uygula; Vercel proje kökünü `web/` olarak ayarla.
- [ ] Ortam değişkenlerini bileşen bazında eşle ve doğrula: Tarayıcı (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY`), Vercel Sunucu (`SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_CLAIMS_SUB`), GitHub Secrets (aynı VAPID anahtar çifti + Supabase sunucu anahtarı).
- [ ] Özel alan adını yönlendir, HTTPS/SSL sertifikasını ve 3 rotanın (`/`, `/status`, `/settings`) canlı erişimini doğrula.
- [ ] GitHub Actions `scrape.yml` iş akışını canlıda çalıştırıp 5 grup + `notify` sonucunu kaydet; gerçek iOS 16.4+ cihazda tam akışı test et (Ana Ekrana Ekle → ikondan aç → izin ver → uygulama arka plandayken push al → doğru ürünü aç).
- [ ] Canlı URL, dağıtılan commit SHA'sı, Actions koşum bağlantısı, cihaz test sonucu ve GitHub URL'siyle `README.md`, `ROADMAP.md` (C-e tamamlandı) ve Final Proje Dosyası kapak künyesini birebir eşitle.

## Tamamlanma Ölçütü
- Canlı sunucuda SSL aktif, alan adı yönlendirilmiş, 3 rota + 5 paralel grup + gerçek iOS Web Push uçtan uca doğrulanmış durumda.
- `README.md`, `ROADMAP.md` ve Final Proje Dosyası kapak sayfası birebir uyumlu; A–F aşamaları danışman onayına hazır.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:** *(Faz bitiminde doldurulacak)*
- **Doğrulama Komutu & Sonucu:** *(Çalıştırılan komut + çıktı özeti + commit SHA)*
- **Sonraki Faza Devreden Karar:** *(Varsa açık not veya sabitlenen sözleşme)*
