"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useAccount } from "@/components/account/AccountProvider";
import { ProductCard } from "@/components/catalog/ProductCard";
import { fetchSavedProductsList } from "@/lib/account/client";
import type { CatalogProduct } from "@/lib/catalog/types";

function formatNumber(value: number): string {
  return new Intl.NumberFormat("tr-TR").format(value);
}

export function SavedProductsView({
  onBackToFeed,
}: {
  onBackToFeed?: () => void;
}) {
  const router = useRouter();
  const {
    session,
    isLoading: isAccountLoading,
    savedIdSet,
    savingIds,
    toggleSavedProduct,
  } = useAccount();

  const [savedItems, setSavedItems] = useState<CatalogProduct[]>([]);
  const [isLoadingSaved, setIsLoadingSaved] = useState<boolean>(false);
  const [savedError, setSavedError] = useState<string | null>(null);
  const [bookmarkNotice, setBookmarkNotice] = useState<string | null>(null);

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

  useEffect(() => {
    if (isAccountLoading || !session.authenticated) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        void loadSavedProducts();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isAccountLoading, session.authenticated, loadSavedProducts]);

  const handleToggleSave = useCallback(
    async (productId: string) => {
      setBookmarkNotice(null);
      if (!session.authenticated) {
        router.push("/login?reason=save&next=/saved");
        return;
      }
      const res = await toggleSavedProduct(productId);
      if (res.requiresAuth) {
        router.push("/login?reason=save&next=/saved");
        return;
      }
      if (!res.ok) {
        setBookmarkNotice(
          res.error ?? "Ürün kaydetme durumu güncellenemedi. Tekrar deneyin."
        );
        return;
      }
      if (res.saved === false) {
        setSavedItems((prev) => prev.filter((item) => item.id !== productId));
      }
    },
    [session.authenticated, toggleSavedProduct, router]
  );

  return (
    <section aria-label="Kaydedilen ürünler" className="space-y-6 pb-8">
      {/* Üst Başlık */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-5">
        <div className="space-y-1">
          <span className="font-mono text-[12px] uppercase tracking-[0.04em] text-[var(--text-muted)]">
            /saved · Otomatik Fiyat Takibi
          </span>
          <h1 className="font-editorial text-[26px] font-semibold leading-8 tracking-[-0.02em] text-[var(--text-primary)] md:text-[32px]">
            Kaydedilenler
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/settings#bildirimler"
            className="inline-flex h-9 items-center justify-center rounded-[2px] bg-[var(--accent)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)] transition-opacity duration-[120ms] hover:opacity-90"
          >
            Bildirim Ayarları
          </Link>
          {onBackToFeed ? (
            <button
              type="button"
              onClick={onBackToFeed}
              className="inline-flex h-9 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors duration-[120ms] hover:border-[var(--border-strong)]"
            >
              Tüm Akışa Dön
            </button>
          ) : (
            <Link
              href="/"
              className="inline-flex h-9 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors duration-[120ms] hover:border-[var(--border-strong)]"
            >
              Tüm Akışa Dön
            </Link>
          )}
        </div>
      </div>

      {/* Otomatik Fiyat Düşüşü ve 3 Günlük İndirim Hatırlatması Vurgusu (Hem misafir hem giriş yapılmış durumda) */}
      <div
        role="note"
        className="flex flex-col gap-4 border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5"
      >
        <div className="min-w-0 space-y-1">
          <p className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)]">
            Kaydettiğiniz Ürünler Otomatik Takip Edilir
          </p>
          <p className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
            Beğenip kaydettiğiniz bir ürünün fiyatı tekrar düştüğünde anında{" "}
            <strong className="font-semibold text-[var(--text-primary)]">
              Fiyat Düştü
            </strong>{" "}
            bildirimi, ürün hâlâ indirimdeyse{" "}
            <strong className="font-semibold text-[var(--text-primary)]">
              3 günde bir indirim hatırlatması
            </strong>{" "}
            alırsınız.
          </p>
        </div>
        <Link
          href="/settings#bildirimler"
          className="inline-flex h-10 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-base)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors duration-[120ms] hover:bg-[var(--bg-hover)]"
        >
          Bildirim Ayarları
        </Link>
      </div>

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

      {isAccountLoading ? (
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
      ) : !session.authenticated ? (
        <div className="flex flex-col items-center justify-center gap-5 border border-[var(--border-subtle)] bg-[var(--bg-base)] px-6 py-16 text-center">
          <div className="space-y-2">
            <h2 className="font-editorial text-[18px] font-semibold text-[var(--text-primary)]">
              Kaydedilen Ürünler İçin Giriş Yapın
            </h2>
            <p className="max-w-md text-[13px] leading-relaxed text-[var(--text-muted)]">
              Beğendiğiniz ürünleri kaydederek tekrar indirim anında ve 3 günde
              bir indirim hatırlatması almak için hesabınıza giriş yapın.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Link
              href="/login?next=/saved"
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
            <Link
              href="/settings#bildirimler"
              className="inline-flex h-11 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] px-6 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              Bildirim Ayarları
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
            <h2 className="font-editorial text-[18px] font-semibold text-[var(--text-primary)]">
              Henüz kaydettiğiniz ürün yok
            </h2>
            <p className="max-w-md text-[13px] leading-relaxed text-[var(--text-muted)]">
              İndirim Akışındaki ürün görsellerinin sağ üstündeki yer işareti
              simgesine dokunarak ürünleri buraya ekleyebilirsiniz.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            {onBackToFeed ? (
              <button
                type="button"
                onClick={onBackToFeed}
                className="inline-flex h-11 items-center justify-center rounded-[2px] bg-[var(--accent)] px-6 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)]"
              >
                İndirim Akışına Göz At
              </button>
            ) : (
              <Link
                href="/"
                className="inline-flex h-11 items-center justify-center rounded-[2px] bg-[var(--accent)] px-6 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)]"
              >
                İndirim Akışına Göz At
              </Link>
            )}
            <Link
              href="/settings#bildirimler"
              className="inline-flex h-11 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] px-6 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
            >
              Bildirim Ayarları
            </Link>
          </div>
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
  );
}
