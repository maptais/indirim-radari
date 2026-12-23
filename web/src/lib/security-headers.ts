/**
 * İndirim Radarı — Üretim Güvenlik Yanıt Başlıkları (Tek Kaynak)
 * Referans: `.cursor/rules/01-guvenlik.mdc`, `roadmap/faz-11.md`
 *
 * Next.js 16 App Router (`cacheComponents: true`), Supabase, 20+ harici HTTPS
 * ürün görseli CDN'i ve `/sw.js` PWA Service Worker akışıyla uyumludur.
 */

export interface SecurityHeaderEntry {
  readonly key: string;
  readonly value: string;
}

export interface SecurityHeaderRule {
  readonly source: string;
  readonly headers: SecurityHeaderEntry[];
}

export interface SecurityHeaderOptions {
  isDevelopment?: boolean;
  supabaseUrl?: string;
  upgradeInsecureRequests?: boolean;
  includeHsts?: boolean;
}

export const PERMISSIONS_POLICY_VALUE =
  "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()";

export const REFERRER_POLICY_VALUE = "strict-origin-when-cross-origin";

export const STRICT_TRANSPORT_SECURITY_VALUE =
  "max-age=63072000; includeSubDomains; preload";

export const PRIVATE_NO_STORE_CACHE_CONTROL =
  "no-store, no-cache, must-revalidate, private";

function extractSafeHttpsOrigin(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function buildContentSecurityPolicy(
  options: SecurityHeaderOptions = {}
): string {
  const isDevelopment = options.isDevelopment ?? false;
  const upgradeInsecureRequests =
    options.upgradeInsecureRequests ?? !isDevelopment;

  // Next.js 16 `cacheComponents: true` statik kabuk hydration script'leri için
  // `'unsafe-inline'` korunur; oturum çerezleri `HttpOnly` olarak sertleştirilir.
  const scriptSrc = ["'self'", "'unsafe-inline'"];
  if (isDevelopment) {
    scriptSrc.push("'unsafe-eval'");
  }

  // Geçerli https:// Supabase URL'si verildiğinde wildcard yerine tek origin'e sabitle
  const customSupabaseOrigin = extractSafeHttpsOrigin(options.supabaseUrl);
  const connectSrc = customSupabaseOrigin
    ? ["'self'", customSupabaseOrigin]
    : ["'self'", "https://*.supabase.co"];

  const directives: string[] = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https: data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSrc.join(" ")}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ];

  if (upgradeInsecureRequests) {
    directives.push("upgrade-insecure-requests");
  }

  return directives.join("; ");
}

export function buildGlobalSecurityHeaders(
  options: SecurityHeaderOptions = {}
): SecurityHeaderEntry[] {
  const isDevelopment = options.isDevelopment ?? false;
  const includeHsts = options.includeHsts ?? !isDevelopment;

  const headers: SecurityHeaderEntry[] = [
    {
      key: "Content-Security-Policy",
      value: buildContentSecurityPolicy(options),
    },
    {
      key: "X-Content-Type-Options",
      value: "nosniff",
    },
    {
      key: "Referrer-Policy",
      value: REFERRER_POLICY_VALUE,
    },
    {
      key: "X-Frame-Options",
      value: "DENY",
    },
    {
      key: "Permissions-Policy",
      value: PERMISSIONS_POLICY_VALUE,
    },
    {
      key: "Cross-Origin-Opener-Policy",
      value: "same-origin",
    },
    {
      key: "X-DNS-Prefetch-Control",
      value: "off",
    },
  ];

  if (includeHsts) {
    headers.push({
      key: "Strict-Transport-Security",
      value: STRICT_TRANSPORT_SECURITY_VALUE,
    });
  }

  return headers;
}

const PRIVATE_NO_STORE_RULE_HEADERS: SecurityHeaderEntry[] = [
  {
    key: "Cache-Control",
    value: PRIVATE_NO_STORE_CACHE_CONTROL,
  },
  {
    key: "Pragma",
    value: "no-cache",
  },
  {
    key: "Vary",
    value: "Cookie",
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
];

export function buildNextSecurityHeaderRules(
  options: SecurityHeaderOptions = {}
): SecurityHeaderRule[] {
  return [
    {
      source: "/(.*)",
      headers: buildGlobalSecurityHeaders(options),
    },
    {
      source: "/sw.js",
      headers: [
        {
          key: "Cache-Control",
          value: "no-cache, no-store, must-revalidate",
        },
        {
          key: "Service-Worker-Allowed",
          value: "/",
        },
        {
          key: "X-Content-Type-Options",
          value: "nosniff",
        },
      ],
    },
    {
      source: "/manifest.json",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=3600",
        },
        {
          key: "X-Content-Type-Options",
          value: "nosniff",
        },
      ],
    },
    {
      source: "/api/push/:path*",
      headers: [
        {
          key: "Cache-Control",
          value: PRIVATE_NO_STORE_CACHE_CONTROL,
        },
        {
          key: "Pragma",
          value: "no-cache",
        },
        {
          key: "Vary",
          value: "Cookie, X-Push-Owner-Token",
        },
        {
          key: "X-Content-Type-Options",
          value: "nosniff",
        },
      ],
    },
    {
      source: "/api/(account|auth|saved)/:path*",
      headers: [...PRIVATE_NO_STORE_RULE_HEADERS],
    },
    {
      source: "/auth/:path*",
      headers: [...PRIVATE_NO_STORE_RULE_HEADERS],
    },
    {
      source: "/settings",
      headers: [...PRIVATE_NO_STORE_RULE_HEADERS],
    },
    {
      source: "/onboarding",
      headers: [...PRIVATE_NO_STORE_RULE_HEADERS],
    },
  ];
}
