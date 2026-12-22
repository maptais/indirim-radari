export default function OnboardingLoading() {
  return (
    <div
      role="status"
      aria-label="Kurulum ekranı yükleniyor"
      className="mx-auto max-w-2xl space-y-5 py-4"
    >
      <div className="h-8 w-64 animate-pulse rounded-lg bg-[var(--bg-subtle)]" />
      <div className="h-36 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
      <div className="h-44 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
      <div className="h-48 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
    </div>
  );
}
