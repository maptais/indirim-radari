export function CatalogFeedSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="İndirim akışı yükleniyor"
      className="space-y-6"
    >
      <span className="sr-only">İndirim akışı yükleniyor...</span>

      {/* İki satırlı filtre çubuğu iskeleti */}
      <div className="space-y-4">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
          <div className="flex items-center gap-6">
            <div className="h-4 w-12 animate-pulse bg-[var(--bg-subtle)]" />
            <div className="h-4 w-16 animate-pulse bg-[var(--bg-subtle)]" />
            <div className="h-4 w-16 animate-pulse bg-[var(--bg-subtle)]" />
            <div className="h-4 w-16 animate-pulse bg-[var(--bg-subtle)]" />
          </div>
          <div className="flex items-center gap-3">
            <div className="h-8 w-28 animate-pulse bg-[var(--bg-subtle)]" />
            <div className="hidden h-6 w-28 animate-pulse bg-[var(--bg-subtle)] sm:block" />
          </div>
        </div>
        <div className="flex items-center justify-between">
          <div className="h-4 w-40 animate-pulse bg-[var(--bg-subtle)]" />
          <div className="h-4 w-24 animate-pulse bg-[var(--bg-subtle)]" />
        </div>
      </div>

      {/* 3:4 Editorial 2/4 Sütunlu Ürün Izgarası İskeleti */}
      <div className="grid grid-cols-2 gap-x-3 gap-y-8 sm:gap-x-6 sm:gap-y-10 lg:grid-cols-4 lg:gap-x-6 lg:gap-y-12">
        {Array.from({ length: 8 }).map((_, index) => (
          <div key={index} className="flex flex-col gap-2">
            <div className="aspect-[3/4] w-full animate-pulse bg-[var(--bg-subtle)]" />
            <div className="space-y-1.5 pt-1">
              <div className="h-3 w-16 animate-pulse bg-[var(--bg-subtle)]" />
              <div className="h-4 w-5/6 animate-pulse bg-[var(--bg-subtle)]" />
              <div className="h-4 w-24 animate-pulse bg-[var(--bg-subtle)]" />
              <div className="h-3 w-20 animate-pulse bg-[var(--bg-subtle)]" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
