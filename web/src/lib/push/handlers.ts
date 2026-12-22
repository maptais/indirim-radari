import {
  buildClearOwnerTokenCookie,
  buildOwnerTokenSetCookie,
  extractOwnerToken,
  generateOwnerToken,
  hashOwnerToken,
  isSecureRequest,
  verifyOwnerToken,
} from "./auth";
import { NO_STORE_HEADERS } from "./constants";
import {
  defaultTestPushRateLimiter,
  extractClientIp,
  type SlidingWindowRateLimiter,
} from "./rate-limit";
import { logSafePushError } from "./redact";
import {
  SupabasePushRepository,
  toPublicSubscriptionSummary,
  type PushSubscriptionRepository,
} from "./repository";
import { VapidWebPushSender, type WebPushSender } from "./sender";
import {
  isValidUuid,
  parseCreateSubscriptionPayload,
  parseOptionalSubscriptionIdPayload,
  parsePatchSubscriptionPayload,
} from "./validation";

export interface PushHandlerDeps {
  repo?: PushSubscriptionRepository;
  sender?: WebPushSender;
  rateLimiter?: SlidingWindowRateLimiter;
  now?: () => Date;
  generateToken?: () => string;
  getAuthenticatedUserId?: () => Promise<string | null>;
}

async function resolveOptionalUserId(
  deps?: PushHandlerDeps
): Promise<string | null> {
  if (!deps?.getAuthenticatedUserId) {
    return null;
  }
  try {
    return (await deps.getAuthenticatedUserId()) ?? null;
  } catch {
    return null;
  }
}

function jsonNoStore(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...NO_STORE_HEADERS,
      ...(extraHeaders ?? {}),
    },
  });
}

async function readJsonBody(
  request: Request,
  options: { allowEmpty?: boolean } = {}
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const rawText = await request.text();
  if (!rawText.trim()) {
    if (options.allowEmpty) {
      return { ok: true, data: undefined };
    }
    return { ok: false, error: "JSON istek gövdesi boş olamaz." };
  }
  if (rawText.length > 32_768) {
    return { ok: false, error: "İstek gövdesi izin verilen boyutu aşıyor." };
  }
  try {
    return { ok: true, data: JSON.parse(rawText) };
  } catch {
    return { ok: false, error: "Geçersiz JSON biçimi." };
  }
}

function getRepo(deps?: PushHandlerDeps): PushSubscriptionRepository {
  return deps?.repo ?? new SupabasePushRepository();
}

function getSender(deps?: PushHandlerDeps): WebPushSender {
  return deps?.sender ?? new VapidWebPushSender();
}

function getRateLimiter(deps?: PushHandlerDeps): SlidingWindowRateLimiter {
  return deps?.rateLimiter ?? defaultTestPushRateLimiter;
}

/**
 * `GET /api/push/subscriptions` veya `GET /api/push/subscriptions/[id]`
 * Yalnızca geçerli sahiplik belirteci olan cihaz kendi abonelik tercihlerini okuyabilir.
 */
export async function handleGetSubscription(
  request: Request,
  deps?: PushHandlerDeps,
  explicitId?: string
): Promise<Response> {
  const rawToken = extractOwnerToken(request.headers);
  if (!rawToken) {
    return jsonNoStore(
      { error: "Abonelik sahiplik belirteci bulunamadı." },
      401
    );
  }

  if (explicitId !== undefined && !isValidUuid(explicitId)) {
    return jsonNoStore({ error: "Geçersiz abonelik kimliği." }, 400);
  }

  try {
    const repo = getRepo(deps);
    const record = explicitId
      ? await repo.findAuthById(explicitId)
      : await repo.findAuthByOwnerTokenHash(hashOwnerToken(rawToken));

    if (!record) {
      return jsonNoStore({ error: "Abonelik bulunamadı." }, 404);
    }

    if (!verifyOwnerToken(rawToken, record.owner_token_hash)) {
      return jsonNoStore(
        { error: "Bu abonelik üzerinde işlem yapma yetkiniz yok." },
        403
      );
    }

    return jsonNoStore(
      { subscription: toPublicSubscriptionSummary(record) },
      200
    );
  } catch (err) {
    logSafePushError("get-subscription", err);
    return jsonNoStore({ error: "Abonelik okunurken sunucu hatası oluştu." }, 500);
  }
}

/**
 * `POST /api/push/subscriptions`
 * Yeni abonelik oluşturur; sunucu kaynaklı yüksek entropili sahiplik belirteci üretip
 * yalnızca SHA-256 özetini (`owner_token_hash`) DB'ye kaydeder ve belirteci HttpOnly çerez olarak döner.
 */
export async function handleCreateSubscription(
  request: Request,
  deps?: PushHandlerDeps
): Promise<Response> {
  const bodyResult = await readJsonBody(request);
  if (!bodyResult.ok) {
    return jsonNoStore({ error: bodyResult.error }, 400);
  }

  const validated = parseCreateSubscriptionPayload(bodyResult.data);
  if (!validated.ok) {
    return jsonNoStore({ error: validated.error }, 400);
  }

  const input = validated.data;
  const secureCookie = isSecureRequest(request);
  const callerToken = extractOwnerToken(request.headers);
  const authenticatedUserId = await resolveOptionalUserId(deps);

  try {
    const repo = getRepo(deps);
    const existing = await repo.findAuthByEndpoint(input.endpoint);

    if (existing) {
      const isOwner = verifyOwnerToken(callerToken, existing.owner_token_hash);

      // Aktif abonelik başka bir cihaza aitse ele geçirmeyi engelle
      if (existing.is_active && !isOwner) {
        return jsonNoStore(
          { error: "Bu push aboneliği farklı bir cihaza ait." },
          403
        );
      }

      const tokenToIssue =
        isOwner && callerToken
          ? callerToken
          : (deps?.generateToken ?? generateOwnerToken)();
      const tokenHash = hashOwnerToken(tokenToIssue);

      const updated = await repo.reactivateSubscription(existing.id, {
        p256dh: input.p256dh,
        auth: input.auth,
        owner_token_hash: isOwner ? undefined : tokenHash,
        ...(authenticatedUserId ? { user_id: authenticatedUserId } : {}),
        genders: input.genders,
        sizes: input.sizes,
        brands: input.brands,
        min_discount: input.min_discount,
        notify_price_drop: input.notify_price_drop,
        notify_critical_stock: input.notify_critical_stock,
      });

      return jsonNoStore(
        { subscription: updated },
        200,
        {
          "Set-Cookie": buildOwnerTokenSetCookie(tokenToIssue, {
            secure: secureCookie,
          }),
        }
      );
    }

    const newOwnerToken = (deps?.generateToken ?? generateOwnerToken)();
    const ownerTokenHash = hashOwnerToken(newOwnerToken);

    const created = await repo.insertSubscription({
      endpoint: input.endpoint,
      p256dh: input.p256dh,
      auth: input.auth,
      owner_token_hash: ownerTokenHash,
      ...(authenticatedUserId ? { user_id: authenticatedUserId } : {}),
      genders: input.genders,
      sizes: input.sizes,
      brands: input.brands,
      min_discount: input.min_discount,
      notify_price_drop: input.notify_price_drop,
      notify_critical_stock: input.notify_critical_stock,
    });

    return jsonNoStore(
      { subscription: created },
      201,
      {
        "Set-Cookie": buildOwnerTokenSetCookie(newOwnerToken, {
          secure: secureCookie,
        }),
      }
    );
  } catch (err) {
    logSafePushError("create-subscription", err);
    return jsonNoStore(
      { error: "Abonelik kaydedilirken sunucu hatası oluştu." },
      500
    );
  }
}

/**
 * `PATCH /api/push/subscriptions` veya `PATCH /api/push/subscriptions/[id]`
 * Zamanlama-saldırısına dayanıklı `owner_token_hash` doğrulaması ile bildirim tercihlerini günceller.
 */
export async function handlePatchSubscription(
  request: Request,
  deps?: PushHandlerDeps,
  explicitId?: string
): Promise<Response> {
  const rawToken = extractOwnerToken(request.headers);
  if (!rawToken) {
    return jsonNoStore(
      { error: "Abonelik sahiplik belirteci bulunamadı." },
      401
    );
  }

  if (explicitId !== undefined && !isValidUuid(explicitId)) {
    return jsonNoStore({ error: "Geçersiz abonelik kimliği." }, 400);
  }

  const bodyResult = await readJsonBody(request);
  if (!bodyResult.ok) {
    return jsonNoStore({ error: bodyResult.error }, 400);
  }

  const validated = parsePatchSubscriptionPayload(bodyResult.data);
  if (!validated.ok) {
    return jsonNoStore({ error: validated.error }, 400);
  }

  const targetId = explicitId ?? validated.data.id;

  try {
    const repo = getRepo(deps);
    const existing = targetId
      ? await repo.findAuthById(targetId)
      : await repo.findAuthByOwnerTokenHash(hashOwnerToken(rawToken));

    if (!existing) {
      return jsonNoStore(
        { error: "Güncellenecek abonelik bulunamadı." },
        targetId ? 404 : 401
      );
    }

    if (!verifyOwnerToken(rawToken, existing.owner_token_hash)) {
      return jsonNoStore(
        { error: "Bu abonelik üzerinde işlem yapma yetkiniz yok." },
        403
      );
    }

    const authenticatedUserId = await resolveOptionalUserId(deps);
    const updated = await repo.updatePreferences(existing.id, {
      ...validated.data.patch,
      ...(authenticatedUserId ? { user_id: authenticatedUserId } : {}),
    });
    if (!updated) {
      return jsonNoStore({ error: "Abonelik bulunamadı." }, 404);
    }

    return jsonNoStore({ subscription: updated }, 200);
  } catch (err) {
    logSafePushError("patch-subscription", err);
    return jsonNoStore(
      { error: "Abonelik tercihleri güncellenirken sunucu hatası oluştu." },
      500
    );
  }
}

/**
 * `DELETE /api/push/subscriptions` veya `DELETE /api/push/subscriptions/[id]`
 * Sahiplik doğrulamasından sonra aboneliği pasifleştirir (`is_active = false`, `user_unsubscribed`)
 * ve sahiplik çerezini temizler.
 */
export async function handleDeleteSubscription(
  request: Request,
  deps?: PushHandlerDeps,
  explicitId?: string
): Promise<Response> {
  const rawToken = extractOwnerToken(request.headers);
  if (!rawToken) {
    return jsonNoStore(
      { error: "Abonelik sahiplik belirteci bulunamadı." },
      401
    );
  }

  if (explicitId !== undefined && !isValidUuid(explicitId)) {
    return jsonNoStore({ error: "Geçersiz abonelik kimliği." }, 400);
  }

  const bodyResult = await readJsonBody(request, { allowEmpty: true });
  if (!bodyResult.ok) {
    return jsonNoStore({ error: bodyResult.error }, 400);
  }

  const parsedId = parseOptionalSubscriptionIdPayload(bodyResult.data);
  if (!parsedId.ok) {
    return jsonNoStore({ error: parsedId.error }, 400);
  }

  const urlId = new URL(request.url).searchParams.get("id")?.trim() || undefined;
  if (urlId !== undefined && !isValidUuid(urlId)) {
    return jsonNoStore({ error: "Geçersiz abonelik kimliği." }, 400);
  }

  const targetId = explicitId ?? parsedId.id ?? urlId;
  const secureCookie = isSecureRequest(request);

  try {
    const repo = getRepo(deps);
    const existing = targetId
      ? await repo.findAuthById(targetId)
      : await repo.findAuthByOwnerTokenHash(hashOwnerToken(rawToken));

    if (!existing) {
      return jsonNoStore(
        { error: "Silinecek abonelik bulunamadı." },
        targetId ? 404 : 401
      );
    }

    if (!verifyOwnerToken(rawToken, existing.owner_token_hash)) {
      return jsonNoStore(
        { error: "Bu abonelik üzerinde işlem yapma yetkiniz yok." },
        403
      );
    }

    await repo.deactivate(existing.id, "user_unsubscribed");

    return jsonNoStore(
      { ok: true, id: existing.id, is_active: false },
      200,
      {
        "Set-Cookie": buildClearOwnerTokenCookie({ secure: secureCookie }),
      }
    );
  } catch (err) {
    logSafePushError("delete-subscription", err);
    return jsonNoStore(
      { error: "Abonelik iptal edilirken sunucu hatası oluştu." },
      500
    );
  }
}

/**
 * `POST /api/push/test`
 * Sahiplik doğrulamalı ve abonelik/IP bazlı oran sınırlı (`429`) test bildirimi gönderir.
 * Push servisinden HTTP 404/410 dönerse aboneliği otomatik pasifleştirir.
 */
export async function handleTestPush(
  request: Request,
  deps?: PushHandlerDeps
): Promise<Response> {
  const rawToken = extractOwnerToken(request.headers);
  if (!rawToken) {
    return jsonNoStore(
      { error: "Test bildirimi için geçerli abonelik sahiplik belirteci gereklidir." },
      401
    );
  }

  const bodyResult = await readJsonBody(request, { allowEmpty: true });
  if (!bodyResult.ok) {
    return jsonNoStore({ error: bodyResult.error }, 400);
  }

  const parsedId = parseOptionalSubscriptionIdPayload(bodyResult.data);
  if (!parsedId.ok) {
    return jsonNoStore({ error: parsedId.error }, 400);
  }

  const targetId = parsedId.id;
  const nowDate = (deps?.now ?? (() => new Date()))();
  const nowMs = nowDate.getTime();

  try {
    const repo = getRepo(deps);
    const subscription = targetId
      ? await repo.findDeliveryById(targetId)
      : await repo.findDeliveryByOwnerTokenHash(hashOwnerToken(rawToken));

    if (!subscription) {
      return jsonNoStore(
        { error: "Aktif push aboneliği bulunamadı." },
        targetId ? 404 : 401
      );
    }

    if (!verifyOwnerToken(rawToken, subscription.owner_token_hash)) {
      return jsonNoStore(
        { error: "Bu abonelik için test bildirimi gönderme yetkiniz yok." },
        403
      );
    }

    if (!subscription.is_active) {
      return jsonNoStore(
        { error: "Bu push aboneliği pasif durumda. Lütfen bildirimleri yeniden etkinleştirin." },
        410
      );
    }

    const limiter = getRateLimiter(deps);
    const clientIp = extractClientIp(request.headers);
    const rateDecision = limiter.checkAndConsume({
      subscriptionId: subscription.id,
      clientIp,
      lastDbTestPushAt: subscription.last_test_push_at,
      nowMs,
    });

    if (!rateDecision.allowed) {
      return jsonNoStore(
        {
          error: "Çok fazla test bildirimi isteği gönderildi. Lütfen kısa süre sonra tekrar deneyin.",
          retry_after_seconds: rateDecision.retryAfterSeconds,
        },
        429,
        {
          "Retry-After": String(rateDecision.retryAfterSeconds),
        }
      );
    }

    const sender = getSender(deps);
    const sendResult = await sender.send(
      {
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.p256dh,
          auth: subscription.auth,
        },
      },
      {
        title: "İndirim Radarı — Test Bildirimi",
        body: "Harika! Bu cihaz doğrulanmış indirim ve kritik stok bildirimlerini almaya hazır.",
        url: "/settings",
        tag: "indirim-radari-test",
        type: "test",
      }
    );

    if (!sendResult.ok) {
      if (sendResult.statusCode === 404 || sendResult.statusCode === 410) {
        await repo.deactivate(
          subscription.id,
          sendResult.statusCode === 404 ? "http_404" : "http_410"
        );
        return jsonNoStore(
          {
            error: "Cihazın push aboneliği artık geçerli değil ve pasifleştirildi.",
            deactivated: true,
          },
          410
        );
      }

      logSafePushError("test-push-delivery", {
        subscriptionId: subscription.id,
        statusCode: sendResult.statusCode,
        errorCode: sendResult.errorCode,
      });
      return jsonNoStore(
        { error: "Test bildirimi gönderilemedi. Lütfen daha sonra tekrar deneyin." },
        502
      );
    }

    const sentAtIso = nowDate.toISOString();
    await repo.markTestPushSent(subscription.id, sentAtIso);

    return jsonNoStore(
      {
        ok: true,
        subscription_id: subscription.id,
        sent_at: sentAtIso,
      },
      200
    );
  } catch (err) {
    logSafePushError("test-push", err);
    return jsonNoStore(
      { error: "Test bildirimi işlenirken sunucu hatası oluştu." },
      500
    );
  }
}
