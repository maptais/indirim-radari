# Faz 8: GitHub Actions 5 Paralel Grup ve Bağımlı `notify` İşi

**Final Aşaması:** D-b / E | **Önkoşul:** Faz 5, Faz 6, Faz 7 (gerçek GitHub koşumu için C-e depo açık olmalı) | **Girdi:** `config/brands.json`, `scraper/main.py`, `scraper/notifier.py`

## Hedef
5 paralel tarama grubunu doğru zaman aşımı hesabıyla çalıştıran, ardından tek bir bağımlı `notify` işiyle bildirim gönderen ve PR'larda `unittest` koşan GitHub Actions iş akışlarını kurmak.

## TODO Listesi
- [ ] `.github/workflows/scrape.yml` içinde `scrape` matris işini 5 grup (`inditex`, `eren`, `mango/trendyol`, `independent_clothing`, `independent_shoes`) ve `fail-fast: false` ile tanımla.
- [ ] İş zaman aşımını en uzun gruba göre hesapla (`6 marka × 210 sn = 21 dk` + kurulum/kapanış payı → `timeout-minutes: 30`), `concurrency` çakışma kuralını, cron sıklığını ve tespitten gönderime hedef gecikmeyi (cron sapma notuyla) tanımla.
- [ ] Matris dışına tek bir bağımlı `notify` işi (`needs: [scrape]`, `if: ${{ !cancelled() }}`) ekle; kısmi grup başarısında bile yalnızca doğrulanıp kaydedilmiş olaylar için `notifier.py` çalışsın.
- [ ] Tüm gizli değerleri (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_*`) yalnızca GitHub Secrets'tan aktar; action referanslarını sürüme/SHA'ya sabitle.
- [ ] PR ve push olaylarında `python -m unittest discover -s scraper/tests` koşan CI test iş akışını (`.github/workflows/ci.yml`) ekle.

## Tamamlanma Ölçütü
- Workflow YAML dosyaları geçerli; `notify` işi matris içinde tekrarlanmadan tek sefer çalışacak şekilde kurgulandı.
- Depo açıldığında manuel `workflow_dispatch` ile 5 matris grubu + `notify` işinin koşum sonuçları ve loglarda sıfır sır sızıntısı doğrulandı.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:** *(Faz bitiminde doldurulacak)*
- **Doğrulama Komutu & Sonucu:** *(Çalıştırılan komut + çıktı özeti + commit SHA)*
- **Sonraki Faza Devreden Karar:** *(Varsa açık not veya sabitlenen sözleşme)*
