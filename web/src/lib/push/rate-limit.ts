/**
 * Abonelik ve IP bazlı kayan pencere (sliding-window) + soğuma (cooldown) oran sınırlayıcı.
 * Test push uç noktasının (`POST /api/push/test`) kötüye kullanımını engeller.
 */

import {
  evictBoundedMapEntries,
  extractClientIp,
  FixedCapacitySlidingWindowLimiter,
  pushMutationRateLimiter,
} from "../rate-limit";

export {
  extractClientIp,
  FixedCapacitySlidingWindowLimiter,
  pushMutationRateLimiter,
};

export interface RateLimitConfig {
  subscriptionWindowMs: number;
  subscriptionMaxRequests: number;
  subscriptionCooldownMs: number;
  ipWindowMs: number;
  ipMaxRequests: number;
  maxEntries: number;
}

export const DEFAULT_TEST_PUSH_RATE_LIMIT: RateLimitConfig = {
  subscriptionWindowMs: 10 * 60 * 1000,
  subscriptionMaxRequests: 3,
  subscriptionCooldownMs: 30 * 1000,
  ipWindowMs: 10 * 60 * 1000,
  ipMaxRequests: 10,
  maxEntries: 5_000,
};

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
  reason?: "subscription_cooldown" | "subscription_window" | "ip_window";
}

export class SlidingWindowRateLimiter {
  private readonly subHits = new Map<string, number[]>();
  private readonly ipHits = new Map<string, number[]>();
  private readonly config: RateLimitConfig;

  constructor(config: Partial<RateLimitConfig> = {}) {
    this.config = { ...DEFAULT_TEST_PUSH_RATE_LIMIT, ...config };
  }

  public getSubscriptionCooldownMs(): number {
    return this.config.subscriptionCooldownMs;
  }

  public getTrackedCounts(): { subscriptions: number; ips: number } {
    return {
      subscriptions: this.subHits.size,
      ips: this.ipHits.size,
    };
  }

  private prune(
    bucket: Map<string, number[]>,
    key: string,
    windowMs: number,
    nowMs: number
  ): number[] {
    const existing = bucket.get(key);
    if (!existing || existing.length === 0) {
      return [];
    }
    const cutoff = nowMs - windowMs;
    const active = existing.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      bucket.delete(key);
    } else {
      bucket.delete(key);
      bucket.set(key, active);
    }
    return active;
  }

  /**
   * Abonelik + IP + DB `last_test_push_at` kontrolünü birlikte değerlendirir.
   * Yalnızca izin verildiğinde zaman damgasını kaydeder.
   */
  public checkAndConsume(params: {
    subscriptionId: string;
    clientIp: string;
    lastDbTestPushAt?: string | null;
    nowMs?: number;
  }): RateLimitDecision {
    const nowMs = params.nowMs ?? Date.now();
    const { subscriptionId, clientIp, lastDbTestPushAt } = params;

    // 1. DB kaynaklı soğuma (cold-start / çoklu sunucu koruması)
    if (lastDbTestPushAt && this.config.subscriptionCooldownMs > 0) {
      const parsedLast = Date.parse(lastDbTestPushAt);
      if (Number.isFinite(parsedLast)) {
        const elapsed = nowMs - parsedLast;
        if (elapsed >= 0 && elapsed < this.config.subscriptionCooldownMs) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((this.config.subscriptionCooldownMs - elapsed) / 1000)
          );
          return {
            allowed: false,
            retryAfterSeconds,
            reason: "subscription_cooldown",
          };
        }
      }
    }

    // 2. Bellek-içi abonelik soğuma + pencere sınırı
    const subTimestamps = this.prune(
      this.subHits,
      subscriptionId,
      this.config.subscriptionWindowMs,
      nowMs
    );
    if (subTimestamps.length > 0 && this.config.subscriptionCooldownMs > 0) {
      const lastHit = subTimestamps[subTimestamps.length - 1];
      const elapsed = nowMs - lastHit;
      if (elapsed >= 0 && elapsed < this.config.subscriptionCooldownMs) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(
            1,
            Math.ceil((this.config.subscriptionCooldownMs - elapsed) / 1000)
          ),
          reason: "subscription_cooldown",
        };
      }
    }
    if (subTimestamps.length >= this.config.subscriptionMaxRequests) {
      const oldest = subTimestamps[0];
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + this.config.subscriptionWindowMs - nowMs) / 1000)
      );
      return {
        allowed: false,
        retryAfterSeconds,
        reason: "subscription_window",
      };
    }

    // 3. IP bazlı pencere sınırı
    const ipTimestamps = this.prune(
      this.ipHits,
      clientIp,
      this.config.ipWindowMs,
      nowMs
    );
    if (ipTimestamps.length >= this.config.ipMaxRequests) {
      const oldest = ipTimestamps[0];
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + this.config.ipWindowMs - nowMs) / 1000)
      );
      return {
        allowed: false,
        retryAfterSeconds,
        reason: "ip_window",
      };
    }

    // Kapasite dolduğunda haritanın tamamını temizlemek yerine yalnızca süresi dolmuş / en eski (LRU) kayıtları at
    if (!this.subHits.has(subscriptionId)) {
      evictBoundedMapEntries(
        this.subHits,
        this.config.subscriptionWindowMs,
        nowMs,
        this.config.maxEntries
      );
    }
    if (!this.ipHits.has(clientIp)) {
      evictBoundedMapEntries(
        this.ipHits,
        this.config.ipWindowMs,
        nowMs,
        this.config.maxEntries
      );
    }

    // Limit içinde: kaydet ve LRU sırasını güncelle
    subTimestamps.push(nowMs);
    this.subHits.delete(subscriptionId);
    this.subHits.set(subscriptionId, subTimestamps);

    ipTimestamps.push(nowMs);
    this.ipHits.delete(clientIp);
    this.ipHits.set(clientIp, ipTimestamps);

    return { allowed: true, retryAfterSeconds: 0 };
  }
}

export const defaultTestPushRateLimiter = new SlidingWindowRateLimiter();
