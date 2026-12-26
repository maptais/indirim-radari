/**
 * Açık yönlendirme (open redirect) saldırılarını önlemek için yalnızca
 * güvenli uygulama içi yol (`/path`) kabul edilir.
 * İstemci bileşenlerinin Zod şemalarını paketlemeden kullanabilmesi için
 * bağımsız saf yardımcı modülde tutulur.
 */
export function sanitizeInternalNextPath(
  raw: string | null | undefined,
  fallback = "/"
): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return fallback;
  }
  if (/[\u0000-\u001f\\]/.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}
