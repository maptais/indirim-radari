"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useAccount } from "@/components/account/AccountProvider";
import { updateUserProfile } from "@/lib/account/client";
import {
  PROFILE_GENDER_LABELS,
  PROFILE_GENDERS,
  type ProfileGender,
  type UserProfile,
} from "@/lib/account/types";
import {
  BRAND_BY_SLUG,
  ENABLED_BRAND_GROUPS,
  type BrandSlug,
} from "@/lib/brands";
import { CategorizedSizeSelector } from "./CategorizedSizeSelector";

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
        className="h-32 animate-pulse border border-[var(--border-subtle)] bg-[var(--bg-subtle)]"
      />
    );
  }

  if (!session.authenticated) {
    return (
      <section
        id="hesap"
        aria-labelledby="account-guest-heading"
        className="border border-[var(--border-subtle)] bg-[var(--bg-base)] p-5 sm:p-6"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <h2
              id="account-guest-heading"
              className="font-editorial text-[16px] font-semibold uppercase tracking-[0.04em] text-[var(--text-primary)]"
            >
              Kişisel Hesap ve Profil Tercihleri
            </h2>
            <p className="max-w-xl text-[13px] leading-relaxed text-[var(--text-muted)]">
              Giriş yaparak beden ve marka tercihlerinizi kaydedin, beğendiğiniz
              ürünleri cihazlar arasında senkronize edin ve kaydedilen
              ürünlerinize özel anlık fiyat düşüşü bildirimlerini açın.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Link
              href="/login?next=/settings"
              className="inline-flex h-10 items-center justify-center rounded-[2px] bg-[var(--accent)] px-5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)] transition-opacity hover:opacity-90"
            >
              Giriş Yap
            </Link>
            <Link
              href="/register"
              className="inline-flex h-10 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] px-5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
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
        outerwear_sizes: outerwearSizes,
        pants_sizes: pantsSizes,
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
      className="space-y-6 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
        <div className="space-y-1">
          <h2
            id="account-profile-heading"
            className="font-editorial text-[16px] font-semibold uppercase tracking-[0.04em] text-[var(--text-primary)]"
          >
            Kişisel Hesap &amp; Profil Tercihleri
          </h2>
          <p className="text-[13px] text-[var(--text-muted)]">
            {email ?? "Giriş yapılmış hesap"} ·{" "}
            <Link
              href="/saved"
              className="font-medium text-[var(--text-primary)] underline underline-offset-4"
            >
              {savedCount} kaydedilen ürün
            </Link>
          </p>
        </div>

        <button
          type="button"
          disabled={isSigningOut}
          onClick={() => void handleSignOut()}
          className="inline-flex h-9 items-center justify-center rounded-[2px] border border-[var(--status-failed-border)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--status-failed-text)] transition-opacity hover:opacity-80 disabled:opacity-50"
        >
          {isSigningOut ? "Çıkış yapılıyor…" : "Çıkış Yap"}
        </button>
      </div>

      {notice ? (
        <div
          role={notice.kind === "error" ? "alert" : "status"}
          className={[
            "border px-4 py-3 text-[13px]",
            notice.kind === "success"
              ? "border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-primary)]"
              : "border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] text-[var(--status-failed-text)]",
          ].join(" ")}
        >
          {notice.text}
        </div>
      ) : null}

      <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-6">
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="profile-display-name"
              className="block text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]"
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
              className="h-11 w-full rounded-none border-0 border-b border-[var(--border-subtle)] bg-transparent px-0 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none focus:ring-0"
            />
          </div>

          <div className="space-y-1.5">
            <span className="block text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
              Profil Cinsiyeti
            </span>
            <div
              role="group"
              aria-label="Profil cinsiyet tercihi"
              className="grid grid-cols-3 gap-2"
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
                      "h-11 rounded-[2px] border px-2 text-[12px] font-semibold tracking-[0.04em] transition-colors duration-[120ms]",
                      active
                        ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
                    ].join(" ")}
                  >
                    {PROFILE_GENDER_LABELS[option]}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Kategori Bazlı Giyim ve Ayakkabı Bedenleri */}
        <CategorizedSizeSelector
          clothingSizes={clothingSizes}
          outerwearSizes={outerwearSizes}
          pantsSizes={pantsSizes}
          shoeSizes={shoeSizes}
          onToggleClothingSize={(size) =>
            toggleToken(clothingSizes, size, setClothingSizes)
          }
          onToggleOuterwearSize={(size) =>
            toggleToken(outerwearSizes, size, setOuterwearSizes)
          }
          onTogglePantsSize={(size) =>
            toggleToken(pantsSizes, size, setPantsSizes)
          }
          onToggleShoeSize={(size) =>
            toggleToken(shoeSizes, size, setShoeSizes)
          }
        />

        {/* Favori Markalar */}
        <div className="border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)]">
              Favori Markalar ({favoriteBrands.length} seçili)
            </span>
            <button
              type="button"
              aria-expanded={brandsExpanded}
              onClick={() => setBrandsExpanded((prev) => !prev)}
              className="text-[12px] font-medium text-[var(--text-primary)] underline underline-offset-4 hover:opacity-80"
            >
              {brandsExpanded ? "Gizle" : "Markaları Düzenle"}
            </button>
          </div>

          {brandsExpanded ? (
            <div className="mt-4 space-y-4">
              {ENABLED_BRAND_GROUPS.map((group) => (
                <div key={group.id} className="space-y-2">
                  <p className="text-[12px] font-semibold tracking-[0.02em] text-[var(--text-muted)]">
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
                            "inline-flex h-9 items-center rounded-[2px] border px-3 text-[12px] font-medium transition-colors duration-[120ms]",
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
          ) : null}
        </div>

        <label className="flex cursor-pointer items-center gap-2.5 text-[13px] text-[var(--text-secondary)]">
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

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={isSaving}
            className="inline-flex h-11 items-center justify-center rounded-[2px] bg-[var(--accent)] px-6 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {isSaving ? "Kaydediliyor…" : "Profil Tercihlerini Kaydet"}
          </button>
        </div>
      </form>
    </section>
  );
}
