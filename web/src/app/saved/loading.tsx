export default function SavedLoading() {
  return (
    <section aria-label="Kaydedilenler yükleniyor" className="space-y-6 pb-8">
      <div className="flex items-end justify-between border-b border-[var(--border-subtle)] pb-5">
        <div className="space-y-2">
          <div className="h-3 w-36 animate-pulse bg-[var(--bg-subtle)]" />
          <div className="h-8 w-52 animate-pulse bg-[var(--bg-subtle)]" />
        </div>
        <div className="h-9 w-36 animate-pulse bg-[var(--bg-subtle)]" />
      </div>
      <div className="h-20 w-full animate-pulse bg-[var(--bg-subtle)]" />
      <div className="grid grid-cols-2 gap-x-3 gap-y-8 sm:gap-x-6 sm:gap-y-10 lg:grid-cols-4 lg:gap-x-6 lg:gap-y-12">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div key={idx} className="space-y-2.5">
            <div className="aspect-[3/4] w-full animate-pulse bg-[var(--bg-subtle)]" />
            <div className="h-3 w-16 animate-pulse bg-[var(--bg-subtle)]" />
            <div className="h-4 w-4/5 animate-pulse bg-[var(--bg-subtle)]" />
            <div className="h-4 w-20 animate-pulse bg-[var(--bg-subtle)]" />
          </div>
        ))}
      </div>
    </section>
  );
}
