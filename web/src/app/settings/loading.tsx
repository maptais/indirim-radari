export default function SettingsLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Ayarlar yükleniyor"
      className="space-y-8"
    >
      <span className="sr-only">Ayarlar yükleniyor...</span>
      <div className="animate-pulse space-y-2 border-b border-[var(--border-subtle)] pb-6">
        <div className="h-3 w-44 bg-[var(--bg-subtle)]" />
        <div className="h-9 w-56 bg-[var(--bg-subtle)]" />
        <div className="h-4 w-80 max-w-full bg-[var(--bg-subtle)]" />
      </div>

      <div className="h-28 animate-pulse border border-[var(--border-subtle)] bg-[var(--bg-subtle)]" />
      <div className="h-24 animate-pulse border border-[var(--border-subtle)] bg-[var(--bg-subtle)]" />

      <div className="space-y-4">
        <div className="h-40 animate-pulse border border-[var(--border-subtle)] bg-[var(--bg-subtle)]" />
        <div className="h-44 animate-pulse border border-[var(--border-subtle)] bg-[var(--bg-subtle)]" />
      </div>
    </div>
  );
}
