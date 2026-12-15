# Faz 8: GitHub Actions 5 Paralel Grup ve Bağımlı `notify` İşi

**Final Aşaması:** D-b / E | **Önkoşul:** Faz 5, Faz 6, Faz 7 (gerçek GitHub koşumu için C-e depo açık olmalı) | **Girdi:** `config/brands.json`, `scraper/main.py`, `scraper/notifier.py`

## Hedef
5 paralel tarama grubunu doğru zaman aşımı hesabıyla çalıştıran, ardından tek bir bağımlı `notify` işiyle bildirim gönderen ve PR'larda `unittest` koşan GitHub Actions iş akışlarını kurmak.

## TODO Listesi
- [x] `.github/workflows/scrape.yml` içinde `scrape` matris işini 5 grup (`inditex`, `eren`, `mango/trendyol`, `independent_clothing`, `independent_shoes`) ve `fail-fast: false` ile tanımla.
- [x] İş zaman aşımını en uzun gruba göre hesapla (`6 marka × 210 sn = 21 dk` + kurulum/kapanış payı → `timeout-minutes: 30`), `concurrency` çakışma kuralını, cron sıklığını ve tespitten gönderime hedef gecikmeyi (cron sapma notuyla) tanımla.
- [x] Matris dışına tek bir bağımlı `notify` işi (`needs: [scrape]`, `if: ${{ !cancelled() }}`) ekle; kısmi grup başarısında bile yalnızca doğrulanıp kaydedilmiş olaylar için `notifier.py` çalışsın.
- [x] Tüm gizli değerleri (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_*`) yalnızca GitHub Secrets'tan aktar; action referanslarını sürüme/SHA'ya sabitle.
- [x] PR ve push olaylarında `python -m unittest discover -s scraper/tests` koşan CI test iş akışını (`.github/workflows/ci.yml`) ekle.

## Tamamlanma Ölçütü
- Workflow YAML dosyaları geçerli; `notify` işi matris içinde tekrarlanmadan tek sefer çalışacak şekilde kurgulandı.
- Depo açıldığında manuel `workflow_dispatch` ile 5 matris grubu + `notify` işinin koşum sonuçları ve loglarda sıfır sır sızıntısı doğrulandı *(yerel ortamda çevrimdışı yapısal/güvenlik testleriyle doğrulandı; canlı GitHub `workflow_dispatch` koşumu depo push + GitHub Secrets tanımlandıktan sonra GitHub Actions üzerinde tetiklenecektir)*.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:**
  - Yeni: `.github/workflows/scrape.yml` (5 paralel tarama grubu, `fail-fast: false`, `timeout-minutes: 30`, `concurrency` `cancel-in-progress: false`, `cron: "17 * * * *"` + cron sapma/gecikme belgeli, `workflow_dispatch` boolean `dry_run` girdili, matris dışı tek `notify` işi `needs: [scrape]` + `if: ${{ !cancelled() }}` + `timeout-minutes: 10`, en az yetki `permissions: { contents: read }`, SHA-pinned aksiyonlar ve yalnız `${{ secrets.* }}`)
  - Yeni: `.github/workflows/ci.yml` (`pull_request` ve `push` -> `main`, `permissions: { contents: read }`, `concurrency` `cancel-in-progress: true`, gizli anahtarsız `python-tests` (`unittest discover -s scraper/tests -v`) ve `web-ci` (`Node 24.x`, `npm ci`, `npx tsc --noEmit`, `npm test`, `npm run lint`) işleri)
  - Yeni: `scraper/tests/test_workflows.py` (14 deterministik, ağsız, stdlib YAML ayrıştırıcılı workflow sözdizimi, `config/brands.json` 5/5 matris eşleme, zaman aşımı hesabı, tekil `notify` işi, 40 karakterlik commit SHA sabitleme ve sır güvenliği testi)
  - Güncellenen: `roadmap/faz-8.md`
- **Doğrulama Komutu & Sonucu:**
  - Python `unittest` (proje kökünden): `scraper\venv\Scripts\python.exe -m unittest discover -s scraper/tests -v` → **`Ran 128 tests in 4.426s — OK`** (**`128/128`** %100 yeşil; Faz 7 `114` tabanına `+14` yeni workflow doğrulama testi eklendi).
  - Web CI Komutları (`web/`): `npx tsc --noEmit` (`0` hata), `npm test` (**`4/4 pass, 0 fail`**), `npm run lint` (`0` hata, `0` uyarı).
  - **Canlı GitHub `workflow_dispatch` Notu:** Yerel ağsız ortamda GitHub API/Actions üzerinde gerçek `workflow_dispatch` koşumu yapılamamıştır. Değişiklikler `main` dalına push edilip GitHub repository Secrets (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_CLAIMS_SUB`) tanımlandıktan sonra `dry_run: true` ve ardından canlı modda manuel `workflow_dispatch` koşumu yapılarak loglarda sıfır sır sızıntısı ve 5+1 iş akışı canlı olarak onaylanacaktır.
  - **Commit SHA:** *(Faz 8 değişiklikleri commit edildiğinde eklenecek; mevcut taban: `db3fc79`)*
- **Sonraki Faza Devreden Karar:**
  - **Sabitlenen GitHub Actions SHA'ları:** `actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd` (`v6.0.2`), `actions/setup-python@ece7cb06caefa5fff74198d8649806c4678c61a1` (`v6.3.0`), `actions/setup-node@48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e` (`v6.4.0`).
  - **Gizli Anahtar Ayrımı:** `scrape` işi yalnızca `SUPABASE_URL` ve `SUPABASE_SERVICE_ROLE_KEY` alır; `VAPID_PRIVATE_KEY` ve `VAPID_CLAIMS_SUB` yalnızca `notify` işine verilir; `ci.yml` sıfır gizli anahtar kullanır.
  - **CI Kapısı (Faz 9+ Web Değişiklikleri):** Her PR/push üzerinde `python-tests` (`128/128`) ile birlikte `web-ci` (`npx tsc --noEmit`, `npm test`, `npm run lint`) otomatik çalışacak şekilde sabitlendi; Faz 9'da eklenecek tüm web bileşenleri ve akış testleri bu CI kapısından geçmelidir.
