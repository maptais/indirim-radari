import Link from "next/link";
import type { BrandCategoryType } from "@/lib/brands";
import {
  isHealthyOnlineBrandStatus,
  resolveBrandStatusNote,
} from "@/lib/status/repository";
import type {
  BrandScrapeStatus,
  BrandStatusNote,
  SystemStatusResult,
} from "@/lib/status/types";
import { StatusRefreshButton } from "./StatusRefreshButton";

function formatNumber(value: number): string {
  return new Intl.NumberFormat("tr-TR").format(value);
}

function formatTimestamp(iso: string | null): string {
  if (!iso) {
    return "Henüz tarama yok";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "Henüz tarama yok";
  }
  return new Intl.DateTimeFormat("tr-TR", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Istanbul",
  }).format(date);
}

function formatTimeOnly(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("tr-TR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Istanbul",
  }).format(date);
}

function formatDurationMs(durationMs: number | null): string {
  if (durationMs === null || durationMs < 0) {
    return "—";
  }
  if (durationMs < 1000) {
    return `${durationMs} ms`;
  }
  const totalSeconds = durationMs / 1000;
  if (totalSeconds < 60) {
    return `${new Intl.NumberFormat("tr-TR", {
      maximumFractionDigits: 1,
    }).format(totalSeconds)} sn`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = Math.round(totalSeconds % 60);
  return `${minutes} dk ${remainingSeconds} sn`;
}

function getCategoryLabel(categoryType: BrandCategoryType): string {
  if (categoryType === "shoes") return "Ayakkabı";
  if (categoryType === "mixed") return "Giyim, Ayakkabı";
  return "Giyim";
}

function getStatusIndicator(brand: BrandScrapeStatus): {
  label: string;
  dotClass: string;
  textClass: string;
  badgeClass?: string;
} {
  if (!brand.enabled || brand.status === "disabled") {
    return {
      label: "Devre Dışı / Pasif",
      dotClass: "bg-[var(--text-muted)]",
      textClass: "text-[var(--text-muted)]",
      badgeClass:
        "inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium uppercase tracking-[0.04em]",
    };
  }

  if (isHealthyOnlineBrandStatus(brand)) {
    return {
      label: "Çevrimiçi",
      dotClass: "bg-emerald-500",
      textClass: "text-emerald-700 dark:text-emerald-400",
      badgeClass:
        "inline-flex items-center gap-1.5 rounded-[2px] border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium uppercase tracking-[0.04em]",
    };
  }

  switch (brand.status) {
    case "partial":
      return {
        label: "Kısmi",
        dotClass: "bg-amber-500",
        textClass: "text-[var(--status-partial-text)]",
        badgeClass:
          "inline-flex items-center gap-1.5 rounded-[2px] border border-amber-500/30 bg-[var(--status-partial-bg)] px-2 py-0.5 text-[11px] font-medium uppercase tracking-[0.04em]",
      };
    case "failed":
      return {
        label: "Başarısız",
        dotClass: "bg-[var(--sale-red)]",
        textClass: "text-[var(--status-failed-text)]",
        badgeClass:
          "inline-flex items-center gap-1.5 rounded-[2px] border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] px-2 py-0.5 text-[11px] font-medium uppercase tracking-[0.04em]",
      };
    case "no_data":
    default:
      return {
        label: "Bekliyor",
        dotClass: "bg-[var(--text-muted)]",
        textClass: "text-[var(--text-muted)]",
      };
  }
}

function getStatusNoteClassName(note: BrandStatusNote): string {
  if (note.tone === "neutral") {
    return "mt-1 text-[11px] text-[var(--text-muted)]";
  }
  if (note.tone === "warning") {
    return "mt-1 text-[11px] font-medium text-[var(--status-partial-text)]";
  }
  return note.isCode
    ? "mt-1 font-mono text-[11px] text-[var(--status-failed-text)]"
    : "mt-1 text-[11px] font-medium text-[var(--status-failed-text)]";
}

function BrandStatusRow({ brand }: { brand: BrandScrapeStatus }) {
  const indicator = getStatusIndicator(brand);
  const isDisabled = brand.status === "disabled" || !brand.enabled;
  const statusNote = resolveBrandStatusNote(brand);

  return (
    <div
      className={`grid grid-cols-2 items-center gap-x-4 gap-y-3 py-4 md:grid-cols-12 ${
        isDisabled ? "opacity-65" : ""
      }`}
    >
      {/* Marka & Kategori */}
      <div className="col-span-2 flex min-w-0 flex-col gap-0.5 md:col-span-4">
        <span className="font-editorial truncate text-[15px] font-semibold uppercase leading-[22px] tracking-[0.04em] text-[var(--text-primary)] sm:text-[16px]">
          {brand.name}
        </span>
        <span className="truncate text-[13px] leading-[18px] text-[var(--text-muted)]">
          {brand.slug} · {getCategoryLabel(brand.categoryType)}
        </span>
        {statusNote ? (
          <span className={getStatusNoteClassName(statusNote)}>
            {statusNote.text}
          </span>
        ) : null}
      </div>

      {/* İndeks */}
      <div className="flex min-w-0 flex-col gap-0.5 md:col-span-3">
        <span className="text-[11px] font-medium uppercase leading-[14px] tracking-[0.08em] text-[var(--text-muted)]">
          İndeks
        </span>
        <span className="text-[13px] leading-[18px] text-[var(--text-primary)] tabular-nums">
          {formatNumber(brand.activeProductCount)} ürün
        </span>
      </div>

      {/* Tarama Süresi & Son Çalışma */}
      <div className="flex min-w-0 flex-col gap-0.5 md:col-span-3">
        <span className="text-[11px] font-medium uppercase leading-[14px] tracking-[0.08em] text-[var(--text-muted)]">
          Son Tarama
        </span>
        <span className="truncate font-mono text-[12px] leading-[16px] tracking-[0.02em] text-[var(--text-primary)] tabular-nums">
          {isDisabled
            ? "Pasif marka"
            : `${formatDurationMs(brand.durationMs)} · ${formatTimestamp(
                brand.finishedAt
              )}`}
        </span>
      </div>

      {/* Durum */}
      <div className="col-span-2 flex items-center justify-start gap-2 md:col-span-2 md:justify-end">
        {indicator.badgeClass ? (
          <span
            title={`Durum: ${brand.status}`}
            className={`${indicator.badgeClass} ${indicator.textClass}`}
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${indicator.dotClass}`}
            />
            {indicator.label}
          </span>
        ) : (
          <>
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${indicator.dotClass}`}
            />
            <span
              title={`Durum: ${brand.status}`}
              className={`text-[13px] leading-[18px] ${indicator.textClass}`}
            >
              {indicator.label}
            </span>
          </>
        )}
      </div>
    </div>
  );
}

export function StatusView({ result }: { result: SystemStatusResult }) {
  const { summary, catalog, groups } = result;
  const onlineCount = summary.onlineCount ?? summary.completeCount;
  const warningPartialCount =
    summary.warningPartialCount ??
    Math.max(0, summary.partialCount - Math.max(0, onlineCount - summary.completeCount));
  const activeBrandsCount = onlineCount + warningPartialCount;
  const averageDiscountPercent = catalog.averageDiscountPercent ?? 0;
  const discountedProductCount =
    catalog.discountedProductCount ??
    (catalog.verifiedDiscountCount > 0
      ? catalog.verifiedDiscountCount
      : catalog.totalActive);

  return (
    <div className="flex flex-col gap-10 pb-8 sm:gap-12">
      {/* Üst Başlık ve Yenileme Çubuğu */}
      <section
        aria-labelledby="status-heading"
        className="flex flex-wrap items-end justify-between gap-6 border-b border-[var(--border-subtle)] pb-6"
      >
        <div className="flex flex-col gap-1">
          <span className="font-mono text-[12px] font-medium uppercase leading-4 tracking-[0.02em] text-[var(--text-muted)]">
            /status · {summary.totalGroups} GRUP · {summary.enabledBrands} AKTİF MARKA
            {summary.disabledCount > 0 ? ` · ${summary.disabledCount} PASİF` : ""}
          </span>
          <h1
            id="status-heading"
            className="font-editorial text-[26px] font-semibold leading-[32px] tracking-[-0.02em] text-[var(--text-primary)] md:text-[36px] md:leading-[42px]"
          >
            Sistem Durumu
          </h1>
          <p className="text-[13px] leading-[18px] text-[var(--text-muted)]">
            Mağaza tarama servisleri, aktif ürün indeksi ve çalışma süreleri (
            <code className="font-mono text-[12px] text-[var(--text-secondary)]">
              public_scrape_status
            </code>
            ).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <span className="font-mono text-[12px] font-medium leading-4 tracking-[0.02em] text-[var(--text-muted)] tabular-nums">
            Son kontrol: {formatTimeOnly(result.fetchedAt)}
          </span>
          <StatusRefreshButton label="Yenile" />
        </div>
      </section>

      {/* Hata veya Eksik Yapılandırma Bildirimi */}
      {!result.ok && result.errorMessage ? (
        <div
          role="alert"
          className="flex flex-col gap-4 border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] p-5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="space-y-1">
            <h2 className="text-[13px] font-semibold uppercase tracking-[0.06em] text-[var(--status-failed-text)]">
              {result.errorCode === "config_missing"
                ? "Veritabanı Bağlantısı Yapılandırılmadı"
                : "Sistem Durumu Alınamadı"}
            </h2>
            <p className="text-[13px] leading-relaxed text-[var(--text-primary)]">
              {result.errorMessage}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <StatusRefreshButton label="Tekrar Dene" variant="primary" />
            <Link
              href="/"
              className="inline-flex h-9 items-center justify-center rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-base)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)]"
            >
              Akışa Dön
            </Link>
          </div>
        </div>
      ) : null}

      {/* 4 Hairline KPI Metrik Izgarası */}
      <section aria-label="Temel sistem metrikleri">
        <div className="grid grid-cols-2 border-l border-t border-[var(--border-subtle)] lg:grid-cols-4">
          <div className="flex flex-col gap-2 border-b border-r border-[var(--border-subtle)] p-4 sm:p-6">
            <span className="text-[11px] font-medium uppercase leading-[14px] tracking-[0.08em] text-[var(--text-muted)] sm:text-[12px]">
              Aktif Mağaza
            </span>
            <span className="font-editorial text-[26px] font-semibold leading-[32px] tracking-[-0.02em] text-[var(--text-primary)] tabular-nums md:text-[36px] md:leading-[42px]">
              {activeBrandsCount} / {summary.enabledBrands}
            </span>
            <span className="text-[12px] leading-[18px] text-[var(--text-muted)] sm:text-[13px]">
              {onlineCount} çevrimiçi
              {warningPartialCount > 0 ? ` · ${warningPartialCount} kısmi` : ""} ·{" "}
              {summary.failedCount} hata
              {summary.disabledCount > 0
                ? ` · ${summary.disabledCount} pasif`
                : ""}
            </span>
          </div>

          <div className="flex flex-col gap-2 border-b border-r border-[var(--border-subtle)] p-4 sm:p-6">
            <span className="text-[11px] font-medium uppercase leading-[14px] tracking-[0.08em] text-[var(--text-muted)] sm:text-[12px]">
              İndirimli Ürün
            </span>
            <span className="font-editorial text-[26px] font-semibold leading-[32px] tracking-[-0.02em] text-[var(--text-primary)] tabular-nums md:text-[36px] md:leading-[42px]">
              {formatNumber(catalog.totalActive)}
            </span>
            <span className="text-[12px] leading-[18px] text-[var(--text-muted)] sm:text-[13px]">
              Yetişkin indirim kataloğu
            </span>
          </div>

          <div className="flex flex-col gap-2 border-b border-r border-[var(--border-subtle)] p-4 sm:p-6">
            <span className="text-[11px] font-medium uppercase leading-[14px] tracking-[0.08em] text-[var(--text-muted)] sm:text-[12px]">
              {averageDiscountPercent > 0 ? "Ort. İndirim" : "İndirimli Ürün"}
            </span>
            <span className="font-editorial text-[26px] font-semibold leading-[32px] tracking-[-0.02em] text-[var(--text-primary)] tabular-nums md:text-[36px] md:leading-[42px]">
              {averageDiscountPercent > 0
                ? `-%${averageDiscountPercent}`
                : formatNumber(discountedProductCount)}
            </span>
            <span className="text-[12px] leading-[18px] text-[var(--text-muted)] sm:text-[13px]">
              {averageDiscountPercent > 0
                ? `${formatNumber(discountedProductCount)} aktif indirimli ürün`
                : "Canlı mağaza indirimi"}
            </span>
          </div>

          <div className="flex flex-col gap-2 border-b border-r border-[var(--border-subtle)] p-4 sm:p-6">
            <span className="text-[11px] font-medium uppercase leading-[14px] tracking-[0.08em] text-[var(--text-muted)] sm:text-[12px]">
              Kritik Stok
            </span>
            <span className="font-editorial text-[26px] font-semibold leading-[32px] tracking-[-0.02em] text-[var(--text-primary)] tabular-nums md:text-[36px] md:leading-[42px]">
              {formatNumber(catalog.criticalStockCount)}
            </span>
            <span className="truncate text-[12px] leading-[18px] text-[var(--text-muted)] sm:text-[13px]">
              Son tarama: {formatTimestamp(summary.latestFinishedAt)}
            </span>
          </div>
        </div>
      </section>

      {/* Gruplanmış Marka Sağlık Satırları (5 Grup · 20 Marka) */}
      <section aria-label="Mağaza tarama durumu" className="flex flex-col gap-10">
        {groups.map((group) => {
          const groupActiveCount =
            group.summary.completeCount + group.summary.partialCount;
          return (
            <div
              key={group.id}
              aria-labelledby={`group-heading-${group.id}`}
              className="flex flex-col"
            >
              <div className="flex items-center justify-between gap-4 border-b border-[var(--border-strong)] pb-2">
                <h2
                  id={`group-heading-${group.id}`}
                  className="text-[12px] font-semibold uppercase leading-4 tracking-[0.06em] text-[var(--text-primary)]"
                >
                  {group.label}
                </h2>
                <span className="text-[12px] font-medium uppercase leading-[14px] tracking-[0.08em] text-[var(--text-muted)] tabular-nums">
                  {groupActiveCount} / {group.summary.enabledBrands} Aktif
                  {group.summary.disabledCount > 0
                    ? ` · ${group.summary.disabledCount} Pasif`
                    : ""}
                </span>
              </div>

              <div className="divide-y divide-[var(--border-subtle)] border-b border-[var(--border-subtle)]">
                {group.brands.map((brand) => (
                  <BrandStatusRow key={brand.slug} brand={brand} />
                ))}
              </div>
            </div>
          );
        })}
      </section>

      {/* Alt Bilgi ve Hızlı Gezinme */}
      <footer className="flex flex-col gap-4 border-t border-[var(--border-subtle)] pt-6 text-[12px] text-[var(--text-muted)] sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-2xl leading-relaxed">
          Görünüm en fazla 60 saniye önbelleklenir. Güvenlik ilkesi gereği ham
          hata günlükleri ve yığın izleri bu ekranda paylaşılmaz. Anlık kopya:{" "}
          <span className="font-mono">{formatTimestamp(result.fetchedAt)}</span>.
        </p>
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <Link
            href="/"
            className="inline-flex h-9 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--text-primary)] transition-colors duration-[120ms] hover:border-[var(--border-strong)]"
          >
            İndirim Akışı
          </Link>
          <Link
            href="/settings"
            className="inline-flex h-9 items-center justify-center rounded-[2px] bg-[var(--accent)] px-4 text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-on-solid)] transition-opacity duration-[120ms] hover:opacity-90"
          >
            Bildirim Ayarları
          </Link>
        </div>
      </footer>
    </div>
  );
}
