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
  type BrandSlug,
} from "@/lib/brands";
import { mergeCategorizedSizes } from "@/lib/sizes";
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
import { CategorizedSizeSelector } from "./CategorizedSizeSelector";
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
    case "error":
      return "border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] text-[var(--status-failed-text)]";
    case "warning":
      return "border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-primary)]";
    case "success":
    case "info":
    default:
      return "border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-primary)]";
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
      clothingSizes: [...profile.clothingSizes],
      outerwearSizes: [...profile.outerwearSizes],
      pantsSizes: [...profile.pantsSizes],
      shoeSizes: [...profile.shoeSizes],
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

  const toggleBucketSize = useCallback(
    (
      key: "clothingSizes" | "outerwearSizes" | "pantsSizes" | "shoeSizes",
      size: string
    ) => {
      setForm((prev) => {
        const list = prev[key];
        const nextList = list.includes(size)
          ? list.filter((item) => item !== size)
          : [...list, size];
        const nextCategorized = {
          clothingSizes: key === "clothingSizes" ? nextList : prev.clothingSizes,
          outerwearSizes:
            key === "outerwearSizes" ? nextList : prev.outerwearSizes,
          pantsSizes: key === "pantsSizes" ? nextList : prev.pantsSizes,
          shoeSizes: key === "shoeSizes" ? nextList : prev.shoeSizes,
        };
        return {
          ...prev,
          ...nextCategorized,
          sizes: mergeCategorizedSizes(nextCategorized, 50),
        };
      });
    },
    []
  );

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
        prev ? { ...prev, last_test_push_at: apiResult.data.sent_at } : prev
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

  const statusMeta = useMemo(() => {
    if (isCheckingSubscription) {
      return {
        label: "Kontrol ediliyor…",
        dotClass: "bg-[var(--text-muted)]",
      };
    }
    if (subscription?.is_active) {
      return {
        label: "Bildirimler Aktif",
        dotClass: "bg-[var(--text-primary)]",
      };
    }
    if (env?.supportState === "ios_requires_home_screen") {
      return {
        label: "Ana Ekrana Ekleme Gerekli",
        dotClass: "bg-amber-500",
      };
    }
    if (env?.permission === "denied") {
      return {
        label: "İzin Reddedildi",
        dotClass: "bg-[var(--sale-red)]",
      };
    }
    if (env && env.supportState !== "ready") {
      return {
        label: "Tarayıcı Desteklemiyor",
        dotClass: "bg-[var(--sale-red)]",
      };
    }
    return {
      label: "Bildirimler Kapalı",
      dotClass: "bg-[var(--text-muted)]",
    };
  }, [env, isCheckingSubscription, subscription]);

  const bothNotificationTypesDisabled =
    !form.notifyPriceDrop && !form.notifyCriticalStock;

  return (
    <section aria-labelledby="settings-heading" className="space-y-8 pb-6">
      {/* Üst Başlık */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-6">
        <div className="space-y-1">
          <span className="font-mono text-[12px] uppercase tracking-[0.04em] text-[var(--text-muted)]">
            /settings · Web Push · VAPID
          </span>
          <h1
            id="settings-heading"
            className="font-editorial text-[26px] font-semibold leading-8 tracking-[-0.02em] text-[var(--text-primary)] md:text-[36px] md:leading-[42px]"
          >
            Ayarlar &amp; Bildirimler
          </h1>
          <p className="max-w-2xl text-[13px] leading-[18px] text-[var(--text-muted)]">
            Doğrulanmış gerçek fiyat düşüşü ve kritik stok bildirimlerini bu
            cihaza özel tercihlerinizle yönetin. Bildirim izni asla otomatik
            istenmez.
          </p>
        </div>

        <span className="inline-flex items-center gap-2 border border-[var(--border-subtle)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)]">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${statusMeta.dotClass}`}
          />
          {statusMeta.label}
        </span>
      </div>

      {/* Kişisel Hesap ve Profil Tercihleri */}
      <AccountProfileCard onApplyProfileToPushForm={applyProfileToPushForm} />

      {/* Cinsiyet & Yerel Filtre Ayrımı Bilgi Kartı */}
      <div
        role="note"
        aria-labelledby="gender-separation-heading"
        className="border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-5"
      >
        <h2
          id="gender-separation-heading"
          className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)]"
        >
          {PUSH_GENDER_EXPLANATION.heading}
        </h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--text-secondary)]">
          {PUSH_GENDER_EXPLANATION.body}
        </p>
      </div>

      {/* Canlı Durum Geri Bildirimi */}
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
          className={`flex items-start justify-between gap-4 border p-4 ${getFeedbackClasses(
            feedback.kind
          )}`}
        >
          <div className="min-w-0 space-y-1">
            <p className="text-[13px] font-semibold">{feedback.title}</p>
            <p className="text-[13px] leading-relaxed text-[var(--text-primary)]">
              {feedback.message}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Bildirim mesajını kapat"
            className="shrink-0 text-[12px] font-semibold uppercase tracking-[0.06em] underline underline-offset-4"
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
      {env &&
      env.supportState !== "ready" &&
      env.supportState !== "ios_requires_home_screen" ? (
        <div
          role="alert"
          className="border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] p-4 text-[13px] text-[var(--status-failed-text)]"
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
          className="border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] p-4 text-[13px] text-[var(--status-failed-text)]"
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
          className="border border-[var(--border-strong)] bg-[var(--bg-subtle)] p-4 text-[13px] text-[var(--text-primary)]"
        >
          <p className="font-semibold">VAPID Genel Anahtarı Yapılandırılmadı</p>
          <p className="mt-1 leading-relaxed text-[var(--text-muted)]">
            <code className="font-mono text-[12px] text-[var(--text-primary)]">
              NEXT_PUBLIC_VAPID_PUBLIC_KEY
            </code>{" "}
            ortam değişkeni eksik olduğu için yeni bildirim aboneliği
            oluşturulamaz.
          </p>
        </div>
      ) : null}

      {/* Cihaz Abonelik Kontrol Paneli */}
      <div className="border border-[var(--border-subtle)] bg-[var(--bg-base)] p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            <h2 className="font-editorial text-[16px] font-semibold uppercase tracking-[0.04em] text-[var(--text-primary)]">
              {subscription
                ? "Bu Cihaz Bildirimlere Kayıtlı"
                : "Bu Cihazda Bildirimleri Başlat"}
            </h2>
            <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
              {subscription
                ? `Abonelik güncelleme: ${formatTimestamp(
                    subscription.updated_at
                  )} · Son test bildirimi: ${formatTimestamp(
                    subscription.last_test_push_at
                  )}`
                : "Aşağıdaki tercihleri seçip tek dokunuşla bildirim aboneliği oluşturabilirsiniz."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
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
                className="inline-flex h-10 items-center justify-center rounded-[2px] bg-[var(--accent)] px-5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {isSubmitting ? "Etkinleştiriliyor…" : "Bildirimleri Etkinleştir"}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => void handleSavePreferences()}
                  disabled={isSubmitting || isDeleting}
                  className="inline-flex h-10 items-center justify-center rounded-[2px] bg-[var(--accent)] px-5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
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
                  className="inline-flex h-10 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {isSendingTest
                    ? "Gönderiliyor…"
                    : cooldownSeconds > 0
                      ? `Bekleme (${cooldownSeconds} sn)`
                      : "Test Bildirimi Gönder"}
                </button>

                <button
                  type="button"
                  onClick={() => void handleDeleteSubscription()}
                  disabled={isDeleting || isSubmitting}
                  className="inline-flex h-10 items-center justify-center rounded-[2px] border border-[var(--status-failed-border)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--status-failed-text)] transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-45"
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
        className="space-y-8"
      >
        {/* 1. Bildirim Cinsiyet Filtresi */}
        <fieldset className="space-y-4 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-5 sm:p-6">
          <legend className="px-1 text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--text-primary)]">
            1. Bildirim Cinsiyet Filtresi
          </legend>
          <p className="text-[13px] leading-relaxed text-[var(--text-muted)]">
            Yalnızca hangi cinsiyet kategorisindeki bildirimleri almak
            istediğinizi belirler; İndirim Akışı (/) kataloğunu etkilemez.
          </p>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {GENDER_OPTIONS.map((option) => {
              const selected = form.genderFilter === option.value;
              return (
                <label
                  key={option.value}
                  className={`flex cursor-pointer flex-col justify-between gap-1.5 rounded-[2px] border p-4 transition-colors duration-[120ms] ${
                    selected
                      ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                  }`}
                >
                  <span className="flex items-center gap-2">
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
                      className="sr-only"
                    />
                    <span className="text-[14px] font-semibold">
                      {option.label}
                    </span>
                  </span>
                  <span
                    className={`text-[12px] leading-relaxed ${
                      selected ? "opacity-80" : "text-[var(--text-muted)]"
                    }`}
                  >
                    {option.description}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* 2. Bildirim Türleri & 3. Minimum Gerçek İndirim */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <fieldset className="space-y-4 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-5 sm:p-6">
            <legend className="px-1 text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--text-primary)]">
              2. Bildirim Türleri
            </legend>
            <p className="text-[13px] text-[var(--text-muted)]">
              Hangi doğrulanmış olaylarda anlık bildirim almak istediğinizi
              seçin.
            </p>

            <div className="space-y-3">
              <label className="flex cursor-pointer items-start gap-3 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-4 transition-colors hover:border-[var(--border-strong)]">
                <input
                  type="checkbox"
                  checked={form.notifyPriceDrop}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      notifyPriceDrop: event.target.checked,
                    }))
                  }
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
                />
                <span className="min-w-0">
                  <span className="block text-[14px] font-medium text-[var(--text-primary)]">
                    Doğrulanmış Fiyat Düşüşü
                  </span>
                  <span className="mt-0.5 block text-[12px] leading-relaxed text-[var(--text-muted)]">
                    Ürünün önceki gözlenen fiyatına göre gerçek indirim
                    yakalandığında bildir.
                  </span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-3 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-4 transition-colors hover:border-[var(--border-strong)]">
                <input
                  type="checkbox"
                  checked={form.notifyCriticalStock}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      notifyCriticalStock: event.target.checked,
                    }))
                  }
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
                />
                <span className="min-w-0">
                  <span className="block text-[14px] font-medium text-[var(--text-primary)]">
                    Kritik Stok Uyarısı
                  </span>
                  <span className="mt-0.5 block text-[12px] leading-relaxed text-[var(--text-muted)]">
                    Seçtiğiniz bedenlerde son adet kritik stok sinyali
                    doğrulandığında bildir.
                  </span>
                </span>
              </label>

              {bothNotificationTypesDisabled ? (
                <p
                  role="alert"
                  className="border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-[12px] text-[var(--text-primary)]"
                >
                  Her iki bildirim türü kapalıyken cihazınıza yeni olay
                  bildirimi gönderilmez.
                </p>
              ) : null}
            </div>
          </fieldset>

          <div className="space-y-4 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-5 sm:p-6">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="min-discount-range"
                className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--text-primary)]"
              >
                3. Minimum Gerçek İndirim Oranı
              </label>
              <span className="bg-[var(--sale-red)] px-2.5 py-1 text-[12px] font-semibold text-[var(--on-sale-red)] tabular-nums">
                %{form.minDiscount}
              </span>
            </div>

            <p className="text-[13px] text-[var(--text-muted)]">
              Yalnızca belirtilen oranın üzerindeki doğrulanmış gerçek fiyat
              düşüşleri için bildirim alırsınız (%0–%90).
            </p>

            <div className="flex items-center gap-3 pt-1">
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
                className="h-1.5 w-full cursor-pointer accent-[var(--accent)]"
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
                  className="h-10 w-18 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 text-center text-[13px] font-semibold text-[var(--text-primary)] tabular-nums focus:border-[var(--border-strong)] focus:outline-none"
                />
                <span className="text-[13px] text-[var(--text-muted)]">%</span>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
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
                    className={`inline-flex h-9 min-w-[48px] items-center justify-center rounded-[2px] border px-3 text-[12px] font-semibold tabular-nums transition-colors duration-[120ms] ${
                      active
                        ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                    }`}
                  >
                    %{preset}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* 4. Beden Seçimi (Kategori Bazlı Giyim + Ayakkabı) */}
        <section
          aria-labelledby="sizes-section-heading"
          className="space-y-5 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2
                id="sizes-section-heading"
                className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--text-primary)]"
              >
                4. Bedenler (Kategori Bazlı Giyim ve Ayakkabı)
              </h2>
              <p className="mt-1 text-[13px] text-[var(--text-muted)]">
                {form.sizes.length === 0
                  ? "Beden seçilmedi — stoktaki tüm bedenler için bildirim alırsınız."
                  : `${
                      form.clothingSizes.length +
                      form.outerwearSizes.length +
                      form.pantsSizes.length +
                      form.shoeSizes.length || form.sizes.length
                    } beden seçili — her ürün kendi kategori bedenleriyle eşleştirilir.`}
              </p>
            </div>
            {form.sizes.length > 0 ? (
              <button
                type="button"
                onClick={() =>
                  setForm((prev) => ({
                    ...prev,
                    sizes: [],
                    clothingSizes: [],
                    outerwearSizes: [],
                    pantsSizes: [],
                    shoeSizes: [],
                  }))
                }
                className="text-[12px] font-medium text-[var(--text-muted)] underline underline-offset-4 hover:text-[var(--text-primary)]"
              >
                Bedenleri Temizle
              </button>
            ) : null}
          </div>

          <CategorizedSizeSelector
            clothingSizes={form.clothingSizes}
            outerwearSizes={form.outerwearSizes}
            pantsSizes={form.pantsSizes}
            shoeSizes={form.shoeSizes}
            onToggleClothingSize={(size) =>
              toggleBucketSize("clothingSizes", size)
            }
            onToggleOuterwearSize={(size) =>
              toggleBucketSize("outerwearSizes", size)
            }
            onTogglePantsSize={(size) => toggleBucketSize("pantsSizes", size)}
            onToggleShoeSize={(size) => toggleBucketSize("shoeSizes", size)}
          />
        </section>

        {/* 5. Favori Markalar (5 Grup · 20 Marka) */}
        <section
          aria-labelledby="brands-section-heading"
          className="space-y-5 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2
                id="brands-section-heading"
                className="text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--text-primary)]"
              >
                5. Favori Markalar ({BRAND_GROUPS.length} Grup ·{" "}
                {BRAND_CATALOG.length} Marka)
              </h2>
              <p className="mt-1 text-[13px] text-[var(--text-muted)]">
                {form.brands.length === 0
                  ? "Marka seçilmedi — 20 markanın tamamından bildirim alırsınız."
                  : `${form.brands.length} / ${BRAND_CATALOG.length} marka seçili.`}
              </p>
            </div>
            {form.brands.length > 0 ? (
              <button
                type="button"
                onClick={() => setForm((prev) => ({ ...prev, brands: [] }))}
                className="text-[12px] font-medium text-[var(--text-muted)] underline underline-offset-4 hover:text-[var(--text-primary)]"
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
                  className="border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)]">
                      {group.label}
                    </h3>
                    <button
                      type="button"
                      onClick={() => toggleGroupBrands(group.brands)}
                      className="text-[12px] font-medium text-[var(--text-muted)] underline underline-offset-4 hover:text-[var(--text-primary)]"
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
                          className={`inline-flex h-9 items-center justify-center rounded-[2px] border px-3 text-[12px] font-medium transition-colors duration-[120ms] ${
                            selected
                              ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]"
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
        <div className="flex flex-col gap-3 border-t border-[var(--border-subtle)] pt-6 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[13px] text-[var(--text-muted)]">
            {subscription
              ? hasUnsavedChanges
                ? "Kaydedilmemiş tercih değişiklikleriniz var."
                : "Tercihleriniz sunucuyla güncel durumda."
              : "Tercihlerinizi seçtikten sonra “Bildirimleri Etkinleştir” ile kaydedebilirsiniz."}
          </p>
          <div className="flex flex-wrap items-center gap-3">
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
              className="inline-flex h-11 items-center justify-center rounded-[2px] bg-[var(--accent)] px-6 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isSubmitting
                ? "İşleniyor…"
                : subscription
                  ? "Tercihleri Kaydet"
                  : "Bildirimleri Etkinleştir"}
            </button>
            <Link
              href="/"
              className="inline-flex h-11 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] px-5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
            >
              İndirim Akışına Dön
            </Link>
          </div>
        </div>
      </form>

      {/* iOS Safari 16.4+ 4 Adımlı Kurulum Rehberi */}
      {env?.supportState !== "ios_requires_home_screen" ? (
        <IosPwaGuideCard highlightForIosBrowser={false} />
      ) : null}
    </section>
  );
}
