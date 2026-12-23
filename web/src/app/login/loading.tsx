export default function LoginLoading() {
  return (
    <div
      role="status"
      aria-label="Giriş sayfası yükleniyor"
      className="mx-auto max-w-md space-y-6 py-8"
    >
      <div className="space-y-2 border-b border-[var(--border-subtle)] pb-6">
        <div className="h-3 w-32 animate-pulse bg-[var(--bg-subtle)]" />
        <div className="h-8 w-44 animate-pulse bg-[var(--bg-subtle)]" />
      </div>
      <div className="space-y-5 border border-[var(--border-subtle)] p-6">
        <div className="h-11 w-full animate-pulse bg-[var(--bg-subtle)]" />
        <div className="h-11 w-full animate-pulse bg-[var(--bg-subtle)]" />
        <div className="h-12 w-full animate-pulse bg-[var(--bg-subtle)]" />
      </div>
    </div>
  );
}
