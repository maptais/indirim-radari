import crypto from "node:crypto";
import {
  OWNER_TOKEN_COOKIE_NAME,
  OWNER_TOKEN_HEADER_NAME,
} from "./constants";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const OWNER_TOKEN_FORMAT_RE = /^[A-Za-z0-9_-]{32,128}$/;
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Sunucu kaynaklı yüksek entropili (256-bit) sahiplik belirteci üretir. */
export function generateOwnerToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/** Veritabanına yazılacak 64 karakterlik küçük harf SHA-256 hex özetini üretir. */
export function hashOwnerToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

/** Zamanlama saldırısına dayanıklı (`crypto.timingSafeEqual`) sahiplik doğrulaması. */
export function verifyOwnerToken(
  rawToken: string | null | undefined,
  expectedHashHex: string | null | undefined
): boolean {
  if (
    typeof rawToken !== "string" ||
    !OWNER_TOKEN_FORMAT_RE.test(rawToken) ||
    typeof expectedHashHex !== "string" ||
    !SHA256_HEX_RE.test(expectedHashHex)
  ) {
    return false;
  }

  const actualDigest = crypto
    .createHash("sha256")
    .update(rawToken, "utf8")
    .digest();
  const expectedDigest = Buffer.from(expectedHashHex, "hex");

  if (actualDigest.length !== expectedDigest.length) {
    return false;
  }

  return crypto.timingSafeEqual(actualDigest, expectedDigest);
}

/** `Cookie` başlığından hedef çerezi güvenli biçimde ayırır. */
export function parseCookieValue(
  cookieHeader: string | null,
  cookieName: string
): string | null {
  if (!cookieHeader) {
    return null;
  }
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eqIndex = pair.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const name = pair.slice(0, eqIndex).trim();
    if (name !== cookieName) {
      continue;
    }
    const rawVal = pair.slice(eqIndex + 1).trim();
    if (!rawVal) {
      return null;
    }
    try {
      return decodeURIComponent(rawVal);
    } catch {
      return rawVal;
    }
  }
  return null;
}

/**
 * İstekten sahiplik belirtecini okur (önce `HttpOnly` çerez, yoksa `X-Push-Owner-Token` başlığı).
 * Biçimi geçersizse `null` döner.
 */
export function extractOwnerToken(headers: Headers): string | null {
  const fromCookie = parseCookieValue(
    headers.get("cookie"),
    OWNER_TOKEN_COOKIE_NAME
  );
  if (fromCookie && OWNER_TOKEN_FORMAT_RE.test(fromCookie)) {
    return fromCookie;
  }

  const fromHeader = headers.get(OWNER_TOKEN_HEADER_NAME)?.trim() ?? null;
  if (fromHeader && OWNER_TOKEN_FORMAT_RE.test(fromHeader)) {
    return fromHeader;
  }

  return null;
}

export function buildOwnerTokenSetCookie(
  rawToken: string,
  options: { secure: boolean; maxAgeSeconds?: number }
): string {
  const parts = [
    `${OWNER_TOKEN_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${options.maxAgeSeconds ?? ONE_YEAR_SECONDS}`,
  ];
  if (options.secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildClearOwnerTokenCookie(options: { secure: boolean }): string {
  const parts = [
    `${OWNER_TOKEN_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (options.secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function isSecureRequest(request: Request): boolean {
  if (process.env.NODE_ENV === "production") {
    return true;
  }
  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  if (forwardedProto === "https") {
    return true;
  }
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}
