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
    shortLabel: "İndirimler",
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
  const strokeWidth = active ? 2.2 : 1.85;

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
        className="h-5 w-5 shrink-0"
      >
        <path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82Z" />
        <circle cx="7" cy="7" r="1.5" fill="currentColor" stroke="none" />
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
        className="h-5 w-5 shrink-0"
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
      className="h-5 w-5 shrink-0"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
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
      className="safe-bottom-nav fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/95 backdrop-blur-md"
    >
      <div className="mx-auto grid max-w-5xl grid-cols-3 gap-1 px-2 py-1.5">
        {NAV_ITEMS.map((item) => {
          const active = isRouteActive(pathname, item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              prefetch={true}
              aria-current={active ? "page" : undefined}
              className={[
                "group relative flex min-h-[48px] min-w-[44px] flex-col items-center justify-center gap-1 rounded-xl px-2 py-1.5 text-xs font-medium transition-colors",
                active
                  ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]",
              ].join(" ")}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute top-0.5 h-0.5 w-8 rounded-full bg-[var(--accent)]"
                />
              )}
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
