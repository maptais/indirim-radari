"use client";

import { useTheme, type ThemeMode } from "@/components/theme/ThemeProvider";

const THEME_OPTIONS: ReadonlyArray<{
  mode: ThemeMode;
  label: string;
  description: string;
}> = [
  {
    mode: "light",
    label: "Açık Tema",
    description: "Beyaz zemin ve yüksek okunabilirlikli editoryal görünüm.",
  },
  {
    mode: "dark",
    label: "Koyu Tema",
    description: "Düşük ışıkta göz yormayan yumuşak koyu arayüz.",
  },
];

export function ThemePreferenceCard() {
  const { theme, setTheme } = useTheme();

  return (
    <section
      id="gorunum"
      aria-labelledby="theme-settings-heading"
      className="space-y-4 border border-[var(--border-subtle)] bg-[var(--bg-base)] p-5 sm:p-6"
    >
      <div className="border-b border-[var(--border-subtle)] pb-4">
        <h2
          id="theme-settings-heading"
          className="font-editorial text-[16px] font-semibold uppercase tracking-[0.04em] text-[var(--text-primary)]"
        >
          Görünüm ve Tema
        </h2>
        <p className="mt-1 text-[13px] leading-relaxed text-[var(--text-muted)]">
          İndirim Radarı arayüz temasını tercihinize göre seçin. Seçiminiz bu
          tarayıcıda hatırlanır.
        </p>
      </div>

      <div
        role="group"
        aria-label="Tema seçimi"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      >
        {THEME_OPTIONS.map((option) => {
          const active = theme === option.mode;
          return (
            <button
              key={option.mode}
              type="button"
              aria-pressed={active}
              onClick={() => setTheme(option.mode)}
              className={[
                "flex items-start gap-3.5 rounded-[2px] border p-4 text-left transition-colors duration-[120ms]",
                active
                  ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
              ].join(" ")}
            >
              <span
                aria-hidden="true"
                className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] border border-current/25"
              >
                {option.mode === "light" ? (
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-4 w-4"
                  >
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2" />
                    <path d="M12 20v2" />
                    <path d="m4.93 4.93 1.41 1.41" />
                    <path d="m17.66 17.66 1.41 1.41" />
                    <path d="M2 12h2" />
                    <path d="M20 12h2" />
                    <path d="m6.34 17.66-1.41 1.41" />
                    <path d="m19.07 4.93-1.41 1.41" />
                  </svg>
                ) : (
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-4 w-4"
                  >
                    <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
                  </svg>
                )}
              </span>

              <span className="min-w-0 space-y-0.5">
                <span className="flex items-center gap-2 text-[14px] font-semibold">
                  <span>{option.label}</span>
                  {active ? (
                    <span className="text-[11px] font-medium opacity-80">
                      · Seçili
                    </span>
                  ) : null}
                </span>
                <span
                  className={`block text-[12px] leading-relaxed ${
                    active ? "opacity-80" : "text-[var(--text-muted)]"
                  }`}
                >
                  {option.description}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
