"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccount } from "@/components/account/AccountProvider";
import { fetchSavedProductsList } from "@/lib/account/client";
import {
  getProfileCategorizedSizes,
  mapProfileGenderToAdultGenders,
  type UserProfile,
} from "@/lib/account/types";
import { hasActiveFilters, normalizeSearchQuery } from "@/lib/catalog/sanitize";
import {
  hasAnyCategorizedSizes,
  resolveTargetSizesForBucket,
} from "@/lib/sizes";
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

  let hasSizeRestriction = false;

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
  const [filters, setFilters] = useState<FeedFilters>({
    ...DEFAULT_FEED_FILTERS,
  });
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
        if (stored.filters.q) {
          setSearchInput(stored.filters.q);
        }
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
  }, [fetchCatalog, setSearchInput]);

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
  }, [
    session.authenticated,
    session.profile,
    useProfileFilter,
    fetchCatalog,
    setSearchInput,
  ]);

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
    <div className="space-y-4">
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
        /* KAYDEDİLEN ÜRÜNLER GÖRÜNÜMÜ */
        <section aria-label="Kaydedilen ürünler" className="space-y-8">
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-5">
            <div className="space-y-1">
              <span className="font-mono text-[12px] uppercase tracking-[0.04em] text-[var(--text-muted)]">
                /kaydedilenler
              </span>
              <h2 className="font-editorial text-[26px] font-semibold leading-8 tracking-[-0.02em] text-[var(--text-primary)] md:text-[32px]">
                Kaydedilenler
              </h2>
            </div>

            <button
              type="button"
              onClick={() => handleSwitchView("all")}
              className="inline-flex h-9 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors duration-[120ms] hover:border-[var(--border-strong)]"
            >
              Tüm Akışa Dön
            </button>
          </div>

          {!session.authenticated ? (
            <div className="flex flex-col items-center justify-center gap-5 border border-[var(--border-subtle)] bg-[var(--bg-base)] px-6 py-16 text-center">
              <div className="space-y-2">
                <h3 className="font-editorial text-[18px] font-semibold text-[var(--text-primary)]">
                  Kaydedilen Ürünler İçin Giriş Yapın
                </h3>
                <p className="max-w-md text-[13px] leading-relaxed text-[var(--text-muted)]">
                  Beğendiğiniz ürünleri yer işareti ile kaydedip telefon ve
                  bilgisayarınızda senkronize takip etmek için hesabınıza giriş
                  yapın.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3">
                <Link
                  href="/login?next=/?view=saved"
                  className="inline-flex h-11 items-center justify-center rounded-[2px] bg-[var(--accent)] px-6 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)] transition-opacity hover:opacity-90"
                >
                  Giriş Yap
                </Link>
                <Link
                  href="/register"
                  className="inline-flex h-11 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] px-6 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
                >
                  Hesap Oluştur
                </Link>
              </div>
            </div>
          ) : isLoadingSaved ? (
            <div className="grid grid-cols-2 gap-x-3 gap-y-8 sm:gap-x-6 sm:gap-y-10 lg:grid-cols-4 lg:gap-x-6 lg:gap-y-12">
              {Array.from({ length: 4 }).map((_, idx) => (
                <div key={idx} className="space-y-2.5">
                  <div className="aspect-[3/4] w-full animate-pulse bg-[var(--bg-subtle)]" />
                  <div className="h-3 w-16 animate-pulse bg-[var(--bg-subtle)]" />
                  <div className="h-4 w-4/5 animate-pulse bg-[var(--bg-subtle)]" />
                  <div className="h-4 w-20 animate-pulse bg-[var(--bg-subtle)]" />
                </div>
              ))}
            </div>
          ) : savedError ? (
            <div
              role="alert"
              className="flex flex-col items-center justify-center gap-4 border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] px-6 py-12 text-center"
            >
              <p className="text-[14px] text-[var(--status-failed-text)]">
                {savedError}
              </p>
              <button
                type="button"
                onClick={() => void loadSavedProducts()}
                className="inline-flex h-10 items-center justify-center rounded-[2px] bg-[var(--accent)] px-5 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)]"
              >
                Tekrar Dene
              </button>
            </div>
          ) : savedItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-5 border border-[var(--border-subtle)] bg-[var(--bg-base)] px-6 py-16 text-center">
              <div className="space-y-2">
                <h3 className="font-editorial text-[18px] font-semibold text-[var(--text-primary)]">
                  Henüz kaydettiğiniz ürün yok
                </h3>
                <p className="max-w-md text-[13px] leading-relaxed text-[var(--text-muted)]">
                  İndirim Akışındaki ürün görsellerinin sağ üstündeki yer
                  işareti simgesine dokunarak ürünleri buraya ekleyebilirsiniz.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleSwitchView("all")}
                className="inline-flex h-11 items-center justify-center rounded-[2px] bg-[var(--accent)] px-6 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)]"
              >
                İndirim Akışına Göz At
              </button>
            </div>
          ) : (
            <>
              <p className="text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--text-muted)] tabular-nums">
                {formatNumber(savedItems.length)} kaydedilen ürün
              </p>
              <div className="grid grid-cols-2 gap-x-3 gap-y-8 sm:gap-x-6 sm:gap-y-10 lg:grid-cols-4 lg:gap-x-6 lg:gap-y-12">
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

          {/* İnce Sonuç Meta Satırı */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 text-[12px] text-[var(--text-muted)] tabular-nums">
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
              {result.ok ? (
                <span className="hidden sm:inline">
                  {formatNumber(result.overview.verifiedDiscountCount)} gerçek
                  indirim · {formatNumber(result.overview.criticalStockCount)}{" "}
                  son adet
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
                    ? "Farklı bir marka, kategori veya arama terimi deneyebilir ya da filtreleri sıfırlayarak tüm kataloğu görebilirsiniz."
                    : "Tarayıcı çalıştırıldığında 20 markadan doğrulanan ürünler otomatik olarak burada listelenecektir."}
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
                  "grid grid-cols-2 gap-x-3 gap-y-8 sm:gap-x-6 sm:gap-y-10 lg:grid-cols-4 lg:gap-x-6 lg:gap-y-12",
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

              {/* Minimalist Sayfalama Çubuğu */}
              {result.totalPages > 1 ? (
                <nav
                  aria-label="Sayfalama"
                  className="mt-10 flex items-center justify-between gap-4 border-t border-[var(--border-subtle)] pt-6"
                >
                  <button
                    type="button"
                    disabled={page <= 1 || isLoading}
                    onClick={() => handlePageChange(page - 1)}
                    className="inline-flex h-10 min-w-[96px] items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors duration-[120ms] hover:border-[var(--border-strong)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Önceki
                  </button>

                  <span className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums">
                    {page} / {result.totalPages}
                  </span>

                  <button
                    type="button"
                    disabled={page >= result.totalPages || isLoading}
                    onClick={() => handlePageChange(page + 1)}
                    className="inline-flex h-10 min-w-[96px] items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors duration-[120ms] hover:border-[var(--border-strong)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Sonraki
                  </button>
                </nav>
              ) : null}
            </>
          )}
        </>
      )}
    </div>
  );
}
