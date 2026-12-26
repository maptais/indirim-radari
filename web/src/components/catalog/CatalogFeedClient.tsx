"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccount } from "@/components/account/AccountProvider";
import {
  getProfileCategorizedSizes,
  mapProfileGenderToAdultGenders,
  type UserProfile,
} from "@/lib/account/types";
import { ENABLED_BRAND_CATALOG } from "@/lib/brands";
import { hasActiveFilters, normalizeSearchQuery } from "@/lib/catalog/sanitize";
import {
  hasAnyCategorizedSizes,
  resolveTargetSizesForBucket,
} from "@/lib/sizes";
import {
  areFeedFiltersEqual,
  buildCatalogApiUrl,
  buildFeedHref,
  buildPaginationItems,
  parseFeedStateFromSearchParams,
  readStoredFeedFilters,
  resetStoredFeedFilters,
} from "@/lib/catalog/storage";
import {
  type CatalogPageResult,
  type FeedFilters,
  type ProfileFilterOverrides,
} from "@/lib/catalog/types";
import { SavedProductsView } from "@/components/saved/SavedProductsView";
import { CatalogFiltersBar } from "./CatalogFiltersBar";
import { useFeedSearch } from "./FeedSearchContext";
import { ProductCard } from "./ProductCard";

type FeedViewMode = "all" | "saved";

function formatNumber(value: number): string {
  return new Intl.NumberFormat("tr-TR").format(value);
}

function buildProfileOverrides(
  profile: UserProfile | null,
  enabled: boolean,
  filters: FeedFilters
): ProfileFilterOverrides | null {
  if (!enabled || !profile) {
    return null;
  }

  const genders = mapProfileGenderToAdultGenders(profile.gender);
  const prefs = getProfileCategorizedSizes(profile);
  const category = filters.categoryType ?? "all";
  const subCategory = filters.subCategory ?? "all";

  const overrides: ProfileFilterOverrides = {};
  const hasGenderRestriction =
    filters.gender === "all" && genders.length > 0 && genders.length < 3;
  if (hasGenderRestriction) {
    overrides.genders = genders;
  }

  const hasExplicitSizeFilter =
    filters.size !== "" || Boolean(filters.sizes && filters.sizes.length > 0);
  let hasSizeRestriction = false;

  if (!hasExplicitSizeFilter) {
    if (category === "shoes") {
      if (prefs.shoeSizes.length > 0) {
        overrides.shoeSizes = prefs.shoeSizes;
        hasSizeRestriction = true;
      }
    } else if (category === "bottoms") {
      const pantsTarget = resolveTargetSizesForBucket(prefs, "pants");
      if (pantsTarget.length > 0) {
        overrides.pantsSizes = pantsTarget;
        hasSizeRestriction = true;
      }
    } else if (category === "tops") {
      if (subCategory === "coats" || subCategory === "jackets") {
        const outerTarget = resolveTargetSizesForBucket(prefs, "outerwear");
        if (outerTarget.length > 0) {
          overrides.outerwearSizes = outerTarget;
          hasSizeRestriction = true;
        }
      } else if (subCategory !== "all") {
        if (prefs.clothingSizes.length > 0) {
          overrides.clothingSizes = prefs.clothingSizes;
          hasSizeRestriction = true;
        }
      } else {
        const outerTarget = resolveTargetSizesForBucket(prefs, "outerwear");
        if (prefs.clothingSizes.length > 0) {
          overrides.clothingSizes = prefs.clothingSizes;
          hasSizeRestriction = true;
        }
        if (outerTarget.length > 0) {
          overrides.outerwearSizes = outerTarget;
          hasSizeRestriction = true;
        }
      }
    } else if (hasAnyCategorizedSizes(prefs)) {
      if (prefs.clothingSizes.length > 0) {
        overrides.clothingSizes = prefs.clothingSizes;
      }
      if (prefs.outerwearSizes.length > 0) {
        overrides.outerwearSizes = prefs.outerwearSizes;
      }
      if (prefs.pantsSizes.length > 0) {
        overrides.pantsSizes = prefs.pantsSizes;
      }
      if (prefs.shoeSizes.length > 0) {
        overrides.shoeSizes = prefs.shoeSizes;
      }
      hasSizeRestriction = true;
    }
  }

  if (!hasGenderRestriction && !hasSizeRestriction) {
    return null;
  }

  return overrides;
}

export function CatalogFeedClient({
  initialResult,
}: {
  initialResult: CatalogPageResult;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const searchParamsKey = searchParams.toString();

  const { searchQuery: searchInput, setSearchQuery: setSearchInput } =
    useFeedSearch();
  const {
    session,
    isLoading: isAccountLoading,
    savedIdSet,
    savingIds,
    toggleSavedProduct,
  } = useAccount();

  const viewMode: FeedViewMode =
    searchParams.get("view") === "saved" ? "saved" : "all";

  const initialUrlState = useMemo(
    () => parseFeedStateFromSearchParams(searchParams),
    // İlk render URL durumunu yakala
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const [filters, setFilters] = useState<FeedFilters>(initialUrlState.filters);
  const [useProfileFilter, setUseProfileFilter] = useState<boolean>(true);
  const [page, setPage] = useState<number>(initialUrlState.page);
  const [result, setResult] = useState<CatalogPageResult>(initialResult);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);
  const [bookmarkNotice, setBookmarkNotice] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(false);

  const abortRef = useRef<AbortController | null>(null);
  const hydratedRef = useRef<boolean>(false);
  const profileAppliedRef = useRef<string | null>(null);
  const lastAppliedHrefRef = useRef<string>(
    buildFeedHref(initialUrlState.filters, initialUrlState.page)
  );

  const activeProfileOverrides = useMemo(
    () =>
      buildProfileOverrides(
        session.authenticated ? session.profile : null,
        useProfileFilter,
        filters
      ),
    [session.authenticated, session.profile, useProfileFilter, filters]
  );

  const fetchCatalog = useCallback(
    async (
      targetFilters: FeedFilters,
      targetPage: number,
      targetOverrides: ProfileFilterOverrides | null,
      bypassCache = false
    ) => {
      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;
      setIsLoading(true);

      try {
        const url = buildCatalogApiUrl(
          targetFilters,
          targetPage,
          initialResult.pageSize,
          targetOverrides
        );
        const response = await fetch(url, {
          method: "GET",
          signal: controller.signal,
          cache: bypassCache ? "no-store" : "default",
        });

        const payload = (await response.json()) as CatalogPageResult;
        if (!controller.signal.aborted) {
          setIsOffline(false);
          setResult(payload);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        if (!controller.signal.aborted) {
          const offlineNow =
            typeof navigator !== "undefined" && navigator.onLine === false;
          setIsOffline(offlineNow);
          setResult((prev) => ({
            ...prev,
            ok: false,
            errorCode: "fetch_failed",
            errorMessage: offlineNow
              ? "İnternet bağlantısı yok (çevrimdışı mod). Bağlantınız geri geldiğinde Tekrar Dene ile kataloğu yenileyebilirsiniz."
              : "Katalog verileri alınırken bağlantı hatası oluştu. Lütfen tekrar deneyin.",
            items: [],
            totalMatched: 0,
            totalPages: 0,
          }));
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      }
    },
    [initialResult.pageSize]
  );

  const syncUrl = useCallback(
    (nextFilters: FeedFilters, nextPage: number, mode: "push" | "replace") => {
      const nextHref = buildFeedHref(nextFilters, nextPage);
      lastAppliedHrefRef.current = nextHref;
      if (mode === "push") {
        router.push(nextHref, { scroll: false });
      } else {
        router.replace(nextHref, { scroll: false });
      }
    },
    [router]
  );

  // İlk yüklemede yalnızca bozuk localStorage zarfını temizle;
  // temiz `/` ziyaretinde eski localStorage marka filtresini sessizce kilitleme!
  useEffect(() => {
    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled) return;
      hydratedRef.current = true;

      if (initialUrlState.filters.q) {
        setSearchInput(initialUrlState.filters.q);
      }

      const stored = readStoredFeedFilters();
      if (stored.wasCorrupted) {
        resetStoredFeedFilters();
        setStorageNotice(
          "Kaydedilmiş akış filtreleri bozuk olduğu için güvenli varsayılanlara sıfırlandı."
        );
      }
    });

    return () => {
      cancelled = true;
      if (abortRef.current) {
        abortRef.current.abort();
      }
    };
  }, [initialUrlState.filters.q, setSearchInput]);

  // Tarayıcı Geri / İleri (Back/Forward) veya harici URL değişikliklerini senkronize et
  useEffect(() => {
    if (!hydratedRef.current || viewMode === "saved") return;

    const urlState = parseFeedStateFromSearchParams(
      new URLSearchParams(searchParamsKey)
    );
    const currentUrlHref = buildFeedHref(urlState.filters, urlState.page);

    if (currentUrlHref === lastAppliedHrefRef.current) {
      return;
    }

    let cancelled = false;
    lastAppliedHrefRef.current = currentUrlHref;
    const filtersChanged = !areFeedFiltersEqual(filters, urlState.filters);
    const pageChanged = page !== urlState.page;

    if (!filtersChanged && !pageChanged) {
      return;
    }

    queueMicrotask(() => {
      if (cancelled) return;
      setFilters(urlState.filters);
      setPage(urlState.page);
      setSearchInput(urlState.filters.q);

      const nextOverrides = buildProfileOverrides(
        session.authenticated ? session.profile : null,
        useProfileFilter,
        urlState.filters
      );
      void fetchCatalog(urlState.filters, urlState.page, nextOverrides);
    });

    return () => {
      cancelled = true;
    };
  }, [
    searchParamsKey,
    viewMode,
    filters,
    page,
    session.authenticated,
    session.profile,
    useProfileFilter,
    fetchCatalog,
    setSearchInput,
  ]);

  // Giriş yapmış kullanıcı profili yüklendiğinde profil filtresini otomatik uygula
  useEffect(() => {
    if (isAccountLoading || !hydratedRef.current) return;
    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled) return;
      if (!session.authenticated || !session.profile) {
        if (profileAppliedRef.current !== null) {
          profileAppliedRef.current = null;
          void fetchCatalog(filters, page, null);
        }
        return;
      }

      const profileSig = `${session.profile.userId}:${session.profile.updatedAt}`;
      if (profileAppliedRef.current === profileSig) return;
      profileAppliedRef.current = profileSig;

      const overrides = buildProfileOverrides(
        session.profile,
        useProfileFilter,
        filters
      );
      if (overrides) {
        void fetchCatalog(filters, page, overrides);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    isAccountLoading,
    session.authenticated,
    session.profile,
    useProfileFilter,
    filters,
    page,
    fetchCatalog,
  ]);

  // Çevrimdışı / çevrimiçi geçişlerini yakala
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleOffline = () => setIsOffline(true);
    const handleOnline = () => setIsOffline(false);

    queueMicrotask(() => {
      if (typeof navigator !== "undefined") {
        setIsOffline(navigator.onLine === false);
      }
    });

    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, []);

  // Arama metni yazarken gereksiz istekleri önlemek için kısa debounce + URL sync
  useEffect(() => {
    if (!hydratedRef.current) return;
    const normalized = normalizeSearchQuery(searchInput);
    if (normalized === filters.q) return;

    const timer = window.setTimeout(() => {
      const nextFilters: FeedFilters = { ...filters, q: normalized };
      const nextOverrides = buildProfileOverrides(
        session.authenticated ? session.profile : null,
        useProfileFilter,
        nextFilters
      );
      setFilters(nextFilters);
      setPage(1);
      syncUrl(nextFilters, 1, "replace");
      void fetchCatalog(nextFilters, 1, nextOverrides);
    }, 280);

    return () => window.clearTimeout(timer);
  }, [
    searchInput,
    filters,
    session.authenticated,
    session.profile,
    useProfileFilter,
    fetchCatalog,
    syncUrl,
  ]);

  const handleFilterChange = useCallback(
    (patch: Partial<FeedFilters>) => {
      const nextFilters: FeedFilters = {
        ...filters,
        ...patch,
      };
      const categoryChanged =
        "categoryType" in patch &&
        (patch.categoryType ?? "all") !== (filters.categoryType ?? "all");
      if (categoryChanged && !("subCategory" in patch)) {
        delete nextFilters.subCategory;
      }
      if (!nextFilters.categoryType || nextFilters.categoryType === "all") {
        delete nextFilters.categoryType;
        delete nextFilters.subCategory;
      } else if (
        !nextFilters.subCategory ||
        nextFilters.subCategory === "all"
      ) {
        delete nextFilters.subCategory;
      }
      if (!nextFilters.brands || nextFilters.brands.length === 0) {
        delete nextFilters.brands;
      }
      if (!nextFilters.sizes || nextFilters.sizes.length === 0) {
        delete nextFilters.sizes;
      }
      if (nextFilters.minPrice === undefined) {
        delete nextFilters.minPrice;
      }
      if (nextFilters.maxPrice === undefined) {
        delete nextFilters.maxPrice;
      }
      if (nextFilters.minDiscount === undefined) {
        delete nextFilters.minDiscount;
      }

      const nextOverrides = buildProfileOverrides(
        session.authenticated ? session.profile : null,
        useProfileFilter,
        nextFilters
      );
      setFilters(nextFilters);
      setPage(1);
      setStorageNotice(null);
      syncUrl(nextFilters, 1, "push");
      void fetchCatalog(nextFilters, 1, nextOverrides);
    },
    [
      filters,
      session.authenticated,
      session.profile,
      useProfileFilter,
      fetchCatalog,
      syncUrl,
    ]
  );

  const handleToggleProfileFilter = useCallback(() => {
    const nextEnabled = !useProfileFilter;
    setUseProfileFilter(nextEnabled);
    setPage(1);
    const nextOverrides = buildProfileOverrides(
      session.authenticated ? session.profile : null,
      nextEnabled,
      filters
    );
    syncUrl(filters, 1, "replace");
    void fetchCatalog(filters, 1, nextOverrides);
  }, [
    useProfileFilter,
    session.authenticated,
    session.profile,
    filters,
    fetchCatalog,
    syncUrl,
  ]);

  const handleResetFilters = useCallback(() => {
    const clean = resetStoredFeedFilters();
    setFilters(clean);
    setSearchInput("");
    setPage(1);
    setStorageNotice(null);
    const nextOverrides = buildProfileOverrides(
      session.authenticated ? session.profile : null,
      useProfileFilter,
      clean
    );
    syncUrl(clean, 1, "push");
    void fetchCatalog(clean, 1, nextOverrides);
  }, [
    session.authenticated,
    session.profile,
    useProfileFilter,
    fetchCatalog,
    setSearchInput,
    syncUrl,
  ]);

  const handlePageChange = useCallback(
    (nextPage: number) => {
      const bounded = Math.max(
        1,
        Math.min(nextPage, Math.max(1, result.totalPages))
      );
      if (bounded === page) return;
      setPage(bounded);
      syncUrl(filters, bounded, "push");
      void fetchCatalog(filters, bounded, activeProfileOverrides);
      if (typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    },
    [
      filters,
      page,
      result.totalPages,
      activeProfileOverrides,
      fetchCatalog,
      syncUrl,
    ]
  );

  const handleRetry = useCallback(() => {
    void fetchCatalog(filters, page, activeProfileOverrides, true);
  }, [filters, page, activeProfileOverrides, fetchCatalog]);

  const handleSwitchView = useCallback(
    (nextView: FeedViewMode) => {
      const nextUrl = nextView === "saved" ? "/?view=saved" : "/";
      router.replace(nextUrl, { scroll: false });
    },
    [router]
  );

  const handleToggleSave = useCallback(
    async (productId: string) => {
      setBookmarkNotice(null);
      if (!session.authenticated) {
        router.push("/login?reason=save&next=/");
        return;
      }

      const res = await toggleSavedProduct(productId);
      if (res.requiresAuth) {
        router.push("/login?reason=save&next=/");
        return;
      }
      if (!res.ok) {
        setBookmarkNotice(
          res.error ?? "Ürün kaydetme durumu güncellenemedi. Tekrar deneyin."
        );
        return;
      }
    },
    [session.authenticated, toggleSavedProduct, router]
  );

  const filtersAreActive =
    hasActiveFilters(filters) || Boolean(activeProfileOverrides);

  const paginationItems = useMemo(
    () => buildPaginationItems(page, result.totalPages, 1),
    [page, result.totalPages]
  );

  return (
    <div className="space-y-2.5 sm:space-y-4">
      <h1 className="sr-only">İndirim Radarı — Güncel Moda İndirimleri</h1>

      {isOffline ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-3 text-[13px] text-[var(--text-primary)]"
        >
          <span>
            Çevrimdışı moddasınız. İnternet bağlantınız geri geldiğinde güncel
            katalog verileri yeniden yüklenecektir.
          </span>
          <button
            type="button"
            onClick={handleRetry}
            className="rounded-[2px] border border-[var(--border-strong)] px-3 py-1 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            Tekrar Dene
          </button>
        </div>
      ) : null}

      {storageNotice ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-3 text-[13px] text-[var(--text-secondary)]"
        >
          <span>{storageNotice}</span>
          <button
            type="button"
            onClick={() => setStorageNotice(null)}
            className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] underline underline-offset-4"
          >
            Kapat
          </button>
        </div>
      ) : null}

      {bookmarkNotice ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] px-4 py-3 text-[13px] text-[var(--status-failed-text)]"
        >
          <span>{bookmarkNotice}</span>
          <button
            type="button"
            onClick={() => setBookmarkNotice(null)}
            className="text-[12px] font-semibold uppercase tracking-[0.06em] underline underline-offset-4"
          >
            Kapat
          </button>
        </div>
      ) : null}

      {viewMode === "saved" ? (
        <SavedProductsView onBackToFeed={() => handleSwitchView("all")} />
      ) : (
        /* TÜM AKIŞ GÖRÜNÜMÜ */
        <>
          <CatalogFiltersBar
            filters={filters}
            searchInput={searchInput}
            onSearchChange={setSearchInput}
            onFilterChange={handleFilterChange}
            onResetFilters={handleResetFilters}
            authenticated={session.authenticated}
            profile={session.profile}
            useProfileFilter={useProfileFilter}
            onToggleProfileFilter={handleToggleProfileFilter}
          />

          {/* İnce Sonuç Meta Satırı + Son Adet Göstergesi */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-1 text-[12px] text-[var(--text-muted)] tabular-nums sm:pb-2">
            <p aria-live="polite">
              {isLoading
                ? "Katalog güncelleniyor..."
                : result.ok
                  ? `${formatNumber(result.totalMatched)} ürün${
                      result.totalPages > 1
                        ? ` · Sayfa ${result.page} / ${result.totalPages}`
                        : ""
                    }`
                  : "Katalog durumu doğrulanamadı"}
            </p>
            <div className="flex items-center gap-3">
              {result.ok && result.totalMatched > 0 ? (
                <span className="hidden items-center gap-2 sm:inline-flex">
                  {result.filteredStats.averageDiscountPercent > 0 ? (
                    <span>
                      Ort. -%{result.filteredStats.averageDiscountPercent}{" "}
                      indirim
                    </span>
                  ) : null}
                  {result.filteredStats.extraPriceDropCount > 0 ? (
                    <span>
                      · {formatNumber(result.filteredStats.extraPriceDropCount)}{" "}
                      ekstra düşüş
                    </span>
                  ) : null}
                  {result.filteredStats.criticalStockCount > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      ·{" "}
                      <span
                        aria-hidden="true"
                        className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500"
                      />
                      <span>
                        {formatNumber(result.filteredStats.criticalStockCount)}{" "}
                        son adet
                      </span>
                    </span>
                  ) : null}
                </span>
              ) : null}
              {isLoading ? (
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--text-primary)]"
                  />
                  Yükleniyor
                </span>
              ) : null}
            </div>
          </div>

          {/* Durum yönetimi: Hata / Boş Katalog / Filtre Eşleşmeme / Ürün Izgarası */}
          {!result.ok ? (
            <section
              role="alert"
              className="flex flex-col items-center justify-center gap-5 border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] px-6 py-14 text-center"
            >
              <div className="space-y-1.5">
                <h2 className="font-editorial text-[18px] font-semibold text-[var(--text-primary)]">
                  {result.errorCode === "config_missing"
                    ? "Katalog bağlantısı hazır değil"
                    : "Katalog verileri yüklenemedi"}
                </h2>
                <p className="max-w-md text-[13px] leading-relaxed text-[var(--text-secondary)]">
                  {result.errorMessage ??
                    "Beklenmeyen bir bağlantı sorunu oluştu. Lütfen tekrar deneyin."}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={handleRetry}
                  className="inline-flex h-10 items-center justify-center rounded-[2px] bg-[var(--accent)] px-5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)] transition-opacity hover:opacity-90"
                >
                  Tekrar Dene
                </button>
                <Link
                  href="/status"
                  className="inline-flex h-10 items-center justify-center rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-base)] px-5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                >
                  Sistem Durumu
                </Link>
              </div>
            </section>
          ) : result.items.length === 0 ? (
            <section className="flex flex-col items-center justify-center gap-5 py-16 text-center">
              <div className="space-y-1.5">
                <h2 className="font-editorial text-[18px] font-semibold text-[var(--text-primary)]">
                  {filtersAreActive
                    ? "Seçili filtrelere uygun indirimli ürün bulunamadı."
                    : "Katalogda henüz aktif ürün bulunmuyor"}
                </h2>
                <p className="max-w-md text-[13px] leading-relaxed text-[var(--text-muted)]">
                  {filtersAreActive
                    ? "Farklı bir marka, fiyat aralığı veya arama terimi deneyebilir ya da filtreleri sıfırlayarak tüm kataloğu görebilirsiniz."
                    : "Tarayıcı çalıştırıldığında aktif markalardan doğrulanan ürünler otomatik olarak burada listelenecektir."}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3">
                {hasActiveFilters(filters) ? (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="inline-flex h-10 items-center justify-center rounded-none border border-[var(--border-subtle)] px-6 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors duration-[120ms] hover:border-[var(--border-strong)]"
                  >
                    Filtreleri Temizle
                  </button>
                ) : activeProfileOverrides ? (
                  <button
                    type="button"
                    onClick={handleToggleProfileFilter}
                    className="inline-flex h-10 items-center justify-center rounded-none bg-[var(--accent)] px-6 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)]"
                  >
                    Tüm Kataloğu Göster
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleRetry}
                    className="inline-flex h-10 items-center justify-center rounded-none bg-[var(--accent)] px-6 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)]"
                  >
                    Tekrar Dene
                  </button>
                )}
                <Link
                  href="/status"
                  className="inline-flex h-10 items-center justify-center rounded-none border border-[var(--border-subtle)] px-5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  Sistem Durumu
                </Link>
              </div>
            </section>
          ) : (
            <>
              <section
                aria-label="İndirimdeki Ürünler"
                className={[
                  "grid grid-cols-2 gap-x-3 gap-y-7 sm:gap-x-6 sm:gap-y-10 lg:grid-cols-4 lg:gap-x-6 lg:gap-y-12",
                  isLoading ? "opacity-55 transition-opacity" : "",
                ].join(" ")}
              >
                {result.items.map((product) => (
                  <ProductCard
                    key={product.id}
                    product={product}
                    isSaved={savedIdSet.has(product.id)}
                    isSaving={savingIds.has(product.id)}
                    onToggleSave={(id) => void handleToggleSave(id)}
                  />
                ))}
              </section>

              {/* Numaralı Sayfalama Çubuğu */}
              {result.totalPages > 1 ? (
                <nav
                  aria-label="Sayfalama"
                  className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-6"
                >
                  <button
                    type="button"
                    disabled={page <= 1 || isLoading}
                    onClick={() => handlePageChange(page - 1)}
                    className="inline-flex h-10 min-w-[84px] items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors duration-[120ms] hover:border-[var(--border-strong)] disabled:cursor-not-allowed disabled:opacity-40 sm:min-w-[96px] sm:px-4"
                  >
                    Önceki
                  </button>

                  <div className="flex items-center gap-1 tabular-nums sm:gap-1.5">
                    {paginationItems.map((item, idx) =>
                      item === "ellipsis" ? (
                        <span
                          key={`ellipsis-${idx}`}
                          aria-hidden="true"
                          className="inline-flex h-9 w-7 items-center justify-center text-[12px] text-[var(--text-muted)]"
                        >
                          …
                        </span>
                      ) : (
                        <button
                          key={`page-${item}`}
                          type="button"
                          disabled={isLoading}
                          aria-current={item === page ? "page" : undefined}
                          aria-label={`Sayfa ${item}`}
                          onClick={() => handlePageChange(item)}
                          className={[
                            "inline-flex h-9 min-w-[36px] items-center justify-center rounded-[2px] border px-2 text-[12px] font-semibold transition-colors duration-[120ms] disabled:opacity-50",
                            item === page
                              ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
                          ].join(" ")}
                        >
                          {item}
                        </button>
                      )
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={page >= result.totalPages || isLoading}
                    onClick={() => handlePageChange(page + 1)}
                    className="inline-flex h-10 min-w-[84px] items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3.5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors duration-[120ms] hover:border-[var(--border-strong)] disabled:cursor-not-allowed disabled:opacity-40 sm:min-w-[96px] sm:px-4"
                  >
                    Sonraki
                  </button>
                </nav>
              ) : null}
            </>
          )}

          {/* Minimalist Editoryal Alt Bilgi */}
          <footer className="mt-12 border-t border-[var(--border-subtle)] pt-6 text-[12px] text-[var(--text-muted)]">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <p className="font-editorial text-[12px] font-semibold tracking-[0.08em] text-[var(--text-primary)]">
                  İNDİRİM RADARI
                </p>
                <p className="max-w-lg leading-relaxed">
                  {ENABLED_BRAND_CATALOG.length} aktif moda ve ayakkabı
                  mağazasındaki güncel indirimleri ve kritik beden stoklarını
                  düzenli olarak takip eder. Fiyatlar ve stoklar ilgili
                  mağazaların resmi sayfalarından doğrulanır.
                </p>
              </div>
              <nav
                aria-label="Alt bağlantılar"
                className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] font-medium text-[var(--text-secondary)]"
              >
                <Link
                  href="/saved"
                  className="transition-colors hover:text-[var(--text-primary)]"
                >
                  Kaydedilenler
                </Link>
                <Link
                  href="/status"
                  className="transition-colors hover:text-[var(--text-primary)]"
                >
                  Sistem Durumu
                </Link>
                <Link
                  href="/settings"
                  className="transition-colors hover:text-[var(--text-primary)]"
                >
                  Ayarlar &amp; Bildirimler
                </Link>
              </nav>
            </div>
          </footer>
        </>
      )}
    </div>
  );
}
