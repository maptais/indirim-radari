"use client";

import {
  OUTERWEAR_EU_SIZES,
  OUTERWEAR_LETTER_SIZES,
  PANTS_LETTER_SIZES,
  PANTS_WAIST_EU_SIZES,
  SHOE_SIZE_OPTIONS,
  TOP_CLOTHING_SIZES,
} from "@/lib/sizes";

interface CategorizedSizeSelectorProps {
  clothingSizes: readonly string[];
  outerwearSizes: readonly string[];
  pantsSizes: readonly string[];
  shoeSizes: readonly string[];
  onToggleClothingSize: (size: string) => void;
  onToggleOuterwearSize: (size: string) => void;
  onTogglePantsSize: (size: string) => void;
  onToggleShoeSize: (size: string) => void;
}

function getSizeButtonClass(active: boolean, extra = ""): string {
  return [
    "inline-flex items-center justify-center rounded-none border text-[12px] font-semibold transition-colors duration-[120ms]",
    active
      ? "border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-on-solid)]"
      : "border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-primary)] hover:border-[var(--border-strong)]",
    extra,
  ]
    .filter(Boolean)
    .join(" ");
}

export function CategorizedSizeSelector({
  clothingSizes,
  outerwearSizes,
  pantsSizes,
  shoeSizes,
  onToggleClothingSize,
  onToggleOuterwearSize,
  onTogglePantsSize,
  onToggleShoeSize,
}: CategorizedSizeSelectorProps) {
  return (
    <div className="space-y-6">
      {/* 1. Üst Giyim */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-primary)]">
            Üst Giyim{" "}
            <span className="font-normal normal-case tracking-normal text-[var(--text-muted)]">
              (Tişört, Kazak, Gömlek, Sweatshirt)
            </span>
          </p>
          {clothingSizes.length > 0 ? (
            <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
              {clothingSizes.length} seçili
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {TOP_CLOTHING_SIZES.map((size) => {
            const active = clothingSizes.includes(size);
            return (
              <button
                key={`top-${size}`}
                type="button"
                aria-pressed={active}
                onClick={() => onToggleClothingSize(size)}
                className={getSizeButtonClass(active, "h-10 min-w-[46px] px-3")}
              >
                {size}
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. Dış Giyim */}
      <div className="space-y-3 border-t border-[var(--border-subtle)] pt-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-primary)]">
            Dış Giyim{" "}
            <span className="font-normal normal-case tracking-normal text-[var(--text-muted)]">
              (Kaban, Mont, Ceket)
            </span>
          </p>
          {outerwearSizes.length > 0 ? (
            <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
              {outerwearSizes.length} seçili
            </span>
          ) : null}
        </div>
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {OUTERWEAR_LETTER_SIZES.map((size) => {
              const active = outerwearSizes.includes(size);
              return (
                <button
                  key={`outer-${size}`}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onToggleOuterwearSize(size)}
                  className={getSizeButtonClass(
                    active,
                    "h-10 min-w-[46px] px-3"
                  )}
                >
                  {size}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
              EU
            </span>
            {OUTERWEAR_EU_SIZES.map((size) => {
              const active = outerwearSizes.includes(size);
              return (
                <button
                  key={`outer-eu-${size}`}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onToggleOuterwearSize(size)}
                  className={getSizeButtonClass(
                    active,
                    "h-10 min-w-[44px] px-2.5 tabular-nums"
                  )}
                >
                  {size}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 3. Alt Giyim / Pantolon */}
      <div className="space-y-3 border-t border-[var(--border-subtle)] pt-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-primary)]">
            Alt Giyim / Pantolon{" "}
            <span className="font-normal normal-case tracking-normal text-[var(--text-muted)]">
              (Jean &amp; Kumaş)
            </span>
          </p>
          {pantsSizes.length > 0 ? (
            <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
              {pantsSizes.length} seçili
            </span>
          ) : null}
        </div>
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {PANTS_LETTER_SIZES.map((size) => {
              const active = pantsSizes.includes(size);
              return (
                <button
                  key={`pants-${size}`}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onTogglePantsSize(size)}
                  className={getSizeButtonClass(
                    active,
                    "h-10 min-w-[46px] px-3"
                  )}
                >
                  {size}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
              Bel / EU
            </span>
            {PANTS_WAIST_EU_SIZES.map((size) => {
              const active = pantsSizes.includes(size);
              return (
                <button
                  key={`pants-eu-${size}`}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onTogglePantsSize(size)}
                  className={getSizeButtonClass(
                    active,
                    "h-10 min-w-[42px] px-2.5 tabular-nums"
                  )}
                >
                  {size}
                </button>
              );
            })}
          </div>
          <p className="text-[12px] text-[var(--text-muted)]">
            Mağazalardan 34/32 gibi bel/boy biçiminde gelen pantolonlar
            seçtiğiniz bel numarasıyla eşleşir.
          </p>
        </div>
      </div>

      {/* 4. Ayakkabı Numaraları (36–46, 0.5 adımlı — masaüstünde kompakt 2 satır) */}
      <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-primary)]">
            Ayakkabı Numaraları{" "}
            <span className="font-normal normal-case tracking-normal text-[var(--text-muted)]">
              (EU · 36 – 46, buçuklu dahil)
            </span>
          </p>
          {shoeSizes.length > 0 ? (
            <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
              {shoeSizes.length} seçili
            </span>
          ) : null}
        </div>
        <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-7 md:grid-cols-11">
          {SHOE_SIZE_OPTIONS.map((size) => {
            const active = shoeSizes.includes(size);
            return (
              <button
                key={`shoe-${size}`}
                type="button"
                aria-pressed={active}
                onClick={() => onToggleShoeSize(size)}
                className={getSizeButtonClass(
                  active,
                  "h-10 min-w-0 px-1 tabular-nums"
                )}
              >
                {size}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
