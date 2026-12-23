export default function StatusLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Sistem durumu yükleniyor"
      className="flex flex-col gap-10 pb-8"
    >
      <span className="sr-only">Sistem durumu yükleniyor...</span>

      <div className="flex items-end justify-between border-b border-[var(--border-subtle)] pb-6">
        <div className="animate-pulse space-y-2">
          <div className="h-3 w-40 bg-[var(--bg-subtle)]" />
          <div className="h-9 w-56 bg-[var(--bg-subtle)]" />
          <div className="h-4 w-80 max-w-full bg-[var(--bg-subtle)]" />
        </div>
        <div className="h-9 w-24 animate-pulse bg-[var(--bg-subtle)]" />
      </div>

      <div className="grid grid-cols-2 border-l border-t border-[var(--border-subtle)] lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className="animate-pulse space-y-3 border-b border-r border-[var(--border-subtle)] p-6"
          >
            <div className="h-3 w-24 bg-[var(--bg-subtle)]" />
            <div className="h-9 w-24 bg-[var(--bg-subtle)]" />
            <div className="h-3 w-32 max-w-full bg-[var(--bg-subtle)]" />
          </div>
        ))}
      </div>

      <div className="space-y-8">
        {Array.from({ length: 3 }).map((_, index) => (
          <div key={index} className="space-y-3">
            <div className="flex justify-between border-b border-[var(--border-strong)] pb-2">
              <div className="h-3.5 w-32 animate-pulse bg-[var(--bg-subtle)]" />
              <div className="h-3.5 w-20 animate-pulse bg-[var(--bg-subtle)]" />
            </div>
            {Array.from({ length: 3 }).map((__, rowIndex) => (
              <div
                key={rowIndex}
                className="flex items-center justify-between border-b border-[var(--border-subtle)] py-4"
              >
                <div className="space-y-1.5">
                  <div className="h-4 w-28 animate-pulse bg-[var(--bg-subtle)]" />
                  <div className="h-3 w-40 animate-pulse bg-[var(--bg-subtle)]" />
                </div>
                <div className="h-4 w-24 animate-pulse bg-[var(--bg-subtle)]" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
