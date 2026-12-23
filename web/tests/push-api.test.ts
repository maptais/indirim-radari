import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, it } from "node:test";
import { hashOwnerToken, parseCookieValue, verifyOwnerToken } from "../src/lib/push/auth";
import {
  OWNER_TOKEN_COOKIE_NAME,
  OWNER_TOKEN_HEADER_NAME,
  SUBSCRIPTION_AUTH_COLUMNS,
  SUBSCRIPTION_DELIVERY_COLUMNS,
  VALID_BRAND_SLUGS,
} from "../src/lib/push/constants";
import {
  handleCreateSubscription,
  handleDeleteSubscription,
  handleGetSubscription,
  handlePatchSubscription,
  handleTestPush,
  type PushHandlerDeps,
} from "../src/lib/push/handlers";
import {
  extractClientIp,
  FixedCapacitySlidingWindowLimiter,
  SlidingWindowRateLimiter,
} from "../src/lib/push/rate-limit";
import { maskEndpoint, redactForLog } from "../src/lib/push/redact";
import type {
  CreateSubscriptionRowInput,
  DeactivatedReason,
  PublicSubscriptionSummary,
  PushSubscriptionRepository,
  ReactivateSubscriptionInput,
  SubscriptionAuthRecord,
  SubscriptionDeliveryRecord,
  UpdateSubscriptionPreferencesInput,
} from "../src/lib/push/repository";
import {
  VapidWebPushSender,
  type WebPushNotificationPayload,
  type WebPushSendResult,
  type WebPushSender,
  type WebPushTarget,
} from "../src/lib/push/sender";
import {
  isPrivateOrReservedIp,
  isValidPushEndpoint,
} from "../src/lib/push/validation";

interface StoredSub extends SubscriptionAuthRecord {
  endpoint: string;
  p256dh: string;
  auth: string;
  deactivated_reason: DeactivatedReason | null;
}

class InMemoryPushRepository implements PushSubscriptionRepository {
  public readonly rows = new Map<string, StoredSub>();

  private toPublic(row: StoredSub): PublicSubscriptionSummary {
    return {
      id: row.id,
      genders: [...row.genders],
      sizes: [...row.sizes],
      clothing_sizes: [...(row.clothing_sizes ?? [])],
      outerwear_sizes: [...(row.outerwear_sizes ?? [])],
      pants_sizes: [...(row.pants_sizes ?? [])],
      shoe_sizes: [...(row.shoe_sizes ?? [])],
      brands: [...row.brands],
      min_discount: row.min_discount,
      notify_price_drop: row.notify_price_drop,
      notify_critical_stock: row.notify_critical_stock,
      is_active: row.is_active,
      last_test_push_at: row.last_test_push_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  private toAuth(row: StoredSub): SubscriptionAuthRecord {
    return {
      ...this.toPublic(row),
      owner_token_hash: row.owner_token_hash,
      user_id: row.user_id,
    };
  }

  private toDelivery(row: StoredSub): SubscriptionDeliveryRecord {
    return {
      id: row.id,
      endpoint: row.endpoint,
      p256dh: row.p256dh,
      auth: row.auth,
      owner_token_hash: row.owner_token_hash,
      user_id: row.user_id,
      is_active: row.is_active,
      last_test_push_at: row.last_test_push_at,
    };
  }

  async findAuthById(id: string): Promise<SubscriptionAuthRecord | null> {
    const row = this.rows.get(id);
    return row ? this.toAuth(row) : null;
  }

  async findAuthByEndpoint(endpoint: string): Promise<SubscriptionAuthRecord | null> {
    for (const row of this.rows.values()) {
      if (row.endpoint === endpoint) {
        return this.toAuth(row);
      }
    }
    return null;
  }

  async findAuthByOwnerTokenHash(
    ownerTokenHash: string
  ): Promise<SubscriptionAuthRecord | null> {
    for (const row of this.rows.values()) {
      if (row.owner_token_hash === ownerTokenHash) {
        return this.toAuth(row);
      }
    }
    return null;
  }

  async findDeliveryById(id: string): Promise<SubscriptionDeliveryRecord | null> {
    const row = this.rows.get(id);
    return row ? this.toDelivery(row) : null;
  }

  async findDeliveryByOwnerTokenHash(
    ownerTokenHash: string
  ): Promise<SubscriptionDeliveryRecord | null> {
    for (const row of this.rows.values()) {
      if (row.owner_token_hash === ownerTokenHash) {
        return this.toDelivery(row);
      }
    }
    return null;
  }

  async insertSubscription(
    input: CreateSubscriptionRowInput
  ): Promise<PublicSubscriptionSummary> {
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const row: StoredSub = {
      id,
      endpoint: input.endpoint,
      p256dh: input.p256dh,
      auth: input.auth,
      owner_token_hash: input.owner_token_hash,
      user_id: input.user_id ?? null,
      genders: [...input.genders],
      sizes: [...input.sizes],
      clothing_sizes: [...(input.clothing_sizes ?? [])],
      outerwear_sizes: [...(input.outerwear_sizes ?? [])],
      pants_sizes: [...(input.pants_sizes ?? [])],
      shoe_sizes: [...(input.shoe_sizes ?? [])],
      brands: [...input.brands],
      min_discount: input.min_discount,
      notify_price_drop: input.notify_price_drop,
      notify_critical_stock: input.notify_critical_stock,
      is_active: true,
      deactivated_reason: null,
      last_test_push_at: null,
      created_at: now,
      updated_at: now,
    };
    this.rows.set(id, row);
    return this.toPublic(row);
  }

  async reactivateSubscription(
    id: string,
    input: ReactivateSubscriptionInput
  ): Promise<PublicSubscriptionSummary> {
    const existing = this.rows.get(id);
    assert.ok(existing);
    existing.p256dh = input.p256dh;
    existing.auth = input.auth;
    if (input.owner_token_hash) existing.owner_token_hash = input.owner_token_hash;
    if (input.user_id !== undefined) existing.user_id = input.user_id;
    if (input.genders !== undefined) existing.genders = [...input.genders];
    if (input.sizes !== undefined) existing.sizes = [...input.sizes];
    if (input.clothing_sizes !== undefined) {
      existing.clothing_sizes = [...input.clothing_sizes];
    }
    if (input.outerwear_sizes !== undefined) {
      existing.outerwear_sizes = [...input.outerwear_sizes];
    }
    if (input.pants_sizes !== undefined) {
      existing.pants_sizes = [...input.pants_sizes];
    }
    if (input.shoe_sizes !== undefined) {
      existing.shoe_sizes = [...input.shoe_sizes];
    }
    if (input.brands !== undefined) existing.brands = [...input.brands];
    if (input.min_discount !== undefined) existing.min_discount = input.min_discount;
    if (input.notify_price_drop !== undefined) {
      existing.notify_price_drop = input.notify_price_drop;
    }
    if (input.notify_critical_stock !== undefined) {
      existing.notify_critical_stock = input.notify_critical_stock;
    }
    existing.is_active = true;
    existing.deactivated_reason = null;
    existing.updated_at = new Date().toISOString();
    return this.toPublic(existing);
  }

  async updatePreferences(
    id: string,
    patch: UpdateSubscriptionPreferencesInput
  ): Promise<PublicSubscriptionSummary | null> {
    const existing = this.rows.get(id);
    if (!existing) return null;
    if (patch.user_id !== undefined) existing.user_id = patch.user_id;
    if (patch.genders !== undefined) existing.genders = [...patch.genders];
    if (patch.sizes !== undefined) existing.sizes = [...patch.sizes];
    if (patch.clothing_sizes !== undefined) {
      existing.clothing_sizes = [...patch.clothing_sizes];
    }
    if (patch.outerwear_sizes !== undefined) {
      existing.outerwear_sizes = [...patch.outerwear_sizes];
    }
    if (patch.pants_sizes !== undefined) {
      existing.pants_sizes = [...patch.pants_sizes];
    }
    if (patch.shoe_sizes !== undefined) {
      existing.shoe_sizes = [...patch.shoe_sizes];
    }
    if (patch.brands !== undefined) existing.brands = [...patch.brands];
    if (patch.min_discount !== undefined) existing.min_discount = patch.min_discount;
    if (patch.notify_price_drop !== undefined) {
      existing.notify_price_drop = patch.notify_price_drop;
    }
    if (patch.notify_critical_stock !== undefined) {
      existing.notify_critical_stock = patch.notify_critical_stock;
    }
    existing.updated_at = new Date().toISOString();
    return this.toPublic(existing);
  }

  async deactivate(id: string, reason: DeactivatedReason): Promise<boolean> {
    const existing = this.rows.get(id);
    if (!existing) return false;
    existing.is_active = false;
    existing.deactivated_reason = reason;
    existing.user_id = null;
    existing.updated_at = new Date().toISOString();
    return true;
  }

  async claimTestPushCooldown(
    id: string,
    nowIso: string,
    cooldownCutoffIso: string
  ): Promise<boolean> {
    const existing = this.rows.get(id);
    if (!existing || !existing.is_active) {
      return false;
    }
    if (existing.last_test_push_at !== null) {
      const lastMs = Date.parse(existing.last_test_push_at);
      const cutoffMs = Date.parse(cooldownCutoffIso);
      if (Number.isFinite(lastMs) && Number.isFinite(cutoffMs) && lastMs > cutoffMs) {
        return false;
      }
    }
    existing.last_test_push_at = nowIso;
    return true;
  }

  async unlinkUserByOwnerTokenHash(
    ownerTokenHash: string,
    userId: string
  ): Promise<boolean> {
    let changed = false;
    for (const row of this.rows.values()) {
      if (row.owner_token_hash === ownerTokenHash && row.user_id === userId) {
        row.user_id = null;
        changed = true;
      }
    }
    return changed;
  }

  async markTestPushSent(id: string, sentAtIso: string): Promise<void> {
    const existing = this.rows.get(id);
    if (existing) {
      existing.last_test_push_at = sentAtIso;
    }
  }
}

class FakeWebPushSender implements WebPushSender {
  public readonly calls: Array<{
    target: WebPushTarget;
    payload: WebPushNotificationPayload;
  }> = [];
  public nextResult: WebPushSendResult = { ok: true, statusCode: 201 };

  async send(
    target: WebPushTarget,
    payload: WebPushNotificationPayload
  ): Promise<WebPushSendResult> {
    this.calls.push({ target, payload });
    return this.nextResult;
  }
}

const VALID_P256DH = crypto.randomBytes(65).toString("base64url");
const VALID_AUTH = crypto.randomBytes(16).toString("base64url");

function extractOwnerCookie(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  assert.ok(setCookie, "Set-Cookie başlığı bekleniyordu");
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  const firstSegment = setCookie.split(";")[0];
  const token = parseCookieValue(firstSegment, OWNER_TOKEN_COOKIE_NAME);
  assert.ok(token, "ir_push_owner çerez değeri bulunamadı");
  return token;
}

function assertNoStoreHeader(response: Response): void {
  const cc = response.headers.get("cache-control") ?? "";
  assert.match(cc, /no-store/i, `Cache-Control no-store eksik: ${cc}`);
}

describe("Web Push Abonelik API — Sahiplik, Oran Sınırı ve Güvenlik", () => {
  it("iki ayrı cihaz senaryosunda sahip PATCH/DELETE/test yapabilir, diğer cihaz 401/403 ile reddedilir", async () => {
    const repo = new InMemoryPushRepository();
    const sender = new FakeWebPushSender();
    let currentTimeMs = Date.parse("2026-12-15T12:00:00.000Z");
    const rateLimiter = new SlidingWindowRateLimiter({
      subscriptionCooldownMs: 30_000,
      subscriptionMaxRequests: 3,
      subscriptionWindowMs: 600_000,
      ipMaxRequests: 10,
      ipWindowMs: 600_000,
    });
    const deps: PushHandlerDeps = {
      repo,
      sender,
      rateLimiter,
      mutationRateLimiter: new FixedCapacitySlidingWindowLimiter({
        windowMs: 60_000,
        maxRequests: 50,
      }),
      now: () => new Date(currentTimeMs),
    };

    // 1. Cihaz A abonelik oluşturur
    const createA = await handleCreateSubscription(
      new Request("https://indirimradari.example/api/push/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/device-a-secret-endpoint",
          keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
          gender_filter: "men",
          clothing_sizes: ["l"],
          outerwear_sizes: ["EU 50"],
          pants_sizes: ["34"],
          shoe_sizes: ["42,5", "42 1/2"],
          brands: ["zara", "adidas_outlet"],
          min_discount: 20,
        }),
      }),
      deps
    );
    assert.equal(createA.status, 201);
    assertNoStoreHeader(createA);
    const tokenA = extractOwnerCookie(createA);
    const bodyA = (await createA.json()) as {
      subscription: PublicSubscriptionSummary;
    };
    const idA = bodyA.subscription.id;
    assert.deepEqual(bodyA.subscription.genders, ["men", "unisex"]);
    assert.deepEqual(bodyA.subscription.clothing_sizes, ["L"]);
    assert.deepEqual(bodyA.subscription.outerwear_sizes, ["50"]);
    assert.deepEqual(bodyA.subscription.pants_sizes, ["34"]);
    assert.deepEqual(bodyA.subscription.shoe_sizes, ["42.5"]);
    assert.deepEqual(bodyA.subscription.sizes, ["L", "50", "34", "42.5"]);

    // Yanıtta gizli alanlar (endpoint, p256dh, auth, owner_token_hash) bulunmamalı
    const bodyAStr = JSON.stringify(bodyA);
    assert.ok(!bodyAStr.includes("device-a-secret-endpoint"));
    assert.ok(!bodyAStr.includes(VALID_P256DH));
    assert.ok(!bodyAStr.includes(VALID_AUTH));
    assert.ok(!bodyAStr.includes(tokenA));

    // DB'de ham belirteç değil yalnız 64 karakter SHA-256 özeti tutulur
    const storedA = repo.rows.get(idA);
    assert.ok(storedA);
    assert.equal(storedA.owner_token_hash, hashOwnerToken(tokenA));
    assert.notEqual(storedA.owner_token_hash, tokenA);
    assert.ok(verifyOwnerToken(tokenA, storedA.owner_token_hash));

    // 2. Cihaz B kendi aboneliğini oluşturur
    const createB = await handleCreateSubscription(
      new Request("https://indirimradari.example/api/push/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          endpoint: "https://web.push.apple.com/device-b-secret-endpoint",
          p256dh: VALID_P256DH,
          auth: VALID_AUTH,
          gender_filter: "women",
          sizes: ["S"],
        }),
      }),
      deps
    );
    assert.equal(createB.status, 201);
    const tokenB = extractOwnerCookie(createB);
    assert.notEqual(tokenA, tokenB);

    // 3. Kimliksiz istekler 401 döner
    const unauthPatch = await handlePatchSubscription(
      new Request(`https://indirimradari.example/api/push/subscriptions/${idA}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ min_discount: 5 }),
      }),
      deps,
      idA
    );
    assert.equal(unauthPatch.status, 401);
    assertNoStoreHeader(unauthPatch);

    // 4. Cihaz B, Cihaz A'nın aboneliğini okuyamaz, güncelleyemez, silemez, test atamaz, ele geçiremez (403)
    const getByB = await handleGetSubscription(
      new Request(`https://indirimradari.example/api/push/subscriptions/${idA}`, {
        method: "GET",
        headers: { cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenB}` },
      }),
      deps,
      idA
    );
    assert.equal(getByB.status, 403);
    assertNoStoreHeader(getByB);

    const patchByB = await handlePatchSubscription(
      new Request(`https://indirimradari.example/api/push/subscriptions/${idA}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenB}`,
        },
        body: JSON.stringify({ min_discount: 0 }),
      }),
      deps,
      idA
    );
    assert.equal(patchByB.status, 403);
    assertNoStoreHeader(patchByB);

    const testByB = await handleTestPush(
      new Request("https://indirimradari.example/api/push/test", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenB}`,
          "x-forwarded-for": "203.0.113.20",
        },
        body: JSON.stringify({ subscription_id: idA }),
      }),
      deps
    );
    assert.equal(testByB.status, 403);
    assertNoStoreHeader(testByB);
    assert.equal(sender.calls.length, 0);

    const deleteByB = await handleDeleteSubscription(
      new Request(`https://indirimradari.example/api/push/subscriptions/${idA}`, {
        method: "DELETE",
        headers: { cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenB}` },
      }),
      deps,
      idA
    );
    assert.equal(deleteByB.status, 403);
    assertNoStoreHeader(deleteByB);

    const hijackByB = await handleCreateSubscription(
      new Request("https://indirimradari.example/api/push/subscriptions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenB}`,
        },
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/device-a-secret-endpoint",
          p256dh: VALID_P256DH,
          auth: VALID_AUTH,
        }),
      }),
      deps
    );
    assert.equal(hijackByB.status, 403);
    assertNoStoreHeader(hijackByB);

    // 5. Sahip (Cihaz A) güncelleme (başlık ile de destekli) ve test push yapabilir
    const patchByA = await handlePatchSubscription(
      new Request(`https://indirimradari.example/api/push/subscriptions/${idA}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          [OWNER_TOKEN_HEADER_NAME]: tokenA,
        },
        body: JSON.stringify({ min_discount: 35, brands: ["zara"] }),
      }),
      deps,
      idA
    );
    assert.equal(patchByA.status, 200);
    assertNoStoreHeader(patchByA);
    const patchedBody = (await patchByA.json()) as {
      subscription: PublicSubscriptionSummary;
    };
    assert.equal(patchedBody.subscription.min_discount, 35);
    assert.deepEqual(patchedBody.subscription.brands, ["zara"]);

    const testByA = await handleTestPush(
      new Request("https://indirimradari.example/api/push/test", {
        method: "POST",
        headers: {
          cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenA}`,
          "x-forwarded-for": "203.0.113.10",
        },
      }),
      deps
    );
    assert.equal(testByA.status, 200);
    assertNoStoreHeader(testByA);
    assert.equal(sender.calls.length, 1);

    // 6. Oran sınırı: soğuma süresi içinde 2. test isteği 429 döner
    currentTimeMs += 5_000;
    const rateLimited = await handleTestPush(
      new Request("https://indirimradari.example/api/push/test", {
        method: "POST",
        headers: {
          cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenA}`,
          "x-forwarded-for": "203.0.113.10",
        },
      }),
      deps
    );
    assert.equal(rateLimited.status, 429);
    assertNoStoreHeader(rateLimited);
    assert.ok(Number(rateLimited.headers.get("retry-after")) >= 1);
    assert.equal(sender.calls.length, 1);

    // 7. Pencere sınırı (10 dk içinde en fazla 3 test): 2. ve 3. geçer, 4. -> 429
    currentTimeMs += 35_000;
    const test2 = await handleTestPush(
      new Request("https://indirimradari.example/api/push/test", {
        method: "POST",
        headers: {
          cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenA}`,
          "x-forwarded-for": "203.0.113.10",
        },
      }),
      deps
    );
    assert.equal(test2.status, 200);

    currentTimeMs += 35_000;
    const test3 = await handleTestPush(
      new Request("https://indirimradari.example/api/push/test", {
        method: "POST",
        headers: {
          cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenA}`,
          "x-forwarded-for": "203.0.113.10",
        },
      }),
      deps
    );
    assert.equal(test3.status, 200);

    currentTimeMs += 35_000;
    const test4 = await handleTestPush(
      new Request("https://indirimradari.example/api/push/test", {
        method: "POST",
        headers: {
          cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenA}`,
          "x-forwarded-for": "203.0.113.10",
        },
      }),
      deps
    );
    assert.equal(test4.status, 429);
    assertNoStoreHeader(test4);

    // 8. Sahip (Cihaz A) aboneliği siler -> is_active=false + çerez temizlenir
    const deleteByA = await handleDeleteSubscription(
      new Request(`https://indirimradari.example/api/push/subscriptions/${idA}`, {
        method: "DELETE",
        headers: { cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenA}` },
      }),
      deps,
      idA
    );
    assert.equal(deleteByA.status, 200);
    assertNoStoreHeader(deleteByA);
    assert.match(deleteByA.headers.get("set-cookie") ?? "", /Max-Age=0/);
    assert.equal(repo.rows.get(idA)?.is_active, false);
    assert.equal(repo.rows.get(idA)?.deactivated_reason, "user_unsubscribed");
  });

  it("test push sırasında HTTP 410 dönen abonelik otomatik pasifleştirilir", async () => {
    const repo = new InMemoryPushRepository();
    const sender = new FakeWebPushSender();
    const deps: PushHandlerDeps = {
      repo,
      sender,
      rateLimiter: new SlidingWindowRateLimiter(),
      mutationRateLimiter: new FixedCapacitySlidingWindowLimiter({
        windowMs: 60_000,
        maxRequests: 50,
      }),
    };

    const created = await handleCreateSubscription(
      new Request("https://indirimradari.example/api/push/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/expired-sub-endpoint",
          p256dh: VALID_P256DH,
          auth: VALID_AUTH,
        }),
      }),
      deps
    );
    const token = extractOwnerCookie(created);
    const { subscription } = (await created.json()) as {
      subscription: PublicSubscriptionSummary;
    };

    sender.nextResult = { ok: false, statusCode: 410, errorCode: "HTTP_410" };
    const testRes = await handleTestPush(
      new Request("https://indirimradari.example/api/push/test", {
        method: "POST",
        headers: {
          cookie: `${OWNER_TOKEN_COOKIE_NAME}=${token}`,
          "x-forwarded-for": "198.51.100.5",
        },
      }),
      deps
    );
    assert.equal(testRes.status, 410);
    assertNoStoreHeader(testRes);
    assert.equal(repo.rows.get(subscription.id)?.is_active, false);
    assert.equal(repo.rows.get(subscription.id)?.deactivated_reason, "http_410");
  });

  it("girdi şema doğrulaması güvensiz endpoint, geçersiz anahtar ve bilinmeyen markaları reddeder", async () => {
    const deps: PushHandlerDeps = {
      repo: new InMemoryPushRepository(),
      mutationRateLimiter: new FixedCapacitySlidingWindowLimiter({
        windowMs: 60_000,
        maxRequests: 50,
      }),
    };

    const invalidPayloads = [
      // http:// endpoint reddedilmeli
      {
        endpoint: "http://fcm.googleapis.com/fcm/send/abc",
        p256dh: VALID_P256DH,
        auth: VALID_AUTH,
      },
      // localhost SSRF koruması
      {
        endpoint: "https://localhost/push/abc",
        p256dh: VALID_P256DH,
        auth: VALID_AUTH,
      },
      // IP adresi SSRF koruması
      {
        endpoint: "https://127.0.0.1/push/abc",
        p256dh: VALID_P256DH,
        auth: VALID_AUTH,
      },
      // Bilinmeyen marka
      {
        endpoint: "https://fcm.googleapis.com/fcm/send/abc",
        p256dh: VALID_P256DH,
        auth: VALID_AUTH,
        brands: ["sahte_marka"],
      },
      // Geçersiz indirim aralığı
      {
        endpoint: "https://fcm.googleapis.com/fcm/send/abc",
        p256dh: VALID_P256DH,
        auth: VALID_AUTH,
        min_discount: 150,
      },
      // Kısa p256dh
      {
        endpoint: "https://fcm.googleapis.com/fcm/send/abc",
        p256dh: "short",
        auth: VALID_AUTH,
      },
    ];

    for (const payload of invalidPayloads) {
      const res = await handleCreateSubscription(
        new Request("https://indirimradari.example/api/push/subscriptions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        }),
        deps
      );
      assert.equal(res.status, 400, `400 bekleniyordu: ${JSON.stringify(payload)}`);
      assertNoStoreHeader(res);
    }
  });

  it("log maskeleme, marka sözleşmesi ve PWA dosyaları bütünlüğünü doğrular", () => {
    const secretEndpoint = "https://fcm.googleapis.com/fcm/send/SECRET_SUB_PATH_12345";
    assert.equal(
      maskEndpoint(secretEndpoint),
      "https://fcm.googleapis.com/[REDACTED]"
    );

    const redacted = JSON.stringify(
      redactForLog({
        endpoint: secretEndpoint,
        p256dh: "SECRET_P256DH",
        auth: "SECRET_AUTH",
        cookie: "ir_push_owner=SECRET_COOKIE_VAL",
        vapidPrivateKey: "SECRET_VAPID",
        note: `Failed for ${secretEndpoint} with Bearer SUPERSECRET`,
      })
    );
    assert.ok(!redacted.includes("SECRET_SUB_PATH_12345"));
    assert.ok(!redacted.includes("SECRET_P256DH"));
    assert.ok(!redacted.includes("SECRET_AUTH"));
    assert.ok(!redacted.includes("SECRET_COOKIE_VAL"));
    assert.ok(!redacted.includes("SECRET_VAPID"));
    assert.ok(!redacted.includes("SUPERSECRET"));

    // config/brands.json ile 20/20 marka eşleşmesi
    const repoRoot = path.resolve(process.cwd(), "..");
    const brandsJsonPath = path.join(repoRoot, "config", "brands.json");
    const brandsJson = JSON.parse(fs.readFileSync(brandsJsonPath, "utf8")) as {
      brands: Array<{ slug: string }>;
    };
    const configSlugs = brandsJson.brands.map((b) => b.slug);
    assert.deepEqual([...VALID_BRAND_SLUGS], configSlugs);

    // PWA manifest, ikonlar ve Service Worker kontrolü
    const publicDir = path.join(process.cwd(), "public");
    const manifest = JSON.parse(
      fs.readFileSync(path.join(publicDir, "manifest.json"), "utf8")
    ) as {
      display: string;
      icons: Array<{ src: string; sizes: string }>;
    };
    assert.equal(manifest.display, "standalone");
    assert.ok(fs.existsSync(path.join(publicDir, "icons", "icon-192x192.png")));
    assert.ok(fs.existsSync(path.join(publicDir, "icons", "icon-512x512.png")));
    assert.ok(fs.existsSync(path.join(publicDir, "apple-touch-icon.png")));
    assert.ok(fs.existsSync(path.join(publicDir, "sw.js")));

    // `select('*')` kontrolü (web/src/lib/push)
    const repoSource = fs.readFileSync(
      path.join(process.cwd(), "src", "lib", "push", "repository.ts"),
      "utf8"
    );
    assert.ok(!/\.select\(\s*['"]\*['"]\s*\)/.test(repoSource));
  });

  it("Push SSRF koruması: resmi sağlayıcı allowlist, port/kimlik/kontrol karakteri reddi ve DNS özel IP engeli", async () => {
    // İzin verilen resmi Web Push sağlayıcıları
    const allowed = [
      "https://fcm.googleapis.com/fcm/send/abc123",
      "https://fcm.googleapis.com:443/fcm/send/abc123",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/QBS123",
      "https://api.sandbox.push.apple.com/3/device/abc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
      "https://android.googleapis.com/gcm/send/abc",
    ];
    for (const url of allowed) {
      assert.equal(isValidPushEndpoint(url), true, `İzin verilmeli: ${url}`);
    }

    // Reddedilmesi gereken SSRF / sahte host / özel port / kimlik bilgisi / kontrol karakteri URL'leri
    const rejected = [
      "https://evil.example.com/push/abc",
      "https://evilpush.apple.com/push/abc",
      "https://push.apple.com/push/abc",
      "https://notify.windows.com/push/abc",
      "https://fcm.googleapis.com.evil.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/fcm/send/abc",
      "https://user:pass@fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com/fcm/send/abc\nX-Injected: 1",
      "https://fcm.googleapis.com/fcm\\send/abc",
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/push",
      "https://localhost/push",
    ];
    for (const url of rejected) {
      assert.equal(isValidPushEndpoint(url), false, `Reddedilmeli: ${url}`);
    }

    // Özel / loopback / link-local / metadata / IPv4-mapped IPv6 adresleri engellenmeli
    for (const privateIp of [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.5.10",
      "192.168.1.5",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "::1",
      "::",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
    ]) {
      assert.equal(
        isPrivateOrReservedIp(privateIp),
        true,
        `Özel/rezerve IP engellenmeli: ${privateIp}`
      );
    }

    for (const publicIp of ["142.250.190.46", "8.8.8.8", "2607:f8b0:4005:80b::200e"]) {
      assert.equal(
        isPrivateOrReservedIp(publicIp),
        false,
        `Genel IP kabul edilmeli: ${publicIp}`
      );
    }

    // VapidWebPushSender: DNS rebinding -> 169.254.169.254 veya 127.0.0.1 dönünce sendNotification ASLA çağrılmaz
    let sendCalls = 0;
    const senderPrivateDns = new VapidWebPushSender({
      dnsLookup: async () => [{ address: "169.254.169.254", family: 4 }],
      sendNotificationFn: (async () => {
        sendCalls += 1;
        return { statusCode: 201, body: "", headers: {} };
      }) as never,
    });
    const blockedRes = await senderPrivateDns.send(
      {
        endpoint: "https://fcm.googleapis.com/fcm/send/rebinding-test",
        keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
      },
      {
        title: "Test",
        body: "Body",
        url: "/settings",
        tag: "test",
        type: "test",
      }
    );
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.errorCode, "SSRF_BLOCKED_IP");
    assert.equal(sendCalls, 0);

    // İzin listesi dışı domain DNS sorgusu bile yapmadan reddedilir
    let dnsCalls = 0;
    const senderInvalidHost = new VapidWebPushSender({
      dnsLookup: async () => {
        dnsCalls += 1;
        return [{ address: "142.250.190.46", family: 4 }];
      },
      sendNotificationFn: (async () => {
        sendCalls += 1;
        return { statusCode: 201, body: "", headers: {} };
      }) as never,
    });
    const invalidHostRes = await senderInvalidHost.send(
      {
        endpoint: "https://attacker.example/ssrf",
        keys: { p256dh: VALID_P256DH, auth: VALID_AUTH },
      },
      {
        title: "Test",
        body: "Body",
        url: "/settings",
        tag: "test",
        type: "test",
      }
    );
    assert.equal(invalidHostRes.ok, false);
    assert.equal(invalidHostRes.errorCode, "INVALID_PUSH_ENDPOINT");
    assert.equal(dnsCalls, 0);
    assert.equal(sendCalls, 0);
  });

  it("Rate-limit sertleştirmesi: IP başlık önceliği, sınırlı LRU tahliyesi, atomik TOCTOU/502 kilidi ve mutasyon limiti", async () => {
    // 1. IP çıkarma önceliği ve x-forwarded-for en sağdaki hop
    assert.equal(
      extractClientIp(
        new Headers({
          "x-forwarded-for": "1.1.1.1, 2.2.2.2",
          "x-vercel-forwarded-for": "198.51.100.42",
          "x-real-ip": "203.0.113.9",
        })
      ),
      "198.51.100.42"
    );
    assert.equal(
      extractClientIp(
        new Headers({
          "x-forwarded-for": "1.1.1.1, 2.2.2.2",
          "cf-connecting-ip": "198.51.100.77",
        })
      ),
      "198.51.100.77"
    );
    assert.equal(
      extractClientIp(
        new Headers({
          "x-forwarded-for": "1.1.1.1, 2.2.2.2",
          "x-real-ip": "203.0.113.9",
        })
      ),
      "203.0.113.9"
    );
    assert.equal(
      extractClientIp(
        new Headers({
          "x-forwarded-for": "1.2.3.4, 5.6.7.8, 198.51.100.88",
        })
      ),
      "198.51.100.88"
    );

    // 2. Kapasite aşımında map.clear() yerine LRU/süresi dolmuş tahliye: aktif kullanıcının limiti silinmez
    const bounded = new FixedCapacitySlidingWindowLimiter({
      windowMs: 60_000,
      maxRequests: 2,
      maxEntries: 5,
    });
    const t0 = 1_700_000_000_000;
    // Önce eski anahtarlar dolar
    for (let i = 0; i < 4; i += 1) {
      assert.equal(bounded.checkAndConsume(`filler-${i}`, t0).allowed, true);
    }
    // Aktif hedef kullanıcı limiti doldurur (LRU sonunda yer alır)
    assert.equal(bounded.checkAndConsume("active-target", t0 + 10).allowed, true);
    assert.equal(bounded.checkAndConsume("active-target", t0 + 20).allowed, true);
    assert.equal(bounded.checkAndConsume("active-target", t0 + 30).allowed, false);
    // 2 yeni sahte IP gelince en eski filler-0 ve filler-1 atılır, active-target korunur ve hâlâ engellidir
    assert.equal(bounded.checkAndConsume("flood-1", t0 + 40).allowed, true);
    assert.equal(bounded.checkAndConsume("flood-2", t0 + 50).allowed, true);
    assert.equal(bounded.size <= 5, true);
    assert.equal(bounded.checkAndConsume("active-target", t0 + 60).allowed, false);

    // 3. Eşzamanlı TOCTOU ve 502 bypass kapanışı
    const repo = new InMemoryPushRepository();
    const sender = new FakeWebPushSender();
    const now = new Date("2026-12-20T12:00:00.000Z");

    const createRes = await handleCreateSubscription(
      new Request("https://indirimradari.example/api/push/subscriptions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-vercel-forwarded-for": "198.51.100.10",
        },
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/toctou-test",
          p256dh: VALID_P256DH,
          auth: VALID_AUTH,
        }),
      }),
      {
        repo,
        mutationRateLimiter: new FixedCapacitySlidingWindowLimiter({
          windowMs: 60_000,
          maxRequests: 10,
        }),
      }
    );
    const token = extractOwnerCookie(createRes);

    // İki ayrı sunucu örneğini (iki ayrı bellek-içi rateLimiter) simüle ederek eşzamanlı test isteği gönder
    const [r1, r2] = await Promise.all([
      handleTestPush(
        new Request("https://indirimradari.example/api/push/test", {
          method: "POST",
          headers: {
            cookie: `${OWNER_TOKEN_COOKIE_NAME}=${token}`,
            "x-vercel-forwarded-for": "198.51.100.10",
          },
        }),
        { repo, sender, rateLimiter: new SlidingWindowRateLimiter(), now: () => now }
      ),
      handleTestPush(
        new Request("https://indirimradari.example/api/push/test", {
          method: "POST",
          headers: {
            cookie: `${OWNER_TOKEN_COOKIE_NAME}=${token}`,
            "x-vercel-forwarded-for": "198.51.100.11",
          },
        }),
        { repo, sender, rateLimiter: new SlidingWindowRateLimiter(), now: () => now }
      ),
    ]);
    assert.deepEqual([r1.status, r2.status].sort(), [200, 429]);
    assert.equal(sender.calls.length, 1);

    // 502 başarısız gönderim sonrası soğuma yine de kilitlenir (502 bypass kapalı)
    const later = new Date(now.getTime() + 45_000);
    sender.nextResult = { ok: false, statusCode: 502, errorCode: "HTTP_502" };
    const failed502 = await handleTestPush(
      new Request("https://indirimradari.example/api/push/test", {
        method: "POST",
        headers: {
          cookie: `${OWNER_TOKEN_COOKIE_NAME}=${token}`,
          "x-vercel-forwarded-for": "198.51.100.12",
        },
      }),
      { repo, sender, rateLimiter: new SlidingWindowRateLimiter(), now: () => later }
    );
    assert.equal(failed502.status, 502);

    // 5 sn sonra yeni örnekten gelen tekrar istek 429 ile reddedilir
    const after5s = new Date(later.getTime() + 5_000);
    const retryAfter502 = await handleTestPush(
      new Request("https://indirimradari.example/api/push/test", {
        method: "POST",
        headers: {
          cookie: `${OWNER_TOKEN_COOKIE_NAME}=${token}`,
          "x-vercel-forwarded-for": "198.51.100.13",
        },
      }),
      { repo, sender, rateLimiter: new SlidingWindowRateLimiter(), now: () => after5s }
    );
    assert.equal(retryAfter502.status, 429);

    // 4. Push abonelik mutasyon uçlarında oran sınırı (429 + Retry-After)
    const strictMutationLimiter = new FixedCapacitySlidingWindowLimiter({
      windowMs: 60_000,
      maxRequests: 1,
    });
    const m1 = await handleCreateSubscription(
      new Request("https://indirimradari.example/api/push/subscriptions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "203.0.113.55",
        },
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/mut-limit-1",
          p256dh: VALID_P256DH,
          auth: VALID_AUTH,
        }),
      }),
      { repo, mutationRateLimiter: strictMutationLimiter }
    );
    assert.equal(m1.status, 201);
    const m2 = await handleCreateSubscription(
      new Request("https://indirimradari.example/api/push/subscriptions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-real-ip": "203.0.113.55",
        },
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/mut-limit-2",
          p256dh: VALID_P256DH,
          auth: VALID_AUTH,
        }),
      }),
      { repo, mutationRateLimiter: strictMutationLimiter }
    );
    assert.equal(m2.status, 429);
    assertNoStoreHeader(m2);
    assert.ok(Number(m2.headers.get("retry-after")) >= 1);
  });

  it("Push user_id izolasyonu: deactivate temizler, pasif yeniden etkinleştirme eski user_id taşımaz, farklı kullanıcı 403 alır", async () => {
    assert.ok(SUBSCRIPTION_AUTH_COLUMNS.includes("user_id"));
    assert.ok(SUBSCRIPTION_DELIVERY_COLUMNS.includes("user_id"));

    const repo = new InMemoryPushRepository();
    const sender = new FakeWebPushSender();
    const mutLimiter = new FixedCapacitySlidingWindowLimiter({
      windowMs: 60_000,
      maxRequests: 50,
    });

    // Kullanıcı A abonelik oluşturur -> user_id = user-a
    const createA = await handleCreateSubscription(
      new Request("https://indirimradari.example/api/push/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/shared-browser-sub",
          p256dh: VALID_P256DH,
          auth: VALID_AUTH,
        }),
      }),
      {
        repo,
        mutationRateLimiter: mutLimiter,
        getAuthenticatedUserId: async () => "user-a",
      }
    );
    assert.equal(createA.status, 201);
    const tokenA = extractOwnerCookie(createA);
    const { subscription: subA } = (await createA.json()) as {
      subscription: PublicSubscriptionSummary;
    };
    assert.equal(repo.rows.get(subA.id)?.user_id, "user-a");

    // Farklı oturum açmış kullanıcı B, A'nın ir_push_owner çereziyle GET/PATCH/DELETE/test yapamaz (403)
    const userBDeps: PushHandlerDeps = {
      repo,
      sender,
      mutationRateLimiter: mutLimiter,
      getAuthenticatedUserId: async () => "user-b",
    };
    const getByUserB = await handleGetSubscription(
      new Request("https://indirimradari.example/api/push/subscriptions", {
        method: "GET",
        headers: { cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenA}` },
      }),
      userBDeps
    );
    assert.equal(getByUserB.status, 403);

    const patchByUserB = await handlePatchSubscription(
      new Request(`https://indirimradari.example/api/push/subscriptions/${subA.id}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenA}`,
        },
        body: JSON.stringify({ min_discount: 10 }),
      }),
      userBDeps,
      subA.id
    );
    assert.equal(patchByUserB.status, 403);

    const deleteByUserB = await handleDeleteSubscription(
      new Request(`https://indirimradari.example/api/push/subscriptions/${subA.id}`, {
        method: "DELETE",
        headers: { cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenA}` },
      }),
      userBDeps,
      subA.id
    );
    assert.equal(deleteByUserB.status, 403);

    const testByUserB = await handleTestPush(
      new Request("https://indirimradari.example/api/push/test", {
        method: "POST",
        headers: { cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenA}` },
      }),
      userBDeps
    );
    assert.equal(testByUserB.status, 403);
    assert.equal(sender.calls.length, 0);

    // Kullanıcı A aboneliği iptal edince user_id null yapılır
    const deleteByUserA = await handleDeleteSubscription(
      new Request(`https://indirimradari.example/api/push/subscriptions/${subA.id}`, {
        method: "DELETE",
        headers: { cookie: `${OWNER_TOKEN_COOKIE_NAME}=${tokenA}` },
      }),
      {
        repo,
        mutationRateLimiter: mutLimiter,
        getAuthenticatedUserId: async () => "user-a",
      },
      subA.id
    );
    assert.equal(deleteByUserA.status, 200);
    assert.equal(repo.rows.get(subA.id)?.is_active, false);
    assert.equal(repo.rows.get(subA.id)?.user_id, null);

    // Pasif abonelikte (eski satırda user_id kalmış olsa dahi) oturumsuz yeniden etkinleştirme user_id'yi null yapar
    const stored = repo.rows.get(subA.id)!;
    stored.user_id = "legacy-stale-user";
    const reactivatedGuest = await handleCreateSubscription(
      new Request("https://indirimradari.example/api/push/subscriptions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/shared-browser-sub",
          p256dh: VALID_P256DH,
          auth: VALID_AUTH,
        }),
      }),
      {
        repo,
        mutationRateLimiter: mutLimiter,
        getAuthenticatedUserId: async () => null,
      }
    );
    assert.equal(reactivatedGuest.status, 200);
    assert.equal(repo.rows.get(subA.id)?.user_id, null);

    // Logout unlink doğrulaması
    stored.user_id = "user-a";
    const newToken = extractOwnerCookie(reactivatedGuest);
    assert.equal(
      await repo.unlinkUserByOwnerTokenHash(hashOwnerToken(newToken), "user-b"),
      false
    );
    assert.equal(stored.user_id, "user-a");
    assert.equal(
      await repo.unlinkUserByOwnerTokenHash(hashOwnerToken(newToken), "user-a"),
      true
    );
    assert.equal(stored.user_id, null);
  });

  it("Service Worker sw.js /\\ bypass, kontrol karakteri, kimlik bilgisi ve client.url origin spoof saldırılarını engeller", async () => {
    const swSource = fs.readFileSync(
      path.join(process.cwd(), "public", "sw.js"),
      "utf8"
    );

    const listeners = new Map<string, (event: unknown) => void>();
    const navigatedUrls: string[] = [];
    const openedUrls: string[] = [];
    const focusedClients: string[] = [];

    const sandbox: Record<string, unknown> = {
      URL,
      self: {
        location: { origin: "https://indirimradari.example" },
        skipWaiting: () => Promise.resolve(),
        clients: {
          claim: () => Promise.resolve(),
          matchAll: async () => [
            {
              url: "https://indirimradari.example.evil.com/settings",
              navigate: async (u: string) => navigatedUrls.push(`evil:${u}`),
              focus: async () => focusedClients.push("evil"),
            },
            {
              url: "https://indirimradari.example/",
              navigate: async (u: string) => navigatedUrls.push(u),
              focus: async () => focusedClients.push("good"),
            },
          ],
          openWindow: async (u: string) => openedUrls.push(u),
        },
        registration: {
          showNotification: async () => {},
        },
        addEventListener: (name: string, fn: (event: unknown) => void) => {
          listeners.set(name, fn);
        },
      },
    };
    vm.createContext(sandbox);
    vm.runInContext(
      `${swSource}\n;globalThis.__sanitizeNotificationUrl = sanitizeNotificationUrl;`,
      sandbox
    );

    const sanitize = sandbox.__sanitizeNotificationUrl as (u: unknown) => string;

    // Geçerli uygulama içi ve temiz https:// URL'ler
    assert.equal(sanitize("/settings"), "/settings");
    assert.equal(sanitize("/?brand=zara#top"), "/?brand=zara#top");
    assert.equal(
      sanitize("https://www.zara.com/tr/product-1"),
      "https://www.zara.com/tr/product-1"
    );

    // /\ backslash bypass, // protokol-göreli, kontrol karakteri ve kimlik bilgisi reddi
    for (const malicious of [
      "/\\evil.com",
      "\\/evil.com",
      "//evil.com/path",
      "/settings\\evil",
      "/settings\r\nX-Test: 1",
      "/settings\u0000",
      "javascript:alert(1)",
      "http://www.zara.com/tr/1",
      "https://user:pass@www.zara.com/tr/1",
    ]) {
      assert.equal(sanitize(malicious), "/", `Engellenmeli: ${JSON.stringify(malicious)}`);
    }

    // notificationclick: origin önek taklidi (indirimradari.example.evil.com) atlanır, yalnız gerçek origin eşleşir
    const clickHandler = listeners.get("notificationclick");
    assert.ok(clickHandler);
    let waitPromise: Promise<unknown> | null = null;
    clickHandler({
      notification: {
        close: () => {},
        data: { url: "/settings" },
      },
      waitUntil: (p: Promise<unknown>) => {
        waitPromise = p;
      },
    });
    assert.ok(waitPromise);
    await waitPromise;
    assert.deepEqual(navigatedUrls, ["https://indirimradari.example/settings"]);
    assert.deepEqual(focusedClients, ["good"]);
    assert.deepEqual(openedUrls, []);
  });
});
