"use client";

import { useState } from "react";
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
      className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[var(--bg-subtle)] px-4 text-center text-[var(--text-muted)]"
      role="img"
      aria-label={`${brandName} ürün görseli mevcut değil`}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-8 w-8 opacity-65"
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
      <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--text-muted)]">
        {brandName}
      </span>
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
  const showLowStock =
    product.hasCriticalStock && product.criticalSizes.length > 0;
  const displayDiscountPercent = Math.round(
    product.effectiveDiscountPercent > 0
      ? product.effectiveDiscountPercent
      : product.listDiscountRate > 0
        ? product.listDiscountRate
        : product.discountRate
  );
  const compareAtPrice =
    product.compareAtPrice ??
    (product.listPrice !== null && product.listPrice > product.currentPrice
      ? product.listPrice
      : product.hasVerifiedDiscount && product.prevVerifiedPrice !== null
        ? product.prevVerifiedPrice
        : null);
  const showDiscountBadge =
    displayDiscountPercent >= 1 &&
    compareAtPrice !== null &&
    compareAtPrice > product.currentPrice;

  const mediaContent =
    showImage && product.imageUrl ? (
      // 20+ harici marka CDN'i olduğu için tembel yüklemeli standart <img> kullanılır.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={product.imageUrl}
        alt={`${product.brandName} — ${product.title}`}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setImageFailed(true)}
        className="h-full w-full object-cover object-center transition-transform duration-300 ease-[cubic-bezier(0.2,0,0,1)] group-hover:scale-[1.02]"
      />
    ) : (
      <ProductImageFallback
        brandName={product.brandName}
        categoryType={product.categoryType}
      />
    );

  return (
    <article className="group flex min-w-0 flex-col gap-2 rounded-none bg-[var(--bg-base)]">
      {/* 3:4 Stüdyo Görsel Çerçevesi */}
      <div className="relative aspect-[3/4] w-full overflow-hidden rounded-none bg-[var(--bg-subtle)]">
        {product.productUrl ? (
          <a
            href={product.productUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`${product.brandName} ${product.title} ürününe git (yeni sekmede açılır)`}
            className="block h-full w-full"
          >
            {mediaContent}
          </a>
        ) : (
          mediaContent
        )}

        {/* İndirim oranı etiketi (#DC2626) — list_price > current_price olduğunda hemen görünür */}
        {showDiscountBadge ? (
          <span className="pointer-events-none absolute left-2 top-2 rounded-none bg-[var(--sale-red)] px-2 py-1 text-[11px] font-semibold leading-[14px] tracking-[0.06em] text-[var(--on-sale-red)] tabular-nums sm:text-[12px]">
            -%{displayDiscountPercent}
          </span>
        ) : null}

        {/* Sağ Üst Yer İşareti (Kaydet) Düğmesi */}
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
            title={isSaved ? "Kaydedilenlerden çıkar" : "Kaydet"}
            onClick={() => onToggleSave(product.id)}
            className="absolute right-1.5 top-1.5 inline-flex h-8 w-8 items-center justify-center rounded-none bg-white/80 text-[#111111] transition-colors duration-[120ms] ease-out hover:bg-white disabled:opacity-50 dark:bg-[#0B0B0C]/75 dark:text-[#F5F5F5] dark:hover:bg-[#0B0B0C]"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill={isSaved ? "currentColor" : "none"}
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="h-[17px] w-[17px]"
            >
              <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />
            </svg>
          </button>
        ) : null}
      </div>

      {/* Görsel Altı Minimalist Bilgi Bloğu */}
      <div className="flex min-w-0 flex-col gap-1 pt-1">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span className="min-w-0 truncate text-[11px] font-medium uppercase leading-[14px] tracking-[0.08em] text-[var(--text-muted)] sm:text-[12px]">
            {product.brandName}
          </span>
          {showLowStock ? (
            <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium leading-[12px] tracking-[0.04em] text-[var(--text-secondary)] sm:text-[11px]">
              Son Adet
            </span>
          ) : null}
        </div>

        <h2 className="min-w-0 truncate text-[13px] font-medium leading-5 text-[var(--text-primary)] sm:text-[14px]">
          {product.productUrl ? (
            <a
              href={product.productUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:underline hover:underline-offset-4"
            >
              {product.title}
            </a>
          ) : (
            product.title
          )}
        </h2>

        {/* Tabular-nums Çift Fiyat Satırı: Üstü çizili normal fiyat + belirgin indirimli fiyat */}
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 tabular-nums">
          {compareAtPrice !== null && compareAtPrice > product.currentPrice ? (
            <span className="text-[12px] leading-[18px] text-[var(--text-muted)] line-through sm:text-[13px]">
              {formatPrice(compareAtPrice, product.currency)}
            </span>
          ) : null}
          <span className="text-[13px] font-semibold leading-5 text-[var(--text-primary)] sm:text-[14px]">
            {formatPrice(product.currentPrice, product.currency)}
          </span>
          {showDiscountBadge ? (
            <span className="text-[11px] font-semibold leading-[14px] text-[var(--sale-red)]">
              -%{displayDiscountPercent}
            </span>
          ) : null}
        </div>

        {/* Stoktaki Bedenler */}
        {visibleSizes.length > 0 ? (
          <div
            aria-label="Stokta olan bedenler"
            className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 overflow-hidden pt-0.5 text-[11px] font-medium leading-[14px] tracking-[0.06em] text-[var(--text-muted)] tabular-nums sm:text-[12px]"
          >
            {visibleSizes.map((size) => {
              const isCritical = criticalSet.has(size);
              return (
                <span
                  key={size}
                  title={isCritical ? `${size} — Son adet` : size}
                  className={
                    isCritical
                      ? "max-w-full truncate text-[var(--text-primary)] underline underline-offset-2"
                      : "max-w-full truncate"
                  }
                >
                  {size}
                  {isCritical ? (
                    <span className="sr-only"> (son adet)</span>
                  ) : null}
                </span>
              );
            })}
            {hiddenSizeCount > 0 ? (
              <span className="shrink-0 text-[var(--text-muted)]">
                +{hiddenSizeCount}
              </span>
            ) : null}
          </div>
        ) : (
          <span className="pt-0.5 text-[11px] leading-[14px] text-[var(--text-muted)]">
            Stok bilgisi güncelleniyor
          </span>
        )}
      </div>
    </article>
  );
}
