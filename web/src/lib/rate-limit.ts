/**
 * Uygulama-düzeyi sınırlı bellekli (bounded LRU + süresi dolmuş temizlikli)
 * kayan pencere (sliding-window) oran sınırlayıcı ve güvenilir istemci IP çıkarıcı.
 */

export interface KeyedRateLimitConfig {
  windowMs: number;
  maxRequests: number;
  maxEntries?: number;
}

export interface KeyedRateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

const DEFAULT_MAX_ENTRIES = 5_000;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function sanitizeIpCandidate(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64 || CONTROL_CHAR_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function extractRightmostHeaderValue(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const parts = raw.split(",");
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const candidate = sanitizeIpCandidate(parts[i]);
    if (candidate) {
      return candidate;
    }
  }
  return null;
}

/**
 * Güvenilir platform/ters vekil başlıklarını önceliklendirerek istemci IP adresini döner.
 * Öncelik sırası: `x-vercel-forwarded-for` -> `cf-connecting-ip` -> `x-real-ip` -> `x-forwarded-for` (en sağdaki güvenilir hop).
 */
export function extractClientIp(headers: Headers): string {
  const vercelForwarded = extractRightmostHeaderValue(
    headers.get("x-vercel-forwarded-for")
  );
  if (vercelForwarded) {
    return vercelForwarded;
  }

  const cfConnectingIp = sanitizeIpCandidate(headers.get("cf-connecting-ip"));
  if (cfConnectingIp) {
    return cfConnectingIp;
  }

  const realIp = sanitizeIpCandidate(headers.get("x-real-ip"));
  if (realIp) {
    return realIp;
  }

  const xffRightmost = extractRightmostHeaderValue(
    headers.get("x-forwarded-for")
  );
  if (xffRightmost) {
    return xffRightmost;
  }

  return "unknown";
}

/**
 * Haritanın tamamını silmeden (`clear()` yok) önce süresi dolmuş kayıtları temizler,
 * hâlâ kapasite doluysa yalnızca en eski (LRU) kayıtları atar.
 */
export function evictBoundedMapEntries(
  bucket: Map<string, number[]>,
  windowMs: number,
  nowMs: number,
  maxEntries: number
): void {
  if (bucket.size < maxEntries) {
    return;
  }

  const cutoff = nowMs - windowMs;
  for (const [entryKey, timestamps] of bucket.entries()) {
    const latest = timestamps[timestamps.length - 1];
    if (latest === undefined || latest <= cutoff) {
      bucket.delete(entryKey);
    }
  }

  while (bucket.size >= maxEntries) {
    const oldestKey = bucket.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    bucket.delete(oldestKey);
  }
}

export class FixedCapacitySlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly maxEntries: number;

  constructor(config: KeyedRateLimitConfig) {
    this.windowMs = Math.max(1_000, config.windowMs);
    this.maxRequests = Math.max(1, config.maxRequests);
    this.maxEntries = Math.max(1, config.maxEntries ?? DEFAULT_MAX_ENTRIES);
  }

  public get size(): number {
    return this.hits.size;
  }

  private prune(key: string, nowMs: number): number[] {
    const existing = this.hits.get(key);
    if (!existing || existing.length === 0) {
      return [];
    }
    const cutoff = nowMs - this.windowMs;
    const active = existing.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.hits.delete(key);
    } else {
      // LRU düzenini koru (en son kullanılan anahtar sona taşınır)
      this.hits.delete(key);
      this.hits.set(key, active);
    }
    return active;
  }

  public checkAndConsume(
    key: string,
    nowMs: number = Date.now()
  ): KeyedRateLimitDecision {
    const normalizedKey = key.trim() || "unknown";
    const active = this.prune(normalizedKey, nowMs);

    if (active.length >= this.maxRequests) {
      const oldest = active[0];
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + this.windowMs - nowMs) / 1000)
      );
      return { allowed: false, retryAfterSeconds };
    }

    if (!this.hits.has(normalizedKey)) {
      evictBoundedMapEntries(this.hits, this.windowMs, nowMs, this.maxEntries);
    }

    active.push(nowMs);
    this.hits.delete(normalizedKey);
    this.hits.set(normalizedKey, active);

    return { allowed: true, retryAfterSeconds: 0 };
  }
}

/** Kritik uygulama uçları için paylaşımlı varsayılan oran sınırlayıcılar. */
export const loginIpRateLimiter = new FixedCapacitySlidingWindowLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 20,
});

export const loginAccountRateLimiter = new FixedCapacitySlidingWindowLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
});

export const registerIpRateLimiter = new FixedCapacitySlidingWindowLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
});

export const registerAccountRateLimiter = new FixedCapacitySlidingWindowLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 5,
});

export const passwordResetIpRateLimiter = new FixedCapacitySlidingWindowLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 10,
});

export const passwordResetAccountRateLimiter =
  new FixedCapacitySlidingWindowLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: 3,
  });

export const profileUpdateRateLimiter = new FixedCapacitySlidingWindowLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 30,
});

export const pushMutationRateLimiter = new FixedCapacitySlidingWindowLimiter({
  windowMs: 5 * 60 * 1000,
  maxRequests: 30,
});

export const catalogRateLimiter = new FixedCapacitySlidingWindowLimiter({
  windowMs: 60 * 1000,
  maxRequests: 120,
});
