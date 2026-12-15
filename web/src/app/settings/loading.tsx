export default function SettingsLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Ayarlar yükleniyor"
      className="space-y-6"
    >
      <span className="sr-only">Ayarlar yükleniyor...</span>
      <div className="animate-pulse space-y-2">
        <div className="h-6 w-44 rounded-full bg-[var(--bg-subtle)]" />
        <div className="h-8 w-52 rounded-lg bg-[var(--bg-subtle)]" />
        <div className="h-4 w-80 max-w-full rounded bg-[var(--bg-subtle)]" />
      </div>

      <div className="h-24 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5" />
      <div className="h-28 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5" />

      <div className="space-y-4">
        <div className="h-44 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5" />
        <div className="h-48 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5" />
      </div>
    </div>
  );
}
