# Faz 12: Canlı Dağıtım (Vercel + SSL), iOS Testi ve Final Teslim Onayı

**Final Aşaması:** F | **Önkoşul:** Faz 11 ve C-e (GitHub deposu + faz commit geçmişi) | **Girdi:** Faz 11 dağıtım commit'i, üretim `.env` listesi

## Hedef
Uygulamayı Vercel (`web/` kök dizini) üzerinde SSL ve özel alan adıyla (`https://indirim.pratikisler.com.tr`) yayına almak, canlı iOS Safari push ve GitHub Actions taramasını doğrulamak ve teslim belgelerini eşitlemek.

## TODO Listesi
- [x] Üretim Supabase projesine uyumlu migrasyonları uygula; Vercel proje kökünü `web/` olarak ayarla.
- [x] Ortam değişkenlerini bileşen bazında eşle ve doğrula: Tarayıcı (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY`), Vercel Sunucu (`SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_CLAIMS_SUB`), GitHub Secrets (aynı VAPID anahtar çifti + Supabase sunucu anahtarı).
- [x] Özel alan adını (`https://indirim.pratikisler.com.tr`) yönlendir, HTTPS/SSL sertifikasını ve uygulama rotalarının (`/`, `/saved`, `/status`, `/settings`, `/login`, `/register`, `/onboarding`) canlı erişimini doğrula.
- [x] GitHub Actions `scrape.yml` iş akışını canlıda çalıştırıp 5 grup + `notify` sonucunu kaydet.
- [ ] Gerçek iPhone (iOS 16.4+) cihazda tam Web Push akışını test et ve sonucu kaydet (Ana Ekrana Ekle → ikondan aç → Bildirimleri Etkinleştir → izin ver → Test Bildirimi Gönder / arka planda push al → doğru ürünü aç).
- [ ] Final dağıtım commit SHA'sını, gerçek iPhone test sonucunu ve GitHub/Canlı URL eşlemesini `README.md`, `ROADMAP.md` ve Final Proje Dosyası kapak künyesine son kez işleyip teslim onayını kapat.

## Tamamlanma Ölçütü
- Canlı sunucuda SSL aktif (`https://indirim.pratikisler.com.tr`), özel alan adı yönlendirilmiş, uygulama rotaları + 5 paralel tarama grubu canlıda doğrulanmış durumda.
- Gerçek iPhone (iOS 16.4+) Web Push testi tamamlanıp final dağıtım commit SHA'sı kaydedildiğinde A–F aşamaları danışman onayına eksiksiz hazır olur.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Canlı URL:** `https://indirim.pratikisler.com.tr` (Vercel `fra1` + SSL)
- **Tamamlanan Faz 12 Adımları:** Üretim Supabase migrasyonları, Vercel `web/` kök dağıtımı, env eşleme, HTTPS/SSL ve rota erişimi, GitHub Actions 5 grup + `notify` canlı koşumu, canlı denetim sonrası mobil/UI/URL-filtre iyileştirmeleri ve `README.md` / `ROADMAP.md` senkronizasyonu.
- **Kalan Manuel Adımlar:**
  1. Gerçek iPhone (iOS 16.4+) cihazda PWA Ana Ekrana Ekle + Web Push uçtan uca doğrulama kaydı.
  2. Final dağıtım commit SHA'sının kaydedilmesi ve kapak künyesinin son kontrolü.
