export default function OnboardingLoading() {
  return (
    <div
      role="status"
      aria-label="Kurulum ekranı yükleniyor"
      className="mx-auto max-w-2xl space-y-6 py-4"
    >
      <div className="space-y-2 border-b border-[var(--border-subtle)] pb-6">
        <div className="h-3 w-36 animate-pulse bg-[var(--bg-subtle)]" />
        <div className="h-8 w-64 animate-pulse bg-[var(--bg-subtle)]" />
      </div>
      <div className="h-32 animate-pulse border border-[var(--border-subtle)] bg-[var(--bg-subtle)]" />
      <div className="h-40 animate-pulse border border-[var(--border-subtle)] bg-[var(--bg-subtle)]" />
      <div className="h-44 animate-pulse border border-[var(--border-subtle)] bg-[var(--bg-subtle)]" />
    </div>
  );
}
