"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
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
  type FeedFilters,
} from "@/lib/catalog/types";
import { CatalogFiltersBar } from "./CatalogFiltersBar";
import { ProductCard } from "./ProductCard";

function formatNumber(value: number): string {
  return new Intl.NumberFormat("tr-TR").format(value);
}

export function CatalogFeedClient({
  initialResult,
}: {
  initialResult: CatalogPageResult;
}) {
  const [filters, setFilters] = useState<FeedFilters>({
    ...DEFAULT_FEED_FILTERS,
  });
  const [searchInput, setSearchInput] = useState<string>("");
  const [page, setPage] = useState<number>(initialResult.page);
  const [result, setResult] = useState<CatalogPageResult>(initialResult);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(false);

  const abortRef = useRef<AbortController | null>(null);
  const hydratedRef = useRef<boolean>(false);

  const fetchCatalog = useCallback(
    async (
      targetFilters: FeedFilters,
      targetPage: number,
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
          initialResult.pageSize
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
        void fetchCatalog(stored.filters, 1);
      }
    });

    return () => {
      cancelled = true;
      if (abortRef.current) {
        abortRef.current.abort();
      }
    };
  }, [fetchCatalog]);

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
      setFilters(nextFilters);
      setPage(1);
      writeStoredFeedFilters(nextFilters);
      void fetchCatalog(nextFilters, 1);
    }, 280);

    return () => window.clearTimeout(timer);
  }, [searchInput, filters, fetchCatalog]);

  const handleFilterChange = useCallback(
    (patch: Partial<FeedFilters>) => {
      const nextFilters: FeedFilters = {
        ...filters,
        ...patch,
      };
      setFilters(nextFilters);
      setPage(1);
      setStorageNotice(null);
      writeStoredFeedFilters(nextFilters);
      void fetchCatalog(nextFilters, 1);
    },
    [filters, fetchCatalog]
  );

  const handleResetFilters = useCallback(() => {
    // Yalnızca yerel akış filtresi anahtarı sıfırlanır; /settings push tercihlerine dokunulmaz.
    const clean = resetStoredFeedFilters();
    setFilters(clean);
    setSearchInput("");
    setPage(1);
    setStorageNotice(null);
    void fetchCatalog(clean, 1);
  }, [fetchCatalog]);

  const handlePageChange = useCallback(
    (nextPage: number) => {
      const bounded = Math.max(
        1,
        Math.min(nextPage, Math.max(1, result.totalPages))
      );
      if (bounded === page) return;
      setPage(bounded);
      void fetchCatalog(filters, bounded);
      if (typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    },
    [filters, page, result.totalPages, fetchCatalog]
  );

  const handleRetry = useCallback(() => {
    void fetchCatalog(filters, page, true);
  }, [filters, page, fetchCatalog]);

  const filtersAreActive = hasActiveFilters(filters);

  return (
    <div className="space-y-5">
      {/* Başlık ve özet istatistik kartları */}
      <section aria-labelledby="feed-heading" className="space-y-4">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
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
          <p className="text-[11px] text-[var(--text-muted)]">
            Yerel filtreler yalnızca bu görünümü etkiler;{" "}
            <Link
              href="/settings"
              className="font-medium text-[var(--accent-text)] underline decoration-[var(--accent)]/50 underline-offset-2 hover:text-[var(--text-primary)]"
            >
              bildirim tercihlerinizden
            </Link>{" "}
            bağımsızdır.
          </p>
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

      {/* Filtreleme ve sıralama çubuğu */}
      <CatalogFiltersBar
        filters={filters}
        searchInput={searchInput}
        onSearchChange={setSearchInput}
        onFilterChange={handleFilterChange}
        onResetFilters={handleResetFilters}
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
                ? "Farklı bir beden, marka veya arama terimi deneyebilir ya da filtreleri sıfırlayarak tüm yetişkin kataloğunu görebilirsiniz."
                : "Tarayıcı çalıştırıldığında 20 markadan doğrulanan ürünler otomatik olarak burada listelenecektir."}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {filtersAreActive ? (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[var(--accent-on-solid)] transition-opacity hover:opacity-90"
              >
                Filtreleri Temizle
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
              <ProductCard key={product.id} product={product} />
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
    </div>
  );
}
