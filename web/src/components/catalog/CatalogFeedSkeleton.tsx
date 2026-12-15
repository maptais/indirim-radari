export function CatalogFeedSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="İndirim akışı yükleniyor"
      className="space-y-5"
    >
      <span className="sr-only">İndirim akışı yükleniyor...</span>

      {/* Özet istatistik çubuğu iskeleti */}
      <div className="grid grid-cols-3 gap-2.5 sm:gap-4">
        {[0, 1, 2].map((index) => (
          <div
            key={index}
            className="h-20 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5"
          >
            <div className="h-3 w-20 rounded bg-[var(--bg-subtle)]" />
            <div className="mt-3 h-6 w-14 rounded bg-[var(--bg-subtle)]" />
          </div>
        ))}
      </div>

      {/* Filtre paneli iskeleti */}
      <div className="animate-pulse space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="h-11 w-full rounded-xl bg-[var(--bg-subtle)]" />
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="h-11 rounded-xl bg-[var(--bg-subtle)]" />
          <div className="h-11 rounded-xl bg-[var(--bg-subtle)]" />
          <div className="h-11 rounded-xl bg-[var(--bg-subtle)]" />
          <div className="h-11 rounded-xl bg-[var(--bg-subtle)]" />
        </div>
      </div>

      {/* Ürün kartı ızgarası iskeleti */}
      <div className="grid grid-cols-1 gap-4 min-[520px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: 8 }).map((_, index) => (
          <div
            key={index}
            className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
          >
            <div className="aspect-[3/4] w-full animate-pulse bg-[var(--bg-subtle)]" />
            <div className="space-y-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="h-3.5 w-20 animate-pulse rounded bg-[var(--bg-subtle)]" />
                <div className="h-3.5 w-12 animate-pulse rounded bg-[var(--bg-subtle)]" />
              </div>
              <div className="space-y-2">
                <div className="h-4 w-full animate-pulse rounded bg-[var(--bg-subtle)]" />
                <div className="h-4 w-2/3 animate-pulse rounded bg-[var(--bg-subtle)]" />
              </div>
              <div className="h-6 w-28 animate-pulse rounded bg-[var(--bg-subtle)]" />
              <div className="flex gap-1.5">
                <div className="h-6 w-10 animate-pulse rounded-md bg-[var(--bg-subtle)]" />
                <div className="h-6 w-10 animate-pulse rounded-md bg-[var(--bg-subtle)]" />
                <div className="h-6 w-10 animate-pulse rounded-md bg-[var(--bg-subtle)]" />
              </div>
              <div className="h-11 w-full animate-pulse rounded-xl bg-[var(--bg-subtle)]" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
