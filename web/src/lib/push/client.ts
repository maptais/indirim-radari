import {
  VALID_BRAND_SET,
  type AdultGender,
  type BrandSlug,
} from "../brands";
import {
  mergeCategorizedSizes,
  normalizeSizeToken,
  SHOE_SIZE_OPTIONS,
  TOP_CLOTHING_SIZES,
  type ProductSizeBucket,
} from "../sizes";

export const PUSH_MIN_DISCOUNT_MIN = 0;
export const PUSH_MIN_DISCOUNT_MAX = 90;
export const PUSH_DISCOUNT_PRESETS = [0, 10, 20, 30, 50] as const;

export type PushGenderChoice = "all" | "women" | "men";

export interface PushPreferencesFormState {
  genderFilter: PushGenderChoice;
  sizes: string[];
  clothingSizes: string[];
  outerwearSizes: string[];
  pantsSizes: string[];
  shoeSizes: string[];
  brands: BrandSlug[];
  minDiscount: number;
  notifyPriceDrop: boolean;
  notifyCriticalStock: boolean;
  notifySavedPriceDrop?: boolean;
  notifySavedReminder?: boolean;
}

export const DEFAULT_PUSH_PREFERENCES: PushPreferencesFormState = {
  genderFilter: "all",
  sizes: [],
  clothingSizes: [],
  outerwearSizes: [],
  pantsSizes: [],
  shoeSizes: [],
  brands: [],
  minDiscount: 0,
  notifyPriceDrop: true,
  notifyCriticalStock: true,
  notifySavedPriceDrop: true,
  notifySavedReminder: true,
};

export interface ClientSubscriptionSummary {
  id: string;
  genders: AdultGender[];
  sizes: string[];
  clothing_sizes?: string[];
  outerwear_sizes?: string[];
  pants_sizes?: string[];
  shoe_sizes?: string[];
  brands: BrandSlug[];
  min_discount: number;
  notify_price_drop: boolean;
  notify_critical_stock: boolean;
  notify_saved_price_drop?: boolean;
  notify_saved_reminder?: boolean;
  is_active: boolean;
  last_test_push_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface BrowserPushKeysPayload {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface PushPreferencesApiPayload {
  genders: AdultGender[];
  sizes: string[];
  clothing_sizes: string[];
  outerwear_sizes: string[];
  pants_sizes: string[];
  shoe_sizes: string[];
  brands: BrandSlug[];
  min_discount: number;
  notify_price_drop: boolean;
  notify_critical_stock: boolean;
  notify_saved_price_drop: boolean;
  notify_saved_reminder: boolean;
}

export type PushSupportState =
  | "ready"
  | "ios_requires_home_screen"
  | "insecure_context"
  | "unsupported";

export interface PushEnvironmentProbeInput {
  userAgent?: string;
  maxTouchPoints?: number;
  isStandalone?: boolean;
  isSecureContext?: boolean;
  hasServiceWorker?: boolean;
  hasPushManager?: boolean;
  hasNotificationApi?: boolean;
  notificationPermission?: NotificationPermission | "unsupported";
}

export interface PushEnvironmentInfo {
  isSecureContext: boolean;
  isIos: boolean;
  isIosSafari: boolean;
  isStandalone: boolean;
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotificationApi: boolean;
  permission: NotificationPermission | "unsupported";
  supportState: PushSupportState;
  reason: string | null;
}

export interface IosInstallStep {
  readonly stepNumber: 1 | 2 | 3 | 4;
  readonly title: string;
  readonly description: string;
}

/**
 * `.cursor/rules/03-kullanici-deneyimi-ux.mdc` gereği sabit 4 adımlı iOS Safari 16.4+ PWA rehberi.
 */
export const IOS_PWA_INSTALL_STEPS: readonly IosInstallStep[] = [
  {
    stepNumber: 1,
    title: "Paylaş",
    description:
      "iPhone veya iPad'de bu sayfayı Safari ile açın ve alt araç çubuğundaki Paylaş simgesine dokunun.",
  },
  {
    stepNumber: 2,
    title: "Ana Ekrana Ekle",
    description:
      "Açılan paylaşım menüsünde aşağı kaydırıp “Ana Ekrana Ekle” seçeneğine dokunun ve sağ üstten Ekle ile onaylayın.",
  },
  {
    stepNumber: 3,
    title: "Ana ekrandaki uygulama ikonundan aç",
    description:
      "Safari sekmesini kapatın ve ana ekranınıza eklenen İndirim Radarı uygulama ikonuna dokunarak uygulamayı açın.",
  },
  {
    stepNumber: 4,
    title: "Bildirimleri Etkinleştir",
    description:
      "Ayarlar sekmesine gelip “Bildirimleri Etkinleştir” düğmesine dokunun, izin verin ve “Test Bildirimi Gönder” ile doğrulayın.",
  },
] as const;

export const PUSH_GENDER_EXPLANATION = {
  heading: "Cinsiyet Seçimi Kataloğu Gizlemez, Yalnızca Bildirimleri Filtreler",
  body: "Burada seçtiğiniz cinsiyet tercihi İndirim Akışı (/) sayfasındaki hiçbir ürünü gizlemez; tüm yetişkin kataloğu (Kadın, Erkek, Unisex) her zaman erişilebilir kalır. Bu ayar yalnızca arka planda çalışan Web Push bildirim motorunu (notifier.py) filtreler ve İndirim Akışı (/) yerel görünüm filtrelerinden tamamen bağımsızdır.",
} as const;

const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;

/**
 * VAPID Base64URL genel anahtarını PushManager.subscribe() için
 * `Uint8Array<ArrayBuffer>` biçimine dönüştürür.
 */
export function urlBase64ToUint8Array(
  base64String: string
): Uint8Array<ArrayBuffer> {
  const trimmed = base64String.trim();
  if (!trimmed || !BASE64URL_RE.test(trimmed)) {
    throw new Error("Geçersiz VAPID genel anahtarı biçimi.");
  }

  const padding = "=".repeat((4 - (trimmed.length % 4)) % 4);
  const base64 = (trimmed + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = globalThis.atob(base64);

  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function mapGenderChoiceToGenders(
  choice: PushGenderChoice
): AdultGender[] {
  if (choice === "women") {
    return ["women", "unisex"];
  }
  if (choice === "men") {
    return ["men", "unisex"];
  }
  return ["men", "women", "unisex"];
}

export function deriveGenderChoiceFromGenders(
  genders: readonly string[]
): PushGenderChoice {
  const normalized = new Set(
    genders.map((g) => g.trim().toLowerCase())
  );
  const hasMen = normalized.has("men");
  const hasWomen = normalized.has("women");

  if (hasWomen && !hasMen) {
    return "women";
  }
  if (hasMen && !hasWomen) {
    return "men";
  }
  return "all";
}

const TOP_LETTER_SET: ReadonlySet<string> = new Set(TOP_CLOTHING_SIZES);
const SHOE_OPTION_SET: ReadonlySet<string> = new Set(SHOE_SIZE_OPTIONS);

function cleanSizeBucketList(
  rawList: readonly string[] | undefined,
  maxItems: number,
  bucket?: ProductSizeBucket
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(rawList)) return out;
  for (const raw of rawList) {
    if (typeof raw !== "string") continue;
    const cleaned = normalizeSizeToken(raw, bucket);
    if (!cleaned || cleaned.length > 32 || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function normalizePushPreferencesForm(
  input: Partial<PushPreferencesFormState>
): PushPreferencesFormState {
  const genderFilter: PushGenderChoice =
    input.genderFilter === "women" || input.genderFilter === "men"
      ? input.genderFilter
      : "all";

  const rawMinDiscount =
    typeof input.minDiscount === "number"
      ? input.minDiscount
      : Number(input.minDiscount ?? 0);
  const minDiscount = Number.isFinite(rawMinDiscount)
    ? Math.min(
        PUSH_MIN_DISCOUNT_MAX,
        Math.max(PUSH_MIN_DISCOUNT_MIN, Math.round(rawMinDiscount))
      )
    : 0;

  const clothingSizes = cleanSizeBucketList(input.clothingSizes, 20, "tops");
  const outerwearSizes = cleanSizeBucketList(
    input.outerwearSizes,
    20,
    "outerwear"
  );
  const pantsSizes = cleanSizeBucketList(input.pantsSizes, 25, "pants");
  const shoeSizes = cleanSizeBucketList(input.shoeSizes, 25, "shoes");

  const hasCategorized =
    clothingSizes.length > 0 ||
    outerwearSizes.length > 0 ||
    pantsSizes.length > 0 ||
    shoeSizes.length > 0;

  const sizes = hasCategorized
    ? mergeCategorizedSizes(
        { clothingSizes, outerwearSizes, pantsSizes, shoeSizes },
        50
      )
    : cleanSizeBucketList(input.sizes, 50);

  const brands: BrandSlug[] = [];
  const seenBrands = new Set<string>();
  if (Array.isArray(input.brands)) {
    for (const raw of input.brands) {
      if (typeof raw !== "string") continue;
      const slug = raw.trim().toLowerCase();
      if (!VALID_BRAND_SET.has(slug) || seenBrands.has(slug)) continue;
      seenBrands.add(slug);
      brands.push(slug as BrandSlug);
    }
  }

  return {
    genderFilter,
    sizes,
    clothingSizes,
    outerwearSizes,
    pantsSizes,
    shoeSizes,
    brands,
    minDiscount,
    notifyPriceDrop:
      typeof input.notifyPriceDrop === "boolean"
        ? input.notifyPriceDrop
        : true,
    notifyCriticalStock:
      typeof input.notifyCriticalStock === "boolean"
        ? input.notifyCriticalStock
        : true,
    notifySavedPriceDrop:
      typeof input.notifySavedPriceDrop === "boolean"
        ? input.notifySavedPriceDrop
        : typeof input.notifyPriceDrop === "boolean"
          ? input.notifyPriceDrop
          : true,
    notifySavedReminder:
      typeof input.notifySavedReminder === "boolean"
        ? input.notifySavedReminder
        : true,
  };
}

export function subscriptionToFormState(
  subscription: ClientSubscriptionSummary
): PushPreferencesFormState {
  const hasExplicitCategorized =
    (subscription.clothing_sizes?.length ?? 0) > 0 ||
    (subscription.outerwear_sizes?.length ?? 0) > 0 ||
    (subscription.pants_sizes?.length ?? 0) > 0 ||
    (subscription.shoe_sizes?.length ?? 0) > 0;

  let clothingSizes = subscription.clothing_sizes ?? [];
  let outerwearSizes = subscription.outerwear_sizes ?? [];
  let pantsSizes = subscription.pants_sizes ?? [];
  let shoeSizes = subscription.shoe_sizes ?? [];

  // Eski aboneliklerde yalnız düz `sizes` sütunu doluysa formda güvenli başlangıç ayrımı yap
  if (!hasExplicitCategorized && subscription.sizes.length > 0) {
    const inferredClothing: string[] = [];
    const inferredShoes: string[] = [];
    for (const raw of subscription.sizes) {
      const shoeNorm = normalizeSizeToken(raw, "shoes");
      const clothNorm = normalizeSizeToken(raw, "tops");
      if (SHOE_OPTION_SET.has(shoeNorm)) {
        inferredShoes.push(shoeNorm);
      } else if (TOP_LETTER_SET.has(clothNorm)) {
        inferredClothing.push(clothNorm);
      }
    }
    clothingSizes = inferredClothing;
    outerwearSizes = [];
    pantsSizes = [];
    shoeSizes = inferredShoes;
  }

  return normalizePushPreferencesForm({
    genderFilter: deriveGenderChoiceFromGenders(subscription.genders),
    sizes: subscription.sizes,
    clothingSizes,
    outerwearSizes,
    pantsSizes,
    shoeSizes,
    brands: subscription.brands,
    minDiscount: subscription.min_discount,
    notifyPriceDrop: subscription.notify_price_drop,
    notifyCriticalStock: subscription.notify_critical_stock,
    notifySavedPriceDrop:
      subscription.notify_saved_price_drop ?? subscription.notify_price_drop ?? true,
    notifySavedReminder: subscription.notify_saved_reminder ?? true,
  });
}

export function buildPreferencesApiPayload(
  form: PushPreferencesFormState
): PushPreferencesApiPayload {
  const normalized = normalizePushPreferencesForm(form);
  return {
    genders: mapGenderChoiceToGenders(normalized.genderFilter),
    sizes: normalized.sizes,
    clothing_sizes: normalized.clothingSizes,
    outerwear_sizes: normalized.outerwearSizes,
    pants_sizes: normalized.pantsSizes,
    shoe_sizes: normalized.shoeSizes,
    brands: normalized.brands,
    min_discount: normalized.minDiscount,
    notify_price_drop: normalized.notifyPriceDrop,
    notify_critical_stock: normalized.notifyCriticalStock,
    notify_saved_price_drop: normalized.notifySavedPriceDrop ?? true,
    notify_saved_reminder: normalized.notifySavedReminder ?? true,
  };
}

function areSortedArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  for (let i = 0; i < sortedA.length; i += 1) {
    if (sortedA[i] !== sortedB[i]) return false;
  }
  return true;
}

export function arePushPreferencesEqual(
  a: PushPreferencesFormState,
  b: PushPreferencesFormState
): boolean {
  const normA = normalizePushPreferencesForm(a);
  const normB = normalizePushPreferencesForm(b);

  if (
    normA.genderFilter !== normB.genderFilter ||
    normA.minDiscount !== normB.minDiscount ||
    normA.notifyPriceDrop !== normB.notifyPriceDrop ||
    normA.notifyCriticalStock !== normB.notifyCriticalStock ||
    normA.notifySavedPriceDrop !== normB.notifySavedPriceDrop ||
    normA.notifySavedReminder !== normB.notifySavedReminder
  ) {
    return false;
  }

  return (
    areSortedArraysEqual(normA.sizes, normB.sizes) &&
    areSortedArraysEqual(normA.clothingSizes, normB.clothingSizes) &&
    areSortedArraysEqual(normA.outerwearSizes, normB.outerwearSizes) &&
    areSortedArraysEqual(normA.pantsSizes, normB.pantsSizes) &&
    areSortedArraysEqual(normA.shoeSizes, normB.shoeSizes) &&
    areSortedArraysEqual(normA.brands, normB.brands)
  );
}

/**
 * Tarayıcının Web Push, Service Worker, HTTPS ve iOS Safari 16.4+ standalone
 * desteğini algılar. Hiçbir zaman bildirim izni istemez.
 */
export function detectPushEnvironment(
  override?: PushEnvironmentProbeInput
): PushEnvironmentInfo {
  const hasWindow = typeof window !== "undefined";
  const hasNav = typeof navigator !== "undefined";

  const userAgent =
    override?.userAgent ?? (hasNav ? navigator.userAgent : "");
  const maxTouchPoints =
    override?.maxTouchPoints ?? (hasNav ? navigator.maxTouchPoints ?? 0 : 0);

  const isIosDevice =
    /iPad|iPhone|iPod/i.test(userAgent) ||
    (/Macintosh/i.test(userAgent) && maxTouchPoints > 1);
  const isIosSafari =
    isIosDevice &&
    /Safari/i.test(userAgent) &&
    !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(userAgent);

  let detectedStandalone = false;
  if (override?.isStandalone !== undefined) {
    detectedStandalone = override.isStandalone;
  } else if (hasWindow) {
    const mediaStandalone =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(display-mode: standalone)").matches;
    const navStandalone =
      hasNav &&
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
    detectedStandalone = mediaStandalone || navStandalone;
  }

  const isSecureContext =
    override?.isSecureContext ??
    (hasWindow ? Boolean(window.isSecureContext) : false);
  const hasServiceWorker =
    override?.hasServiceWorker ??
    (hasNav && "serviceWorker" in navigator);
  const hasPushManager =
    override?.hasPushManager ??
    (hasWindow && "PushManager" in window);
  const hasNotificationApi =
    override?.hasNotificationApi ??
    (hasWindow && "Notification" in window);

  const permission: NotificationPermission | "unsupported" =
    override?.notificationPermission ??
    (hasNotificationApi && typeof Notification !== "undefined"
      ? Notification.permission
      : "unsupported");

  if (isIosDevice && !detectedStandalone) {
    return {
      isSecureContext,
      isIos: true,
      isIosSafari,
      isStandalone: false,
      hasServiceWorker,
      hasPushManager,
      hasNotificationApi,
      permission,
      supportState: "ios_requires_home_screen",
      reason:
        "iOS Safari 16.4+ cihazlarda Web Push bildirimleri yalnızca uygulama Ana Ekrana Ekle ile kurulup uygulama ikonundan açıldığında çalışır.",
    };
  }

  if (!isSecureContext) {
    return {
      isSecureContext: false,
      isIos: isIosDevice,
      isIosSafari,
      isStandalone: detectedStandalone,
      hasServiceWorker,
      hasPushManager,
      hasNotificationApi,
      permission,
      supportState: "insecure_context",
      reason:
        "Web Push bildirimleri yalnızca güvenli HTTPS bağlantısında (veya localhost üzerinde) etkinleştirilebilir.",
    };
  }

  if (!hasServiceWorker || !hasPushManager || !hasNotificationApi) {
    return {
      isSecureContext,
      isIos: isIosDevice,
      isIosSafari,
      isStandalone: detectedStandalone,
      hasServiceWorker,
      hasPushManager,
      hasNotificationApi,
      permission,
      supportState: "unsupported",
      reason:
        "Bu tarayıcı Web Push bildirimlerini desteklemiyor. Güncel Chrome, Edge, Firefox veya iOS Safari 16.4+ (Ana Ekrana Ekle) kullanın.",
    };
  }

  return {
    isSecureContext,
    isIos: isIosDevice,
    isIosSafari,
    isStandalone: detectedStandalone,
    hasServiceWorker,
    hasPushManager,
    hasNotificationApi,
    permission,
    supportState: "ready",
    reason: null,
  };
}

export type PushApiErrorCode =
  | "not_found"
  | "unauthorized"
  | "forbidden"
  | "expired"
  | "rate_limited"
  | "validation_error"
  | "server_error"
  | "network_error";

export type PushApiResult<T> =
  | {
      ok: true;
      status: number;
      data: T;
    }
  | {
      ok: false;
      status: number;
      code: PushApiErrorCode;
      message: string;
      retryAfterSeconds?: number;
      deactivated?: boolean;
    };

export type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

const PUSH_FETCH_BASE_INIT: RequestInit = {
  cache: "no-store",
  credentials: "same-origin",
};

async function readSafeJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const parsed = (await response.json()) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function parseRetryAfterSeconds(
  response: Response,
  body: Record<string, unknown>
): number | undefined {
  if (
    typeof body.retry_after_seconds === "number" &&
    Number.isFinite(body.retry_after_seconds) &&
    body.retry_after_seconds > 0
  ) {
    return Math.ceil(body.retry_after_seconds);
  }
  const headerVal = response.headers.get("Retry-After");
  if (headerVal) {
    const parsed = Number.parseInt(headerVal, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return undefined;
}

function mapErrorResponse(
  response: Response,
  body: Record<string, unknown>,
  fallbackMessage: string
): PushApiResult<never> {
  const serverMessage =
    typeof body.error === "string" && body.error.trim().length > 0
      ? body.error.trim()
      : fallbackMessage;

  if (response.status === 429) {
    const retryAfterSeconds = parseRetryAfterSeconds(response, body) ?? 60;
    return {
      ok: false,
      status: 429,
      code: "rate_limited",
      message: `Çok fazla test bildirimi gönderildi. Lütfen ${retryAfterSeconds} saniye sonra tekrar deneyin.`,
      retryAfterSeconds,
    };
  }

  if (response.status === 410) {
    return {
      ok: false,
      status: 410,
      code: "expired",
      message:
        serverMessage ||
        "Bu cihazın bildirim aboneliği artık geçerli değil ve pasifleştirildi. Bildirimleri yeniden etkinleştirin.",
      deactivated: body.deactivated === true || true,
    };
  }

  if (response.status === 404) {
    return {
      ok: false,
      status: 404,
      code: "not_found",
      message: serverMessage,
    };
  }

  if (response.status === 401) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      message: serverMessage,
    };
  }

  if (response.status === 403) {
    return {
      ok: false,
      status: 403,
      code: "forbidden",
      message: serverMessage,
    };
  }

  if (response.status === 400) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      message: serverMessage,
    };
  }

  return {
    ok: false,
    status: response.status,
    code: "server_error",
    message: serverMessage,
  };
}

/**
 * `/settings` sayfasında oturum açmamış ziyaretçilerde gereksiz `401` konsol hatası
 * üretmemek için `/api/push/subscriptions` sorgusunun yalnızca oturum yüklendikten
 * ve kullanıcı doğrulandıktan sonra çalışmasını sağlar.
 */
export function shouldFetchPushSubscription(account: {
  isLoading: boolean;
  authenticated: boolean;
}): boolean {
  return !account.isLoading && account.authenticated;
}

/**
 * Mevcut cihaza ait push aboneliğini `ir_push_owner` HttpOnly çerezi üzerinden
 * `cache: "no-store"` ile sessizce sorgular.
 * `401` veya `404` durumunda hata değil `subscription: null` döner.
 */
export async function fetchCurrentSubscription(
  fetchImpl: FetchLike = fetch
): Promise<PushApiResult<{ subscription: ClientSubscriptionSummary | null }>> {
  try {
    const response = await fetchImpl("/api/push/subscriptions", {
      ...PUSH_FETCH_BASE_INIT,
      method: "GET",
      headers: {
        Accept: "application/json",
      },
    });

    if (response.status === 401 || response.status === 404) {
      return {
        ok: true,
        status: response.status,
        data: { subscription: null },
      };
    }

    const body = await readSafeJson(response);
    if (!response.ok) {
      return mapErrorResponse(
        response,
        body,
        "Mevcut bildirim aboneliği kontrol edilemedi."
      );
    }

    const sub = body.subscription as ClientSubscriptionSummary | undefined;
    return {
      ok: true,
      status: response.status,
      data: {
        subscription: sub && sub.is_active ? sub : null,
      },
    };
  } catch {
    return {
      ok: false,
      status: 0,
      code: "network_error",
      message:
        "Sunucuya bağlanılamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.",
    };
  }
}

export async function createPushSubscription(
  browserSubscription: BrowserPushKeysPayload,
  preferences: PushPreferencesFormState,
  fetchImpl: FetchLike = fetch
): Promise<PushApiResult<{ subscription: ClientSubscriptionSummary }>> {
  try {
    const payload = {
      subscription: browserSubscription,
      ...buildPreferencesApiPayload(preferences),
    };

    const response = await fetchImpl("/api/push/subscriptions", {
      ...PUSH_FETCH_BASE_INIT,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });

    const body = await readSafeJson(response);
    if (!response.ok) {
      return mapErrorResponse(
        response,
        body,
        "Bildirim aboneliği kaydedilemedi. Lütfen tekrar deneyin."
      );
    }

    const sub = body.subscription as ClientSubscriptionSummary | undefined;
    if (!sub) {
      return {
        ok: false,
        status: response.status,
        code: "server_error",
        message: "Sunucudan geçersiz abonelik yanıtı alındı.",
      };
    }

    return {
      ok: true,
      status: response.status,
      data: { subscription: sub },
    };
  } catch {
    return {
      ok: false,
      status: 0,
      code: "network_error",
      message:
        "Abonelik kaydedilirken ağ hatası oluştu. Bağlantınızı kontrol edip tekrar deneyin.",
    };
  }
}

export async function updatePushSubscriptionPreferences(
  subscriptionId: string,
  preferences: PushPreferencesFormState,
  fetchImpl: FetchLike = fetch
): Promise<PushApiResult<{ subscription: ClientSubscriptionSummary }>> {
  try {
    const payload = buildPreferencesApiPayload(preferences);
    const response = await fetchImpl(
      `/api/push/subscriptions/${encodeURIComponent(subscriptionId)}`,
      {
        ...PUSH_FETCH_BASE_INIT,
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
      }
    );

    const body = await readSafeJson(response);
    if (!response.ok) {
      return mapErrorResponse(
        response,
        body,
        "Bildirim tercihleri güncellenemedi."
      );
    }

    const sub = body.subscription as ClientSubscriptionSummary | undefined;
    if (!sub) {
      return {
        ok: false,
        status: response.status,
        code: "server_error",
        message: "Sunucudan geçersiz tercih güncelleme yanıtı alındı.",
      };
    }

    return {
      ok: true,
      status: response.status,
      data: { subscription: sub },
    };
  } catch {
    return {
      ok: false,
      status: 0,
      code: "network_error",
      message:
        "Tercihler kaydedilirken ağ hatası oluştu. Bağlantınızı kontrol edip tekrar deneyin.",
    };
  }
}

export async function deletePushSubscription(
  subscriptionId: string,
  fetchImpl: FetchLike = fetch
): Promise<PushApiResult<{ id: string; is_active: false }>> {
  try {
    const response = await fetchImpl(
      `/api/push/subscriptions/${encodeURIComponent(subscriptionId)}`,
      {
        ...PUSH_FETCH_BASE_INIT,
        method: "DELETE",
        headers: {
          Accept: "application/json",
        },
      }
    );

    const body = await readSafeJson(response);
    if (!response.ok) {
      return mapErrorResponse(
        response,
        body,
        "Bildirim aboneliği kapatılamadı."
      );
    }

    return {
      ok: true,
      status: response.status,
      data: { id: subscriptionId, is_active: false },
    };
  } catch {
    return {
      ok: false,
      status: 0,
      code: "network_error",
      message:
        "Abonelik kapatılırken ağ hatası oluştu. Bağlantınızı kontrol edip tekrar deneyin.",
    };
  }
}

export async function sendTestPushNotification(
  subscriptionId: string,
  fetchImpl: FetchLike = fetch
): Promise<PushApiResult<{ subscription_id: string; sent_at: string }>> {
  try {
    const response = await fetchImpl("/api/push/test", {
      ...PUSH_FETCH_BASE_INIT,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ subscription_id: subscriptionId }),
    });

    const body = await readSafeJson(response);
    if (!response.ok) {
      return mapErrorResponse(
        response,
        body,
        "Test bildirimi gönderilemedi."
      );
    }

    return {
      ok: true,
      status: response.status,
      data: {
        subscription_id:
          typeof body.subscription_id === "string"
            ? body.subscription_id
            : subscriptionId,
        sent_at:
          typeof body.sent_at === "string"
            ? body.sent_at
            : new Date().toISOString(),
      },
    };
  } catch {
    return {
      ok: false,
      status: 0,
      code: "network_error",
      message:
        "Test bildirimi gönderilirken ağ hatası oluştu. Bağlantınızı kontrol edip tekrar deneyin.",
    };
  }
}

/**
 * Uygulama açılışında `/sw.js` Service Worker kaydını bildirim izni istemeden
 * sessizce başlatır (PWA uyumu; `Notification.requestPermission()` asla çağrılmaz).
 */
export async function registerAppServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (
    typeof window === "undefined" ||
    typeof navigator === "undefined" ||
    !window.isSecureContext ||
    !("serviceWorker" in navigator)
  ) {
    return null;
  }

  try {
    return await navigator.serviceWorker.register("/sw.js", {
      scope: "/",
      updateViaCache: "none",
    });
  } catch {
    return null;
  }
}

/**
 * `/sw.js` Service Worker kaydını yapar ve tarayıcıdan Web Push aboneliğini alır.
 * Yalnızca kullanıcı "Bildirimleri Etkinleştir" düğmesine tıkladığında çağrılmalıdır.
 */
export async function registerServiceWorkerAndSubscribe(
  vapidPublicKey: string
): Promise<BrowserPushKeysPayload> {
  if (
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator)
  ) {
    throw new Error("Bu tarayıcı Service Worker desteklemiyor.");
  }

  const registration = await navigator.serviceWorker.register("/sw.js", {
    scope: "/",
    updateViaCache: "none",
  });
  await navigator.serviceWorker.ready;

  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    const applicationServerKey = urlBase64ToUint8Array(vapidPublicKey);
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });
  }

  const json = subscription.toJSON();
  const endpoint = json.endpoint?.trim();
  const p256dh = json.keys?.p256dh?.trim();
  const auth = json.keys?.auth?.trim();

  if (!endpoint || !p256dh || !auth) {
    throw new Error(
      "Tarayıcı push anahtarları okunamadı. Lütfen bildirimleri tekrar etkinleştirmeyi deneyin."
    );
  }

  return {
    endpoint,
    keys: {
      p256dh,
      auth,
    },
  };
}

/**
 * Cihazdaki yerel tarayıcı PushSubscription kaydını sessizce temizler.
 */
export async function unsubscribeBrowserPush(): Promise<void> {
  if (
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator)
  ) {
    return;
  }

  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    const existing = await registration?.pushManager.getSubscription();
    if (existing) {
      await existing.unsubscribe();
    }
  } catch {
    // Sunucu tarafı pasifleştirme başarılıysa tarayıcı temizleme hatası kullanıcıyı engellemez.
  }
}
