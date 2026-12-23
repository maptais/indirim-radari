"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

interface NavItem {
  readonly href: "/" | "/status" | "/settings";
  readonly label: string;
  readonly shortLabel: string;
  readonly icon: "feed" | "status" | "settings";
}

const NAV_ITEMS: readonly NavItem[] = [
  {
    href: "/",
    label: "İndirim Akışı",
    shortLabel: "Akış",
    icon: "feed",
  },
  {
    href: "/status",
    label: "Sistem Durumu",
    shortLabel: "Durum",
    icon: "status",
  },
  {
    href: "/settings",
    label: "Ayarlar",
    shortLabel: "Ayarlar",
    icon: "settings",
  },
];

function NavIcon({
  name,
  active,
}: {
  name: NavItem["icon"];
  active: boolean;
}) {
  const strokeWidth = active ? 2 : 1.6;

  if (name === "feed") {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-[18px] w-[18px] shrink-0"
      >
        <rect x="3" y="3" width="7" height="9" />
        <rect x="14" y="3" width="7" height="5" />
        <rect x="14" y="12" width="7" height="9" />
        <rect x="3" y="16" width="7" height="5" />
      </svg>
    );
  }

  if (name === "status") {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-[18px] w-[18px] shrink-0"
      >
        <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />
      </svg>
    );
  }

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-[18px] w-[18px] shrink-0"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </svg>
  );
}

function isRouteActive(pathname: string, href: NavItem["href"]): boolean {
  if (href === "/") {
    return pathname === "/";
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function BottomNav() {
  const pathname = usePathname() || "/";

  return (
    <nav
      aria-label="Ana gezinme"
      className="safe-bottom-nav fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border-subtle)] bg-[var(--bg-base)] lg:hidden"
    >
      <div className="mx-auto grid max-w-5xl grid-cols-3">
        {NAV_ITEMS.map((item) => {
          const active = isRouteActive(pathname, item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              prefetch={true}
              aria-current={active ? "page" : undefined}
              className={[
                "group relative flex min-h-[48px] min-w-[44px] flex-col items-center justify-center gap-1 px-2 py-2 text-[11px] font-medium tracking-[0.04em] transition-colors duration-[120ms] ease-out",
                active
                  ? "text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
              ].join(" ")}
            >
              {active ? (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-4 top-0 h-[2px] bg-[var(--border-strong)]"
                />
              ) : null}
              <NavIcon name={item.icon} active={active} />
              <span className="max-w-full truncate leading-tight sm:hidden">
                {item.shortLabel}
              </span>
              <span className="hidden max-w-full truncate leading-tight sm:inline">
                {item.label}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
