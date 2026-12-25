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
  pushMutationRateLimiter,
  type FixedCapacitySlidingWindowLimiter,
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
  isValidPushEndpoint,
  isValidUuid,
  parseCreateSubscriptionPayload,
  parseOptionalSubscriptionIdPayload,
  parsePatchSubscriptionPayload,
} from "./validation";

export interface PushHandlerDeps {
  repo?: PushSubscriptionRepository;
  sender?: WebPushSender;
  rateLimiter?: SlidingWindowRateLimiter;
  mutationRateLimiter?: FixedCapacitySlidingWindowLimiter;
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

function hasConflictingUserOwner(
  recordUserId: string | null | undefined,
  authenticatedUserId: string | null
): boolean {
  return Boolean(
    recordUserId &&
      authenticatedUserId &&
      recordUserId !== authenticatedUserId
  );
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

function getMutationRateLimiter(
  deps?: PushHandlerDeps
): FixedCapacitySlidingWindowLimiter {
  return deps?.mutationRateLimiter ?? pushMutationRateLimiter;
}

function checkMutationRateLimit(
  request: Request,
  deps?: PushHandlerDeps
): Response | null {
  const nowMs = (deps?.now ?? (() => new Date()))().getTime();
  const clientIp = extractClientIp(request.headers);
  const decision = getMutationRateLimiter(deps).checkAndConsume(
    clientIp,
    nowMs
  );
  if (!decision.allowed) {
    return jsonNoStore(
      {
        error:
          "Çok fazla bildirim aboneliği isteği gönderildi. Lütfen kısa süre sonra tekrar deneyin.",
        retry_after_seconds: decision.retryAfterSeconds,
      },
      429,
      {
        "Retry-After": String(decision.retryAfterSeconds),
      }
    );
  }
  return null;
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

    const authenticatedUserId = await resolveOptionalUserId(deps);
    if (hasConflictingUserOwner(record.user_id, authenticatedUserId)) {
      return jsonNoStore(
        { error: "Bu abonelik farklı bir kullanıcı hesabına bağlı." },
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
  const rateLimited = checkMutationRateLimit(request, deps);
  if (rateLimited) {
    return rateLimited;
  }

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

      // Aynı cihaz çereziyle başka bir oturum açmış kullanıcı eski hesabın aktif aboneliğini devralamaz
      if (
        existing.is_active &&
        isOwner &&
        hasConflictingUserOwner(existing.user_id, authenticatedUserId)
      ) {
        return jsonNoStore(
          { error: "Bu push aboneliği farklı bir kullanıcı hesabına bağlı." },
          403
        );
      }

      const tokenToIssue =
        isOwner && callerToken
          ? callerToken
          : (deps?.generateToken ?? generateOwnerToken)();
      const tokenHash = hashOwnerToken(tokenToIssue);

      // Pasif abonelik yeniden etkinleştirilirken (!isOwner veya !is_active) eski user_id asla taşınmaz
      const nextUserIdUpdate =
        !isOwner || !existing.is_active
          ? { user_id: authenticatedUserId ?? null }
          : authenticatedUserId
            ? { user_id: authenticatedUserId }
            : {};

      const updated = await repo.reactivateSubscription(existing.id, {
        p256dh: input.p256dh,
        auth: input.auth,
        owner_token_hash: isOwner ? undefined : tokenHash,
        ...nextUserIdUpdate,
        genders: input.genders,
        sizes: input.sizes,
        clothing_sizes: input.clothing_sizes,
        outerwear_sizes: input.outerwear_sizes,
        pants_sizes: input.pants_sizes,
        shoe_sizes: input.shoe_sizes,
        brands: input.brands,
        min_discount: input.min_discount,
        notify_price_drop: input.notify_price_drop,
        notify_critical_stock: input.notify_critical_stock,
        notify_saved_price_drop: input.notify_saved_price_drop,
        notify_saved_reminder: input.notify_saved_reminder,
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
      user_id: authenticatedUserId ?? null,
      genders: input.genders,
      sizes: input.sizes,
      clothing_sizes: input.clothing_sizes,
      outerwear_sizes: input.outerwear_sizes,
      pants_sizes: input.pants_sizes,
      shoe_sizes: input.shoe_sizes,
      brands: input.brands,
      min_discount: input.min_discount,
      notify_price_drop: input.notify_price_drop,
      notify_critical_stock: input.notify_critical_stock,
      notify_saved_price_drop: input.notify_saved_price_drop,
      notify_saved_reminder: input.notify_saved_reminder,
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
  const rateLimited = checkMutationRateLimit(request, deps);
  if (rateLimited) {
    return rateLimited;
  }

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
    if (hasConflictingUserOwner(existing.user_id, authenticatedUserId)) {
      return jsonNoStore(
        { error: "Bu abonelik farklı bir kullanıcı hesabına bağlı." },
        403
      );
    }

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
 * Sahiplik doğrulamasından sonra aboneliği pasifleştirir (`is_active = false`, `user_id = null`, `user_unsubscribed`)
 * ve sahiplik çerezini temizler.
 */
export async function handleDeleteSubscription(
  request: Request,
  deps?: PushHandlerDeps,
  explicitId?: string
): Promise<Response> {
  const rateLimited = checkMutationRateLimit(request, deps);
  if (rateLimited) {
    return rateLimited;
  }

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

    const authenticatedUserId = await resolveOptionalUserId(deps);
    if (hasConflictingUserOwner(existing.user_id, authenticatedUserId)) {
      return jsonNoStore(
        { error: "Bu abonelik farklı bir kullanıcı hesabına bağlı." },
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
 * Soğuma penceresi `sender.send()` ÖNCESİNDE atomik koşullu güncelleme ile kilitlenir.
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

    const authenticatedUserId = await resolveOptionalUserId(deps);
    if (hasConflictingUserOwner(subscription.user_id, authenticatedUserId)) {
      return jsonNoStore(
        { error: "Bu abonelik farklı bir kullanıcı hesabına bağlı." },
        403
      );
    }

    if (!subscription.is_active) {
      return jsonNoStore(
        { error: "Bu push aboneliği pasif durumda. Lütfen bildirimleri yeniden etkinleştirin." },
        410
      );
    }

    if (!isValidPushEndpoint(subscription.endpoint)) {
      return jsonNoStore(
        { error: "Bu abonelik adresi güvenlik politikasına uygun değil." },
        400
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

    // DB soğuma kilidini sender.send() ÖNCESİNDE atomik olarak al (TOCTOU + 502 bypass koruması)
    const cooldownMs = limiter.getSubscriptionCooldownMs();
    const sentAtIso = nowDate.toISOString();
    const cooldownCutoffIso = new Date(
      nowMs - Math.max(0, cooldownMs)
    ).toISOString();
    const claimed = await repo.claimTestPushCooldown(
      subscription.id,
      sentAtIso,
      cooldownCutoffIso
    );

    if (!claimed) {
      const retryAfterSeconds = Math.max(1, Math.ceil(cooldownMs / 1000));
      return jsonNoStore(
        {
          error: "Çok fazla test bildirimi isteği gönderildi. Lütfen kısa süre sonra tekrar deneyin.",
          retry_after_seconds: retryAfterSeconds,
        },
        429,
        {
          "Retry-After": String(retryAfterSeconds),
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
        body: "Harika! Kaydettiğiniz ürünlerde tekrar fiyat düşüşü ve 3 günlük indirim hatırlatmalarını almaya hazırsınız.",
        url: "/saved",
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
