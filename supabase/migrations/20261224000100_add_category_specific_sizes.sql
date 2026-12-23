-- ============================================================================
-- Migrasyon 5: Kategori Bazli Beden Sutunlari (Dis Giyim, Pantolon ve Push)
-- Hedef: Supabase Managed PostgreSQL 17.x
-- Kurallar:
--   - Yalnizca eklemeli (additive) ve idempotent DDL; mevcut veri ve RLS
--     politikalari (auth.uid() = user_id / service_role) birebir korunur.
--   - Geriye uyumluluk: mevcut user_profiles.clothing_sizes / shoe_sizes ve
--     push_subscriptions.sizes sutunlari korunur; yeni sutunlar varsayilan '{}'
--     ile eklenir.
-- ============================================================================

-- 1. user_profiles tablosuna dis giyim (kaban/mont/ceket) ve pantolon bedenleri
ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS outerwear_sizes text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS pants_sizes text[] NOT NULL DEFAULT '{}'::text[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_user_profiles_outerwear_sizes_count'
      AND conrelid = 'public.user_profiles'::regclass
  ) THEN
    ALTER TABLE public.user_profiles
      ADD CONSTRAINT chk_user_profiles_outerwear_sizes_count
      CHECK (cardinality(outerwear_sizes) <= 20);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_user_profiles_pants_sizes_count'
      AND conrelid = 'public.user_profiles'::regclass
  ) THEN
    ALTER TABLE public.user_profiles
      ADD CONSTRAINT chk_user_profiles_pants_sizes_count
      CHECK (cardinality(pants_sizes) <= 25);
  END IF;
END
$$;

-- 2. push_subscriptions tablosuna kategori bazli beden sutunlari
--    42 pantolon ile 42 ayakkabi gibi farkli kategori bedenlerinin
--    Web Push eslestirmesinde (notifier.py) karismasini onler.
ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS clothing_sizes text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS outerwear_sizes text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS pants_sizes text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS shoe_sizes text[] NOT NULL DEFAULT '{}'::text[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_push_subscriptions_clothing_sizes_count'
      AND conrelid = 'public.push_subscriptions'::regclass
  ) THEN
    ALTER TABLE public.push_subscriptions
      ADD CONSTRAINT chk_push_subscriptions_clothing_sizes_count
      CHECK (cardinality(clothing_sizes) <= 20);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_push_subscriptions_outerwear_sizes_count'
      AND conrelid = 'public.push_subscriptions'::regclass
  ) THEN
    ALTER TABLE public.push_subscriptions
      ADD CONSTRAINT chk_push_subscriptions_outerwear_sizes_count
      CHECK (cardinality(outerwear_sizes) <= 20);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_push_subscriptions_pants_sizes_count'
      AND conrelid = 'public.push_subscriptions'::regclass
  ) THEN
    ALTER TABLE public.push_subscriptions
      ADD CONSTRAINT chk_push_subscriptions_pants_sizes_count
      CHECK (cardinality(pants_sizes) <= 25);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_push_subscriptions_shoe_sizes_count'
      AND conrelid = 'public.push_subscriptions'::regclass
  ) THEN
    ALTER TABLE public.push_subscriptions
      ADD CONSTRAINT chk_push_subscriptions_shoe_sizes_count
      CHECK (cardinality(shoe_sizes) <= 25);
  END IF;
END
$$;
