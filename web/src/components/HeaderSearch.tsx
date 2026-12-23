"use client";

import { usePathname, useRouter } from "next/navigation";
import type { FormEvent } from "react";
import { useFeedSearch } from "@/components/catalog/FeedSearchContext";

export function HeaderSearch() {
  const pathname = usePathname();
  const router = useRouter();
  const { searchQuery, setSearchQuery } = useFeedSearch();

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pathname !== "/") {
      router.push("/");
    }
  };

  return (
    <form
      role="search"
      onSubmit={handleSubmit}
      className="hidden flex-1 max-w-md justify-center md:flex"
    >
      <label
        htmlFor="header-search-input"
        className="flex w-full items-center gap-2 border-b border-[var(--border-subtle)] pb-1 transition-colors duration-[120ms] ease-out focus-within:border-[var(--border-strong)]"
      >
        <span className="sr-only">Ürün Ara</span>
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-[18px] w-[18px] shrink-0 text-[var(--text-muted)]"
        >
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        <input
          id="header-search-input"
          type="search"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          placeholder="Ara: Zara, trençkot, sneaker..."
          maxLength={80}
          autoComplete="off"
          className="w-full border-0 bg-transparent p-0 text-[13px] leading-[18px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-0"
        />
        {searchQuery.length > 0 ? (
          <button
            type="button"
            onClick={() => setSearchQuery("")}
            aria-label="Aramayı temizle"
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center text-[var(--text-muted)] transition-colors duration-[120ms] hover:text-[var(--text-primary)]"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-3.5 w-3.5"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        ) : null}
      </label>
    </form>
  );
}
