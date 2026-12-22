"use client";

import Link from "next/link";
import { useState } from "react";
import {
  formatProfileSummaryLabel,
  type UserProfile,
} from "@/lib/account/types";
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
import { hasActiveFilters } from "@/lib/catalog/sanitize";
import {
  CATALOG_CATEGORY_FILTERS,
  CATALOG_CATEGORY_LABELS,
  CATALOG_SORT_LABELS,
  CATALOG_SORT_OPTIONS,
  CATALOG_SUBCATEGORY_LABELS,
  CATALOG_SUBCATEGORY_OPTIONS,
  type CatalogCategoryFilter,
  type CatalogSortOption,
  type CatalogSubcategoryFilter,
  type FeedFilters,
} from "@/lib/catalog/types";

interface CatalogFiltersBarProps {
  filters: FeedFilters;
  searchInput: string;
  onSearchChange: (value: string) => void;
  onFilterChange: (patch: Partial<FeedFilters>) => void;
  onResetFilters: () => void;
  authenticated: boolean;
  profile: UserProfile | null;
  useProfileFilter: boolean;
  onToggleProfileFilter: () => void;
}

function countDrawerFilters(filters: FeedFilters): number {
  let count = 0;
  if (filters.gender !== "all") count += 1;
  if (filters.size !== "") count += 1;
  if (filters.onlyDiscounted) count += 1;
  if (filters.onlyCritical) count += 1;
  if (filters.sort !== "discount_desc") count += 1;
  return count;
}

export function CatalogFiltersBar({
  filters,
  searchInput,
  onSearchChange,
  onFilterChange,
  onResetFilters,
  authenticated,
  profile,
  useProfileFilter,
  onToggleProfileFilter,
}: CatalogFiltersBarProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);

  const activeCategory: CatalogCategoryFilter = filters.categoryType ?? "all";
  const activeSubCategory: CatalogSubcategoryFilter =
    activeCategory !== "all" ? (filters.subCategory ?? "all") : "all";
  const subCategoryOptions =
    activeCategory !== "all"
      ? CATALOG_SUBCATEGORY_OPTIONS[activeCategory]
      : null;
  const drawerFilterCount = countDrawerFilters(filters);
  const showReset = hasActiveFilters(filters) || searchInput.trim() !== "";
  const hasProfile = Boolean(authenticated && profile);
  const favoriteBrands = profile?.favoriteBrands ?? [];

  return (
    <section
      aria-label="Katalog filtreleri ve sıralama"
      className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 sm:p-4"
    >
      {/* 1. Satır: Arama çubuğu */}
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

      {/* 2. Satır: 4 Ana Kategori sekmesi + Marka hızlı seçici */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        {/* Ürün Türü / Ana Kategori hızlı seçimi */}
        <div
          role="group"
          aria-label="Ana kategori filtresi"
          className="grid grid-cols-4 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1"
        >
          {CATALOG_CATEGORY_FILTERS.map((cat) => {
            const active = activeCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  onFilterChange({
                    categoryType: cat === "all" ? undefined : cat,
                    subCategory: undefined,
                  })
                }
                className={[
                  "min-h-[40px] whitespace-nowrap rounded-lg px-1.5 py-1.5 text-[11px] font-semibold transition-colors min-[400px]:text-xs sm:px-2.5 sm:text-sm",
                  active
                    ? "bg-[var(--accent)] text-[var(--accent-on-solid)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]",
                ].join(" ")}
              >
                {CATALOG_CATEGORY_LABELS[cat]}
              </button>
            );
          })}
        </div>

        {/* Marka hızlı seçici */}
        <div>
          <label htmlFor="catalog-brand-select" className="sr-only">
            Marka seçin
          </label>
          <select
            id="catalog-brand-select"
            value={filters.brand}
            onChange={(event) =>
              onFilterChange({ brand: event.target.value as BrandSlug | "" })
            }
            className="min-h-[48px] w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3.5 text-sm text-[var(--text-primary)]"
          >
            <option value="">Tüm Markalar (20)</option>
            {favoriteBrands.length > 0 ? (
              <optgroup label="Favori Markalarım">
                {favoriteBrands.map((slug) => (
                  <option key={`fav-${slug}`} value={slug}>
                    ★ {BRAND_BY_SLUG[slug].name}
                  </option>
                ))}
              </optgroup>
            ) : null}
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
      </div>

      {/* 2.5. Satır: Dinamik alt kategori çipleri (Tümü seçiliyken gizli) */}
      {subCategoryOptions ? (
        <div
          role="group"
          aria-label={`${CATALOG_CATEGORY_LABELS[activeCategory]} alt kategori filtresi`}
          className="scrollbar-none -mx-0.5 flex items-center gap-1.5 overflow-x-auto px-0.5 py-0.5"
        >
          {subCategoryOptions.map((sub) => {
            const active = activeSubCategory === sub;
            return (
              <button
                key={sub}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  onFilterChange({
                    subCategory: sub === "all" ? undefined : sub,
                  })
                }
                className={[
                  "inline-flex min-h-[34px] shrink-0 items-center whitespace-nowrap rounded-full border px-3 py-1 text-xs transition-colors",
                  active
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent-text)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
                ].join(" ")}
              >
                {CATALOG_SUBCATEGORY_LABELS[sub]}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* 3. Satır: Kompakt Profilime Göre etiketi + "Filtreler" çekmece düğmesi */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div className="flex flex-wrap items-center gap-2">
          {hasProfile && profile ? (
            <>
              <button
                type="button"
                aria-pressed={useProfileFilter}
                onClick={onToggleProfileFilter}
                className={[
                  "inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors",
                  useProfileFilter
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
                ].join(" ")}
              >
                <span
                  aria-hidden="true"
                  className={[
                    "h-1.5 w-1.5 rounded-full",
                    useProfileFilter
                      ? "bg-[var(--accent)]"
                      : "bg-[var(--text-muted)]",
                  ].join(" ")}
                />
                <span>
                  Profilime Göre: {useProfileFilter ? "Açık" : "Kapalı"}
                </span>
              </button>
              {useProfileFilter ? (
                <span className="hidden text-[11px] text-[var(--text-muted)] sm:inline">
                  {formatProfileSummaryLabel(profile)}
                </span>
              ) : null}
            </>
          ) : (
            <Link
              href="/login"
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
            >
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
              />
              Bedenine göre kişiselleştir
            </Link>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {showReset ? (
            <button
              type="button"
              onClick={onResetFilters}
              className="inline-flex min-h-[36px] items-center rounded-full border border-[var(--border-strong)] bg-transparent px-3 py-1 text-xs font-semibold text-[var(--accent-text)] transition-colors hover:bg-[var(--accent-soft)]"
            >
              Filtreleri Temizle
            </button>
          ) : null}

          <button
            type="button"
            aria-expanded={drawerOpen}
            aria-controls="catalog-advanced-filters"
            onClick={() => setDrawerOpen((prev) => !prev)}
            className={[
              "inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3.5 py-1 text-xs font-semibold transition-colors",
              drawerOpen || drawerFilterCount > 0
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                : "border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]",
            ].join(" ")}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-3.5 w-3.5"
            >
              <line x1="4" x2="20" y1="6" y2="6" />
              <line x1="7" x2="17" y1="12" y2="12" />
              <line x1="10" x2="14" y1="18" y2="18" />
            </svg>
            <span>
              Filtreler{drawerFilterCount > 0 ? ` (${drawerFilterCount})` : ""}
            </span>
          </button>
        </div>
      </div>

      {/* Kompakt "Filtreler" Açılır Çekmecesi (Sıralama / İndirim / Cinsiyet & Beden geçersiz kılma) */}
      {drawerOpen ? (
        <div
          id="catalog-advanced-filters"
          className="space-y-3.5 border-t border-[var(--border-subtle)] pt-3.5"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {/* Sıralama */}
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
                  onFilterChange({
                    sort: event.target.value as CatalogSortOption,
                  })
                }
                className="min-h-[44px] w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 text-sm text-[var(--text-primary)]"
              >
                {CATALOG_SORT_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {CATALOG_SORT_LABELS[option]}
                  </option>
                ))}
              </select>
            </div>

            {/* Cinsiyet geçersiz kılma */}
            <div className="space-y-1">
              <label
                htmlFor="catalog-gender-override"
                className="block text-xs font-medium text-[var(--text-secondary)]"
              >
                Cinsiyet {hasProfile && useProfileFilter ? "(Profili Geçersiz Kıl)" : ""}
              </label>
              <select
                id="catalog-gender-override"
                value={filters.gender}
                onChange={(event) =>
                  onFilterChange({
                    gender: event.target.value as CatalogGenderFilter,
                  })
                }
                className="min-h-[44px] w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 text-sm text-[var(--text-primary)]"
              >
                {CATALOG_GENDER_FILTERS.map((gender) => (
                  <option key={gender} value={gender}>
                    {gender === "all"
                      ? hasProfile && useProfileFilter
                        ? "Profil Tercihim"
                        : "Tüm Yetişkinler"
                      : GENDER_LABELS[gender]}
                  </option>
                ))}
              </select>
            </div>

            {/* Beden geçersiz kılma */}
            <div className="space-y-1">
              <label
                htmlFor="catalog-size-select"
                className="block text-xs font-medium text-[var(--text-secondary)]"
              >
                Beden {hasProfile && useProfileFilter ? "(Profili Geçersiz Kıl)" : ""}
              </label>
              <select
                id="catalog-size-select"
                value={filters.size}
                onChange={(event) =>
                  onFilterChange({ size: event.target.value })
                }
                className="min-h-[44px] w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 text-sm text-[var(--text-primary)]"
              >
                <option value="">
                  {hasProfile && useProfileFilter
                    ? "Profil Bedenlerim"
                    : "Tüm Bedenler"}
                </option>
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
          </div>

          {/* İndirim ve Kritik Stok hızlı geçişleri */}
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
                  : "border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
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
                  : "border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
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
        </div>
      ) : null}
    </section>
  );
}
