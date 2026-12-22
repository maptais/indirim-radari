"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useAccount } from "@/components/account/AccountProvider";
import { updateUserProfile } from "@/lib/account/client";
import {
  ONBOARDING_CLOTHING_SIZES,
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

interface AccountProfileCardProps {
  onApplyProfileToPushForm?: (profile: UserProfile) => void;
}

export function AccountProfileCard({
  onApplyProfileToPushForm,
}: AccountProfileCardProps) {
  const { session, isLoading, setProfileLocal, refreshAccount, signOut } =
    useAccount();

  if (isLoading) {
    return (
      <section
        id="hesap"
        aria-label="Kişisel hesap yükleniyor"
        className="h-32 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      />
    );
  }

  if (!session.authenticated) {
    return (
      <section
        id="hesap"
        aria-labelledby="account-guest-heading"
        className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <h2
              id="account-guest-heading"
              className="text-base font-semibold text-[var(--text-primary)]"
            >
              Kişisel Hesap ve Profil Tercihleri
            </h2>
            <p className="max-w-xl text-xs leading-relaxed text-[var(--text-secondary)] sm:text-sm">
              Giriş yaparak cinsiyet, giyim/ayakkabı bedenleri ve favori marka
              tercihlerinizi kaydedin; beğendiğiniz ürünleri cihazlar arasında
              senkronize edin.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/login?next=/settings"
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-on-solid)] transition-colors hover:bg-[var(--accent-strong)]"
            >
              Giriş Yap
            </Link>
            <Link
              href="/register"
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              Hesap Oluştur
            </Link>
          </div>
        </div>
      </section>
    );
  }

  const editorKey = session.profile
    ? `${session.profile.userId}:${session.profile.updatedAt}`
    : session.user?.id ?? "authed";

  return (
    <AuthenticatedProfileEditor
      key={editorKey}
      email={session.user?.email ?? null}
      savedCount={session.savedProductIds.length}
      initialProfile={session.profile}
      onProfileSaved={async (profile) => {
        setProfileLocal(profile);
        await refreshAccount();
      }}
      onApplyProfileToPushForm={onApplyProfileToPushForm}
      onSignOut={signOut}
    />
  );
}

function AuthenticatedProfileEditor({
  email,
  savedCount,
  initialProfile,
  onProfileSaved,
  onApplyProfileToPushForm,
  onSignOut,
}: {
  email: string | null;
  savedCount: number;
  initialProfile: UserProfile | null;
  onProfileSaved: (profile: UserProfile) => Promise<void>;
  onApplyProfileToPushForm?: (profile: UserProfile) => void;
  onSignOut: () => Promise<boolean>;
}) {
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
  const [syncPush, setSyncPush] = useState<boolean>(true);
  const [brandsExpanded, setBrandsExpanded] = useState<boolean>(false);

  const [isSaving, setIsSaving] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [notice, setNotice] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const toggleToken = (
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

  const handleSaveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setNotice(null);
    setIsSaving(true);

    try {
      const res = await updateUserProfile({
        display_name: displayName.trim(),
        gender,
        clothing_sizes: clothingSizes,
        shoe_sizes: shoeSizes,
        favorite_brands: favoriteBrands,
        onboarding_completed: true,
        sync_push_preferences: syncPush,
      });

      if (!res.ok || !res.data?.profile) {
        setNotice({
          kind: "error",
          text: res.error ?? "Profil tercihleri güncellenemedi.",
        });
        return;
      }

      await onProfileSaved(res.data.profile);
      if (syncPush && onApplyProfileToPushForm) {
        onApplyProfileToPushForm(res.data.profile);
      }

      setNotice({
        kind: "success",
        text: res.data.pushSynced
          ? "Profil tercihleriniz kaydedildi ve bağlı bildirim aboneliğinizle eşitlendi."
          : "Profil tercihleriniz kaydedildi. İndirim Akışı yeni tercihlerinize göre güncellendi.",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSignOut = async () => {
    setIsSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setIsSigningOut(false);
    }
  };

  return (
    <section
      id="hesap"
      aria-labelledby="account-profile-heading"
      className="space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
        <div className="space-y-1">
          <h2
            id="account-profile-heading"
            className="text-base font-semibold text-[var(--text-primary)]"
          >
            Kişisel Hesap &amp; Profil Tercihleri
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            {email ?? "Giriş yapılmış hesap"} ·{" "}
            <Link
              href="/?view=saved"
              className="font-semibold text-[var(--accent-text)] underline underline-offset-2"
            >
              {savedCount} kaydedilen ürün
            </Link>
          </p>
        </div>

        <button
          type="button"
          disabled={isSigningOut}
          onClick={() => void handleSignOut()}
          className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--status-failed-border)]/55 bg-[var(--status-failed-bg)] px-3.5 text-xs font-semibold text-[var(--status-failed-text)] transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {isSigningOut ? "Çıkış yapılıyor…" : "Çıkış Yap"}
        </button>
      </div>

      {notice ? (
        <div
          role={notice.kind === "error" ? "alert" : "status"}
          className={[
            "rounded-xl border px-4 py-3 text-xs font-medium",
            notice.kind === "success"
              ? "border-[var(--discount-border)]/55 bg-[var(--discount-bg)] text-[var(--discount-text)]"
              : "border-[var(--status-failed-border)]/60 bg-[var(--status-failed-bg)] text-[var(--status-failed-text)]",
          ].join(" ")}
        >
          {notice.text}
        </div>
      ) : null}

      <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="profile-display-name"
              className="block text-xs font-semibold text-[var(--text-secondary)]"
            >
              Görünen Ad
            </label>
            <input
              id="profile-display-name"
              type="text"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder="Örn. Deniz"
              maxLength={80}
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-[var(--text-secondary)]">
              Profil Cinsiyeti
            </span>
            <div
              role="group"
              aria-label="Profil cinsiyet tercihi"
              className="grid grid-cols-3 gap-1.5 rounded-xl bg-[var(--bg-elevated)] p-1"
            >
              {PROFILE_GENDERS.map((option) => {
                const active = gender === option;
                return (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setGender(option)}
                    className={[
                      "min-h-[40px] rounded-lg px-2 text-xs font-semibold transition-colors",
                      active
                        ? "bg-[var(--accent)] text-[var(--accent-on-solid)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]",
                    ].join(" ")}
                  >
                    {PROFILE_GENDER_LABELS[option]}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Giyim Bedenleri */}
        <div className="space-y-2">
          <p className="text-xs font-semibold text-[var(--text-secondary)]">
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
                    toggleToken(clothingSizes, size, setClothingSizes)
                  }
                  className={[
                    "inline-flex min-h-[44px] min-w-[48px] items-center justify-center rounded-xl border px-3 text-xs font-semibold transition-colors",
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

        {/* Ayakkabı Numaraları */}
        <div className="space-y-2">
          <p className="text-xs font-semibold text-[var(--text-secondary)]">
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
                  onClick={() => toggleToken(shoeSizes, size, setShoeSizes)}
                  className={[
                    "inline-flex min-h-[44px] min-w-[46px] items-center justify-center rounded-xl border px-2.5 text-xs font-semibold transition-colors",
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

        {/* Favori Markalar (açılır kompakt bölüm) */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              Favori Markalar ({favoriteBrands.length} seçili)
            </span>
            <button
              type="button"
              aria-expanded={brandsExpanded}
              onClick={() => setBrandsExpanded((prev) => !prev)}
              className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--bg-hover)]"
            >
              {brandsExpanded ? "Gizle" : "Markaları Düzenle"}
            </button>
          </div>

          {brandsExpanded ? (
            <div className="mt-3 space-y-3">
              {BRAND_GROUPS.map((group) => (
                <div key={group.id} className="space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                    {group.label}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {group.brands.map((slug) => {
                      const active = favoriteBrands.includes(slug);
                      return (
                        <button
                          key={slug}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleBrand(slug)}
                          className={[
                            "inline-flex min-h-[40px] items-center rounded-lg border px-3 text-xs font-medium transition-colors",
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
          ) : null}
        </div>

        <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={syncPush}
            onChange={(event) => setSyncPush(event.target.checked)}
            className="h-4 w-4 accent-[var(--accent)]"
          />
          <span>
            Kaydederken bağlı Web Push bildirim tercihlerimi de bu profille
            eşitle
          </span>
        </label>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="submit"
            disabled={isSaving}
            className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[var(--accent)] px-5 py-2 text-sm font-semibold text-[var(--accent-on-solid)] transition-colors hover:bg-[var(--accent-strong)] disabled:opacity-50"
          >
            {isSaving ? "Kaydediliyor…" : "Profil Tercihlerini Kaydet"}
          </button>
        </div>
      </form>
    </section>
  );
}
