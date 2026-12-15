import Link from "next/link";

export function AppHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
        <Link
          href="/"
          className="inline-flex min-h-[44px] min-w-[44px] items-center gap-2.5 rounded-lg pr-2 text-[var(--text-primary)] transition-colors hover:text-[var(--accent-text)]"
        >
          <span
            aria-hidden="true"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent-text)]"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-4 w-4"
            >
              <circle cx="12" cy="12" r="9" />
              <circle cx="12" cy="12" r="4.5" />
              <path d="M12 12 18.5 5.5" />
            </svg>
          </span>
          <span className="flex flex-col leading-none">
            <span className="text-sm font-semibold tracking-tight sm:text-base">
              İndirim Radarı
            </span>
            <span className="mt-0.5 text-[11px] font-normal text-[var(--text-muted)]">
              20 marka · Gerçek indirim &amp; kritik stok
            </span>
          </span>
        </Link>

        <span className="hidden items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)] sm:inline-flex">
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full bg-[var(--discount-solid)]"
          />
          Yetişkin kataloğu açık
        </span>
      </div>
    </header>
  );
}
