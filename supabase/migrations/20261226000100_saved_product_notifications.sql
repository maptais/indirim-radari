-- ============================================================================
-- Migrasyon 7: Kaydedilen Urun Bildirimleri (Tekrar Indirim + 72 Saat Hatirlatma)
-- Hedef: Supabase Managed PostgreSQL 17.x
-- Kurallar:
--   - .cursor/rules/01-guvenlik.mdc: Mevcut RLS ve en az yetki politikalari aynen korunur.
--   - .cursor/rules/02-performans-ve-hiz.mdc: Bildirim sorgulari icin kismi/bilesik indeksler.
--   - Yikici DDL icermez; hem bos kurulumda hem yukselmede guvenlidir.
-- ============================================================================

-- 1. saved_products uzerine fiyat takibi ve 72 saatlik hatirlatma zaman damgasi sutunlari
ALTER TABLE public.saved_products
  ADD COLUMN IF NOT EXISTS saved_price numeric(12, 2),
  ADD COLUMN IF NOT EXISTS last_notified_price numeric(12, 2),
  ADD COLUMN IF NOT EXISTS last_reminded_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_saved_products_saved_price_positive'
      AND conrelid = 'public.saved_products'::regclass
  ) THEN
    ALTER TABLE public.saved_products
      ADD CONSTRAINT chk_saved_products_saved_price_positive
      CHECK (saved_price IS NULL OR saved_price > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_saved_products_last_notified_price_positive'
      AND conrelid = 'public.saved_products'::regclass
  ) THEN
    ALTER TABLE public.saved_products
      ADD CONSTRAINT chk_saved_products_last_notified_price_positive
      CHECK (last_notified_price IS NULL OR last_notified_price > 0);
  END IF;
END
$$;

-- Mevcut kayitli urunlerin baslangic saved_price degerini guncel fiyattan doldur (idempotent)
UPDATE public.saved_products AS sp
SET saved_price = p.current_price
FROM public.products AS p
WHERE sp.product_id = p.id
  AND sp.saved_price IS NULL;

-- 2. push_subscriptions uzerine kaydedilen urun bildirim tercih sutunlari (varsayilan acik)
ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS notify_saved_price_drop boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS notify_saved_reminder boolean NOT NULL DEFAULT true;

-- 3. Bildirim motoru icin performans indeksleri
CREATE INDEX IF NOT EXISTS idx_saved_products_product_reminded
  ON public.saved_products (product_id, last_reminded_at);

CREATE INDEX IF NOT EXISTS idx_saved_products_user_reminded
  ON public.saved_products (user_id, last_reminded_at);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_active_user
  ON public.push_subscriptions (user_id)
  WHERE is_active = true AND user_id IS NOT NULL;
