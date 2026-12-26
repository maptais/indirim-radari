"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { useAccount } from "./AccountProvider";

function getProfileInitials(
  displayName: string | undefined,
  email: string | null | undefined
): string {
  const cleanName = displayName?.trim();
  if (cleanName) {
    const parts = cleanName.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0].charAt(0)}${parts[1].charAt(0)}`.toLocaleUpperCase(
        "tr-TR"
      );
    }
    return cleanName.slice(0, 2).toLocaleUpperCase("tr-TR");
  }
  if (email) {
    const local = email.split("@")[0]?.trim() ?? "";
    if (local.length >= 2) {
      return local.slice(0, 2).toLocaleUpperCase("tr-TR");
    }
    if (local.length === 1) {
      return local.toLocaleUpperCase("tr-TR");
    }
  }
  return "İR";
}

export function HeaderAccountActions() {
  const pathname = usePathname() || "/";
  const { session, isLoading } = useAccount();

  const isStatusActive =
    pathname === "/status" || pathname.startsWith("/status/");
  const isSavedActive =
    pathname === "/saved" || pathname.startsWith("/saved/");
  const isSettingsActive =
    pathname === "/settings" || pathname.startsWith("/settings/");
  const savedCount = session.savedProductIds.length;
  const initials = getProfileInitials(
    session.profile?.displayName,
    session.user?.email
  );

  return (
    <nav
      aria-label="Kullanıcı araçları"
      className="flex shrink-0 items-center gap-1.5 sm:gap-4 lg:gap-6"
    >
      <Link
        href="/status"
        aria-current={isStatusActive ? "page" : undefined}
        className={[
          "hidden items-center gap-1.5 text-[13px] leading-[18px] transition-colors duration-[120ms] ease-out lg:inline-flex",
          isStatusActive
            ? "text-[var(--text-primary)] underline underline-offset-4"
            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
        ].join(" ")}
      >
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 rounded-full bg-[var(--text-primary)]"
        />
        <span>Sistem Durumu</span>
      </Link>

      <Link
        href="/settings"
        aria-current={isSettingsActive ? "page" : undefined}
        className={[
          "hidden items-center gap-1.5 text-[13px] leading-[18px] transition-colors duration-[120ms] ease-out lg:inline-flex",
          isSettingsActive
            ? "text-[var(--text-primary)] underline underline-offset-4"
            : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
        ].join(" ")}
      >
        <span>Ayarlar</span>
      </Link>

      <Link
        href="/saved"
        aria-current={isSavedActive ? "page" : undefined}
        aria-label={
          session.authenticated
            ? `Kaydedilenler (${savedCount})`
            : "Kaydedilenler"
        }
        className={[
          "inline-flex h-9 items-center gap-1.5 px-1 text-[13px] leading-[18px] transition-colors duration-[120ms] ease-out",
          isSavedActive
            ? "text-[var(--text-primary)] underline underline-offset-4"
            : "text-[var(--text-primary)] hover:text-[var(--text-muted)]",
        ].join(" ")}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill={session.authenticated && savedCount > 0 ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-[18px] w-[18px] shrink-0"
        >
          <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />
        </svg>
        <span className="hidden tabular-nums sm:inline">Kaydedilenler</span>
        {session.authenticated ? (
          <span className="text-[12px] font-medium tabular-nums text-[var(--text-muted)] sm:text-[13px] sm:font-normal sm:text-[var(--text-primary)]">
            {savedCount}
          </span>
        ) : null}
      </Link>

      <ThemeToggle />

      {isLoading ? (
        <span
          aria-hidden="true"
          className="inline-block h-8 w-8 shrink-0 animate-pulse rounded-[2px] bg-[var(--bg-subtle)]"
        />
      ) : session.authenticated ? (
        <Link
          href="/settings#hesap"
          aria-label="Kullanıcı Profili ve Ayarlar"
          aria-current={isSettingsActive ? "page" : undefined}
          title={session.profile?.displayName || session.user?.email || "Hesabım"}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] bg-[var(--accent)] text-[12px] font-medium tracking-[0.08em] text-[var(--accent-on-solid)] transition-opacity duration-[120ms] hover:opacity-85"
        >
          {initials}
        </Link>
      ) : (
        <Link
          href="/login"
          className="inline-flex h-8 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 text-[12px] font-semibold tracking-[0.04em] text-[var(--text-primary)] transition-colors duration-[120ms] ease-out hover:border-[var(--border-strong)] sm:px-3"
        >
          <span className="sm:hidden">Giriş</span>
          <span className="hidden sm:inline">Giriş Yap</span>
        </Link>
      )}
    </nav>
  );
}
