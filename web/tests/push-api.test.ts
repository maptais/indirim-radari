import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { hashOwnerToken, parseCookieValue, verifyOwnerToken } from "../src/lib/push/auth";
import {
  OWNER_TOKEN_COOKIE_NAME,
  OWNER_TOKEN_HEADER_NAME,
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
import { SlidingWindowRateLimiter } from "../src/lib/push/rate-limit";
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
import type {
  WebPushNotificationPayload,
  WebPushSendResult,
  WebPushSender,
  WebPushTarget,
} from "../src/lib/push/sender";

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
    };
  }

  private toDelivery(row: StoredSub): SubscriptionDeliveryRecord {
    return {
      id: row.id,
      endpoint: row.endpoint,
      p256dh: row.p256dh,
      auth: row.auth,
      owner_token_hash: row.owner_token_hash,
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
      genders: [...input.genders],
      sizes: [...input.sizes],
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
    if (input.genders !== undefined) existing.genders = [...input.genders];
    if (input.sizes !== undefined) existing.sizes = [...input.sizes];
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
    if (patch.genders !== undefined) existing.genders = [...patch.genders];
    if (patch.sizes !== undefined) existing.sizes = [...patch.sizes];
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
    existing.updated_at = new Date().toISOString();
    return true;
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
          sizes: ["l", "42"],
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
    assert.deepEqual(bodyA.subscription.sizes, ["L", "42"]);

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
    const deps: PushHandlerDeps = { repo: new InMemoryPushRepository() };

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
});
