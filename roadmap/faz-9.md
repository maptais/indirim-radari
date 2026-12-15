# Faz 9: Web Arayüzü: Koyu Tema, 3 Sekme İskeleti ve İndirim Akışı (`/`) 

**Final Aşaması:** D-b | **Önkoşul:** Faz 2 ve Faz 7 | **Girdi:** `web/`, Faz 2 `products` şeması ve indeksleri

## Hedef
Koyu temalı, mobil-öncelikli 3 sekmeli uygulama kabuğunu (`/`, `/status`, `/settings`) ve 10.000+ üründe sayfalama öncesi filtreleme yapan hızlı İndirim Akışı (`/`) sayfasını oluşturmak.

## TODO Listesi
- [ ] Koyu tema tasarım token'larını, erişilebilir kontrastı ve iOS safe-area uyumlu 3 sekmeli sabit alt gezinme çubuğunu (`aria-current="page"` ile `/`, `/status`, `/settings` iskelet rotaları) kur.
- [ ] Her rota için `loading.tsx` iskelet ekranları, `<Suspense>` sınırları ve bağımsız sorgular için `Promise.all` + katalog önbellekleme (`revalidate` TTL) uygula.
- [ ] İndirim Akışı (`/`) sorgularında yalnızca kartın gerektirdiği minimum sütunları seç; filtreleri (cinsiyet, stokta olan beden, marka, arama, indirim/kritik stok sıralaması) **sayfalama öncesinde** tüm katalog üzerinde kararlı sıralamayla çalıştır.
- [ ] Kişisel görünüm filtrelerini ayrı bir `localStorage` anahtarında sakla; bozuk veride güvenli varsayılana dön ve filtre sıfırlamanın `/settings` push tercihlerine dokunmadığını garanti et.
- [ ] Ürün kartlarında sabit oranlı görsel, yedek görsel, gerçek indirim rozeti, kritik stok etiketi ve boş/hata durumları için anlaşılır Türkçe mesajlar sun.

## Tamamlanma Ölçütü
- 10.000+ sentetik üründe yalnızca 2. sayfada yer alan ürün, filtre uygulandığında ilk sayfada birinci sonuç olarak geliyor.
- 3 sekme arasında anlık geçiş sağlanıyor; 360px mobil ve masaüstü kırılımlarında yatay taşma yok.

## Faz Çıkış Kaydı (D-a / D-b Kanıtı)
- **Değişen Dosyalar:** *(Faz bitiminde doldurulacak)*
- **Doğrulama Komutu & Sonucu:** *(Çalıştırılan komut + çıktı özeti + commit SHA)*
- **Sonraki Faza Devreden Karar:** *(Varsa açık not veya sabitlenen sözleşme)*
