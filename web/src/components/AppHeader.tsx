import Link from "next/link";
import { HeaderAccountActions } from "@/components/account/HeaderAccountActions";
import { BrandLogo } from "@/components/BrandLogo";
import { HeaderSearch } from "@/components/HeaderSearch";

export function AppHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] transition-colors duration-[120ms] ease-out">
      <div className="mx-auto flex h-13 max-w-[1440px] items-center justify-between gap-2.5 px-3.5 sm:h-16 sm:gap-6 sm:px-6 lg:px-8">
        <Link
          href="/"
          aria-label="İndirim Radarı — Ana Sayfa"
          className="shrink-0 transition-opacity duration-[120ms] hover:opacity-80"
        >
          <BrandLogo />
        </Link>

        <HeaderSearch />

        <HeaderAccountActions />
      </div>
    </header>
  );
}
