"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  formatProfileSummaryLabel,
  type UserProfile,
} from "@/lib/account/types";
import {
  BRAND_BY_SLUG,
  CATALOG_GENDER_FILTERS,
  COMMON_CLOTHING_SIZES,
  COMMON_SHOE_SIZES,
  ENABLED_BRAND_GROUPS,
  ENABLED_BRAND_SET,
  GENDER_LABELS,
  PANTS_WAIST_EU_SIZES,
  type BrandSlug,
  type CatalogGenderFilter,
} from "@/lib/brands";
import { hasActiveFilters } from "@/lib/catalog/sanitize";
import {
  CATALOG_CATEGORY_FILTERS,
  CATALOG_CATEGORY_LABELS,
  CATALOG_MIN_DISCOUNT_PRESETS,
  CATALOG_SORT_LABELS,
  CATALOG_SORT_OPTIONS,
  CATALOG_SUBCATEGORY_LABELS,
  CATALOG_SUBCATEGORY_OPTIONS,
  MAX_CATALOG_PRICE,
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

const PRICE_PRESETS: ReadonlyArray<{
  label: string;
  minPrice?: number;
  maxPrice?: number;
}> = [
  { label: "₺500 altı", maxPrice: 500 },
  { label: "₺500–1.500", minPrice: 500, maxPrice: 1500 },
  { label: "₺1.500–3.000", minPrice: 1500, maxPrice: 3000 },
  { label: "₺3.000+", minPrice: 3000 },
];

function getSelectedBrands(filters: FeedFilters): BrandSlug[] {
  if (filters.brands && filters.brands.length > 0) {
    return filters.brands;
  }
  return filters.brand ? [filters.brand] : [];
}

function getSelectedSizes(filters: FeedFilters): string[] {
  if (filters.sizes && filters.sizes.length > 0) {
    return filters.sizes;
  }
  return filters.size ? [filters.size] : [];
}

function buildBrandPatch(nextBrands: BrandSlug[]): Partial<FeedFilters> {
  if (nextBrands.length === 0) {
    return { brand: "", brands: undefined };
  }
  if (nextBrands.length === 1) {
    return { brand: nextBrands[0], brands: undefined };
  }
  return { brand: "", brands: nextBrands };
}

function buildSizePatch(nextSizes: string[]): Partial<FeedFilters> {
  if (nextSizes.length === 0) {
    return { size: "", sizes: undefined };
  }
  if (nextSizes.length === 1) {
    return { size: nextSizes[0], sizes: undefined };
  }
  return { size: "", sizes: nextSizes };
}

function countDrawerFilters(filters: FeedFilters): number {
  let count = 0;
  if (filters.gender !== "all") count += 1;
  const brandCount = getSelectedBrands(filters).length;
  if (brandCount > 0) count += 1;
  const sizeCount = getSelectedSizes(filters).length;
  if (sizeCount > 0) count += 1;
  if (filters.minPrice !== undefined || filters.maxPrice !== undefined) {
    count += 1;
  }
  if (filters.minDiscount !== undefined) count += 1;
  if (filters.onlyDiscounted) count += 1;
  if (filters.onlyCritical) count += 1;
  return count;
}

function formatPriceRangeLabel(minPrice?: number, maxPrice?: number): string {
  const fmt = (n: number) => new Intl.NumberFormat("tr-TR").format(n);
  if (minPrice !== undefined && maxPrice !== undefined) {
    return `₺${fmt(minPrice)} – ₺${fmt(maxPrice)}`;
  }
  if (minPrice !== undefined) {
    return `₺${fmt(minPrice)}+`;
  }
  if (maxPrice !== undefined) {
    return `₺${fmt(maxPrice)} altı`;
  }
  return "";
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
  const [minPriceDraft, setMinPriceDraft] = useState(
    filters.minPrice !== undefined ? String(filters.minPrice) : ""
  );
  const [maxPriceDraft, setMaxPriceDraft] = useState(
    filters.maxPrice !== undefined ? String(filters.maxPrice) : ""
  );
  const [showAllSizes, setShowAllSizes] = useState(false);

  const activeCategory: CatalogCategoryFilter = filters.categoryType ?? "all";
  const activeSubCategory: CatalogSubcategoryFilter =
    activeCategory !== "all" ? (filters.subCategory ?? "all") : "all";
  const subCategoryOptions =
    activeCategory !== "all"
      ? CATALOG_SUBCATEGORY_OPTIONS[activeCategory]
      : null;

  const selectedBrands = getSelectedBrands(filters);
  const selectedSizes = getSelectedSizes(filters);
  const drawerFilterCount = countDrawerFilters(filters);
  const showReset = hasActiveFilters(filters) || searchInput.trim() !== "";
  const hasProfile = Boolean(authenticated && profile);
  const enabledFavoriteBrands = (profile?.favoriteBrands ?? []).filter((slug) =>
    ENABLED_BRAND_SET.has(slug)
  );

  const openDrawer = () => {
    setMinPriceDraft(
      filters.minPrice !== undefined ? String(filters.minPrice) : ""
    );
    setMaxPriceDraft(
      filters.maxPrice !== undefined ? String(filters.maxPrice) : ""
    );
    setDrawerOpen(true);
  };

  useEffect(() => {
    if (!drawerOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDrawerOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [drawerOpen]);

  const toggleBrandSelection = (slug: BrandSlug) => {
    const next = selectedBrands.includes(slug)
      ? selectedBrands.filter((item) => item !== slug)
      : [...selectedBrands, slug];
    onFilterChange(buildBrandPatch(next));
  };

  const toggleSizeSelection = (size: string) => {
    const next = selectedSizes.includes(size)
      ? selectedSizes.filter((item) => item !== size)
      : [...selectedSizes, size];
    onFilterChange(buildSizePatch(next));
  };

  const applyPriceDrafts = (nextMinRaw: string, nextMaxRaw: string) => {
    const parseDraft = (raw: string): number | undefined => {
      const cleaned = raw.replace(/[^\d]/g, "");
      if (!cleaned) return undefined;
      const num = Number.parseInt(cleaned, 10);
      if (!Number.isFinite(num) || num <= 0) return undefined;
      return Math.min(num, MAX_CATALOG_PRICE);
    };
    let minPrice = parseDraft(nextMinRaw);
    let maxPrice = parseDraft(nextMaxRaw);
    if (
      minPrice !== undefined &&
      maxPrice !== undefined &&
      minPrice > maxPrice
    ) {
      [minPrice, maxPrice] = [maxPrice, minPrice];
    }
    onFilterChange({ minPrice, maxPrice });
  };

  // Aktif filtre rozetleri (hızlı kaldırma için)
  const activeChips: Array<{ id: string; label: string; onRemove: () => void }> =
    [];
  if (filters.gender !== "all") {
    activeChips.push({
      id: `gender-${filters.gender}`,
      label: GENDER_LABELS[filters.gender],
      onRemove: () => onFilterChange({ gender: "all" }),
    });
  }
  for (const slug of selectedBrands) {
    activeChips.push({
      id: `brand-${slug}`,
      label: BRAND_BY_SLUG[slug].name,
      onRemove: () => toggleBrandSelection(slug),
    });
  }
  for (const sz of selectedSizes) {
    activeChips.push({
      id: `size-${sz}`,
      label: `Beden: ${sz}`,
      onRemove: () => toggleSizeSelection(sz),
    });
  }
  if (filters.minPrice !== undefined || filters.maxPrice !== undefined) {
    activeChips.push({
      id: "price-range",
      label: formatPriceRangeLabel(filters.minPrice, filters.maxPrice),
      onRemove: () =>
        onFilterChange({ minPrice: undefined, maxPrice: undefined }),
    });
  }
  if (filters.minDiscount !== undefined) {
    activeChips.push({
      id: `discount-${filters.minDiscount}`,
      label: `-%${filters.minDiscount}+`,
      onRemove: () => onFilterChange({ minDiscount: undefined }),
    });
  }
  if (filters.onlyDiscounted) {
    activeChips.push({
      id: "only-discounted",
      label: "Ekstra Fiyat Düşüşü",
      onRemove: () => onFilterChange({ onlyDiscounted: false }),
    });
  }
  if (filters.onlyCritical) {
    activeChips.push({
      id: "only-critical",
      label: "Son Adet",
      onRemove: () => onFilterChange({ onlyCritical: false }),
    });
  }

  return (
    <section
      aria-label="Kategori ve Filtreler"
      className="flex flex-col gap-2 pb-1.5 sm:gap-3.5 sm:pb-4"
    >
      {/* Mobil Kompakt 1. Satır: Arama + Filtrele Düğmesi Tek Satırda */}
      <div className="flex items-center gap-2 md:hidden">
        <label
          htmlFor="mobile-catalog-search-input"
          className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 transition-colors duration-[120ms] focus-within:border-[var(--border-strong)] focus-within:bg-[var(--bg-base)]"
        >
          <span className="sr-only">Ürün başlığında ara</span>
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            id="mobile-catalog-search-input"
            type="search"
            value={searchInput}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Ara: Zara, trençkot, sneaker..."
            maxLength={80}
            autoComplete="off"
            className="w-full min-w-0 border-0 bg-transparent p-0 text-[13px] leading-[18px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-0"
          />
          {searchInput.length > 0 ? (
            <button
              type="button"
              onClick={() => onSearchChange("")}
              aria-label="Aramayı temizle"
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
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

        <button
          type="button"
          aria-expanded={drawerOpen}
          aria-controls="catalog-filter-drawer"
          onClick={openDrawer}
          className={[
            "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[2px] border px-3 text-[12px] font-semibold tracking-[0.03em] transition-colors duration-[120ms] ease-out",
            drawerFilterCount > 0
              ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
          ].join(" ")}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-3.5 w-3.5 shrink-0"
          >
            <line x1="4" x2="20" y1="6" y2="6" />
            <circle cx="9" cy="6" r="2" fill="currentColor" />
            <line x1="4" x2="20" y1="12" y2="12" />
            <circle cx="15" cy="12" r="2" fill="currentColor" />
            <line x1="4" x2="20" y1="18" y2="18" />
            <circle cx="11" cy="18" r="2" fill="currentColor" />
          </svg>
          <span>
            Filtrele{drawerFilterCount > 0 ? ` (${drawerFilterCount})` : ""}
          </span>
        </button>
      </div>

      {/* Ana Kategori Sekmeleri + Masaüstü Filtrele & Sırala */}
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)]">
        <div
          role="tablist"
          aria-label="Ana kategoriler"
          className="scrollbar-none flex min-w-0 items-center gap-4 overflow-x-auto sm:gap-6"
        >
          {CATALOG_CATEGORY_FILTERS.map((cat) => {
            const active = activeCategory === cat;
            return (
              <button
                key={cat}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() =>
                  onFilterChange({
                    categoryType: cat === "all" ? undefined : cat,
                    subCategory: undefined,
                  })
                }
                className={[
                  "shrink-0 whitespace-nowrap border-b-2 pb-2 text-[13px] font-medium leading-5 transition-colors duration-[120ms] ease-out sm:pb-2.5 sm:text-[14px]",
                  active
                    ? "border-[var(--border-strong)] text-[var(--text-primary)]"
                    : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                ].join(" ")}
              >
                {CATALOG_CATEGORY_LABELS[cat]}
              </button>
            );
          })}
        </div>

        <div className="hidden items-center gap-3 pb-2 md:flex sm:gap-4">
          <button
            type="button"
            aria-expanded={drawerOpen}
            aria-controls="catalog-filter-drawer"
            onClick={openDrawer}
            className={[
              "inline-flex items-center gap-1.5 rounded-[2px] border px-3 py-1.5 text-[12px] font-semibold tracking-[0.04em] transition-colors duration-[120ms] ease-out",
              drawerFilterCount > 0
                ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
            ].join(" ")}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-3.5 w-3.5 shrink-0"
            >
              <line x1="4" x2="20" y1="6" y2="6" />
              <circle cx="9" cy="6" r="2" fill="currentColor" />
              <line x1="4" x2="20" y1="12" y2="12" />
              <circle cx="15" cy="12" r="2" fill="currentColor" />
              <line x1="4" x2="20" y1="18" y2="18" />
              <circle cx="11" cy="18" r="2" fill="currentColor" />
            </svg>
            <span>
              Filtrele &amp; Sırala
              {drawerFilterCount > 0 ? ` (${drawerFilterCount})` : ""}
            </span>
          </button>

          <label
            htmlFor="catalog-sort-inline"
            className="inline-flex items-center"
          >
            <span className="sr-only">Sıralama</span>
            <select
              id="catalog-sort-inline"
              value={filters.sort}
              onChange={(event) =>
                onFilterChange({
                  sort: event.target.value as CatalogSortOption,
                })
              }
              className="cursor-pointer border-0 border-b border-transparent bg-transparent py-1 pl-0 pr-5 text-[13px] font-medium leading-[18px] text-[var(--text-primary)] transition-colors duration-[120ms] hover:border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none focus:ring-0"
            >
              {CATALOG_SORT_OPTIONS.map((option) => (
                <option
                  key={option}
                  value={option}
                  className="bg-[var(--bg-base)] text-[var(--text-primary)]"
                >
                  {CATALOG_SORT_LABELS[option]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {/* Alt Kategori Şeridi (seçiliyse) veya Masaüstü/Profil Kısayolu + Hızlı Marka Seçici */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        {subCategoryOptions ? (
          <nav
            aria-label={`${CATALOG_CATEGORY_LABELS[activeCategory]} alt kategorileri`}
            className="scrollbar-none flex min-w-0 flex-1 items-center gap-4 overflow-x-auto py-0.5 sm:gap-5"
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
                    "shrink-0 whitespace-nowrap text-[13px] leading-[18px] transition-colors duration-[120ms] ease-out",
                    active
                      ? "font-medium text-[var(--text-primary)] underline underline-offset-4"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                  ].join(" ")}
                >
                  {sub === "all" ? "Hepsi" : CATALOG_SUBCATEGORY_LABELS[sub]}
                </button>
              );
            })}
          </nav>
        ) : hasProfile && profile ? (
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              aria-pressed={useProfileFilter}
              onClick={onToggleProfileFilter}
              className={[
                "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[12px] leading-[18px] transition-colors duration-[120ms] sm:text-[13px]",
                useProfileFilter
                  ? "font-medium text-[var(--text-primary)] underline underline-offset-4"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
              ].join(" ")}
            >
              <span
                aria-hidden="true"
                className={[
                  "h-1.5 w-1.5 rounded-full",
                  useProfileFilter
                    ? "bg-[var(--text-primary)]"
                    : "bg-[var(--text-muted)]",
                ].join(" ")}
              />
              <span>
                Profilime Göre: {useProfileFilter ? "Açık" : "Kapalı"}
              </span>
            </button>
            {useProfileFilter ? (
              <span className="hidden text-[12px] text-[var(--text-muted)] sm:inline">
                {formatProfileSummaryLabel(profile)}
              </span>
            ) : null}
          </div>
        ) : (
          <Link
            href="/login"
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[12px] leading-[18px] text-[var(--text-muted)] transition-colors duration-[120ms] hover:text-[var(--text-primary)] sm:text-[13px]"
          >
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--text-muted)]"
            />
            <span>Bedenine göre kişiselleştir</span>
          </Link>
        )}

        <div className="flex shrink-0 items-center gap-3 sm:gap-4">
          {showReset ? (
            <button
              type="button"
              onClick={onResetFilters}
              className="whitespace-nowrap text-[12px] font-medium text-[var(--text-muted)] underline underline-offset-4 transition-colors duration-[120ms] hover:text-[var(--text-primary)]"
            >
              Temizle
            </button>
          ) : null}

          <label
            htmlFor="catalog-brand-select"
            className="hidden items-center sm:inline-flex"
          >
            <span className="sr-only">Marka Filtresi</span>
            <select
              id="catalog-brand-select"
              value={selectedBrands.length === 1 ? selectedBrands[0] : ""}
              onChange={(event) => {
                const value = event.target.value as BrandSlug | "";
                onFilterChange(
                  value
                    ? { brand: value, brands: undefined }
                    : { brand: "", brands: undefined }
                );
              }}
              className="cursor-pointer border-0 border-b border-transparent bg-transparent py-1 pl-0 pr-5 text-[13px] leading-[18px] text-[var(--text-primary)] transition-colors duration-[120ms] hover:border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none focus:ring-0"
            >
              <option
                value=""
                className="bg-[var(--bg-base)] text-[var(--text-primary)]"
              >
                {selectedBrands.length > 1
                  ? `Marka: ${selectedBrands.length} seçili`
                  : "Marka: Tümü"}
              </option>
              {enabledFavoriteBrands.length > 0 ? (
                <optgroup
                  label="Favori Markalarım"
                  className="bg-[var(--bg-base)] text-[var(--text-primary)]"
                >
                  {enabledFavoriteBrands.map((slug) => (
                    <option
                      key={`fav-${slug}`}
                      value={slug}
                      className="bg-[var(--bg-base)] text-[var(--text-primary)]"
                    >
                      Marka: ★ {BRAND_BY_SLUG[slug].name}
                    </option>
                  ))}
                </optgroup>
              ) : null}
              {ENABLED_BRAND_GROUPS.map((group) => (
                <optgroup
                  key={group.id}
                  label={group.label}
                  className="bg-[var(--bg-base)] text-[var(--text-primary)]"
                >
                  {group.brands.map((slug) => (
                    <option
                      key={slug}
                      value={slug}
                      className="bg-[var(--bg-base)] text-[var(--text-primary)]"
                    >
                      Marka: {BRAND_BY_SLUG[slug].name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        </div>
      </div>

      {/* Aktif Filtre Rozetleri (Tek Dokunuşla Kaldırma) */}
      {activeChips.length > 0 ? (
        <div
          aria-label="Aktif filtreler"
          className="flex flex-wrap items-center gap-1.5 pt-0.5"
        >
          {activeChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={chip.onRemove}
              aria-label={`${chip.label} filtresini kaldır`}
              className="inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] transition-colors duration-[120ms] hover:border-[var(--border-strong)]"
            >
              <span>{chip.label}</span>
              <span aria-hidden="true" className="text-[var(--text-muted)]">
                ×
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {/* Minimalist "Filtrele & Sırala" Sağ Çekmecesi */}
      {drawerOpen ? (
        <div
          id="catalog-filter-drawer"
          role="dialog"
          aria-modal="true"
          aria-labelledby="filter-drawer-title"
          className="fixed inset-0 z-50 flex justify-end"
        >
          {/* Kapatma arka planı */}
          <button
            type="button"
            aria-label="Filtre panelini kapat"
            onClick={() => setDrawerOpen(false)}
            className="fixed inset-0 bg-black/45 transition-opacity"
          />

          {/* Çekmece gövdesi */}
          <div className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)]">
            <div className="flex h-15 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 sm:px-6">
              <h2
                id="filter-drawer-title"
                className="font-editorial text-[14px] font-semibold uppercase tracking-[0.12em] text-[var(--text-primary)]"
              >
                Filtrele &amp; Sırala
              </h2>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Kapat"
                className="inline-flex h-9 w-9 items-center justify-center rounded-[2px] text-[var(--text-primary)] transition-colors duration-[120ms] hover:bg-[var(--bg-subtle)]"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="h-4 w-4"
                >
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5 sm:px-6">
              {/* Sıralama */}
              <div className="space-y-2.5">
                <label
                  htmlFor="drawer-sort-select"
                  className="block text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]"
                >
                  Sıralama
                </label>
                <select
                  id="drawer-sort-select"
                  value={filters.sort}
                  onChange={(event) =>
                    onFilterChange({
                      sort: event.target.value as CatalogSortOption,
                    })
                  }
                  className="h-10 w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 text-[13px] text-[var(--text-primary)] transition-colors focus:border-[var(--border-strong)] focus:outline-none"
                >
                  {CATALOG_SORT_OPTIONS.map((option) => (
                    <option
                      key={option}
                      value={option}
                      className="bg-[var(--bg-base)] text-[var(--text-primary)]"
                    >
                      {CATALOG_SORT_LABELS[option]}
                    </option>
                  ))}
                </select>
              </div>

              {/* Profil Filtresi */}
              {hasProfile && profile ? (
                <div className="space-y-2 border-t border-[var(--border-subtle)] pt-5">
                  <span className="block text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                    Kişisel Profil
                  </span>
                  <button
                    type="button"
                    aria-pressed={useProfileFilter}
                    onClick={onToggleProfileFilter}
                    className={[
                      "flex w-full items-center justify-between rounded-[2px] border px-3.5 py-2.5 text-left text-[13px] font-medium transition-colors duration-[120ms]",
                      useProfileFilter
                        ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
                    ].join(" ")}
                  >
                    <span>
                      Profilime Göre: {useProfileFilter ? "Açık" : "Kapalı"}
                    </span>
                    <span className="text-[11px] font-semibold opacity-80">
                      {useProfileFilter ? "Aktif" : "Pasif"}
                    </span>
                  </button>
                  <p className="text-[12px] text-[var(--text-muted)]">
                    {formatProfileSummaryLabel(profile)}
                  </p>
                </div>
              ) : null}

              {/* Fiyat Aralığı (₺) */}
              <div className="space-y-3 border-t border-[var(--border-subtle)] pt-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="block text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                    Fiyat Aralığı (₺)
                  </span>
                  {filters.minPrice !== undefined ||
                  filters.maxPrice !== undefined ? (
                    <button
                      type="button"
                      onClick={() => {
                        setMinPriceDraft("");
                        setMaxPriceDraft("");
                        onFilterChange({
                          minPrice: undefined,
                          maxPrice: undefined,
                        });
                      }}
                      className="text-[11px] font-medium text-[var(--text-muted)] underline underline-offset-4 hover:text-[var(--text-primary)]"
                    >
                      Sıfırla
                    </button>
                  ) : null}
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span className="block text-[11px] text-[var(--text-muted)]">
                      En az (₺)
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      value={minPriceDraft}
                      onChange={(event) =>
                        setMinPriceDraft(
                          event.target.value.replace(/[^\d]/g, "")
                        )
                      }
                      onBlur={() =>
                        applyPriceDrafts(minPriceDraft, maxPriceDraft)
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          applyPriceDrafts(minPriceDraft, maxPriceDraft);
                        }
                      }}
                      placeholder="Örn. 500"
                      className="h-10 w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 text-[13px] tabular-nums text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[11px] text-[var(--text-muted)]">
                      En çok (₺)
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      value={maxPriceDraft}
                      onChange={(event) =>
                        setMaxPriceDraft(
                          event.target.value.replace(/[^\d]/g, "")
                        )
                      }
                      onBlur={() =>
                        applyPriceDrafts(minPriceDraft, maxPriceDraft)
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          applyPriceDrafts(minPriceDraft, maxPriceDraft);
                        }
                      }}
                      placeholder="Örn. 2500"
                      className="h-10 w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 text-[13px] tabular-nums text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {PRICE_PRESETS.map((preset) => {
                    const active =
                      filters.minPrice === preset.minPrice &&
                      filters.maxPrice === preset.maxPrice;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          if (active) {
                            setMinPriceDraft("");
                            setMaxPriceDraft("");
                            onFilterChange({
                              minPrice: undefined,
                              maxPrice: undefined,
                            });
                          } else {
                            setMinPriceDraft(
                              preset.minPrice !== undefined
                                ? String(preset.minPrice)
                                : ""
                            );
                            setMaxPriceDraft(
                              preset.maxPrice !== undefined
                                ? String(preset.maxPrice)
                                : ""
                            );
                            onFilterChange({
                              minPrice: preset.minPrice,
                              maxPrice: preset.maxPrice,
                            });
                          }
                        }}
                        className={[
                          "inline-flex h-8 items-center rounded-[2px] border px-2.5 text-[12px] font-medium tabular-nums transition-colors duration-[120ms]",
                          active
                            ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
                        ].join(" ")}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Minimum İndirim % */}
              <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-5">
                <span className="block text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                  En Az İndirim Oranı
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    aria-pressed={filters.minDiscount === undefined}
                    onClick={() => onFilterChange({ minDiscount: undefined })}
                    className={[
                      "inline-flex h-9 items-center rounded-[2px] border px-3 text-[12px] font-medium transition-colors duration-[120ms]",
                      filters.minDiscount === undefined
                        ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
                    ].join(" ")}
                  >
                    Tümü
                  </button>
                  {CATALOG_MIN_DISCOUNT_PRESETS.map((pct) => {
                    const active = filters.minDiscount === pct;
                    return (
                      <button
                        key={pct}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          onFilterChange({
                            minDiscount: active ? undefined : pct,
                          })
                        }
                        className={[
                          "inline-flex h-9 items-center rounded-[2px] border px-3 text-[12px] font-semibold tabular-nums transition-colors duration-[120ms]",
                          active
                            ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
                        ].join(" ")}
                      >
                        %{pct}+
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Cinsiyet */}
              <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-5">
                <span className="block text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                  Cinsiyet{" "}
                  {hasProfile && useProfileFilter
                    ? "(Profili Geçersiz Kıl)"
                    : ""}
                </span>
                <div className="grid grid-cols-2 gap-2">
                  {CATALOG_GENDER_FILTERS.map((gender) => {
                    const active = filters.gender === gender;
                    return (
                      <button
                        key={gender}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          onFilterChange({
                            gender: gender as CatalogGenderFilter,
                          })
                        }
                        className={[
                          "h-9 rounded-[2px] border px-3 text-[13px] font-medium transition-colors duration-[120ms]",
                          active
                            ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
                        ].join(" ")}
                      >
                        {gender === "all"
                          ? hasProfile && useProfileFilter
                            ? "Profil Tercihim"
                            : "Tümü"
                          : GENDER_LABELS[gender]}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Çoklu Marka Seçimi (Yalnızca Aktif 16 Marka) */}
              <div className="space-y-3 border-t border-[var(--border-subtle)] pt-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="block text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                    Markalar{" "}
                    {selectedBrands.length > 0
                      ? `(${selectedBrands.length} seçili)`
                      : ""}
                  </span>
                  {selectedBrands.length > 0 ? (
                    <button
                      type="button"
                      onClick={() =>
                        onFilterChange({ brand: "", brands: undefined })
                      }
                      className="text-[11px] font-medium text-[var(--text-muted)] underline underline-offset-4 hover:text-[var(--text-primary)]"
                    >
                      Temizle
                    </button>
                  ) : null}
                </div>

                <div className="space-y-3">
                  {ENABLED_BRAND_GROUPS.map((group) => (
                    <div key={group.id} className="space-y-1.5">
                      <p className="text-[11px] font-medium text-[var(--text-muted)]">
                        {group.label}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {group.brands.map((slug) => {
                          const active = selectedBrands.includes(slug);
                          const isFav = enabledFavoriteBrands.includes(slug);
                          return (
                            <button
                              key={slug}
                              type="button"
                              aria-pressed={active}
                              onClick={() => toggleBrandSelection(slug)}
                              className={[
                                "inline-flex h-8 items-center gap-1 rounded-[2px] border px-2.5 text-[12px] font-medium transition-colors duration-[120ms]",
                                active
                                  ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                                  : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
                              ].join(" ")}
                            >
                              {isFav ? (
                                <span aria-hidden="true" className="text-[10px]">
                                  ★
                                </span>
                              ) : null}
                              <span lang="en">{BRAND_BY_SLUG[slug].name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Çoklu Beden Seçimi (Çipler) */}
              <div className="space-y-3 border-t border-[var(--border-subtle)] pt-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="block text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                    Bedenler{" "}
                    {selectedSizes.length > 0
                      ? `(${selectedSizes.length} seçili)`
                      : ""}
                  </span>
                  {selectedSizes.length > 0 ? (
                    <button
                      type="button"
                      onClick={() =>
                        onFilterChange({ size: "", sizes: undefined })
                      }
                      className="text-[11px] font-medium text-[var(--text-muted)] underline underline-offset-4 hover:text-[var(--text-primary)]"
                    >
                      Temizle
                    </button>
                  ) : null}
                </div>

                {/* Harf Bedenler */}
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium text-[var(--text-muted)]">
                    Giyim (Harf)
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {COMMON_CLOTHING_SIZES.map((size) => {
                      const active = selectedSizes.includes(size);
                      return (
                        <button
                          key={`chip-top-${size}`}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleSizeSelection(size)}
                          className={[
                            "inline-flex h-8 min-w-[40px] items-center justify-center rounded-[2px] border px-2 text-[12px] font-medium transition-colors duration-[120ms]",
                            active
                              ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
                          ].join(" ")}
                        >
                          {size}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Ayakkabı & Pantolon Bedenleri (Genişletilebilir) */}
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium text-[var(--text-muted)]">
                    Ayakkabı (EU)
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {(showAllSizes
                      ? COMMON_SHOE_SIZES
                      : COMMON_SHOE_SIZES.filter((s) => !s.includes("."))
                    ).map((size) => {
                      const active = selectedSizes.includes(size);
                      return (
                        <button
                          key={`chip-shoe-${size}`}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleSizeSelection(size)}
                          className={[
                            "inline-flex h-8 min-w-[40px] items-center justify-center rounded-[2px] border px-2 text-[12px] font-medium tabular-nums transition-colors duration-[120ms]",
                            active
                              ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
                          ].join(" ")}
                        >
                          {size}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {showAllSizes ? (
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-medium text-[var(--text-muted)]">
                      Pantolon (Bel / EU)
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {PANTS_WAIST_EU_SIZES.map((size) => {
                        const active = selectedSizes.includes(size);
                        return (
                          <button
                            key={`chip-pants-${size}`}
                            type="button"
                            aria-pressed={active}
                            onClick={() => toggleSizeSelection(size)}
                            className={[
                              "inline-flex h-8 min-w-[38px] items-center justify-center rounded-[2px] border px-2 text-[12px] font-medium tabular-nums transition-colors duration-[120ms]",
                              active
                                ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
                            ].join(" ")}
                          >
                            {size}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                <button
                  type="button"
                  onClick={() => setShowAllSizes((prev) => !prev)}
                  className="text-[12px] font-medium text-[var(--text-muted)] underline underline-offset-4 hover:text-[var(--text-primary)]"
                >
                  {showAllSizes
                    ? "Daha az beden göster"
                    : "Buçuklu ayakkabı ve pantolon bedenlerini göster"}
                </button>
              </div>

              {/* İndirim & Kritik Stok Geçişleri */}
              <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-5">
                <span className="block text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                  Özel Filtreler
                </span>
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    aria-pressed={filters.onlyDiscounted}
                    onClick={() =>
                      onFilterChange({
                        onlyDiscounted: !filters.onlyDiscounted,
                      })
                    }
                    className={[
                      "flex h-10 w-full items-center justify-between rounded-[2px] border px-3.5 text-[13px] font-medium transition-colors duration-[120ms]",
                      filters.onlyDiscounted
                        ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
                    ].join(" ")}
                  >
                    <span>Yalnızca Gerçek İndirim</span>
                    <span className="text-[11px] font-semibold opacity-80">
                      {filters.onlyDiscounted ? "Açık" : "Kapalı"}
                    </span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={filters.onlyCritical}
                    onClick={() =>
                      onFilterChange({ onlyCritical: !filters.onlyCritical })
                    }
                    className={[
                      "flex h-10 w-full items-center justify-between rounded-[2px] border px-3.5 text-[13px] font-medium transition-colors duration-[120ms]",
                      filters.onlyCritical
                        ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
                    ].join(" ")}
                  >
                    <span>Kritik Stok (Son Adet)</span>
                    <span className="text-[11px] font-semibold opacity-80">
                      {filters.onlyCritical ? "Açık" : "Kapalı"}
                    </span>
                  </button>
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-3 border-t border-[var(--border-subtle)] px-5 py-4 sm:px-6">
              <button
                type="button"
                onClick={() => {
                  setMinPriceDraft("");
                  setMaxPriceDraft("");
                  onResetFilters();
                }}
                className="inline-flex h-11 flex-1 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-base)] text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors duration-[120ms] hover:border-[var(--border-strong)]"
              >
                Temizle
              </button>
              <button
                type="button"
                onClick={() => {
                  applyPriceDrafts(minPriceDraft, maxPriceDraft);
                  setDrawerOpen(false);
                }}
                className="inline-flex h-11 flex-1 items-center justify-center rounded-[2px] bg-[var(--accent)] text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)] transition-opacity duration-[120ms] hover:opacity-90"
              >
                Uygula
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
