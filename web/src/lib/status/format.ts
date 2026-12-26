export const STATUS_LOCALE = "tr-TR" as const;
export const STATUS_TIME_ZONE = "Europe/Istanbul" as const;

const TR_SHORT_MONTHS = [
  "Oca",
  "Şub",
  "Mar",
  "Nis",
  "May",
  "Haz",
  "Tem",
  "Ağu",
  "Eyl",
  "Eki",
  "Kas",
  "Ara",
] as const;

const ISO_WITHOUT_TZ_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

const istanbulPartsFormatter = new Intl.DateTimeFormat(STATUS_LOCALE, {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: STATUS_TIME_ZONE,
});

const turkishNumberFormatter = new Intl.NumberFormat(STATUS_LOCALE);
const turkishDecimalFormatter = new Intl.NumberFormat(STATUS_LOCALE, {
  maximumFractionDigits: 1,
});

/**
 * ISO zaman damgasını deterministik olarak UTC `Date` nesnesine çevirir.
 * Zaman dilimi eki (`Z` veya `±HH:MM`) içermeyen ISO dizeleri yerel saat
 * dilimine düşmemesi için açıkça UTC kabul edilir.
 */
export function parseUtcIsoDate(iso: string | null | undefined): Date | null {
  if (typeof iso !== "string") {
    return null;
  }
  const trimmed = iso.trim();
  if (!trimmed) {
    return null;
  }

  const normalized = ISO_WITHOUT_TZ_RE.test(trimmed)
    ? `${trimmed.replace(" ", "T")}Z`
    : trimmed;

  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date;
}

function extractIstanbulParts(date: Date): {
  day: string;
  monthIndex: number;
  hour: string;
  minute: string;
} | null {
  const parts = istanbulPartsFormatter.formatToParts(date);
  let day = "";
  let month = "";
  let hour = "";
  let minute = "";

  for (const part of parts) {
    if (part.type === "day") day = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "hour") hour = part.value;
    else if (part.type === "minute") minute = part.value;
  }

  const monthIndex = Number.parseInt(month, 10) - 1;
  if (
    !day ||
    !hour ||
    !minute ||
    !Number.isInteger(monthIndex) ||
    monthIndex < 0 ||
    monthIndex >= TR_SHORT_MONTHS.length
  ) {
    return null;
  }

  // Bazı ICU sürümlerinde gece yarısı `24` dönme ihtimaline karşı `00` sabitlemesi
  const safeHour = hour === "24" ? "00" : hour.padStart(2, "0");

  return {
    day: day.padStart(2, "0"),
    monthIndex,
    hour: safeHour,
    minute: minute.padStart(2, "0"),
  };
}

export function formatStatusNumber(value: number): string {
  return turkishNumberFormatter.format(value);
}

/**
 * SSR ve tarayıcı arasında %100 aynı metni üretmek için
 * `Europe/Istanbul` zaman dilimine ve sabit Türkçe kısa ay tablosuna kilitli tarih/saat biçimleyici.
 */
export function formatStatusTimestamp(
  iso: string | null | undefined,
  fallback = "Henüz tarama yok"
): string {
  const date = parseUtcIsoDate(iso);
  if (!date) {
    return fallback;
  }
  const parts = extractIstanbulParts(date);
  if (!parts) {
    return fallback;
  }
  return `${parts.day} ${TR_SHORT_MONTHS[parts.monthIndex]} ${parts.hour}:${parts.minute}`;
}

export function formatStatusTimeOnly(
  iso: string | null | undefined,
  fallback = "—"
): string {
  const date = parseUtcIsoDate(iso);
  if (!date) {
    return fallback;
  }
  const parts = extractIstanbulParts(date);
  if (!parts) {
    return fallback;
  }
  return `${parts.hour}:${parts.minute}`;
}

export function formatStatusDurationMs(durationMs: number | null): string {
  if (durationMs === null || durationMs < 0) {
    return "—";
  }
  if (durationMs < 1000) {
    return `${durationMs} ms`;
  }
  const totalSeconds = durationMs / 1000;
  if (totalSeconds < 60) {
    return `${turkishDecimalFormatter.format(totalSeconds)} sn`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = Math.round(totalSeconds % 60);
  return `${minutes} dk ${remainingSeconds} sn`;
}
