/**
 * Güvenli log maskeleme yardımcıları (`01-guvenlik.mdc`).
 * Push endpoint URL'leri, VAPID/Supabase anahtarları, çerezler ve sahiplik belirteçleri
 * asla log çıktılarına yazılmaz.
 */

const SENSITIVE_KEY_RE =
  /endpoint|p256dh|auth|token|secret|key|cookie|authorization|password|vapid/i;

const URL_IN_TEXT_RE = /https?:\/\/[^\s"'<>]+/gi;
const BEARER_IN_TEXT_RE = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const COOKIE_TOKEN_RE = /ir_push_owner=[^;\s]+/gi;

export function maskEndpoint(endpoint: string): string {
  try {
    const parsed = new URL(endpoint);
    return `${parsed.protocol}//${parsed.host}/[REDACTED]`;
  } catch {
    return "[REDACTED_ENDPOINT]";
  }
}

export function sanitizeLogMessage(message: string): string {
  return message
    .replace(URL_IN_TEXT_RE, (match) => maskEndpoint(match))
    .replace(BEARER_IN_TEXT_RE, "Bearer [REDACTED]")
    .replace(COOKIE_TOKEN_RE, "ir_push_owner=[REDACTED]");
}

export function redactForLog(value: unknown, depth = 0): unknown {
  if (depth > 5) {
    return "[TRUNCATED]";
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return sanitizeLogMessage(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeLogMessage(value.message),
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactForLog(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] =
          k.toLowerCase() === "endpoint" && typeof v === "string"
            ? maskEndpoint(v)
            : "[REDACTED]";
      } else {
        out[k] = redactForLog(v, depth + 1);
      }
    }
    return out;
  }
  return "[UNSERIALIZABLE]";
}

export function logSafePushError(context: string, detail: unknown): void {
  const safeDetail = redactForLog(detail);
  console.error(`[push:${context}]`, JSON.stringify(safeDetail));
}
