"use client";

import { useState } from "react";
import type { CatalogProduct } from "@/lib/catalog/types";

const MAX_VISIBLE_SIZES = 6;
const HM_CARD_IMAGE_WIDTH = "768";

/**
 * Mevcut DB satırlarındaki ham 2333×3500 H&M (`image.hm.com`) görsellerini
 * güvenli CDN ölçekleme sorgusu (`imwidth=768`) ile hızlı kart boyutuna (~40 KB) indirger.
 */
export function getOptimizedCardImageUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol === "https:" &&
      parsed.hostname.toLowerCase() === "image.hm.com" &&
      !parsed.searchParams.has("imwidth")
    ) {
      parsed.searchParams.set("imwidth", HM_CARD_IMAGE_WIDTH);
      return parsed.toString();
    }
  } catch {
    return rawUrl;
  }
  return rawUrl;
}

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
      <span
        lang="en"
        className="text-[11px] font-medium tracking-[0.04em] text-[var(--text-muted)]"
      >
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

  const resolvedImageUrl = product.imageUrl
    ? getOptimizedCardImageUrl(product.imageUrl)
    : null;
  const showImage = Boolean(resolvedImageUrl) && !imageFailed;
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
    showImage && resolvedImageUrl ? (
      // 20+ harici marka CDN'i olduğu için tembel yüklemeli standart <img> kullanılır.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={resolvedImageUrl}
        alt={`${product.brandName} — ${product.title}`}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setImageFailed(true)}
        className="product-media-img h-full w-full object-cover object-center transition-transform duration-300 ease-[cubic-bezier(0.2,0,0,1)] group-hover:scale-[1.02]"
      />
    ) : (
      <ProductImageFallback
        brandName={product.brandName}
        categoryType={product.categoryType}
      />
    );

  return (
    <article className="group flex min-w-0 flex-col gap-2 rounded-none bg-[var(--bg-base)]">
      {/* 3:4 Stüdyo Görsel Çerçevesi (Koyu temada yumuşatılmış yüzey çerçevesi) */}
      <div className="product-media-frame relative aspect-[3/4] w-full overflow-hidden rounded-[2px]">
        <div className="h-full w-full overflow-hidden dark:rounded-[2px]">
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
        </div>

        {/* Tek İndirim Oranı Rozeti (#DC2626) */}
        {showDiscountBadge ? (
          <span className="pointer-events-none absolute left-2 top-2 rounded-[2px] bg-[var(--sale-red)] px-2 py-1 text-[11px] font-semibold leading-[14px] tracking-[0.04em] text-[var(--on-sale-red)] tabular-nums sm:text-[12px] dark:left-2.5 dark:top-2.5">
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
            className="absolute right-1.5 top-1.5 inline-flex h-8 w-8 items-center justify-center rounded-[2px] bg-white/85 text-[#111111] shadow-xs transition-colors duration-[120ms] ease-out hover:bg-white disabled:opacity-50 dark:right-2.5 dark:top-2.5 dark:bg-[#161618]/85 dark:text-[#F5F5F5] dark:hover:bg-[#161618]"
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
      <div className="flex min-w-0 flex-col gap-1.5 pt-0.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span
            lang="en"
            className="min-w-0 truncate text-[11px] font-semibold leading-[14px] tracking-[0.03em] text-[var(--text-muted)] sm:text-[12px]"
          >
            {product.brandName}
          </span>
          {showLowStock ? (
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium leading-[12px] text-[var(--text-secondary)] sm:text-[11px]">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-amber-500"
              />
              <span>Son Adet</span>
            </span>
          ) : null}
        </div>

        <h2 className="min-w-0 line-clamp-2 text-[13px] font-medium leading-[18px] text-[var(--text-primary)] sm:text-[14px] sm:leading-5">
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

        {/* Tabular-nums Fiyat Satırı: Belirgin güncel fiyat + üstü çizili önceki fiyat */}
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 tabular-nums">
          <span className="text-[14px] font-semibold leading-5 text-[var(--text-primary)] sm:text-[15px]">
            {formatPrice(product.currentPrice, product.currency)}
          </span>
          {compareAtPrice !== null && compareAtPrice > product.currentPrice ? (
            <span className="text-[12px] leading-[18px] text-[var(--text-muted)] line-through sm:text-[13px]">
              {formatPrice(compareAtPrice, product.currency)}
            </span>
          ) : null}
        </div>

        {/* Stoktaki Bedenler (Kompakt Çipler + Son Adet Vurgusu) */}
        {visibleSizes.length > 0 ? (
          <div
            aria-label="Stokta olan bedenler"
            className="flex min-w-0 flex-wrap items-center gap-1 pt-0.5 tabular-nums"
          >
            {visibleSizes.map((size) => {
              const isCritical = criticalSet.has(size);
              return (
                <span
                  key={size}
                  title={isCritical ? `${size} — Son adet` : size}
                  className={[
                    "inline-flex max-w-full items-center gap-1 rounded-[2px] border px-1.5 py-[3px] text-[10px] leading-none sm:text-[11px]",
                    isCritical
                      ? "border-[var(--border-strong)] bg-[var(--bg-subtle)] font-semibold text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-base)] font-medium text-[var(--text-secondary)]",
                  ].join(" ")}
                >
                  {isCritical ? (
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                    />
                  ) : null}
                  <span className="truncate">{size}</span>
                  {isCritical ? (
                    <span className="sr-only"> (son adet)</span>
                  ) : null}
                </span>
              );
            })}
            {hiddenSizeCount > 0 ? (
              <span className="inline-flex items-center px-1 text-[10px] font-medium text-[var(--text-muted)] sm:text-[11px]">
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
