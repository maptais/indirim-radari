"use client";

import {
  BRAND_BY_SLUG,
  BRAND_GROUPS,
  CATALOG_GENDER_FILTERS,
  COMMON_CLOTHING_SIZES,
  COMMON_SHOE_SIZES,
  GENDER_LABELS,
  type BrandSlug,
  type CatalogGenderFilter,
} from "@/lib/brands";
import { countActiveFilters, hasActiveFilters } from "@/lib/catalog/sanitize";
import {
  CATALOG_SORT_LABELS,
  CATALOG_SORT_OPTIONS,
  type CatalogSortOption,
  type FeedFilters,
} from "@/lib/catalog/types";

interface CatalogFiltersBarProps {
  filters: FeedFilters;
  searchInput: string;
  onSearchChange: (value: string) => void;
  onFilterChange: (patch: Partial<FeedFilters>) => void;
  onResetFilters: () => void;
}

export function CatalogFiltersBar({
  filters,
  searchInput,
  onSearchChange,
  onFilterChange,
  onResetFilters,
}: CatalogFiltersBarProps) {
  const activeCount = countActiveFilters(filters);
  const showReset = hasActiveFilters(filters) || searchInput.trim() !== "";

  return (
    <section
      aria-label="Katalog filtreleri ve sıralama"
      className="space-y-3.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 sm:p-4"
    >
      {/* Üst satır: Arama kutusu */}
      <div className="relative flex items-center">
        <label htmlFor="catalog-search-input" className="sr-only">
          Ürün başlığında ara
        </label>
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="pointer-events-none absolute left-3.5 h-4 w-4 text-[var(--text-muted)]"
        >
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        <input
          id="catalog-search-input"
          type="search"
          value={searchInput}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder="Ürün, model veya kategori ara (örn. keten gömlek, sneaker)..."
          maxLength={80}
          autoComplete="off"
          className="min-h-[44px] w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] pl-10 pr-12 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
        />
        {searchInput.length > 0 && (
          <button
            type="button"
            onClick={() => onSearchChange("")}
            aria-label="Aramayı temizle"
            className="absolute right-1 inline-flex h-10 min-h-[44px] w-10 min-w-[44px] items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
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
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        )}
      </div>

      {/* Cinsiyet seçimi (tüm yetişkin kataloğu erişilebilir) */}
      <div
        role="group"
        aria-label="Cinsiyet filtresi"
        className="grid grid-cols-4 gap-1.5 rounded-xl bg-[var(--bg-elevated)] p-1"
      >
        {CATALOG_GENDER_FILTERS.map((gender: CatalogGenderFilter) => {
          const active = filters.gender === gender;
          return (
            <button
              key={gender}
              type="button"
              aria-pressed={active}
              onClick={() => onFilterChange({ gender })}
              className={[
                "min-h-[44px] rounded-lg px-2 py-2 text-xs font-semibold transition-colors sm:text-sm",
                active
                  ? "bg-[var(--accent)] text-[var(--accent-on-solid)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]",
              ].join(" ")}
            >
              {GENDER_LABELS[gender]}
            </button>
          );
        })}
      </div>

      {/* Marka, Beden ve Sıralama seçicileri */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <div className="space-y-1">
          <label
            htmlFor="catalog-brand-select"
            className="block text-xs font-medium text-[var(--text-secondary)]"
          >
            Marka
          </label>
          <select
            id="catalog-brand-select"
            value={filters.brand}
            onChange={(event) =>
              onFilterChange({ brand: event.target.value as BrandSlug | "" })
            }
            className="min-h-[44px] w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 text-sm text-[var(--text-primary)]"
          >
            <option value="">Tüm Markalar (20)</option>
            {BRAND_GROUPS.map((group) => (
              <optgroup key={group.id} label={group.label}>
                {group.brands.map((slug) => (
                  <option key={slug} value={slug}>
                    {BRAND_BY_SLUG[slug].name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="catalog-size-select"
            className="block text-xs font-medium text-[var(--text-secondary)]"
          >
            Stokta Olan Beden
          </label>
          <select
            id="catalog-size-select"
            value={filters.size}
            onChange={(event) => onFilterChange({ size: event.target.value })}
            className="min-h-[44px] w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 text-sm text-[var(--text-primary)]"
          >
            <option value="">Tüm Bedenler</option>
            <optgroup label="Giyim">
              {COMMON_CLOTHING_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </optgroup>
            <optgroup label="Ayakkabı (EU)">
              {COMMON_SHOE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </optgroup>
          </select>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="catalog-sort-select"
            className="block text-xs font-medium text-[var(--text-secondary)]"
          >
            Sıralama
          </label>
          <select
            id="catalog-sort-select"
            value={filters.sort}
            onChange={(event) =>
              onFilterChange({ sort: event.target.value as CatalogSortOption })
            }
            className="min-h-[44px] w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 text-sm text-[var(--text-primary)]"
          >
            {CATALOG_SORT_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {CATALOG_SORT_LABELS[option]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Hızlı geçişler ve yerel filtre sıfırlama */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={filters.onlyDiscounted}
            onClick={() =>
              onFilterChange({ onlyDiscounted: !filters.onlyDiscounted })
            }
            className={[
              "inline-flex min-h-[44px] items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors sm:text-sm",
              filters.onlyDiscounted
                ? "border-[var(--discount-border)] bg-[var(--discount-bg)] text-[var(--discount-text)]"
                : "border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
            ].join(" ")}
          >
            <span
              aria-hidden="true"
              className={[
                "h-2 w-2 rounded-full",
                filters.onlyDiscounted
                  ? "bg-[var(--discount-text)]"
                  : "bg-[var(--text-muted)]",
              ].join(" ")}
            />
            Yalnızca Gerçek İndirim
          </button>

          <button
            type="button"
            aria-pressed={filters.onlyCritical}
            onClick={() =>
              onFilterChange({ onlyCritical: !filters.onlyCritical })
            }
            className={[
              "inline-flex min-h-[44px] items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors sm:text-sm",
              filters.onlyCritical
                ? "border-[var(--critical-border)] bg-[var(--critical-bg)] text-[var(--critical-text)]"
                : "border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
            ].join(" ")}
          >
            <span
              aria-hidden="true"
              className={[
                "h-2 w-2 rounded-full",
                filters.onlyCritical
                  ? "bg-[var(--critical-text)]"
                  : "bg-[var(--text-muted)]",
              ].join(" ")}
            />
            Kritik Stok
          </button>
        </div>

        {showReset && (
          <button
            type="button"
            onClick={onResetFilters}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-transparent px-3.5 py-2 text-xs font-semibold text-[var(--accent-text)] transition-colors hover:bg-[var(--accent-soft)] sm:text-sm"
          >
            <span>
              Filtreleri Temizle{activeCount > 0 ? ` (${activeCount})` : ""}
            </span>
          </button>
        )}
      </div>
    </section>
  );
}
