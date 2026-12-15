/* İndirim Radarı — Web Push Service Worker (iOS Safari 16.4+ & PWA uyumlu) */
"use strict";

const DEFAULT_TITLE = "İndirim Radarı";
const DEFAULT_BODY = "Takip ettiğiniz ürünlerde yeni bir güncelleme var.";
const DEFAULT_ICON = "/icons/icon-192x192.png";
const DEFAULT_URL = "/";

/**
 * Yalnızca güvenli `https://` URL'lerini veya uygulama içi göreli yolları (`/`) kabul eder.
 * `javascript:`, `data:`, `http://` ve şema-göreli (`//`) adresleri `/` adresine düşürür.
 */
function sanitizeNotificationUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    return DEFAULT_URL;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return DEFAULT_URL;
  }

  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch {
    return DEFAULT_URL;
  }

  return DEFAULT_URL;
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
      const isInternalPath = targetUrl.startsWith("/");
      const resolvedUrl = isInternalPath
        ? new URL(targetUrl, self.location.origin).href
        : targetUrl;

      if (isInternalPath) {
        const windowClients = await self.clients.matchAll({
          type: "window",
          includeUncontrolled: true,
        });

        for (const client of windowClients) {
          if (client.url.startsWith(self.location.origin)) {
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
