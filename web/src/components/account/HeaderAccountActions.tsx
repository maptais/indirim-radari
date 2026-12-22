"use client";

import Link from "next/link";
import { useAccount } from "./AccountProvider";

function getCompactProfileLabel(
  displayName: string | undefined,
  email: string | null | undefined
): string {
  const cleanName = displayName?.trim();
  if (cleanName) {
    return cleanName.split(/\s+/)[0].slice(0, 14);
  }
  if (email) {
    const local = email.split("@")[0] ?? "Hesabım";
    return local.slice(0, 14);
  }
  return "Hesabım";
}

export function HeaderAccountActions() {
  const { session, isLoading } = useAccount();

  if (isLoading) {
    return (
      <div
        aria-hidden="true"
        className="h-9 w-24 animate-pulse rounded-xl bg-[var(--bg-subtle)]"
      />
    );
  }

  if (!session.authenticated) {
    return (
      <div className="flex items-center gap-2">
        <Link
          href="/login"
          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)] sm:text-sm"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-4 w-4"
          >
            <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
            <circle cx="12" cy="7" r="4" />
          </svg>
          <span>Giriş Yap</span>
        </Link>
      </div>
    );
  }

  const label = getCompactProfileLabel(
    session.profile?.displayName,
    session.user?.email
  );
  const savedCount = session.savedProductIds.length;

  return (
    <div className="flex items-center gap-1.5 sm:gap-2">
      <Link
        href="/?view=saved"
        aria-label={`Kaydedilen ürünler (${savedCount})`}
        className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)] sm:px-3"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill={savedCount > 0 ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-4 w-4 text-[var(--accent-text)]"
        >
          <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />
        </svg>
        <span className="hidden sm:inline">Kaydedilenler</span>
        <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] leading-none text-[var(--accent-text)]">
          {savedCount}
        </span>
      </Link>

      <Link
        href="/settings#hesap"
        aria-label="Hesap ve profil tercihleri"
        className="inline-flex min-h-[44px] max-w-[140px] items-center gap-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 text-xs font-semibold text-[var(--accent-text)] transition-colors hover:border-[var(--accent)]"
      >
        <span
          aria-hidden="true"
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[11px] font-bold text-[var(--accent-on-solid)]"
        >
          {label.charAt(0).toUpperCase()}
        </span>
        <span className="truncate">{label}</span>
      </Link>
    </div>
  );
}
