"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { CategorizedSizeSelector } from "@/components/settings/CategorizedSizeSelector";
import { updateUserProfile } from "@/lib/account/client";
import {
  PROFILE_GENDER_DESCRIPTIONS,
  PROFILE_GENDER_LABELS,
  PROFILE_GENDERS,
  type ProfileGender,
  type UserProfile,
} from "@/lib/account/types";
import { BRAND_BY_SLUG, BRAND_GROUPS, type BrandSlug } from "@/lib/brands";
import { useAccount } from "./AccountProvider";

export function OnboardingClient() {
  const { session, isLoading, refreshAccount, setProfileLocal } = useAccount();

  if (!isLoading && !session.authenticated) {
    return (
      <section className="mx-auto max-w-lg space-y-5 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-8 text-center">
        <h1 className="font-editorial text-[22px] font-semibold text-[var(--text-primary)]">
          Profil Kurulumu İçin Giriş Gerekli
        </h1>
        <p className="text-[13px] text-[var(--text-muted)]">
          Beden ve marka tercihlerinizi kaydetmek için önce hesabınıza giriş
          yapın.
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <Link
            href="/login?next=/onboarding"
            className="inline-flex h-11 items-center justify-center rounded-[2px] bg-[var(--accent)] px-6 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)]"
          >
            Giriş Yap
          </Link>
          <Link
            href="/"
            className="inline-flex h-11 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] px-5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] hover:border-[var(--border-strong)]"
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
  const [outerwearSizes, setOuterwearSizes] = useState<string[]>(
    initialProfile?.outerwearSizes ?? []
  );
  const [pantsSizes, setPantsSizes] = useState<string[]>(
    initialProfile?.pantsSizes ?? []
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
        outerwear_sizes: useDefaults ? [] : outerwearSizes,
        pants_sizes: useDefaults ? [] : pantsSizes,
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
      className="mx-auto w-full max-w-2xl space-y-8 pb-6"
    >
      <div className="space-y-2 border-b border-[var(--border-subtle)] pb-6">
        <span className="font-mono text-[12px] uppercase tracking-[0.04em] text-[var(--text-muted)]">
          /onboarding · Hızlı Kurulum
        </span>
        <h1
          id="onboarding-heading"
          className="font-editorial text-[26px] font-semibold leading-8 tracking-[-0.02em] text-[var(--text-primary)] md:text-[34px] md:leading-10"
        >
          Radarı Sana Göre Ayarlayalım
        </h1>
        <p className="text-[13px] leading-relaxed text-[var(--text-muted)]">
          Seçtiğin cinsiyet ve bedenler İndirim Akışında otomatik uygulanır ve
          bildirim tercihlerinle uyumlu çalışır. Bu tercihleri dilediğinde
          Ayarlar sayfasından güncelleyebilirsin.
        </p>
      </div>

      {errorMessage ? (
        <div
          role="alert"
          className="border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] p-4 text-[13px] text-[var(--status-failed-text)]"
        >
          {errorMessage}
        </div>
      ) : null}

      <form onSubmit={handleSubmit} className="space-y-8">
        {/* Adım 1: Cinsiyet Tercihi */}
        <fieldset className="space-y-4 border-b border-[var(--border-subtle)] pb-8">
          <legend className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--text-primary)]">
            1. Cinsiyet Tercihi
          </legend>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {PROFILE_GENDERS.map((option) => {
              const selected = gender === option;
              return (
                <label
                  key={option}
                  className={[
                    "flex cursor-pointer flex-col justify-between gap-1.5 rounded-[2px] border p-4 transition-colors duration-[120ms]",
                    selected
                      ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
                  ].join(" ")}
                >
                  <span className="flex items-center gap-2.5">
                    <input
                      type="radio"
                      name="onboarding-gender"
                      value={option}
                      checked={selected}
                      onChange={() => setGender(option)}
                      className="sr-only"
                    />
                    <span className="text-[14px] font-semibold">
                      {PROFILE_GENDER_LABELS[option]}
                    </span>
                  </span>
                  <span
                    className={`text-[12px] leading-relaxed ${
                      selected ? "opacity-80" : "text-[var(--text-muted)]"
                    }`}
                  >
                    {PROFILE_GENDER_DESCRIPTIONS[option]}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* Adım 2: Giyim ve Ayakkabı Bedenleri */}
        <section className="space-y-5 border-b border-[var(--border-subtle)] pb-8">
          <div>
            <h2 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--text-primary)]">
              2. Bedenlerin (Çoklu Seçim)
            </h2>
            <p className="mt-1 text-[13px] text-[var(--text-muted)]">
              Boş bırakırsan tüm bedenler gösterilir. Birden fazla giyim ve
              ayakkabı numarası seçebilirsin.
            </p>
          </div>

          <CategorizedSizeSelector
            clothingSizes={clothingSizes}
            outerwearSizes={outerwearSizes}
            pantsSizes={pantsSizes}
            shoeSizes={shoeSizes}
            onToggleClothingSize={(size) =>
              toggleItem(clothingSizes, size, setClothingSizes)
            }
            onToggleOuterwearSize={(size) =>
              toggleItem(outerwearSizes, size, setOuterwearSizes)
            }
            onTogglePantsSize={(size) =>
              toggleItem(pantsSizes, size, setPantsSizes)
            }
            onToggleShoeSize={(size) =>
              toggleItem(shoeSizes, size, setShoeSizes)
            }
          />
        </section>

        {/* Adım 3: İsteğe Bağlı Favori Markalar */}
        <section className="space-y-5 border-b border-[var(--border-subtle)] pb-8">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--text-primary)]">
                3. Favori Markalar (İsteğe Bağlı)
              </h2>
              <p className="mt-1 text-[13px] text-[var(--text-muted)]">
                {favoriteBrands.length === 0
                  ? "Seçim yapmazsan 20 markanın tamamı gösterilir."
                  : `${favoriteBrands.length} favori marka seçildi.`}
              </p>
            </div>
            {favoriteBrands.length > 0 ? (
              <button
                type="button"
                onClick={() => setFavoriteBrands([])}
                className="text-[12px] font-medium text-[var(--text-muted)] underline underline-offset-4 hover:text-[var(--text-primary)]"
              >
                Temizle
              </button>
            ) : null}
          </div>

          <div className="space-y-4">
            {BRAND_GROUPS.map((group) => (
              <div
                key={group.id}
                className="space-y-2.5 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-4"
              >
                <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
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
                          "inline-flex h-9 items-center justify-center rounded-[2px] border px-3 text-[12px] font-medium transition-colors duration-[120ms]",
                          active
                            ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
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

        {/* Görünen Ad */}
        <div className="space-y-2">
          <label
            htmlFor="onboarding-display-name"
            className="block text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]"
          >
            Profil Adı (İsteğe Bağlı)
          </label>
          <input
            id="onboarding-display-name"
            type="text"
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            placeholder="Üst çubukta görünecek adın"
            maxLength={80}
            className="h-11 w-full rounded-none border-0 border-b border-[var(--border-subtle)] bg-transparent px-0 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none focus:ring-0"
          />
        </div>

        {/* Kaydet / Atla aksiyonları */}
        <div className="flex flex-col-reverse gap-3 pt-2 sm:flex-row sm:items-center sm:justify-between">
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void submitProfile(true)}
            className="inline-flex h-11 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] px-5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            Şimdilik Atla
          </button>

          <button
            type="submit"
            disabled={isSaving}
            className="inline-flex h-12 items-center justify-center rounded-[2px] bg-[var(--accent)] px-6 text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--accent-on-solid)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSaving ? "Kaydediliyor…" : "Kurulumu Tamamla ve Başla"}
          </button>
        </div>
      </form>
    </section>
  );
}
