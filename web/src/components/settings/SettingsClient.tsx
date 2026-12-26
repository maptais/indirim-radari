"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAccount } from "@/components/account/AccountProvider";
import {
  arePushPreferencesEqual,
  createPushSubscription,
  DEFAULT_PUSH_PREFERENCES,
  deletePushSubscription,
  detectPushEnvironment,
  fetchCurrentSubscription,
  registerServiceWorkerAndSubscribe,
  sendTestPushNotification,
  shouldFetchPushSubscription,
  subscriptionToFormState,
  unsubscribeBrowserPush,
  updatePushSubscriptionPreferences,
  type ClientSubscriptionSummary,
  type PushEnvironmentInfo,
  type PushPreferencesFormState,
} from "@/lib/push/client";
import { formatStatusTimestamp } from "@/lib/status/format";
import { AccountProfileCard } from "./AccountProfileCard";
import { IosPwaGuideCard } from "./IosPwaGuideCard";
import { ThemePreferenceCard } from "./ThemePreferenceCard";

type FeedbackKind = "success" | "info" | "warning" | "error";

interface FeedbackBanner {
  kind: FeedbackKind;
  title: string;
  message: string;
}

function formatTimestamp(iso: string | null): string {
  return formatStatusTimestamp(iso, "Henüz gönderilmedi");
}

function getFeedbackClasses(kind: FeedbackKind): string {
  switch (kind) {
    case "error":
      return "border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] text-[var(--status-failed-text)]";
    case "warning":
    case "success":
    case "info":
    default:
      return "border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-primary)]";
  }
}

export function SettingsClient() {
  const vapidPublicKey = (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "").trim();
  const { session, isLoading: isAccountLoading } = useAccount();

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

  const hasUnsavedChanges = useMemo(() => {
    if (!subscription) return false;
    return !arePushPreferencesEqual(form, savedForm);
  }, [form, savedForm, subscription]);

  // Sayfa açılışında ASLA Notification.requestPermission() çağrılmaz.
  useEffect(() => {
    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled) return;
      setEnv(detectPushEnvironment());
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // Yalnızca oturumu doğrulanmış kullanıcılar için /api/push/subscriptions sorgulanır
  // (çıkış yapılmış ziyaretçilerde gereksiz 401 konsol hatasını önler).
  useEffect(() => {
    if (isAccountLoading) {
      return;
    }

    let cancelled = false;

    if (
      !shouldFetchPushSubscription({
        isLoading: isAccountLoading,
        authenticated: session.authenticated,
      })
    ) {
      queueMicrotask(() => {
        if (cancelled) return;
        setSubscription(null);
        setSavedForm(DEFAULT_PUSH_PREFERENCES);
        setForm(DEFAULT_PUSH_PREFERENCES);
        setIsCheckingSubscription(false);
      });
      return () => {
        cancelled = true;
      };
    }

    async function loadExisting() {
      setIsCheckingSubscription(true);
      const result = await fetchCurrentSubscription();
      if (cancelled) return;

      if (result.ok) {
        const activeSub = result.data.subscription;
        setSubscription(activeSub);
        if (activeSub) {
          const syncedForm = subscriptionToFormState(activeSub);
          setSavedForm(syncedForm);
          setForm(syncedForm);
        } else {
          setSavedForm(DEFAULT_PUSH_PREFERENCES);
          setForm(DEFAULT_PUSH_PREFERENCES);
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
  }, [isAccountLoading, session.authenticated]);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  const notifySavedPriceDrop = form.notifySavedPriceDrop ?? true;
  const notifySavedReminder = form.notifySavedReminder ?? true;

  const persistTogglePatch = useCallback(
    async (nextForm: PushPreferencesFormState) => {
      if (!subscription) return;
      setFeedback(null);
      setIsSubmitting(true);
      try {
        const apiResult = await updatePushSubscriptionPreferences(
          subscription.id,
          nextForm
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
                "Bu cihazın aktif push aboneliği bulunamadı. Lütfen bildirimleri yeniden etkinleştirin.",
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
        const synced = subscriptionToFormState(updatedSub);
        setSubscription(updatedSub);
        setSavedForm(synced);
        setForm(synced);
        setFeedback({
          kind: "success",
          title: "Bildirim Tercihleri Güncellendi",
          message:
            "Kaydedilen ürünleriniz için bildirim tercihleriniz kaydedildi.",
        });
      } finally {
        setIsSubmitting(false);
      }
    },
    [subscription]
  );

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
          "Tarayıcı ayarlarında bu site için bildirim izni engellenmiş. Site ayarlarından bildirim iznini açıp tekrar deneyin.",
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
          "Bu cihaz kaydedilen ürünleriniz için fiyat düşüşü ve 3 günlük indirim hatırlatmalarını almaya hazır.",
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
        title: "Bildirimler Kapatıldı",
        message:
          "Bu cihaz artık Web Push bildirimi almayacak. İstediğiniz zaman yeniden açabilirsiniz.",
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
        label: "Bildirimler Açık",
        dotClass: "bg-emerald-500",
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

  const bothSavedAlertsDisabled = !notifySavedPriceDrop && !notifySavedReminder;
  const isGuest = !isAccountLoading && !session.authenticated;

  return (
    <section aria-labelledby="settings-heading" className="space-y-8 pb-6">
      {/* Üst Başlık */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-6">
        <div className="space-y-1">
          <h1
            id="settings-heading"
            className="font-editorial text-[26px] font-semibold leading-8 tracking-[-0.02em] text-[var(--text-primary)] md:text-[36px] md:leading-[42px]"
          >
            Ayarlar &amp; Bildirimler
          </h1>
          <p className="max-w-2xl text-[13px] leading-[18px] text-[var(--text-muted)]">
            Bildirimler yalnızca{" "}
            <Link
              href="/saved"
              className="font-medium text-[var(--text-primary)] underline underline-offset-4"
            >
              Kaydedilenler
            </Link>{" "}
            listenizdeki ürünler için çalışır; genel katalog spam’ı gönderilmez.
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
      <AccountProfileCard />

      {/* Görünüm ve Tema Seçici */}
      <ThemePreferenceCard />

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
            Bu cihazda bildirim izni reddedilmiş görünüyor. Tarayıcı site
            ayarlarından (veya iOS Ayarlar &gt; Bildirimler menüsünden) İndirim
            Radarı için bildirimlere izin verdikten sonra sayfayı yenileyin.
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

      {/* Yalnızca 3 Temiz Bildirim Kontrolü */}
      <section
        id="bildirimler"
        aria-labelledby="push-controls-heading"
        className="space-y-6 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-5 sm:p-6"
      >
        <div className="border-b border-[var(--border-subtle)] pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="push-controls-heading"
              className="font-editorial text-[16px] font-semibold uppercase tracking-[0.04em] text-[var(--text-primary)]"
            >
              Bildirim Ayarları
            </h2>
            {isGuest ? (
              <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                Hesap gerektirir
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--text-muted)]">
            {isGuest
              ? "Kaydettiğiniz ürünler için anlık bildirim kontrollerini kullanmak üzere yukarıdaki hesap bölümünden giriş yapın."
              : "Kaydettiğiniz ürünlerin fiyat düşüşlerini ve indirim durumunu bu cihazda otomatik takip edin."}
          </p>
        </div>

        <div
          aria-disabled={isGuest || undefined}
          className={isGuest ? "space-y-4 opacity-55" : "space-y-4"}
        >
          {/* Kontrol 1: Bildirimleri Etkinleştir / Kapat + Test Bildirimi */}
          <div className="flex flex-col gap-4 border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1">
              <p className="text-[14px] font-semibold text-[var(--text-primary)]">
                1. Bildirimleri Etkinleştir / Kapat
              </p>
              <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                {subscription
                  ? `Bu cihaz bildirimlere kayıtlı · Son test: ${formatTimestamp(
                      subscription.last_test_push_at
                    )}`
                  : isGuest
                    ? "Giriş yaptıktan sonra tek dokunuşla cihaz bildirimlerini açabilirsiniz."
                    : "Tarayıcı veya PWA bildirim iznini tek dokunuşla açın."}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {!subscription ? (
                <button
                  type="button"
                  onClick={() => void handleEnableNotifications()}
                  disabled={
                    isGuest ||
                    isAccountLoading ||
                    isCheckingSubscription ||
                    isSubmitting ||
                    !vapidPublicKey ||
                    env?.supportState !== "ready" ||
                    env?.permission === "denied"
                  }
                  className="inline-flex h-10 items-center justify-center rounded-[2px] bg-[var(--accent)] px-5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {isSubmitting ? "Açılıyor…" : "Bildirimleri Etkinleştir"}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void handleSendTestPush()}
                    disabled={
                      isGuest ||
                      isSendingTest ||
                      isDeleting ||
                      cooldownSeconds > 0
                    }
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
                    disabled={isGuest || isDeleting || isSubmitting}
                    className="inline-flex h-10 items-center justify-center rounded-[2px] border border-[var(--status-failed-border)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--status-failed-text)] transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {isDeleting ? "Kapatılıyor…" : "Bildirimleri Kapat"}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Kontrol 2 & Kontrol 3 */}
          <div className="space-y-3">
            <label
              className={[
                "flex items-start gap-3 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-4 transition-colors",
                isGuest
                  ? "cursor-not-allowed"
                  : "cursor-pointer hover:border-[var(--border-strong)]",
              ].join(" ")}
            >
              <input
                type="checkbox"
                checked={notifySavedPriceDrop}
                disabled={isGuest || isAccountLoading || isSubmitting || isDeleting}
                onChange={(event) => {
                  const checked = event.target.checked;
                  const nextForm: PushPreferencesFormState = {
                    ...form,
                    notifyPriceDrop: checked,
                    notifySavedPriceDrop: checked,
                  };
                  setForm(nextForm);
                  if (subscription) {
                    void persistTogglePatch(nextForm);
                  }
                }}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)] disabled:cursor-not-allowed"
              />
              <span className="min-w-0">
                <span className="block text-[14px] font-medium text-[var(--text-primary)]">
                  2. Kaydettiğim ürün tekrar indirime girince bildir
                </span>
                <span className="mt-0.5 block text-[12px] leading-relaxed text-[var(--text-muted)]">
                  Kaydettiğiniz bir ürünün fiyatı kaydedildiği tutarın veya
                  önceki taramadaki fiyatın altına düştüğünde anında bildirim
                  gönderilir.
                </span>
              </span>
            </label>

            <label
              className={[
                "flex items-start gap-3 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-4 transition-colors",
                isGuest
                  ? "cursor-not-allowed"
                  : "cursor-pointer hover:border-[var(--border-strong)]",
              ].join(" ")}
            >
              <input
                type="checkbox"
                checked={notifySavedReminder}
                disabled={isGuest || isAccountLoading || isSubmitting || isDeleting}
                onChange={(event) => {
                  const checked = event.target.checked;
                  const nextForm: PushPreferencesFormState = {
                    ...form,
                    notifySavedReminder: checked,
                  };
                  setForm(nextForm);
                  if (subscription) {
                    void persistTogglePatch(nextForm);
                  }
                }}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)] disabled:cursor-not-allowed"
              />
              <span className="min-w-0">
                <span className="block text-[14px] font-medium text-[var(--text-primary)]">
                  3. 3 günde bir &ldquo;Beğendiğiniz ürün hâlâ indirimde&rdquo;
                  hatırlatması
                </span>
                <span className="mt-0.5 block text-[12px] leading-relaxed text-[var(--text-muted)]">
                  Kaydettiğiniz ürün hâlâ aktif ve indirimdeyse her 72 saatte
                  bir kez nazik hatırlatma gönderilir; daha sık tekrarlanmaz.
                </span>
              </span>
            </label>

            {bothSavedAlertsDisabled ? (
              <p
                role="alert"
                className="border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-[12px] text-[var(--text-primary)]"
              >
                Her iki seçenek kapalıyken kaydedilen ürünleriniz için otomatik
                bildirim gönderilmez.
              </p>
            ) : null}
          </div>
        </div>

        {/* Alt Gezinme & Manuel Kaydet (gerekirse) */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4">
          <div className="flex flex-wrap items-center gap-3">
            {subscription && hasUnsavedChanges ? (
              <button
                type="button"
                disabled={isSubmitting || isDeleting}
                onClick={() => void persistTogglePatch(form)}
                className="inline-flex h-10 items-center justify-center rounded-[2px] bg-[var(--accent)] px-5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)]"
              >
                {isSubmitting ? "Kaydediliyor…" : "Tercihleri Kaydet"}
              </button>
            ) : null}
            <Link
              href="/saved"
              className="inline-flex h-10 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
            >
              Kaydedilenlere Git ({session.savedProductIds.length})
            </Link>
            <Link
              href="/"
              className="inline-flex h-10 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              İndirim Akışı
            </Link>
          </div>
        </div>
      </section>

      {/* iOS Safari 16.4+ 4 Adımlı Kurulum Rehberi */}
      {env?.supportState !== "ios_requires_home_screen" ? (
        <IosPwaGuideCard highlightForIosBrowser={false} />
      ) : null}
    </section>
  );
}
