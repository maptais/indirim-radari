import Link from "next/link";
import { HeaderAccountActions } from "@/components/account/HeaderAccountActions";
import { HeaderSearch } from "@/components/HeaderSearch";

export function AppHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] transition-colors duration-[120ms] ease-out">
      <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-3 px-4 sm:gap-6 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="font-editorial shrink-0 whitespace-nowrap text-[15px] font-bold uppercase tracking-[0.11em] text-[var(--text-primary)] transition-opacity duration-[120ms] hover:opacity-80 min-[400px]:text-[17px] sm:text-[20px] sm:tracking-[0.14em] lg:text-[22px]"
        >
          İNDİRİM RADARI
        </Link>

        <HeaderSearch />

        <HeaderAccountActions />
      </div>
    </header>
  );
}
