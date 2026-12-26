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
      className={`border p-5 sm:p-6 ${
        highlightForIosBrowser
          ? "border-[var(--border-strong)] bg-[var(--bg-subtle)]"
          : "border-[var(--border-subtle)] bg-[var(--bg-base)]"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-1">
          <p className="font-mono text-[11px] font-medium tracking-[0.04em] text-[var(--text-muted)]">
            <span lang="en">iOS Safari 16.4+ PWA</span> Kurulum Rehberi
          </p>
          <h2
            id="ios-guide-heading"
            className="font-editorial text-[16px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]"
          >
            <span lang="en">iPhone</span> ve <span lang="en">iPad</span>&apos;de{" "}
            <span lang="en">Web Push</span> Bildirimleri Nasıl Açılır?
          </h2>
        </div>

        {highlightForIosBrowser ? (
          <span className="border border-[var(--border-strong)] px-2.5 py-1 text-[11px] font-semibold tracking-[0.04em] text-[var(--text-primary)]">
            Ana Ekrana Ekleme Gerekli
          </span>
        ) : null}
      </div>

      {highlightForIosBrowser ? (
        <p
          role="alert"
          className="mt-4 border border-[var(--border-strong)] bg-[var(--bg-base)] px-4 py-3 text-[13px] leading-relaxed text-[var(--text-primary)]"
        >
          Şu anda Safari tarayıcı sekmesindesiniz. iOS&apos;ta bildirim
          alabilmek için önce aşağıdaki ilk 3 adımı tamamlayıp uygulamayı ana
          ekrandaki ikonundan açmanız gerekir.
        </p>
      ) : (
        <p className="mt-2 text-[13px] leading-relaxed text-[var(--text-muted)]">
          iOS Safari 16.4 ve üzeri cihazlarda anlık indirim bildirimleri için
          uygulamanın ana ekrana eklenmesi zorunludur:
        </p>
      )}

      <ol className="mt-5 grid grid-cols-1 border-l border-t border-[var(--border-subtle)] sm:grid-cols-2">
        {IOS_PWA_INSTALL_STEPS.map((step) => (
          <li
            key={step.stepNumber}
            className="flex items-start gap-3.5 border-b border-r border-[var(--border-subtle)] bg-[var(--bg-base)] p-4"
          >
            <span
              aria-hidden="true"
              className="flex h-7 w-7 shrink-0 items-center justify-center border border-[var(--border-strong)] font-mono text-[12px] font-semibold text-[var(--text-primary)]"
            >
              {step.stepNumber}
            </span>
            <div className="min-w-0 space-y-1">
              <p className="text-[13px] font-semibold text-[var(--text-primary)]">
                {step.title}
              </p>
              <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                {step.description}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
