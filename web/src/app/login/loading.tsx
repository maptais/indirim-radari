export default function LoginLoading() {
  return (
    <div
      role="status"
      aria-label="Giriş sayfası yükleniyor"
      className="mx-auto max-w-md space-y-5 py-6"
    >
      <div className="mx-auto h-7 w-48 animate-pulse rounded-lg bg-[var(--bg-subtle)]" />
      <div className="space-y-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
        <div className="h-11 w-full animate-pulse rounded-xl bg-[var(--bg-subtle)]" />
        <div className="h-11 w-full animate-pulse rounded-xl bg-[var(--bg-subtle)]" />
        <div className="h-12 w-full animate-pulse rounded-xl bg-[var(--bg-subtle)]" />
      </div>
    </div>
  );
}
