"use client";

import { useState } from "react";
import { GENDER_LABELS } from "@/lib/brands";
import type { CatalogProduct } from "@/lib/catalog/types";

const MAX_VISIBLE_SIZES = 6;

function formatPrice(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat("tr-TR", {
      style: "currency",
      currency,
      minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

function ProductImageFallback({
  brandName,
  categoryType,
}: {
  brandName: string;
  categoryType: CatalogProduct["categoryType"];
}) {
  return (
    <div
      className="flex h-full w-full flex-col items-center justify-center gap-2.5 bg-[var(--bg-subtle)] px-4 text-center text-[var(--text-muted)]"
      role="img"
      aria-label={`${brandName} ürün görseli mevcut değil`}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-10 w-10 opacity-80"
      >
        {categoryType === "shoes" ? (
          <>
            <path d="M3 16.5V13l4-1 3-4 4 3 4.5 1.2A2.5 2.5 0 0 1 20.5 14.6V17H4a1 1 0 0 1-1-.5Z" />
            <path d="M3 17h18" />
          </>
        ) : (
          <>
            <path d="M12 4a2 2 0 0 1 2 2c0 1-.8 1.6-2 2.4L4 13.5A1.5 1.5 0 0 0 5 16h14a1.5 1.5 0 0 0 1-2.5L12 8.4" />
            <path d="M6 16v3h12v-3" />
          </>
        )}
      </svg>
      <div className="space-y-0.5">
        <p className="text-xs font-semibold text-[var(--text-secondary)]">
          {brandName}
        </p>
        <p className="text-[11px] text-[var(--text-muted)]">
          Görsel önizleme yok
        </p>
      </div>
    </div>
  );
}

export interface ProductCardProps {
  product: CatalogProduct;
  isSaved?: boolean;
  isSaving?: boolean;
  onToggleSave?: (productId: string) => void;
}

export function ProductCard({
  product,
  isSaved = false,
  isSaving = false,
  onToggleSave,
}: ProductCardProps) {
  const [imageFailed, setImageFailed] = useState(false);

  const showImage = Boolean(product.imageUrl) && !imageFailed;
  const criticalSet = new Set(product.criticalSizes);
  const visibleSizes = product.inStockSizes.slice(0, MAX_VISIBLE_SIZES);
  const hiddenSizeCount = Math.max(
    0,
    product.inStockSizes.length - visibleSizes.length
  );
  const hasStoreListDiff =
    !product.hasVerifiedDiscount &&
    product.listPrice !== null &&
    product.listPrice > product.currentPrice;

  return (
    <article className="group flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] transition-colors hover:border-[var(--border-strong)]">
      {/* Sabit en-boy oranlı görsel alanı (CLS önleme) */}
      <div className="relative aspect-[3/4] w-full overflow-hidden bg-[var(--bg-subtle)]">
        {showImage && product.imageUrl ? (
          // 20+ harici marka CDN'i olduğu için tembel yüklemeli standart <img> kullanılır.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={product.imageUrl}
            alt={`${product.brandName} — ${product.title}`}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImageFailed(true)}
            className="h-full w-full object-cover object-center transition-transform duration-300 group-hover:scale-[1.02]"
          />
        ) : (
          <ProductImageFallback
            brandName={product.brandName}
            categoryType={product.categoryType}
          />
        )}

        {/* Rozetler: yalnızca doğrulanmış gerçek indirim & gerçek kritik stok */}
        <div className="pointer-events-none absolute inset-x-2.5 top-2.5 flex flex-wrap items-start justify-between gap-1.5">
          {product.hasVerifiedDiscount ? (
            <span className="inline-flex items-center gap-1 rounded-lg border border-[var(--discount-border)] bg-[var(--discount-bg)]/95 px-2.5 py-1 text-xs font-bold tracking-tight text-[var(--discount-text)] shadow-sm backdrop-blur-sm">
              -%{Math.round(product.discountRate)} Gerçek İndirim
            </span>
          ) : (
            <span />
          )}

          {product.hasCriticalStock && product.criticalSizes.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded-lg border border-[var(--critical-border)] bg-[var(--critical-bg)]/95 px-2.5 py-1 text-xs font-semibold text-[var(--critical-text)] shadow-sm backdrop-blur-sm">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-[var(--critical-text)]"
              />
              Kritik Stok
            </span>
          )}
        </div>
      </div>

      {/* Kart gövdesi */}
      <div className="flex flex-1 flex-col gap-3 p-3.5 sm:p-4">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="truncate font-semibold text-[var(--accent-text)]">
            {product.brandName}
          </span>
          <span className="shrink-0 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
            {GENDER_LABELS[product.gender]}
          </span>
        </div>

        <h3 className="line-clamp-2 min-h-[2.5rem] text-sm font-medium leading-snug text-[var(--text-primary)]">
          {product.title}
        </h3>

        {/* Fiyat bloğu */}
        <div className="space-y-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-lg font-bold tracking-tight text-[var(--text-primary)]">
              {formatPrice(product.currentPrice, product.currency)}
            </span>

            {product.hasVerifiedDiscount &&
              product.prevVerifiedPrice !== null && (
                <span className="text-xs font-medium text-[var(--text-muted)] line-through">
                  {formatPrice(product.prevVerifiedPrice, product.currency)}
                </span>
              )}
          </div>

          {product.hasVerifiedDiscount ? (
            <p className="text-[11px] font-medium text-[var(--discount-text)]">
              Önceki gözlenen fiyata göre doğrulandı
            </p>
          ) : hasStoreListDiff && product.listPrice !== null ? (
            <p className="text-[11px] text-[var(--text-muted)]">
              Mağaza liste fiyatı:{" "}
              <span className="line-through">
                {formatPrice(product.listPrice, product.currency)}
              </span>
            </p>
          ) : (
            <p className="text-[11px] text-[var(--text-muted)]">
              Güncel katalog fiyatı
            </p>
          )}
        </div>

        {/* Stokta olan bedenler (bilinmeyen stok sahte aciliyet olarak sunulmaz) */}
        <div className="space-y-1.5">
          {visibleSizes.length > 0 ? (
            <div
              className="flex flex-wrap gap-1.5"
              aria-label="Stokta olan bedenler"
            >
              {visibleSizes.map((size) => {
                const isCritical = criticalSet.has(size);
                return (
                  <span
                    key={size}
                    title={isCritical ? `${size} — Kritik stok` : size}
                    className={[
                      "inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium",
                      isCritical
                        ? "border-[var(--critical-border)] bg-[var(--critical-bg)] text-[var(--critical-text)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]",
                    ].join(" ")}
                  >
                    {size}
                    {isCritical && (
                      <span className="sr-only"> (kritik stok)</span>
                    )}
                  </span>
                );
              })}
              {hiddenSizeCount > 0 && (
                <span className="inline-flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                  +{hiddenSizeCount}
                </span>
              )}
            </div>
          ) : (
            <p className="text-xs text-[var(--text-muted)]">
              Stoklu beden bilgisi güncelleniyor
            </p>
          )}

          {product.hasCriticalStock && product.criticalSizes.length > 0 && (
            <p className="text-[11px] text-[var(--critical-text)]">
              Kritik bedenler: {product.criticalSizes.slice(0, 4).join(", ")}
              {product.criticalSizes.length > 4
                ? ` +${product.criticalSizes.length - 4}`
                : ""}
            </p>
          )}
        </div>

        {/* Güvenli dış ürün bağlantısı + tek tıkla Kaydet (Yer İşareti) */}
        <div className="mt-auto flex items-center gap-2 pt-1">
          {product.productUrl ? (
            <a
              href={product.productUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${product.brandName} ${product.title} ürününe git (yeni sekmede açılır)`}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3.5 py-2 text-sm font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)]"
            >
              <span>Ürüne Git</span>
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4 shrink-0"
              >
                <path d="M7 17 17 7" />
                <path d="M7 7h10v10" />
              </svg>
            </a>
          ) : (
            <span className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-3.5 py-2 text-xs font-medium text-[var(--text-muted)]">
              Güvenli bağlantı doğrulanamadı
            </span>
          )}

          {onToggleSave ? (
            <button
              type="button"
              disabled={isSaving}
              aria-pressed={isSaved}
              aria-label={
                isSaved
                  ? `${product.title} ürününü kaydedilenlerden çıkar`
                  : `${product.title} ürününü kaydet`
              }
              title={isSaved ? "Kaydedilenlerden çıkar" : "Ürünü kaydet"}
              onClick={() => onToggleSave(product.id)}
              className={[
                "inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl border transition-colors disabled:opacity-60",
                isSaved
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] hover:bg-[var(--accent-soft)]/80"
                  : "border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent-text)]",
              ].join(" ")}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill={isSaved ? "currentColor" : "none"}
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-5 w-5"
              >
                <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />
              </svg>
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}
