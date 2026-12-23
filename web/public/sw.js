/* İndirim Radarı — Web Push Service Worker (iOS Safari 16.4+ & PWA uyumlu) */
"use strict";

const DEFAULT_TITLE = "İndirim Radarı";
const DEFAULT_BODY = "Takip ettiğiniz ürünlerde yeni bir güncelleme var.";
const DEFAULT_ICON = "/icons/icon-192x192.png";
const DEFAULT_URL = "/";
const UNSAFE_URL_CHAR_RE = /[\u0000-\u001f\u007f\\]/;

/**
 * Yalnızca güvenli `https://` URL'lerini (kimlik bilgisiz) veya aynı origin uygulama içi
 * göreli yolları (`/`) kabul eder.
 * `javascript:`, `data:`, `http://`, şema-göreli (`//`), ters eğik çizgi (`/\`) ve
 * kontrol karakteri içeren adresleri `/` adresine düşürür.
 */
function sanitizeNotificationUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return DEFAULT_URL;
  }
  if (UNSAFE_URL_CHAR_RE.test(rawUrl)) {
    return DEFAULT_URL;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return DEFAULT_URL;
  }

  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    try {
      const resolved = new URL(trimmed, self.location.origin);
      if (resolved.origin !== self.location.origin) {
        return DEFAULT_URL;
      }
      if (resolved.username || resolved.password) {
        return DEFAULT_URL;
      }
      return `${resolved.pathname}${resolved.search}${resolved.hash}`;
    } catch {
      return DEFAULT_URL;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return DEFAULT_URL;
    }
    if (parsed.username || parsed.password) {
      return DEFAULT_URL;
    }
    return parsed.href;
  } catch {
    return DEFAULT_URL;
  }
}

function isSameOriginUrl(urlString) {
  if (typeof urlString !== "string" || !urlString) {
    return false;
  }
  try {
    return new URL(urlString).origin === self.location.origin;
  } catch {
    return false;
  }
}

function sanitizeText(value, fallback, maxLength) {
  if (typeof value !== "string") {
    return fallback;
  }
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return fallback;
  }
  return normalized.length > maxLength
    ? normalized.slice(0, maxLength - 1) + "…"
    : normalized;
}

function parsePushPayload(event) {
  if (!event || !event.data) {
    return {};
  }
  try {
    const parsed = event.data.json();
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    try {
      const text = event.data.text();
      return text ? { body: text } : {};
    } catch {
      return {};
    }
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  const payload = parsePushPayload(event);

  const title = sanitizeText(payload.title, DEFAULT_TITLE, 120);
  const body = sanitizeText(payload.body, DEFAULT_BODY, 280);
  const targetUrl = sanitizeNotificationUrl(payload.url);
  const tag =
    typeof payload.tag === "string" && payload.tag.trim()
      ? payload.tag.trim().slice(0, 80)
      : "indirim-radari-alert";

  const options = {
    body,
    icon: DEFAULT_ICON,
    badge: DEFAULT_ICON,
    tag,
    renotify: false,
    data: {
      url: targetUrl,
      eventId: typeof payload.event_id === "string" ? payload.event_id : null,
      brand: typeof payload.brand === "string" ? payload.brand : null,
      type: typeof payload.type === "string" ? payload.type : null,
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const rawUrl =
    event.notification && event.notification.data
      ? event.notification.data.url
      : DEFAULT_URL;
  const targetUrl = sanitizeNotificationUrl(rawUrl);

  event.waitUntil(
    (async () => {
      const isInternalPath =
        targetUrl.startsWith("/") &&
        !targetUrl.startsWith("//") &&
        !UNSAFE_URL_CHAR_RE.test(targetUrl);

      let resolvedUrl = targetUrl;
      if (isInternalPath) {
        try {
          const parsedInternal = new URL(targetUrl, self.location.origin);
          resolvedUrl =
            parsedInternal.origin === self.location.origin
              ? parsedInternal.href
              : new URL(DEFAULT_URL, self.location.origin).href;
        } catch {
          resolvedUrl = new URL(DEFAULT_URL, self.location.origin).href;
        }
      }

      if (isInternalPath) {
        const windowClients = await self.clients.matchAll({
          type: "window",
          includeUncontrolled: true,
        });

        for (const client of windowClients) {
          if (isSameOriginUrl(client.url)) {
            if (typeof client.navigate === "function" && client.url !== resolvedUrl) {
              try {
                await client.navigate(resolvedUrl);
              } catch {
                // Navigasyon desteklenmiyorsa mevcut pencereyi odakla.
              }
            }
            if (typeof client.focus === "function") {
              return client.focus();
            }
          }
        }
      }

      if (typeof self.clients.openWindow === "function") {
        return self.clients.openWindow(resolvedUrl);
      }
      return undefined;
    })()
  );
});
