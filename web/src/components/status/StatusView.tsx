import Link from "next/link";
import type { BrandCategoryType } from "@/lib/brands";
import type {
  BrandScrapeStatus,
  ScrapeRunStatus,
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
  if (categoryType === "mixed") return "Giyim & Ayakkabı";
  return "Giyim";
}

function getStatusBadgeMeta(status: ScrapeRunStatus): {
  label: string;
  code: string;
  classes: string;
  dotClass: string;
} {
  switch (status) {
    case "complete":
      return {
        label: "Tamamlandı",
        code: "complete",
        classes:
          "border border-[var(--discount-border)]/45 bg-[var(--status-complete-bg)] text-[var(--status-complete-text)]",
        dotClass: "bg-[var(--discount-solid)]",
      };
    case "partial":
      return {
        label: "Kısmi",
        code: "partial",
        classes:
          "border border-[var(--critical-border)]/45 bg-[var(--status-partial-bg)] text-[var(--status-partial-text)]",
        dotClass: "bg-[var(--critical-border)]",
      };
    case "failed":
      return {
        label: "Başarısız",
        code: "failed",
        classes:
          "border border-[var(--status-failed-border)]/50 bg-[var(--status-failed-bg)] text-[var(--status-failed-text)]",
        dotClass: "bg-[var(--status-failed-border)]",
      };
    case "no_data":
    default:
      return {
        label: "Henüz tarama yok",
        code: "no_data",
        classes:
          "border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]",
        dotClass: "bg-[var(--text-muted)]",
      };
  }
}

function BrandStatusCard({ brand }: { brand: BrandScrapeStatus }) {
  const badge = getStatusBadgeMeta(brand.status);

  return (
    <article className="flex min-w-0 flex-col justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-base font-semibold text-[var(--text-primary)]">
            {brand.name}
          </h3>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            {getCategoryLabel(brand.categoryType)}
          </p>
        </div>

        <span
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${badge.classes}`}
          title={`Durum: ${badge.code}`}
        >
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${badge.dotClass}`}
          />
          {badge.label}
        </span>
      </div>

      <dl className="grid grid-cols-2 gap-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-elevated)] p-3 text-xs">
        <div className="min-w-0">
          <dt className="text-[var(--text-muted)]">Aktif Ürün</dt>
          <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">
            {formatNumber(brand.activeProductCount)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[var(--text-muted)]">Tarama Süresi</dt>
          <dd className="mt-0.5 font-semibold text-[var(--text-primary)]">
            {formatDurationMs(brand.durationMs)}
          </dd>
        </div>
        <div className="col-span-2 min-w-0 border-t border-[var(--border-subtle)]/70 pt-2">
          <dt className="text-[var(--text-muted)]">Son Tarama</dt>
          <dd className="mt-0.5 truncate font-medium text-[var(--text-secondary)]">
            {formatTimestamp(brand.finishedAt)}
          </dd>
        </div>
        {brand.hasData ? (
          <>
            <div className="min-w-0 border-t border-[var(--border-subtle)]/70 pt-2">
              <dt className="text-[var(--text-muted)]">Taranan / Güncel</dt>
              <dd className="mt-0.5 font-medium text-[var(--text-secondary)]">
                {formatNumber(brand.scrapedCount)} /{" "}
                {formatNumber(brand.upsertedCount)}
              </dd>
            </div>
            <div className="min-w-0 border-t border-[var(--border-subtle)]/70 pt-2">
              <dt className="text-[var(--text-muted)]">Yeni Olay / Pasif</dt>
              <dd className="mt-0.5 font-medium text-[var(--text-secondary)]">
                {formatNumber(brand.eventsCreatedCount)} /{" "}
                {formatNumber(brand.deactivatedCount)}
              </dd>
            </div>
          </>
        ) : null}
      </dl>

      {brand.budgetExhausted || brand.errorCode ? (
        <div className="flex flex-col gap-1.5">
          {brand.budgetExhausted ? (
            <p className="rounded-lg border border-[var(--critical-border)]/45 bg-[var(--critical-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--critical-text)]">
              210 sn tarama bütçesi doldu — toplanan kısmi veri güvenle korundu.
            </p>
          ) : null}

          {brand.errorCode ? (
            <p className="rounded-lg border border-[var(--status-failed-border)]/45 bg-[var(--status-failed-bg)] px-2.5 py-1.5 text-xs text-[var(--status-failed-text)]">
              <span className="font-mono font-semibold">{brand.errorCode}</span>
              {brand.errorLabel ? ` · ${brand.errorLabel}` : ""}
            </p>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export function StatusView({ result }: { result: SystemStatusResult }) {
  const { summary, catalog, groups } = result;

  return (
    <section aria-labelledby="status-heading" className="space-y-6">
      {/* Üst Başlık ve Yenileme Aksiyonu */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-2">
          <div className="inline-flex flex-wrap items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 text-xs font-medium text-[var(--accent-text)]">
            <span>{summary.totalGroups} Tarama Grubu</span>
            <span aria-hidden="true">·</span>
            <span>{summary.totalBrands} Marka</span>
            <span aria-hidden="true">·</span>
            <span>Güvenli Özet Görünümü</span>
          </div>
          <h1
            id="status-heading"
            className="text-2xl font-bold tracking-tight text-[var(--text-primary)]"
          >
            Sistem Durumu
          </h1>
          <p className="max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]">
            Tüm yetişkin katalog taramalarının son durumu, aktif ürün sayıları
            ve çalışma süreleri yalnızca güvenli{" "}
            <code className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-xs text-[var(--text-primary)]">
              public_scrape_status
            </code>{" "}
            özet görünümünden sunulur.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <StatusRefreshButton label="Durumu Yenile" />
        </div>
      </div>

      {/* Hata veya Eksik Yapılandırma Bildirimi */}
      {!result.ok && result.errorMessage ? (
        <div
          role="alert"
          className="rounded-2xl border border-[var(--status-failed-border)]/55 bg-[var(--status-failed-bg)] p-4 sm:p-5"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-[var(--status-failed-text)]">
                {result.errorCode === "config_missing"
                  ? "Veritabanı Bağlantısı Yapılandırılmadı"
                  : "Sistem Durumu Alınamadı"}
              </h2>
              <p className="text-sm leading-relaxed text-[var(--text-primary)]">
                {result.errorMessage}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <StatusRefreshButton label="Tekrar Dene" variant="primary" />
              <Link
                href="/"
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 py-2 text-sm font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
              >
                İndirim Akışına Dön
              </Link>
            </div>
          </div>
        </div>
      ) : null}

      {/* Genel Katalog ve Tarama Sağlığı Özet Kartları */}
      <div
        aria-label="Katalog ve tarama özet metrikleri"
        className="grid grid-cols-2 gap-3 lg:grid-cols-4"
      >
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <p className="text-xs font-medium text-[var(--text-muted)]">
            Aktif Ürün
          </p>
          <p className="mt-1.5 text-2xl font-bold tracking-tight text-[var(--text-primary)]">
            {formatNumber(catalog.totalActive)}
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            Yetişkin katalog toplamı
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <p className="text-xs font-medium text-[var(--text-muted)]">
            Doğrulanmış İndirim
          </p>
          <p className="mt-1.5 text-2xl font-bold tracking-tight text-[var(--discount-text)]">
            {formatNumber(catalog.verifiedDiscountCount)}
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            Gerçek fiyat düşüşlü ürün
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <p className="text-xs font-medium text-[var(--text-muted)]">
            Kritik Stok
          </p>
          <p className="mt-1.5 text-2xl font-bold tracking-tight text-[var(--critical-text)]">
            {formatNumber(catalog.criticalStockCount)}
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            Son adet kalan bedenli ürün
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <p className="text-xs font-medium text-[var(--text-muted)]">
            Marka Sağlığı
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5 text-xs font-medium">
            <span className="rounded-full bg-[var(--status-complete-bg)] px-2 py-0.5 text-[var(--status-complete-text)]">
              {summary.completeCount} tam
            </span>
            <span className="rounded-full bg-[var(--status-partial-bg)] px-2 py-0.5 text-[var(--status-partial-text)]">
              {summary.partialCount} kısmi
            </span>
            <span className="rounded-full bg-[var(--status-failed-bg)] px-2 py-0.5 text-[var(--status-failed-text)]">
              {summary.failedCount} hata
            </span>
            {summary.noDataCount > 0 ? (
              <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[var(--text-secondary)]">
                {summary.noDataCount} bekliyor
              </span>
            ) : null}
          </div>
          <p className="mt-1.5 truncate text-xs text-[var(--text-muted)]">
            Son güncelleme: {formatTimestamp(summary.latestFinishedAt)}
          </p>
        </div>
      </div>

      {/* 5 Grup ve 20 Marka Listesi */}
      <div className="space-y-6">
        {groups.map((group) => (
          <section
            key={group.id}
            aria-labelledby={`group-heading-${group.id}`}
            className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 p-4 sm:p-5"
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h2
                  id={`group-heading-${group.id}`}
                  className="text-lg font-semibold text-[var(--text-primary)]"
                >
                  {group.label}
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  {group.summary.totalBrands} marka ·{" "}
                  {formatNumber(group.summary.activeProductCount)} aktif ürün ·{" "}
                  Son tarama: {formatTimestamp(group.summary.latestFinishedAt)}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
                {group.summary.completeCount > 0 ? (
                  <span className="rounded-full border border-[var(--discount-border)]/40 bg-[var(--status-complete-bg)] px-2.5 py-0.5 text-[var(--status-complete-text)]">
                    {group.summary.completeCount} tamamlandı
                  </span>
                ) : null}
                {group.summary.partialCount > 0 ? (
                  <span className="rounded-full border border-[var(--critical-border)]/40 bg-[var(--status-partial-bg)] px-2.5 py-0.5 text-[var(--status-partial-text)]">
                    {group.summary.partialCount} kısmi
                  </span>
                ) : null}
                {group.summary.failedCount > 0 ? (
                  <span className="rounded-full border border-[var(--status-failed-border)]/40 bg-[var(--status-failed-bg)] px-2.5 py-0.5 text-[var(--status-failed-text)]">
                    {group.summary.failedCount} başarısız
                  </span>
                ) : null}
                {group.summary.noDataCount > 0 ? (
                  <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[var(--text-secondary)]">
                    {group.summary.noDataCount} henüz tarama yok
                  </span>
                ) : null}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {group.brands.map((brand) => (
                <BrandStatusCard key={brand.slug} brand={brand} />
              ))}
            </div>
          </section>
        ))}
      </div>

      {/* Alt Bilgi ve Hızlı Gezinme */}
      <footer className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs text-[var(--text-muted)] sm:flex-row sm:items-center sm:justify-between">
        <p className="leading-relaxed">
          Görünüm en fazla 60 saniye önbelleklenir. Güvenlik ilkesi gereği ham
          hata günlükleri ve sistem yığın izleri bu ekranda asla paylaşılmaz.
          Anlık kopya: {formatTimestamp(result.fetchedAt)}.
        </p>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Link
            href="/"
            className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
          >
            İndirim Akışına Dön
          </Link>
          <Link
            href="/settings"
            className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[var(--accent)]/50 bg-[var(--accent-soft)] px-4 py-2 text-xs font-medium text-[var(--accent-text)] transition-colors hover:bg-[var(--accent-soft)]/80"
          >
            Bildirim Ayarları
          </Link>
        </div>
      </footer>
    </section>
  );
}
