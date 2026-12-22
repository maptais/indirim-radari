-- ============================================================================
-- Migrasyon 4: Kisisel Hesap Profilleri, Kaydedilen Urunler ve Push Baglantisi
-- Hedef: Supabase Managed PostgreSQL 17.x
-- Kurallar:
--   - .cursor/rules/01-guvenlik.mdc: Tum yeni tablolarda siki RLS (auth.uid() = user_id)
--   - .cursor/rules/02-performans-ve-hiz.mdc: Bilesik indeksler ve minimum sorgu maliyeti
--   - Scraper (--section all) tum yetiskin urunleri taramaya devam eder; profil
--     tercihleri yalnizca kullanici gorunumunu ve notifier.py bildirimlerini filtreler.
-- ============================================================================

-- 1. user_profiles tablosu
--    Her Supabase Auth kullanicisi (auth.users.id) icin tek satir profil ve
--    tek seferlik kurulum (onboarding) durumu.
CREATE TABLE IF NOT EXISTS public.user_profiles (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  display_name text NOT NULL DEFAULT '',
  gender text NOT NULL DEFAULT 'unisex',
  clothing_sizes text[] NOT NULL DEFAULT '{}'::text[],
  shoe_sizes text[] NOT NULL DEFAULT '{}'::text[],
  favorite_brands text[] NOT NULL DEFAULT '{}'::text[],
  onboarding_completed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_user_profiles_display_name_len CHECK (length(btrim(display_name)) <= 80),
  CONSTRAINT chk_user_profiles_gender CHECK (gender IN ('men', 'women', 'unisex')),
  CONSTRAINT chk_user_profiles_clothing_sizes_count CHECK (cardinality(clothing_sizes) <= 20),
  CONSTRAINT chk_user_profiles_shoe_sizes_count CHECK (cardinality(shoe_sizes) <= 25),
  CONSTRAINT chk_user_profiles_favorite_brands CHECK (
    favorite_brands <@ ARRAY[
      'zara', 'pullandbear', 'bershka', 'lefties', 'massimodutti',
      'fashfed',
      'mango', 'mango_outlet', 'trendyolmilla', 'trendyolman',
      'defacto', 'hm', 'mavi', 'jackjones',
      'barcin', 'sportive', 'instreet', 'sneaksup', 'adidas_outlet', 'puma_outlet'
    ]::text[]
  )
);

-- authenticated kullanici kendi profilini guncellerken set_updated_at tetikleyicisi calisabilsin
GRANT EXECUTE ON FUNCTION public.set_updated_at() TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgname = 'trg_user_profiles_updated_at'
      AND tgrelid = 'public.user_profiles'::regclass
  ) THEN
    CREATE TRIGGER trg_user_profiles_updated_at
      BEFORE UPDATE ON public.user_profiles
      FOR EACH ROW
      EXECUTE FUNCTION public.set_updated_at();
  END IF;
END
$$;

-- 2. saved_products tablosu
--    Kullanicinin kaydettigi/begendigi urunler; (user_id, product_id) benzersiz PK.
CREATE TABLE IF NOT EXISTS public.saved_products (
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT pk_saved_products PRIMARY KEY (user_id, product_id)
);

-- 3. push_subscriptions tablosuna istege bagli user_id baglantisi
--    Giris yapmis kullanicinin push aboneligi profiliyle eslestirilebilir;
--    misafir (user_id IS NULL) abonelikleri geriye donuk tam uyumlu kalir.
ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL;

-- 4. Performans indeksleri
CREATE INDEX IF NOT EXISTS idx_saved_products_user_created
  ON public.saved_products (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_saved_products_product_id
  ON public.saved_products (product_id);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id
  ON public.push_subscriptions (user_id)
  WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_user_profiles_onboarding_completed
  ON public.user_profiles (onboarding_completed)
  WHERE onboarding_completed = false;

-- 5. Siki Row Level Security (RLS) ve En Az Yetki (Least Privilege)
ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_products ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.user_profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.saved_products FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_profiles TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.saved_products TO authenticated;

GRANT ALL ON TABLE public.user_profiles TO service_role;
GRANT ALL ON TABLE public.saved_products TO service_role;

-- user_profiles politikalari: yalnizca auth.uid() = user_id
DROP POLICY IF EXISTS user_profiles_select_own ON public.user_profiles;
CREATE POLICY user_profiles_select_own
  ON public.user_profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS user_profiles_insert_own ON public.user_profiles;
CREATE POLICY user_profiles_insert_own
  ON public.user_profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS user_profiles_update_own ON public.user_profiles;
CREATE POLICY user_profiles_update_own
  ON public.user_profiles
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS user_profiles_delete_own ON public.user_profiles;
CREATE POLICY user_profiles_delete_own
  ON public.user_profiles
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS user_profiles_all_service_role ON public.user_profiles;
CREATE POLICY user_profiles_all_service_role
  ON public.user_profiles
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- saved_products politikalari: yalnizca auth.uid() = user_id
DROP POLICY IF EXISTS saved_products_select_own ON public.saved_products;
CREATE POLICY saved_products_select_own
  ON public.saved_products
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS saved_products_insert_own ON public.saved_products;
CREATE POLICY saved_products_insert_own
  ON public.saved_products
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS saved_products_delete_own ON public.saved_products;
CREATE POLICY saved_products_delete_own
  ON public.saved_products
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS saved_products_all_service_role ON public.saved_products;
CREATE POLICY saved_products_all_service_role
  ON public.saved_products
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
