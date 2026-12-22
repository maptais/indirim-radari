"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccount } from "@/components/account/AccountProvider";
import { fetchSavedProductsList } from "@/lib/account/client";
import {
  getCombinedProfileSizes,
  mapProfileGenderToAdultGenders,
  type UserProfile,
} from "@/lib/account/types";
import { hasActiveFilters, normalizeSearchQuery } from "@/lib/catalog/sanitize";
import {
  areFeedFiltersEqual,
  buildCatalogApiUrl,
  readStoredFeedFilters,
  resetStoredFeedFilters,
  writeStoredFeedFilters,
} from "@/lib/catalog/storage";
import {
  DEFAULT_FEED_FILTERS,
  type CatalogPageResult,
  type CatalogProduct,
  type FeedFilters,
  type ProfileFilterOverrides,
} from "@/lib/catalog/types";
import { CatalogFiltersBar } from "./CatalogFiltersBar";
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
  const category = filters.categoryType ?? "all";
  const sizes =
    category === "tops" || category === "bottoms"
      ? profile.clothingSizes
      : category === "shoes"
        ? profile.shoeSizes
        : getCombinedProfileSizes(profile);

  const hasGenderRestriction = genders.length > 0 && genders.length < 3;
  const hasSizeRestriction = sizes.length > 0;

  if (!hasGenderRestriction && !hasSizeRestriction) {
    return null;
  }

  return {
    genders: hasGenderRestriction ? genders : undefined,
    sizes: hasSizeRestriction ? sizes : undefined,
  };
}

export function CatalogFeedClient({
  initialResult,
}: {
  initialResult: CatalogPageResult;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    session,
    isLoading: isAccountLoading,
    savedIdSet,
    savingIds,
    toggleSavedProduct,
  } = useAccount();

  const viewMode: FeedViewMode =
    searchParams.get("view") === "saved" ? "saved" : "all";
  const [filters, setFilters] = useState<FeedFilters>({
    ...DEFAULT_FEED_FILTERS,
  });
  const [searchInput, setSearchInput] = useState<string>("");
  const [useProfileFilter, setUseProfileFilter] = useState<boolean>(true);
  const [page, setPage] = useState<number>(initialResult.page);
  const [result, setResult] = useState<CatalogPageResult>(initialResult);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);
  const [bookmarkNotice, setBookmarkNotice] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(false);

  // Kaydedilenler görünümü durumu
  const [savedItems, setSavedItems] = useState<CatalogProduct[]>([]);
  const [isLoadingSaved, setIsLoadingSaved] = useState<boolean>(false);
  const [savedError, setSavedError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const hydratedRef = useRef<boolean>(false);
  const profileAppliedRef = useRef<string | null>(null);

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

  const loadSavedProducts = useCallback(async () => {
    if (!session.authenticated) {
      setSavedItems([]);
      setSavedError(null);
      return;
    }
    setIsLoadingSaved(true);
    setSavedError(null);
    try {
      const res = await fetchSavedProductsList();
      if (!res.ok || !res.data) {
        setSavedError(res.error ?? "Kaydedilen ürünler yüklenemedi.");
        return;
      }
      setSavedItems(res.data.items);
    } finally {
      setIsLoadingSaved(false);
    }
  }, [session.authenticated]);

  // Kaydedilenler görünümü açıldığında kullanıcının kayıtlı ürünlerini getir
  useEffect(() => {
    if (viewMode !== "saved" || !session.authenticated) return;
    let cancelled = false;

    queueMicrotask(() => {
      if (!cancelled) {
        void loadSavedProducts();
      }
    });

    return () => {
      cancelled = true;
    };
  }, [viewMode, session.authenticated, loadSavedProducts]);

  // Yalnızca yerel kişisel akış filtrelerini `localStorage`'dan güvenle yükle
  useEffect(() => {
    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled) return;
      const stored = readStoredFeedFilters();
      hydratedRef.current = true;

      if (stored.wasCorrupted) {
        resetStoredFeedFilters();
        setStorageNotice(
          "Kaydedilmiş akış filtreleri bozuk olduğu için güvenli varsayılanlara sıfırlandı."
        );
        return;
      }

      if (
        stored.found &&
        !areFeedFiltersEqual(stored.filters, DEFAULT_FEED_FILTERS)
      ) {
        setFilters(stored.filters);
        setSearchInput(stored.filters.q);
        setPage(1);
        void fetchCatalog(stored.filters, 1, null);
      }
    });

    return () => {
      cancelled = true;
      if (abortRef.current) {
        abortRef.current.abort();
      }
    };
  }, [fetchCatalog]);

  // Giriş yapmış kullanıcı profili yüklendiğinde profil filtresini otomatik uygula
  useEffect(() => {
    if (isAccountLoading || !hydratedRef.current) return;
    let cancelled = false;

    queueMicrotask(() => {
      if (cancelled) return;
      if (!session.authenticated || !session.profile) {
        if (profileAppliedRef.current !== null) {
          profileAppliedRef.current = null;
          void fetchCatalog(filters, 1, null);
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
        setPage(1);
        void fetchCatalog(filters, 1, overrides);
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

  // Arama metni yazarken gereksiz istekleri önlemek için kısa debounce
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
      writeStoredFeedFilters(nextFilters);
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
      const nextOverrides = buildProfileOverrides(
        session.authenticated ? session.profile : null,
        useProfileFilter,
        nextFilters
      );
      setFilters(nextFilters);
      setPage(1);
      setStorageNotice(null);
      writeStoredFeedFilters(nextFilters);
      void fetchCatalog(nextFilters, 1, nextOverrides);
    },
    [
      filters,
      session.authenticated,
      session.profile,
      useProfileFilter,
      fetchCatalog,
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
    void fetchCatalog(filters, 1, nextOverrides);
  }, [
    useProfileFilter,
    session.authenticated,
    session.profile,
    filters,
    fetchCatalog,
  ]);

  const handleResetFilters = useCallback(() => {
    // Yalnızca yerel akış filtresi anahtarı sıfırlanır; /settings push tercihlerine dokunulmaz.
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
    void fetchCatalog(clean, 1, nextOverrides);
  }, [session.authenticated, session.profile, useProfileFilter, fetchCatalog]);

  const handlePageChange = useCallback(
    (nextPage: number) => {
      const bounded = Math.max(
        1,
        Math.min(nextPage, Math.max(1, result.totalPages))
      );
      if (bounded === page) return;
      setPage(bounded);
      void fetchCatalog(filters, bounded, activeProfileOverrides);
      if (typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    },
    [filters, page, result.totalPages, activeProfileOverrides, fetchCatalog]
  );

  const handleRetry = useCallback(() => {
    if (viewMode === "saved") {
      void loadSavedProducts();
      return;
    }
    void fetchCatalog(filters, page, activeProfileOverrides, true);
  }, [
    viewMode,
    loadSavedProducts,
    filters,
    page,
    activeProfileOverrides,
    fetchCatalog,
  ]);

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

      if (viewMode === "saved" && res.saved === false) {
        setSavedItems((prev) => prev.filter((item) => item.id !== productId));
      }
    },
    [session.authenticated, toggleSavedProduct, router, viewMode]
  );

  const filtersAreActive =
    hasActiveFilters(filters) || Boolean(activeProfileOverrides);

  return (
    <div className="space-y-5">
      {/* Başlık, görünüm sekmeleri ve özet istatistik kartları */}
      <section aria-labelledby="feed-heading" className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1
              id="feed-heading"
              className="text-xl font-bold tracking-tight text-[var(--text-primary)] sm:text-2xl"
            >
              İndirim Akışı
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)] sm:text-sm">
              Tüm yetişkin kataloğu (Kadın, Erkek, Unisex) üzerinde doğrulanmış
              gerçek indirim ve kritik stok takibi.
            </p>
          </div>

          {/* Sade Akış / Kaydedilenler sekmesi */}
          <div
            role="tablist"
            aria-label="Görünüm seçimi"
            className="inline-grid grid-cols-2 gap-1 self-start rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 sm:self-auto"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "all"}
              onClick={() => handleSwitchView("all")}
              className={[
                "inline-flex min-h-[40px] items-center justify-center rounded-lg px-3.5 text-xs font-semibold transition-colors sm:text-sm",
                viewMode === "all"
                  ? "bg-[var(--accent)] text-[var(--accent-on-solid)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]",
              ].join(" ")}
            >
              Tüm Akış
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "saved"}
              onClick={() => handleSwitchView("saved")}
              className={[
                "inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition-colors sm:text-sm",
                viewMode === "saved"
                  ? "bg-[var(--accent)] text-[var(--accent-on-solid)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]",
              ].join(" ")}
            >
              <span>Kaydedilenler</span>
              {session.authenticated ? (
                <span
                  className={[
                    "rounded-full px-1.5 py-0.5 text-[11px] leading-none",
                    viewMode === "saved"
                      ? "bg-[var(--accent-on-solid)]/15 text-[var(--accent-on-solid)]"
                      : "bg-[var(--bg-subtle)] text-[var(--accent-text)]",
                  ].join(" ")}
                >
                  {session.savedProductIds.length}
                </span>
              ) : null}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2.5 sm:gap-4">
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 sm:p-4">
            <p className="truncate text-[11px] font-medium text-[var(--text-muted)] sm:text-xs">
              Aktif Ürün
            </p>
            <p className="mt-1 text-lg font-bold tracking-tight text-[var(--text-primary)] sm:text-2xl">
              {formatNumber(result.overview.totalActive)}
            </p>
          </div>
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 sm:p-4">
            <p className="truncate text-[11px] font-medium text-[var(--text-muted)] sm:text-xs">
              Gerçek İndirim
            </p>
            <p className="mt-1 text-lg font-bold tracking-tight text-[var(--discount-text)] sm:text-2xl">
              {formatNumber(result.overview.verifiedDiscountCount)}
            </p>
          </div>
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 sm:p-4">
            <p className="truncate text-[11px] font-medium text-[var(--text-muted)] sm:text-xs">
              Kritik Stok
            </p>
            <p className="mt-1 text-lg font-bold tracking-tight text-[var(--critical-text)] sm:text-2xl">
              {formatNumber(result.overview.criticalStockCount)}
            </p>
          </div>
        </div>
      </section>

      {isOffline && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--critical-border)]/55 bg-[var(--critical-bg)] px-4 py-3 text-xs font-medium text-[var(--critical-text)]"
        >
          <span>
            Çevrimdışı moddasınız. İnternet bağlantınız geri geldiğinde güncel
            katalog verileri yeniden yüklenecektir.
          </span>
          <button
            type="button"
            onClick={handleRetry}
            className="min-h-[36px] rounded-lg border border-[var(--critical-border)]/50 px-3 py-1 font-semibold text-[var(--critical-text)] hover:bg-[var(--bg-subtle)]/30"
          >
            Tekrar Dene
          </button>
        </div>
      )}

      {storageNotice && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 py-3 text-xs text-[var(--text-secondary)]"
        >
          <span>{storageNotice}</span>
          <button
            type="button"
            onClick={() => setStorageNotice(null)}
            className="min-h-[36px] rounded-lg px-2.5 py-1 font-semibold text-[var(--accent-text)] hover:bg-[var(--bg-subtle)]"
          >
            Kapat
          </button>
        </div>
      )}

      {bookmarkNotice && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--status-failed-border)]/60 bg-[var(--status-failed-bg)] px-4 py-3 text-xs text-[var(--status-failed-text)]"
        >
          <span>{bookmarkNotice}</span>
          <button
            type="button"
            onClick={() => setBookmarkNotice(null)}
            className="min-h-[36px] rounded-lg px-2.5 py-1 font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]/30"
          >
            Kapat
          </button>
        </div>
      )}

      {viewMode === "saved" ? (
        /* KAYDEDİLEN ÜRÜNLER GÖRÜNÜMÜ */
        <section aria-label="Kaydedilen ürünler" className="space-y-4">
          {!session.authenticated ? (
            <div className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-12 text-center">
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  Kaydedilen Ürünler İçin Giriş Yapın
                </h2>
                <p className="max-w-md text-sm text-[var(--text-secondary)]">
                  Beğendiğiniz ürünleri yer işareti ile kaydedip telefon ve
                  bilgisayarınızda senkronize takip etmek için hesabınıza giriş
                  yapın.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <Link
                  href="/login?next=/?view=saved"
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[var(--accent-on-solid)] transition-opacity hover:opacity-90"
                >
                  Giriş Yap
                </Link>
                <Link
                  href="/register"
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-2.5 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  Hesap Oluştur
                </Link>
              </div>
            </div>
          ) : isLoadingSaved ? (
            <div className="grid grid-cols-1 gap-4 min-[520px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {Array.from({ length: 4 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-96 animate-pulse rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                />
              ))}
            </div>
          ) : savedError ? (
            <div
              role="alert"
              className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-[var(--status-failed-border)]/50 bg-[var(--status-failed-bg)]/40 px-5 py-10 text-center"
            >
              <p className="text-sm text-[var(--text-primary)]">{savedError}</p>
              <button
                type="button"
                onClick={() => void loadSavedProducts()}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[var(--accent-on-solid)]"
              >
                Tekrar Dene
              </button>
            </div>
          ) : savedItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-12 text-center">
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  Henüz kaydettiğiniz ürün yok
                </h2>
                <p className="max-w-md text-sm text-[var(--text-secondary)]">
                  İndirim Akışındaki ürün kartlarının sağ altındaki yer işareti
                  simgesine dokunarak ürünleri buraya ekleyebilirsiniz.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleSwitchView("all")}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[var(--accent-on-solid)]"
              >
                İndirim Akışına Göz At
              </button>
            </div>
          ) : (
            <>
              <p className="text-xs text-[var(--text-secondary)] sm:text-sm">
                {formatNumber(savedItems.length)} kaydedilen aktif ürün
              </p>
              <div className="grid grid-cols-1 gap-4 min-[520px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {savedItems.map((product) => (
                  <ProductCard
                    key={product.id}
                    product={product}
                    isSaved={savedIdSet.has(product.id)}
                    isSaving={savingIds.has(product.id)}
                    onToggleSave={(id) => void handleToggleSave(id)}
                  />
                ))}
              </div>
            </>
          )}
        </section>
      ) : (
        /* TÜM AKIŞ GÖRÜNÜMÜ */
        <>
          {/* Sadeleştirilmiş filtre çubuğu */}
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

          {/* Sonuç özeti ve yükleme göstergesi */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)] sm:text-sm">
            <p aria-live="polite">
              {isLoading
                ? "Katalog güncelleniyor..."
                : result.ok
                  ? `${formatNumber(result.totalMatched)} ürün listeleniyor${
                      result.totalPages > 0
                        ? ` · Sayfa ${result.page} / ${result.totalPages}`
                        : ""
                    }`
                  : "Katalog durumu doğrulanamadı"}
            </p>
            {isLoading && (
              <span className="inline-flex items-center gap-2 text-xs font-medium text-[var(--accent-text)]">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent)]"
                />
                Yükleniyor
              </span>
            )}
          </div>

          {/* Durum yönetimi: Hata / Boş Katalog / Filtre Eşleşmeme / Ürün Izgarası */}
          {!result.ok ? (
            <section
              role="alert"
              className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-[var(--status-failed-border)]/50 bg-[var(--status-failed-bg)]/40 px-5 py-10 text-center"
            >
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  {result.errorCode === "config_missing"
                    ? "Katalog bağlantısı hazır değil"
                    : "Katalog verileri yüklenemedi"}
                </h2>
                <p className="max-w-md text-sm text-[var(--text-secondary)]">
                  {result.errorMessage ??
                    "Beklenmeyen bir bağlantı sorunu oluştu. Lütfen tekrar deneyin."}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={handleRetry}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[var(--accent-on-solid)] transition-opacity hover:opacity-90"
                >
                  Tekrar Dene
                </button>
                <Link
                  href="/status"
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-2.5 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  Sistem Durumuna Bak
                </Link>
              </div>
            </section>
          ) : result.items.length === 0 ? (
            <section className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-12 text-center">
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  {filtersAreActive
                    ? "Seçtiğiniz filtrelere uygun ürün bulunamadı"
                    : "Katalogda henüz aktif ürün bulunmuyor"}
                </h2>
                <p className="max-w-md text-sm text-[var(--text-secondary)]">
                  {filtersAreActive
                    ? "Farklı bir marka, kategori veya arama terimi deneyebilir ya da filtreleri sıfırlayarak tüm yetişkin kataloğunu görebilirsiniz."
                    : "Tarayıcı çalıştırıldığında 20 markadan doğrulanan ürünler otomatik olarak burada listelenecektir."}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                {hasActiveFilters(filters) ? (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[var(--accent-on-solid)] transition-opacity hover:opacity-90"
                  >
                    Filtreleri Temizle
                  </button>
                ) : activeProfileOverrides ? (
                  <button
                    type="button"
                    onClick={handleToggleProfileFilter}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[var(--accent-on-solid)] transition-opacity hover:opacity-90"
                  >
                    Tüm Kataloğu Göster
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleRetry}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[var(--accent-on-solid)] transition-opacity hover:opacity-90"
                  >
                    Tekrar Dene
                  </button>
                )}
                <Link
                  href="/status"
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-2.5 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  Tarama Durumunu Gör
                </Link>
              </div>
            </section>
          ) : (
            <>
              <section
                aria-label="Ürün listesi"
                className={[
                  "grid grid-cols-1 gap-4 min-[520px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4",
                  isLoading ? "opacity-60 transition-opacity" : "",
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

              {/* Sayfalama */}
              {result.totalPages > 1 && (
                <nav
                  aria-label="Sayfalama"
                  className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 sm:px-4"
                >
                  <button
                    type="button"
                    disabled={page <= 1 || isLoading}
                    onClick={() => handlePageChange(page - 1)}
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    Önceki
                  </button>

                  <span className="text-xs font-medium text-[var(--text-secondary)] sm:text-sm">
                    Sayfa {page} / {result.totalPages}
                  </span>

                  <button
                    type="button"
                    disabled={page >= result.totalPages || isLoading}
                    onClick={() => handlePageChange(page + 1)}
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    Sonraki
                  </button>
                </nav>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
