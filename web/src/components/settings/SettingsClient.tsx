"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccount } from "@/components/account/AccountProvider";
import {
  getCombinedProfileSizes,
  mapProfileGenderToPushChoice,
  type UserProfile,
} from "@/lib/account/types";
import {
  BRAND_BY_SLUG,
  BRAND_CATALOG,
  BRAND_GROUPS,
  COMMON_CLOTHING_SIZES,
  COMMON_SHOE_SIZES,
  type BrandSlug,
} from "@/lib/brands";
import {
  arePushPreferencesEqual,
  createPushSubscription,
  DEFAULT_PUSH_PREFERENCES,
  deletePushSubscription,
  detectPushEnvironment,
  fetchCurrentSubscription,
  PUSH_DISCOUNT_PRESETS,
  PUSH_GENDER_EXPLANATION,
  PUSH_MIN_DISCOUNT_MAX,
  PUSH_MIN_DISCOUNT_MIN,
  registerServiceWorkerAndSubscribe,
  sendTestPushNotification,
  subscriptionToFormState,
  unsubscribeBrowserPush,
  updatePushSubscriptionPreferences,
  type ClientSubscriptionSummary,
  type PushEnvironmentInfo,
  type PushGenderChoice,
  type PushPreferencesFormState,
} from "@/lib/push/client";
import { AccountProfileCard } from "./AccountProfileCard";
import { IosPwaGuideCard } from "./IosPwaGuideCard";

type FeedbackKind = "success" | "info" | "warning" | "error";

interface FeedbackBanner {
  kind: FeedbackKind;
  title: string;
  message: string;
}

const GENDER_OPTIONS: ReadonlyArray<{
  value: PushGenderChoice;
  label: string;
  description: string;
}> = [
  {
    value: "all",
    label: "Tümü",
    description: "Kadın, Erkek ve Unisex ürünlerin tamamı için bildirim al.",
  },
  {
    value: "women",
    label: "Kadın + Unisex",
    description: "Yalnızca Kadın ve Unisex ürün bildirimlerini al.",
  },
  {
    value: "men",
    label: "Erkek + Unisex",
    description: "Yalnızca Erkek ve Unisex ürün bildirimlerini al.",
  },
];

function formatTimestamp(iso: string | null): string {
  if (!iso) return "Henüz gönderilmedi";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("tr-TR", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Istanbul",
  }).format(date);
}

function getFeedbackClasses(kind: FeedbackKind): string {
  switch (kind) {
    case "success":
      return "border-[var(--discount-border)]/55 bg-[var(--discount-bg)] text-[var(--discount-text)]";
    case "warning":
      return "border-[var(--critical-border)]/55 bg-[var(--critical-bg)] text-[var(--critical-text)]";
    case "error":
      return "border-[var(--status-failed-border)]/60 bg-[var(--status-failed-bg)] text-[var(--status-failed-text)]";
    case "info":
    default:
      return "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent-text)]";
  }
}

export function SettingsClient() {
  const vapidPublicKey = (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "").trim();
  const { session } = useAccount();

  const [env, setEnv] = useState<PushEnvironmentInfo | null>(null);
  const [subscription, setSubscription] =
    useState<ClientSubscriptionSummary | null>(null);
  const [savedForm, setSavedForm] = useState<PushPreferencesFormState>(
    DEFAULT_PUSH_PREFERENCES
  );
  const [form, setForm] = useState<PushPreferencesFormState>(
    DEFAULT_PUSH_PREFERENCES
  );

  const [isCheckingSubscription, setIsCheckingSubscription] =
    useState<boolean>(true);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [isSendingTest, setIsSendingTest] = useState<boolean>(false);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [cooldownSeconds, setCooldownSeconds] = useState<number>(0);
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);
  const prefilledFromProfileRef = useRef<boolean>(false);

  const hasUnsavedChanges = useMemo(() => {
    if (!subscription) return false;
    return !arePushPreferencesEqual(form, savedForm);
  }, [form, savedForm, subscription]);

  // Sayfa açılışında ASLA Notification.requestPermission() çağrılmaz;
  // yalnızca tarayıcı ortamı ve mevcut abonelik (no-store) sessizce kontrol edilir.
  useEffect(() => {
    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled) return;
      setEnv(detectPushEnvironment());
    });

    async function loadExisting() {
      const result = await fetchCurrentSubscription();
      if (cancelled) return;

      if (result.ok) {
        const activeSub = result.data.subscription;
        setSubscription(activeSub);
        if (activeSub) {
          const syncedForm = subscriptionToFormState(activeSub);
          setSavedForm(syncedForm);
          setForm(syncedForm);
        }
      } else {
        setFeedback({
          kind: "warning",
          title: "Abonelik Durumu Kontrol Edilemedi",
          message: result.message,
        });
      }

      setIsCheckingSubscription(false);
    }

    void loadExisting();

    return () => {
      cancelled = true;
    };
  }, []);

  // 429 oran sınırı geri sayımı
  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  const applyProfileToPushForm = useCallback((profile: UserProfile) => {
    setForm((prev) => ({
      ...prev,
      genderFilter: mapProfileGenderToPushChoice(profile.gender),
      sizes: getCombinedProfileSizes(profile),
      brands: [...profile.favoriteBrands],
    }));
  }, []);

  // Giriş yapmış kullanıcının henüz aktif push aboneliği yoksa formu profiliyle ön doldur
  useEffect(() => {
    if (
      isCheckingSubscription ||
      subscription ||
      prefilledFromProfileRef.current ||
      !session.authenticated ||
      !session.profile
    ) {
      return;
    }
    prefilledFromProfileRef.current = true;
    applyProfileToPushForm(session.profile);
  }, [
    isCheckingSubscription,
    subscription,
    session.authenticated,
    session.profile,
    applyProfileToPushForm,
  ]);

  const toggleSize = useCallback((size: string) => {
    setForm((prev) => {
      const exists = prev.sizes.includes(size);
      return {
        ...prev,
        sizes: exists
          ? prev.sizes.filter((item) => item !== size)
          : [...prev.sizes, size],
      };
    });
  }, []);

  const toggleBrand = useCallback((slug: BrandSlug) => {
    setForm((prev) => {
      const exists = prev.brands.includes(slug);
      return {
        ...prev,
        brands: exists
          ? prev.brands.filter((item) => item !== slug)
          : [...prev.brands, slug],
      };
    });
  }, []);

  const toggleGroupBrands = useCallback((groupSlugs: readonly BrandSlug[]) => {
    setForm((prev) => {
      const allSelected = groupSlugs.every((slug) =>
        prev.brands.includes(slug)
      );
      if (allSelected) {
        return {
          ...prev,
          brands: prev.brands.filter((slug) => !groupSlugs.includes(slug)),
        };
      }
      const next = new Set<BrandSlug>(prev.brands);
      for (const slug of groupSlugs) {
        next.add(slug);
      }
      return {
        ...prev,
        brands: Array.from(next),
      };
    });
  }, []);

  const handleEnableNotifications = async () => {
    setFeedback(null);

    const currentEnv = detectPushEnvironment();
    setEnv(currentEnv);

    if (currentEnv.supportState === "ios_requires_home_screen") {
      setFeedback({
        kind: "warning",
        title: "Önce Ana Ekrana Ekleyin",
        message:
          "iOS Safari 16.4+ cihazlarda bildirim izni yalnızca uygulama Ana Ekrana Ekle ile kurulup uygulama ikonundan açıldığında verilebilir.",
      });
      return;
    }

    if (currentEnv.supportState !== "ready") {
      setFeedback({
        kind: "error",
        title: "Tarayıcı Web Push Desteklemiyor",
        message:
          currentEnv.reason ??
          "Bu tarayıcı Web Push bildirimlerini desteklemiyor.",
      });
      return;
    }

    if (!vapidPublicKey) {
      setFeedback({
        kind: "error",
        title: "Bildirim Anahtarı Eksik",
        message:
          "NEXT_PUBLIC_VAPID_PUBLIC_KEY ortam değişkeni tanımlı olmadığı için Web Push aboneliği başlatılamadı.",
      });
      return;
    }

    if (currentEnv.permission === "denied") {
      setFeedback({
        kind: "error",
        title: "Bildirim İzni Reddedildi",
        message:
          "Tarayıcı ayarlarında bu site için bildirim izni engellenmiş. Tarayıcı veya cihaz ayarlarından bildirim iznini açıp tekrar deneyin.",
      });
      return;
    }

    setIsSubmitting(true);
    try {
      const permission = await Notification.requestPermission();
      const updatedEnv = detectPushEnvironment({
        notificationPermission: permission,
      });
      setEnv(updatedEnv);

      if (permission === "denied") {
        setFeedback({
          kind: "error",
          title: "Bildirim İzni Reddedildi",
          message:
            "Bildirim izni verilmedi. İstediğiniz zaman tarayıcı site ayarlarından izni açıp yeniden etkinleştirebilirsiniz.",
        });
        return;
      }

      if (permission !== "granted") {
        setFeedback({
          kind: "info",
          title: "Bildirim İzni Onaylanmadı",
          message:
            "Bildirim izni penceresi kapatıldı. Hazır olduğunuzda yeniden “Bildirimleri Etkinleştir” düğmesine dokunabilirsiniz.",
        });
        return;
      }

      const browserSub = await registerServiceWorkerAndSubscribe(vapidPublicKey);
      const apiResult = await createPushSubscription(browserSub, form);

      if (!apiResult.ok) {
        setFeedback({
          kind: "error",
          title: "Abonelik Kaydedilemedi",
          message: apiResult.message,
        });
        return;
      }

      const savedSub = apiResult.data.subscription;
      const syncedForm = subscriptionToFormState(savedSub);
      setSubscription(savedSub);
      setSavedForm(syncedForm);
      setForm(syncedForm);
      setFeedback({
        kind: "success",
        title: "Bildirimler Etkinleştirildi",
        message:
          "Bu cihaz başarıyla kaydedildi. Şimdi “Test Bildirimi Gönder” düğmesiyle teslimatı doğrulayabilirsiniz.",
      });
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : "Bildirim aboneliği oluşturulurken beklenmeyen bir hata oluştu.";
      setFeedback({
        kind: "error",
        title: "Etkinleştirme Başarısız",
        message,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSavePreferences = async () => {
    if (!subscription) return;
    setFeedback(null);
    setIsSubmitting(true);

    try {
      const apiResult = await updatePushSubscriptionPreferences(
        subscription.id,
        form
      );

      if (!apiResult.ok) {
        if (
          apiResult.code === "expired" ||
          apiResult.code === "not_found" ||
          apiResult.code === "unauthorized"
        ) {
          setSubscription(null);
          setFeedback({
            kind: "warning",
            title: "Abonelik Süresi Dolmuş",
            message:
              "Bu cihazın aktif push aboneliği bulunamadı veya pasifleştirilmiş. Lütfen bildirimleri yeniden etkinleştirin.",
          });
          return;
        }

        setFeedback({
          kind: "error",
          title: "Tercihler Kaydedilemedi",
          message: apiResult.message,
        });
        return;
      }

      const updatedSub = apiResult.data.subscription;
      const syncedForm = subscriptionToFormState(updatedSub);
      setSubscription(updatedSub);
      setSavedForm(syncedForm);
      setForm(syncedForm);
      setFeedback({
        kind: "success",
        title: "Bildirim Tercihleri Kaydedildi",
        message:
          "Güncel cinsiyet, beden, marka ve minimum indirim tercihleriniz bir sonraki tarama bildiriminde geçerli olacaktır.",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSendTestPush = async () => {
    if (!subscription || cooldownSeconds > 0) return;
    setFeedback(null);
    setIsSendingTest(true);

    try {
      const apiResult = await sendTestPushNotification(subscription.id);

      if (!apiResult.ok) {
        if (apiResult.code === "rate_limited") {
          const waitSeconds = apiResult.retryAfterSeconds ?? 60;
          setCooldownSeconds(waitSeconds);
          setFeedback({
            kind: "warning",
            title: "Oran Sınırına Ulaşıldı (429)",
            message: apiResult.message,
          });
          return;
        }

        if (
          apiResult.code === "expired" ||
          apiResult.code === "not_found" ||
          apiResult.code === "unauthorized"
        ) {
          setSubscription(null);
          await unsubscribeBrowserPush();
          setFeedback({
            kind: "warning",
            title: "Abonelik Pasifleştirildi",
            message: apiResult.message,
          });
          return;
        }

        setFeedback({
          kind: "error",
          title: "Test Bildirimi Gönderilemedi",
          message: apiResult.message,
        });
        return;
      }

      setSubscription((prev) =>
        prev
          ? { ...prev, last_test_push_at: apiResult.data.sent_at }
          : prev
      );
      setFeedback({
        kind: "success",
        title: "Test Bildirimi Gönderildi",
        message:
          "Test bildirimi cihazınıza iletildi. Birkaç saniye içinde bildirim merkezinde görünmelidir.",
      });
    } finally {
      setIsSendingTest(false);
    }
  };

  const handleDeleteSubscription = async () => {
    if (!subscription) return;
    setFeedback(null);
    setIsDeleting(true);

    try {
      const apiResult = await deletePushSubscription(subscription.id);
      await unsubscribeBrowserPush();

      if (!apiResult.ok) {
        if (
          apiResult.code === "not_found" ||
          apiResult.code === "unauthorized" ||
          apiResult.code === "expired"
        ) {
          setSubscription(null);
          setSavedForm(DEFAULT_PUSH_PREFERENCES);
          setFeedback({
            kind: "info",
            title: "Abonelik Zaten Kapalı",
            message: "Bu cihazda aktif bir bildirim aboneliği kalmadı.",
          });
          return;
        }

        setFeedback({
          kind: "error",
          title: "Abonelik Kapatılamadı",
          message: apiResult.message,
        });
        return;
      }

      setSubscription(null);
      setSavedForm(DEFAULT_PUSH_PREFERENCES);
      setFeedback({
        kind: "info",
        title: "Bildirim Aboneliği Kapatıldı",
        message:
          "Bu cihaz artık Web Push bildirimi almayacak. İstediğiniz zaman yeniden etkinleştirebilirsiniz.",
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const statusBadge = useMemo(() => {
    if (isCheckingSubscription) {
      return {
        label: "Kontrol ediliyor…",
        classes:
          "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]",
      };
    }
    if (subscription?.is_active) {
      return {
        label: "Bildirimler Aktif",
        classes:
          "border-[var(--discount-border)]/50 bg-[var(--status-complete-bg)] text-[var(--status-complete-text)]",
      };
    }
    if (env?.supportState === "ios_requires_home_screen") {
      return {
        label: "Ana Ekrana Ekleme Gerekli",
        classes:
          "border-[var(--critical-border)]/50 bg-[var(--status-partial-bg)] text-[var(--status-partial-text)]",
      };
    }
    if (env?.permission === "denied") {
      return {
        label: "İzin Reddedildi",
        classes:
          "border-[var(--status-failed-border)]/50 bg-[var(--status-failed-bg)] text-[var(--status-failed-text)]",
      };
    }
    if (env && env.supportState !== "ready") {
      return {
        label: "Tarayıcı Desteklemiyor",
        classes:
          "border-[var(--status-failed-border)]/50 bg-[var(--status-failed-bg)] text-[var(--status-failed-text)]",
      };
    }
    return {
      label: "Bildirimler Kapalı",
      classes:
        "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]",
    };
  }, [env, isCheckingSubscription, subscription]);

  const bothNotificationTypesDisabled =
    !form.notifyPriceDrop && !form.notifyCriticalStock;

  return (
    <section aria-labelledby="settings-heading" className="space-y-6">
      {/* Başlık */}
      <div className="space-y-2">
        <div className="inline-flex flex-wrap items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 text-xs font-medium text-[var(--accent-text)]">
          <span>Web Push · VAPID</span>
          <span aria-hidden="true">·</span>
          <span>Cihaza Özel (no-store)</span>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1
            id="settings-heading"
            className="text-2xl font-bold tracking-tight text-[var(--text-primary)]"
          >
            Bildirim Ayarları
          </h1>
          <span
            className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${statusBadge.classes}`}
          >
            {statusBadge.label}
          </span>
        </div>
        <p className="max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]">
          Doğrulanmış gerçek fiyat düşüşü ve kritik stok bildirimlerini bu
          cihaza özel tercihlerinizle yönetin. Bildirim izni asla otomatik
          istenmez; aşağıdaki düğmeyle istediğiniz zaman açıp kapatabilirsiniz.
        </p>
      </div>

      {/* Kişisel Hesap ve Profil Tercihleri */}
      <AccountProfileCard onApplyProfileToPushForm={applyProfileToPushForm} />

      {/* Cinsiyet & Yerel Filtre Ayrımı Bilgi Kartı (UX Kuralı Zorunlu) */}
      <div
        role="note"
        aria-labelledby="gender-separation-heading"
        className="rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/55 p-4 sm:p-5"
      >
        <h2
          id="gender-separation-heading"
          className="text-sm font-semibold text-[var(--accent-text)] sm:text-base"
        >
          {PUSH_GENDER_EXPLANATION.heading}
        </h2>
        <p className="mt-1.5 text-sm leading-relaxed text-[var(--text-primary)]">
          {PUSH_GENDER_EXPLANATION.body}
        </p>
      </div>

      {/* Canlı Durum Geri Bildirimi (Toast / Alert) */}
      {feedback ? (
        <div
          role={
            feedback.kind === "error" || feedback.kind === "warning"
              ? "alert"
              : "status"
          }
          aria-live={
            feedback.kind === "error" || feedback.kind === "warning"
              ? "assertive"
              : "polite"
          }
          className={`flex items-start justify-between gap-3 rounded-2xl border p-4 ${getFeedbackClasses(
            feedback.kind
          )}`}
        >
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-semibold">{feedback.title}</p>
            <p className="text-sm leading-relaxed text-[var(--text-primary)]">
              {feedback.message}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Bildirim mesajını kapat"
            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl border border-current/30 px-2.5 text-xs font-medium transition-opacity hover:opacity-80"
          >
            Kapat
          </button>
        </div>
      ) : null}

      {/* iOS Safari tarayıcı modundaysa 4 adımlı rehberi en üste çıkar */}
      {env?.supportState === "ios_requires_home_screen" ? (
        <IosPwaGuideCard highlightForIosBrowser={true} />
      ) : null}

      {/* Tarayıcı desteklemiyor / HTTPS dışı / İzin reddedildi uyarısı */}
      {env && env.supportState !== "ready" && env.supportState !== "ios_requires_home_screen" ? (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--status-failed-border)]/50 bg-[var(--status-failed-bg)] p-4 text-sm text-[var(--status-failed-text)]"
        >
          <p className="font-semibold">Bu Ortamda Web Push Kullanılamıyor</p>
          <p className="mt-1 leading-relaxed text-[var(--text-primary)]">
            {env.reason}
          </p>
        </div>
      ) : null}

      {env?.permission === "denied" ? (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--status-failed-border)]/50 bg-[var(--status-failed-bg)] p-4 text-sm text-[var(--status-failed-text)]"
        >
          <p className="font-semibold">Tarayıcı Bildirim İzni Kapalı</p>
          <p className="mt-1 leading-relaxed text-[var(--text-primary)]">
            Bu cihazda bildirim izni reddedilmiş görünüyor. Tarayıcı adres
            çubuğundaki site ayarlarından (veya iOS Ayarlar &gt; Bildirimler
            menüsünden) İndirim Radarı için bildirimlere izin verdikten sonra
            sayfayı yenileyin.
          </p>
        </div>
      ) : null}

      {!vapidPublicKey ? (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--critical-border)]/50 bg-[var(--critical-bg)] p-4 text-sm text-[var(--critical-text)]"
        >
          <p className="font-semibold">VAPID Genel Anahtarı Yapılandırılmadı</p>
          <p className="mt-1 leading-relaxed text-[var(--text-primary)]">
            <code className="rounded bg-[var(--bg-base)]/60 px-1.5 py-0.5 font-mono text-xs">
              NEXT_PUBLIC_VAPID_PUBLIC_KEY
            </code>{" "}
            ortam değişkeni eksik olduğu için yeni bildirim aboneliği
            oluşturulamaz.
          </p>
        </div>
      ) : null}

      {/* Cihaz Abonelik Kontrol Paneli */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              {subscription
                ? "Bu Cihaz Bildirimlere Kayıtlı"
                : "Bu Cihazda Bildirimleri Başlat"}
            </h2>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              {subscription
                ? `Abonelik güncelleme: ${formatTimestamp(
                    subscription.updated_at
                  )} · Son test bildirimi: ${formatTimestamp(
                    subscription.last_test_push_at
                  )}`
                : "Aşağıdaki tercihleri dilediğiniz gibi seçip tek dokunuşla bildirim aboneliği oluşturabilirsiniz."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!subscription ? (
              <button
                type="button"
                onClick={() => void handleEnableNotifications()}
                disabled={
                  isCheckingSubscription ||
                  isSubmitting ||
                  !vapidPublicKey ||
                  env?.supportState !== "ready" ||
                  env?.permission === "denied"
                }
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[var(--accent)] bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--accent-on-solid)] transition-colors hover:bg-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isSubmitting ? "Etkinleştiriliyor…" : "Bildirimleri Etkinleştir"}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void handleSavePreferences()}
                  disabled={isSubmitting || isDeleting}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[var(--accent)] bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--accent-on-solid)] transition-colors hover:bg-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isSubmitting
                    ? "Kaydediliyor…"
                    : hasUnsavedChanges
                    ? "Tercihleri Kaydet *"
                    : "Tercihleri Kaydet"}
                </button>

                <button
                  type="button"
                  onClick={() => void handleSendTestPush()}
                  disabled={isSendingTest || isDeleting || cooldownSeconds > 0}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[var(--discount-border)]/60 bg-[var(--discount-bg)] px-4 py-2.5 text-sm font-medium text-[var(--discount-text)] transition-colors hover:bg-[var(--discount-bg)]/80 disabled:cursor-not-allowed disabled:opacity-55"
                >
                  {isSendingTest
                    ? "Gönderiliyor…"
                    : cooldownSeconds > 0
                    ? `Test Bekleme (${cooldownSeconds} sn)`
                    : "Test Bildirimi Gönder"}
                </button>

                <button
                  type="button"
                  onClick={() => void handleDeleteSubscription()}
                  disabled={isDeleting || isSubmitting}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[var(--status-failed-border)]/55 bg-[var(--status-failed-bg)] px-4 py-2.5 text-sm font-medium text-[var(--status-failed-text)] transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isDeleting ? "Kapatılıyor…" : "Aboneliği Kapat / Sil"}
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Tercih Formu */}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (subscription) {
            void handleSavePreferences();
          } else {
            void handleEnableNotifications();
          }
        }}
        className="space-y-6"
      >
        {/* 1. Bildirim Cinsiyet Filtresi */}
        <fieldset className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
          <legend className="px-1 text-base font-semibold text-[var(--text-primary)]">
            1. Bildirim Cinsiyet Filtresi
          </legend>
          <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
            Yalnızca hangi cinsiyet kategorisindeki bildirimleri almak
            istediğinizi belirler; İndirim Akışı (/) kataloğunu etkilemez.
          </p>

          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {GENDER_OPTIONS.map((option) => {
              const selected = form.genderFilter === option.value;
              return (
                <label
                  key={option.value}
                  className={`flex min-h-[44px] cursor-pointer flex-col justify-between gap-1 rounded-xl border p-3.5 transition-colors ${
                    selected
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <input
                      type="radio"
                      name="push-gender-filter"
                      value={option.value}
                      checked={selected}
                      onChange={() =>
                        setForm((prev) => ({
                          ...prev,
                          genderFilter: option.value,
                        }))
                      }
                      className="h-4 w-4 accent-[var(--accent)]"
                    />
                    <span className="text-sm font-semibold text-[var(--text-primary)]">
                      {option.label}
                    </span>
                  </span>
                  <span className="pl-6 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {option.description}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* 2. Bildirim Türleri & Minimum Gerçek İndirim */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <fieldset className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
            <legend className="px-1 text-base font-semibold text-[var(--text-primary)]">
              2. Bildirim Türleri
            </legend>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
              Hangi doğrulanmış olaylarda anlık bildirim almak istediğinizi
              seçin.
            </p>

            <div className="mt-3 space-y-2.5">
              <label className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5 hover:bg-[var(--bg-hover)]">
                <input
                  type="checkbox"
                  checked={form.notifyPriceDrop}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      notifyPriceDrop: event.target.checked,
                    }))
                  }
                  className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--discount-solid)]"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-[var(--text-primary)]">
                    Doğrulanmış Fiyat Düşüşü
                  </span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-[var(--text-secondary)]">
                    Ürünün önceki gözlenen fiyatına göre gerçek indirim
                    yakalandığında bildir.
                  </span>
                </span>
              </label>

              <label className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5 hover:bg-[var(--bg-hover)]">
                <input
                  type="checkbox"
                  checked={form.notifyCriticalStock}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      notifyCriticalStock: event.target.checked,
                    }))
                  }
                  className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--critical-border)]"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-[var(--text-primary)]">
                    Kritik Stok Uyarısı
                  </span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-[var(--text-secondary)]">
                    Seçtiğiniz bedenlerde son adet kritik stok sinyali
                    doğrulandığında bildir.
                  </span>
                </span>
              </label>

              {bothNotificationTypesDisabled ? (
                <p
                  role="alert"
                  className="rounded-xl border border-[var(--critical-border)]/45 bg-[var(--critical-bg)] px-3 py-2 text-xs text-[var(--critical-text)]"
                >
                  Her iki bildirim türü kapalıyken cihazınıza yeni olay
                  bildirimi gönderilmez.
                </p>
              ) : null}
            </div>
          </fieldset>

          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="min-discount-range"
                className="text-base font-semibold text-[var(--text-primary)]"
              >
                3. Minimum Gerçek İndirim Oranı
              </label>
              <span className="rounded-full border border-[var(--discount-border)]/50 bg-[var(--discount-bg)] px-3 py-1 text-sm font-bold text-[var(--discount-text)]">
                %{form.minDiscount}
              </span>
            </div>

            <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
              Yalnızca belirtilen oranın üzerindeki doğrulanmış gerçek fiyat
              düşüşleri için bildirim alırsınız (%0–%90).
            </p>

            <div className="mt-4 flex items-center gap-3">
              <input
                id="min-discount-range"
                type="range"
                min={PUSH_MIN_DISCOUNT_MIN}
                max={PUSH_MIN_DISCOUNT_MAX}
                step={5}
                value={form.minDiscount}
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    minDiscount: Number(event.target.value),
                  }))
                }
                className="h-2 w-full cursor-pointer accent-[var(--accent)]"
              />
              <div className="flex shrink-0 items-center gap-1">
                <label htmlFor="min-discount-number" className="sr-only">
                  Minimum indirim yüzdesi sayısal giriş
                </label>
                <input
                  id="min-discount-number"
                  type="number"
                  min={PUSH_MIN_DISCOUNT_MIN}
                  max={PUSH_MIN_DISCOUNT_MAX}
                  value={form.minDiscount}
                  onChange={(event) => {
                    const parsed = Number.parseInt(event.target.value, 10);
                    const clamped = Number.isFinite(parsed)
                      ? Math.min(
                          PUSH_MIN_DISCOUNT_MAX,
                          Math.max(PUSH_MIN_DISCOUNT_MIN, parsed)
                        )
                      : 0;
                    setForm((prev) => ({ ...prev, minDiscount: clamped }));
                  }}
                  className="min-h-[44px] w-20 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2 text-center text-sm font-semibold text-[var(--text-primary)]"
                />
                <span className="text-sm font-medium text-[var(--text-secondary)]">
                  %
                </span>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              {PUSH_DISCOUNT_PRESETS.map((preset) => {
                const active = form.minDiscount === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setForm((prev) => ({ ...prev, minDiscount: preset }))
                    }
                    className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors ${
                      active
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    %{preset}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* 4. Beden Seçimi (Giyim + Ayakkabı) */}
        <section
          aria-labelledby="sizes-section-heading"
          className="space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2
                id="sizes-section-heading"
                className="text-base font-semibold text-[var(--text-primary)]"
              >
                4. Bedenler (Giyim ve Ayakkabı)
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                {form.sizes.length === 0
                  ? "Beden seçilmedi — stoktaki tüm bedenler için bildirim alırsınız."
                  : `${form.sizes.length} beden seçili — yalnızca stokta bu bedenlerden biri olan ürünlerde bildirim alırsınız.`}
              </p>
            </div>
            {form.sizes.length > 0 ? (
              <button
                type="button"
                onClick={() => setForm((prev) => ({ ...prev, sizes: [] }))}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                Bedenleri Temizle
              </button>
            ) : null}
          </div>

          <div className="space-y-3">
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                Giyim Bedenleri
              </p>
              <div className="flex flex-wrap gap-2">
                {COMMON_CLOTHING_SIZES.map((size) => {
                  const selected = form.sizes.includes(size);
                  return (
                    <button
                      key={size}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleSize(size)}
                      className={`inline-flex min-h-[44px] min-w-[48px] items-center justify-center rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${
                        selected
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {size}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                Ayakkabı Numaraları
              </p>
              <div className="flex flex-wrap gap-2">
                {COMMON_SHOE_SIZES.map((size) => {
                  const selected = form.sizes.includes(size);
                  return (
                    <button
                      key={size}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleSize(size)}
                      className={`inline-flex min-h-[44px] min-w-[48px] items-center justify-center rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${
                        selected
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {size}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* 5. Favori Markalar (5 Grup · 20 Marka) */}
        <section
          aria-labelledby="brands-section-heading"
          className="space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2
                id="brands-section-heading"
                className="text-base font-semibold text-[var(--text-primary)]"
              >
                5. Favori Markalar ({BRAND_GROUPS.length} Grup ·{" "}
                {BRAND_CATALOG.length} Marka)
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                {form.brands.length === 0
                  ? "Marka seçilmedi — 20 markanın tamamından bildirim alırsınız."
                  : `${form.brands.length} / ${BRAND_CATALOG.length} marka seçili.`}
              </p>
            </div>
            {form.brands.length > 0 ? (
              <button
                type="button"
                onClick={() => setForm((prev) => ({ ...prev, brands: [] }))}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                Tüm Markaları Takip Et (Temizle)
              </button>
            ) : null}
          </div>

          <div className="space-y-4">
            {BRAND_GROUPS.map((group) => {
              const allGroupSelected = group.brands.every((slug) =>
                form.brands.includes(slug)
              );
              return (
                <div
                  key={group.id}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5"
                >
                  <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                      {group.label}
                    </h3>
                    <button
                      type="button"
                      onClick={() => toggleGroupBrands(group.brands)}
                      className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      {allGroupSelected ? "Grubu Kaldır" : "Tüm Grubu Seç"}
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {group.brands.map((slug) => {
                      const brand = BRAND_BY_SLUG[slug];
                      const selected = form.brands.includes(slug);
                      return (
                        <button
                          key={slug}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => toggleBrand(slug)}
                          className={`inline-flex min-h-[44px] items-center justify-center rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors ${
                            selected
                              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          {brand.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Form Altı Kaydetme Çubuğu */}
        <div className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
            {subscription
              ? hasUnsavedChanges
                ? "Kaydedilmemiş tercih değişiklikleriniz var."
                : "Tercihleriniz sunucuyla güncel durumda."
              : "Tercihlerinizi seçtikten sonra “Bildirimleri Etkinleştir” ile kaydedebilirsiniz."}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={
                isCheckingSubscription ||
                isSubmitting ||
                isDeleting ||
                (!subscription &&
                  (!vapidPublicKey ||
                    env?.supportState !== "ready" ||
                    env?.permission === "denied"))
              }
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[var(--accent)] bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[var(--accent-on-solid)] transition-colors hover:bg-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSubmitting
                ? "İşleniyor…"
                : subscription
                ? "Tercihleri Kaydet"
                : "Bildirimleri Etkinleştir"}
            </button>
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              İndirim Akışına Dön
            </Link>
          </div>
        </div>
      </form>

      {/* iOS Safari 16.4+ 4 Adımlı Kurulum Rehberi (tüm kullanıcılar için erişilebilir) */}
      {env?.supportState !== "ios_requires_home_screen" ? (
        <IosPwaGuideCard highlightForIosBrowser={false} />
      ) : null}
    </section>
  );
}
