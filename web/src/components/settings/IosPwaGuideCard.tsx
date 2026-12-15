import { IOS_PWA_INSTALL_STEPS } from "@/lib/push/client";

interface IosPwaGuideCardProps {
  highlightForIosBrowser: boolean;
}

export function IosPwaGuideCard({
  highlightForIosBrowser,
}: IosPwaGuideCardProps) {
  return (
    <section
      aria-labelledby="ios-guide-heading"
      className={`rounded-2xl border p-4 sm:p-5 ${
        highlightForIosBrowser
          ? "border-[var(--accent)]/60 bg-[var(--accent-soft)]/55"
          : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--accent-text)]">
            iOS Safari 16.4+ PWA Kurulum Rehberi
          </p>
          <h2
            id="ios-guide-heading"
            className="text-base font-semibold text-[var(--text-primary)]"
          >
            iPhone ve iPad&apos;de Web Push Bildirimleri Nasıl Açılır?
          </h2>
        </div>

        {highlightForIosBrowser ? (
          <span className="inline-flex items-center rounded-full border border-[var(--critical-border)]/50 bg-[var(--critical-bg)] px-2.5 py-1 text-xs font-medium text-[var(--critical-text)]">
            Ana Ekrana Ekleme Gerekli
          </span>
        ) : null}
      </div>

      {highlightForIosBrowser ? (
        <p
          role="alert"
          className="mt-3 rounded-xl border border-[var(--critical-border)]/45 bg-[var(--critical-bg)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--critical-text)]"
        >
          Şu anda Safari tarayıcı sekmesindesiniz. iOS&apos;ta bildirim
          alabilmek için önce aşağıdaki ilk 3 adımı tamamlayıp uygulamayı ana
          ekrandaki ikonundan açmanız gerekir.
        </p>
      ) : (
        <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
          iOS Safari 16.4 ve üzeri cihazlarda anlık indirim bildirimleri için
          uygulamanın ana ekrana eklenmesi zorunludur:
        </p>
      )}

      <ol className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {IOS_PWA_INSTALL_STEPS.map((step) => (
          <li
            key={step.stepNumber}
            className="flex items-start gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5"
          >
            <span
              aria-hidden="true"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--accent)]/50 bg-[var(--accent-soft)] text-xs font-bold text-[var(--accent-text)]"
            >
              {step.stepNumber}
            </span>
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-semibold text-[var(--text-primary)]">
                {step.title}
              </p>
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                {step.description}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
