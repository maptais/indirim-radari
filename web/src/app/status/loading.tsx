export default function StatusLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Sistem durumu yükleniyor"
      className="space-y-6"
    >
      <span className="sr-only">Sistem durumu yükleniyor...</span>
      <div className="animate-pulse space-y-2">
        <div className="h-6 w-56 rounded-full bg-[var(--bg-subtle)]" />
        <div className="h-8 w-48 rounded-lg bg-[var(--bg-subtle)]" />
        <div className="h-4 w-96 max-w-full rounded bg-[var(--bg-subtle)]" />
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className="h-28 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
          >
            <div className="h-3 w-24 rounded bg-[var(--bg-subtle)]" />
            <div className="mt-3 h-7 w-20 rounded bg-[var(--bg-subtle)]" />
            <div className="mt-2 h-3 w-32 max-w-full rounded bg-[var(--bg-subtle)]" />
          </div>
        ))}
      </div>

      <div className="space-y-4">
        {Array.from({ length: 3 }).map((_, index) => (
          <div
            key={index}
            className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 p-4 sm:p-5"
          >
            <div className="h-5 w-40 animate-pulse rounded bg-[var(--bg-subtle)]" />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 3 }).map((__, cardIndex) => (
                <div
                  key={cardIndex}
                  className="h-40 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
                >
                  <div className="h-4 w-28 rounded bg-[var(--bg-subtle)]" />
                  <div className="mt-4 h-16 w-full rounded-xl bg-[var(--bg-subtle)]" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
