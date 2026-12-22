"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { updateUserProfile } from "@/lib/account/client";
import {
  ONBOARDING_CLOTHING_SIZES,
  PROFILE_GENDER_DESCRIPTIONS,
  PROFILE_GENDER_LABELS,
  PROFILE_GENDERS,
  type ProfileGender,
  type UserProfile,
} from "@/lib/account/types";
import {
  BRAND_BY_SLUG,
  BRAND_GROUPS,
  COMMON_SHOE_SIZES,
  type BrandSlug,
} from "@/lib/brands";
import { useAccount } from "./AccountProvider";

export function OnboardingClient() {
  const { session, isLoading, refreshAccount, setProfileLocal } = useAccount();

  if (!isLoading && !session.authenticated) {
    return (
      <section className="mx-auto max-w-lg space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center">
        <h1 className="text-xl font-bold text-[var(--text-primary)]">
          Profil Kurulumu İçin Giriş Gerekli
        </h1>
        <p className="text-sm text-[var(--text-secondary)]">
          Beden ve marka tercihlerinizi kaydetmek için önce hesabınıza giriş
          yapın.
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <Link
            href="/login?next=/onboarding"
            className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[var(--accent-on-solid)]"
          >
            Giriş Yap
          </Link>
          <Link
            href="/"
            className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-2.5 text-sm font-medium text-[var(--text-primary)]"
          >
            İndirim Akışına Dön
          </Link>
        </div>
      </section>
    );
  }

  const formKey = session.profile
    ? `${session.profile.userId}:${session.profile.updatedAt}`
    : "initial";

  return (
    <OnboardingForm
      key={formKey}
      initialProfile={session.profile}
      onProfileSaved={async (profile) => {
        setProfileLocal(profile);
        await refreshAccount();
      }}
    />
  );
}

function OnboardingForm({
  initialProfile,
  onProfileSaved,
}: {
  initialProfile: UserProfile | null;
  onProfileSaved: (profile: UserProfile) => Promise<void>;
}) {
  const router = useRouter();

  const [displayName, setDisplayName] = useState(
    initialProfile?.displayName ?? ""
  );
  const [gender, setGender] = useState<ProfileGender>(
    initialProfile?.gender ?? "unisex"
  );
  const [clothingSizes, setClothingSizes] = useState<string[]>(
    initialProfile?.clothingSizes ?? []
  );
  const [shoeSizes, setShoeSizes] = useState<string[]>(
    initialProfile?.shoeSizes ?? []
  );
  const [favoriteBrands, setFavoriteBrands] = useState<BrandSlug[]>(
    initialProfile?.favoriteBrands ?? []
  );

  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const toggleItem = (
    list: string[],
    value: string,
    setter: (next: string[]) => void
  ) => {
    setter(
      list.includes(value)
        ? list.filter((item) => item !== value)
        : [...list, value]
    );
  };

  const toggleBrand = (slug: BrandSlug) => {
    setFavoriteBrands((prev) =>
      prev.includes(slug)
        ? prev.filter((item) => item !== slug)
        : [...prev, slug]
    );
  };

  const submitProfile = async (useDefaults: boolean) => {
    setErrorMessage(null);
    setIsSaving(true);

    try {
      const res = await updateUserProfile({
        display_name: useDefaults ? "" : displayName.trim(),
        gender: useDefaults ? "unisex" : gender,
        clothing_sizes: useDefaults ? [] : clothingSizes,
        shoe_sizes: useDefaults ? [] : shoeSizes,
        favorite_brands: useDefaults ? [] : favoriteBrands,
        onboarding_completed: true,
        sync_push_preferences: true,
      });

      if (!res.ok || !res.data?.profile) {
        setErrorMessage(
          res.error ?? "Kurulum bilgileri kaydedilemedi. Lütfen tekrar deneyin."
        );
        return;
      }

      await onProfileSaved(res.data.profile);
      router.replace("/");
    } finally {
      setIsSaving(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitProfile(false);
  };

  return (
    <section
      aria-labelledby="onboarding-heading"
      className="mx-auto w-full max-w-2xl space-y-6 pb-4"
    >
      <div className="space-y-2">
        <div className="inline-flex items-center gap-2 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-1 text-xs font-semibold text-[var(--accent-text)]">
          Tek Seferlik Hızlı Kurulum
        </div>
        <h1
          id="onboarding-heading"
          className="text-2xl font-bold tracking-tight text-[var(--text-primary)]"
        >
          Radarı Sana Göre Ayarlayalım
        </h1>
        <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
          Seçtiğin cinsiyet ve bedenler İndirim Akışında otomatik uygulanır ve
          bildirim tercihlerinle uyumlu çalışır. Tüm yetişkin kataloğu her zaman
          erişilebilir kalır; bu tercihleri dilediğinde Ayarlar sayfasından
          güncelleyebilirsin.
        </p>
      </div>

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--status-failed-border)]/60 bg-[var(--status-failed-bg)] p-4 text-sm text-[var(--status-failed-text)]"
        >
          {errorMessage}
        </div>
      ) : null}

      <form onSubmit={handleSubmit} className="space-y-5">
        {/* Adım 1: Cinsiyet Tercihi */}
        <fieldset className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
          <legend className="px-1 text-base font-semibold text-[var(--text-primary)]">
            1. Cinsiyet Tercihi
          </legend>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {PROFILE_GENDERS.map((option) => {
              const selected = gender === option;
              return (
                <label
                  key={option}
                  className={[
                    "flex min-h-[56px] cursor-pointer flex-col justify-between gap-1 rounded-xl border p-3.5 transition-colors",
                    selected
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
                  ].join(" ")}
                >
                  <span className="flex items-center gap-2.5">
                    <input
                      type="radio"
                      name="onboarding-gender"
                      value={option}
                      checked={selected}
                      onChange={() => setGender(option)}
                      className="h-4 w-4 accent-[var(--accent)]"
                    />
                    <span className="text-sm font-semibold text-[var(--text-primary)]">
                      {PROFILE_GENDER_LABELS[option]}
                    </span>
                  </span>
                  <span className="pl-6 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {PROFILE_GENDER_DESCRIPTIONS[option]}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* Adım 2: Giyim ve Ayakkabı Bedenleri */}
        <section className="space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
          <div>
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              2. Bedenlerin (Çoklu Seçim)
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
              Boş bırakırsan tüm bedenler gösterilir. Birden fazla giyim ve
              ayakkabı numarası seçebilirsin.
            </p>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
              Giyim Bedenleri (XS – XXL)
            </p>
            <div className="flex flex-wrap gap-2">
              {ONBOARDING_CLOTHING_SIZES.map((size) => {
                const active = clothingSizes.includes(size);
                return (
                  <button
                    key={size}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      toggleItem(clothingSizes, size, setClothingSizes)
                    }
                    className={[
                      "inline-flex min-h-[44px] min-w-[52px] items-center justify-center rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors",
                      active
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
                    ].join(" ")}
                  >
                    {size}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
              Ayakkabı Numaraları (EU)
            </p>
            <div className="flex flex-wrap gap-2">
              {COMMON_SHOE_SIZES.map((size) => {
                const active = shoeSizes.includes(size);
                return (
                  <button
                    key={size}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleItem(shoeSizes, size, setShoeSizes)}
                    className={[
                      "inline-flex min-h-[44px] min-w-[48px] items-center justify-center rounded-xl border px-3 py-2 text-xs font-semibold transition-colors",
                      active
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
                    ].join(" ")}
                  >
                    {size}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Adım 3: İsteğe Bağlı Favori Markalar */}
        <section className="space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                3. Favori Markalar{" "}
                <span className="text-xs font-normal text-[var(--text-muted)]">
                  (İsteğe Bağlı)
                </span>
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                {favoriteBrands.length === 0
                  ? "Seçim yapmazsan 20 markanın tamamı gösterilir."
                  : `${favoriteBrands.length} favori marka seçildi.`}
              </p>
            </div>
            {favoriteBrands.length > 0 ? (
              <button
                type="button"
                onClick={() => setFavoriteBrands([])}
                className="inline-flex min-h-[44px] items-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                Temizle
              </button>
            ) : null}
          </div>

          <div className="space-y-3">
            {BRAND_GROUPS.map((group) => (
              <div
                key={group.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3"
              >
                <p className="mb-2 text-xs font-semibold text-[var(--text-secondary)]">
                  {group.label}
                </p>
                <div className="flex flex-wrap gap-2">
                  {group.brands.map((slug) => {
                    const active = favoriteBrands.includes(slug);
                    return (
                      <button
                        key={slug}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleBrand(slug)}
                        className={[
                          "inline-flex min-h-[44px] items-center justify-center rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors",
                          active
                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
                        ].join(" ")}
                      >
                        {BRAND_BY_SLUG[slug].name}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Görünen Ad (İsteğe Bağlı) */}
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
          <label
            htmlFor="onboarding-display-name"
            className="block text-sm font-semibold text-[var(--text-primary)]"
          >
            Profil Adı{" "}
            <span className="text-xs font-normal text-[var(--text-muted)]">
              (İsteğe Bağlı)
            </span>
          </label>
          <input
            id="onboarding-display-name"
            type="text"
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            placeholder="Üst çubukta görünecek adın"
            maxLength={80}
            className="mt-2 min-h-[44px] w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
          />
        </div>

        {/* Kaydet / Atla aksiyonları */}
        <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void submitProfile(true)}
            className="inline-flex min-h-[48px] items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-2.5 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            Şimdilik Atla
          </button>

          <button
            type="submit"
            disabled={isSaving}
            className="inline-flex min-h-[48px] items-center justify-center rounded-xl bg-[var(--accent)] px-6 py-2.5 text-sm font-semibold text-[var(--accent-on-solid)] transition-colors hover:bg-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSaving ? "Kaydediliyor…" : "Kurulumu Tamamla ve Başla"}
          </button>
        </div>
      </form>
    </section>
  );
}
