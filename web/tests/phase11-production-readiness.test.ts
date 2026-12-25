import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { describe, it } from "node:test";
import { ADULT_GENDERS, VALID_BRAND_SLUGS } from "../src/lib/brands";
import {
  executeCatalogQuery,
  InMemoryCatalogRepository,
  type CatalogRepository,
  type SyntheticProductRecord,
} from "../src/lib/catalog/repository";
import { sanitizeCatalogProduct } from "../src/lib/catalog/sanitize";
import {
  FEED_FILTERS_STORAGE_KEY,
  readStoredFeedFilters,
  type StorageLike,
} from "../src/lib/catalog/storage";
import {
  DEFAULT_FEED_FILTERS,
  type RawProductRow,
} from "../src/lib/catalog/types";
import {
  createPushSubscription,
  DEFAULT_PUSH_PREFERENCES,
  detectPushEnvironment,
  fetchCurrentSubscription,
  sendTestPushNotification,
} from "../src/lib/push/client";
import {
  buildContentSecurityPolicy,
  buildGlobalSecurityHeaders,
  buildNextSecurityHeaderRules,
  PERMISSIONS_POLICY_VALUE,
  REFERRER_POLICY_VALUE,
  STRICT_TRANSPORT_SECURITY_VALUE,
} from "../src/lib/security-headers";
import { PUBLIC_SCRAPE_STATUS_COLUMNS } from "../src/lib/status/types";

const WEB_ROOT = process.cwd();
const REPO_ROOT = path.resolve(WEB_ROOT, "..");

function collectFiles(
  rootDir: string,
  extensions: ReadonlySet<string>,
  ignoreDirs: ReadonlySet<string> = new Set([
    "node_modules",
    ".next",
    "venv",
    "__pycache__",
    ".git",
  ])
): string[] {
  if (!fs.existsSync(rootDir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (ignoreDirs.has(entry.name)) continue;
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, extensions, ignoreDirs));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (extensions.has(ext)) {
        results.push(full);
      }
    }
  }
  return results;
}

function hexToRgb(hex: string): [number, number, number] {
  const numeric = Number.parseInt(hex.slice(1), 16);
  return [(numeric >> 16) & 255, (numeric >> 8) & 255, numeric & 255];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.03928
      ? srgb / 12.92
      : Math.pow((srgb + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("Faz 11 — Üretim Güvenlik Yanıt Başlıkları ve CSP Uyumu", () => {
  it("Next.js üretim güvenlik başlıklarını (CSP, nosniff, Referrer-Policy, X-Frame-Options, Permissions-Policy) eksiksiz üretir", () => {
    const prodCsp = buildContentSecurityPolicy({
      isDevelopment: false,
      supabaseUrl: "https://demo-project.supabase.co",
      upgradeInsecureRequests: true,
    });

    assert.match(prodCsp, /default-src 'self'/);
    assert.match(prodCsp, /script-src 'self' 'unsafe-inline'/);
    assert.ok(
      !prodCsp.includes("'unsafe-eval'"),
      "Üretim CSP içinde unsafe-eval bulunmamalı"
    );
    assert.match(prodCsp, /img-src 'self' https: data: blob:/);
    assert.ok(
      !prodCsp.includes("http:"),
      "CSP içinde güvensiz http: şeması olmamalı"
    );
    // Geçerli https:// supabaseUrl verildiğinde wildcard yerine tek origin'e sabitlenir
    assert.match(
      prodCsp,
      /connect-src 'self' https:\/\/demo-project\.supabase\.co(?:;|$)/
    );
    assert.ok(
      !prodCsp.includes("https://*.supabase.co"),
      "Geçerli supabaseUrl verildiğinde wildcard https://*.supabase.co kaldırılmalı"
    );
    assert.match(prodCsp, /worker-src 'self'/);
    assert.match(prodCsp, /manifest-src 'self'/);
    assert.match(prodCsp, /object-src 'none'/);
    assert.match(prodCsp, /frame-ancestors 'none'/);
    assert.match(prodCsp, /base-uri 'self'/);
    assert.match(prodCsp, /form-action 'self'/);
    assert.match(prodCsp, /upgrade-insecure-requests/);

    // Özel HTTPS Supabase alan adı varsa connect-src tek origin'e sabitlenir; http:// reddedilir ve fallback'e düşer
    const customCsp = buildContentSecurityPolicy({
      isDevelopment: false,
      supabaseUrl: "https://db.indirimradari.com",
    });
    assert.match(
      customCsp,
      /connect-src 'self' https:\/\/db\.indirimradari\.com(?:;|$)/
    );
    assert.ok(!customCsp.includes("https://*.supabase.co"));
    assert.match(customCsp, /upgrade-insecure-requests/);

    const insecureCustomCsp = buildContentSecurityPolicy({
      isDevelopment: false,
      supabaseUrl: "http://evil.local",
    });
    assert.ok(!insecureCustomCsp.includes("evil.local"));
    assert.match(
      insecureCustomCsp,
      /connect-src 'self' https:\/\/\*\.supabase\.co(?:;|$)/
    );

    const devCsp = buildContentSecurityPolicy({ isDevelopment: true });
    assert.ok(!devCsp.includes("upgrade-insecure-requests"));

    const globalHeaders = buildGlobalSecurityHeaders({ isDevelopment: false });
    const headerMap = new Map(globalHeaders.map((h) => [h.key, h.value]));

    assert.equal(headerMap.get("X-Content-Type-Options"), "nosniff");
    assert.equal(headerMap.get("Referrer-Policy"), REFERRER_POLICY_VALUE);
    assert.equal(headerMap.get("X-Frame-Options"), "DENY");
    assert.equal(headerMap.get("Permissions-Policy"), PERMISSIONS_POLICY_VALUE);
    assert.equal(headerMap.get("Cross-Origin-Opener-Policy"), "same-origin");
    assert.equal(
      headerMap.get("Strict-Transport-Security"),
      STRICT_TRANSPORT_SECURITY_VALUE
    );
    assert.ok(headerMap.get("Content-Security-Policy"));

    const devGlobalHeaders = buildGlobalSecurityHeaders({ isDevelopment: true });
    assert.equal(
      devGlobalHeaders.some((h) => h.key === "Strict-Transport-Security"),
      false,
      "Geliştirme modunda HSTS başlığı eklenmemeli"
    );

    const rules = buildNextSecurityHeaderRules({ isDevelopment: false });
    const swRule = rules.find((r) => r.source === "/sw.js");
    assert.ok(swRule, "/sw.js başlık kuralı tanımlı olmalı");
    assert.ok(
      swRule.headers.some(
        (h) => h.key === "Service-Worker-Allowed" && h.value === "/"
      )
    );
    assert.ok(
      swRule.headers.some(
        (h) => h.key === "Cache-Control" && /no-store/i.test(h.value)
      )
    );

    const pushApiRule = rules.find((r) => r.source === "/api/push/:path*");
    assert.ok(pushApiRule, "/api/push/:path* no-store başlık kuralı tanımlı olmalı");
    assert.ok(
      pushApiRule.headers.some(
        (h) => h.key === "Cache-Control" && /no-store/i.test(h.value)
      )
    );
    assert.ok(
      pushApiRule.headers.some(
        (h) => h.key === "Vary" && h.value.includes("Cookie")
      )
    );

    // Özel API ve hassas sayfa rotalarının tamamında no-store + Pragma + Vary: Cookie bulunmalı
    for (const privateSource of [
      "/api/(account|auth|saved)/:path*",
      "/auth/:path*",
      "/settings",
      "/onboarding",
    ]) {
      const rule = rules.find((r) => r.source === privateSource);
      assert.ok(rule, `${privateSource} güvenlik başlık kuralı tanımlı olmalı`);
      assert.ok(
        rule.headers.some(
          (h) => h.key === "Cache-Control" && /no-store/i.test(h.value)
        ),
        `${privateSource} no-store içermeli`
      );
      assert.ok(
        rule.headers.some((h) => h.key === "Pragma" && h.value === "no-cache"),
        `${privateSource} Pragma: no-cache içermeli`
      );
      assert.ok(
        rule.headers.some((h) => h.key === "Vary" && h.value.includes("Cookie")),
        `${privateSource} Vary: Cookie içermeli`
      );
    }

    // Kullanılmayan tarayıcı Supabase istemcisi kaldırılmış olmalı (Auth çerezleri HttpOnly)
    assert.equal(
      fs.existsSync(path.join(WEB_ROOT, "src", "lib", "supabase", "client.ts")),
      false,
      "Kullanılmayan web/src/lib/supabase/client.ts kaldırılmış olmalıdır"
    );

    // next.config.ts tek kaynak güvenlik başlıklarını ve poweredByHeader: false ayarını kullanmalı
    const nextConfigSrc = fs.readFileSync(
      path.join(WEB_ROOT, "next.config.ts"),
      "utf8"
    );
    assert.ok(nextConfigSrc.includes("poweredByHeader: false"));
    assert.ok(nextConfigSrc.includes("buildNextSecurityHeaderRules"));
    assert.ok(nextConfigSrc.includes("async headers()"));
  });
});

describe("Faz 11 — Gizli Anahtar Taraması, .gitignore, RLS ve Migrasyon Bütünlüğü", () => {
  it(".gitignore, .env.example ve tüm kaynak kodda sıfır gizli anahtar sızıntısı olduğunu doğrular", () => {
    const gitignore = fs.readFileSync(path.join(REPO_ROOT, ".gitignore"), "utf8");
    const envIgnoreIdx = gitignore.indexOf(".env*");
    const envExampleIdx = gitignore.indexOf("!.env.example");
    assert.ok(envIgnoreIdx >= 0, ".gitignore içinde .env* bulunmalı");
    assert.ok(
      envExampleIdx > envIgnoreIdx,
      ".gitignore içinde !.env.example satırı .env* satırının altında olmalı"
    );

    const envExample = fs.readFileSync(
      path.join(REPO_ROOT, ".env.example"),
      "utf8"
    );
    const requiredKeys = [
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "SUPABASE_URL",
      "SUPABASE_SERVICE_ROLE_KEY",
      "NEXT_PUBLIC_VAPID_PUBLIC_KEY",
      "VAPID_PRIVATE_KEY",
      "VAPID_CLAIMS_SUB",
    ];
    for (const key of requiredKeys) {
      const match = envExample.match(new RegExp(`^${key}=(.*)$`, "m"));
      assert.ok(match, `.env.example içinde ${key} tanımlı olmalı`);
      assert.equal(
        match[1].trim(),
        "",
        `.env.example içindeki ${key} boş şablon olmalı`
      );
    }

    const scanTargets = [
      ...collectFiles(
        path.join(WEB_ROOT, "src"),
        new Set([".ts", ".tsx", ".css", ".js"])
      ),
      ...collectFiles(
        path.join(WEB_ROOT, "public"),
        new Set([".js", ".json"])
      ),
      ...collectFiles(
        path.join(REPO_ROOT, "scraper"),
        new Set([".py"])
      ),
      ...collectFiles(
        path.join(REPO_ROOT, "supabase"),
        new Set([".sql", ".py"])
      ),
      ...collectFiles(
        path.join(REPO_ROOT, ".github"),
        new Set([".yml", ".yaml"])
      ),
    ];

    assert.ok(scanTargets.length >= 40, "Yeterli sayıda kaynak dosya taranmalı");

    const secretPatterns: Array<{ name: string; regex: RegExp }> = [
      {
        name: "JWT token",
        regex: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
      },
      {
        name: "Supabase secret key",
        regex: /sb_secret_[A-Za-z0-9_-]{16,}/,
      },
      {
        name: "PEM private key",
        regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
      },
      {
        name: "Hardcoded service role assignment",
        regex: /SUPABASE_SERVICE_ROLE_KEY\s*[:=]\s*["'][A-Za-z0-9._-]{20,}["']/,
      },
      {
        name: "Hardcoded VAPID private key assignment",
        regex: /VAPID_PRIVATE_KEY\s*[:=]\s*["'][A-Za-z0-9._-]{20,}["']/,
      },
    ];

    for (const filePath of scanTargets) {
      const content = fs.readFileSync(filePath, "utf8");
      for (const pattern of secretPatterns) {
        assert.ok(
          !pattern.regex.test(content),
          `Olası gizli anahtar (${pattern.name}) tespit edildi: ${filePath}`
        );
      }
    }
  });

  it("Supabase migrasyonları 5-tablo RLS, public_scrape_status en az yetki ve yükseltme güvenliğini sağlar", () => {
    const migrationsDir = path.join(REPO_ROOT, "supabase", "migrations");
    const sqlFiles = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    assert.deepEqual(sqlFiles, [
      "20261215000100_create_core_tables.sql",
      "20261215000200_create_indexes.sql",
      "20261215000300_create_public_views_and_rls.sql",
      "20261222000100_create_user_accounts_and_saved_products.sql",
      "20261224000100_add_category_specific_sizes.sql",
      "20261225000100_fix_public_scrape_status_ordering.sql",
      "20261226000100_saved_product_notifications.sql",
    ]);

    const m1 = fs.readFileSync(path.join(migrationsDir, sqlFiles[0]), "utf8");
    const m2 = fs.readFileSync(path.join(migrationsDir, sqlFiles[1]), "utf8");
    const m3 = fs.readFileSync(path.join(migrationsDir, sqlFiles[2]), "utf8");
    const m4 = fs.readFileSync(path.join(migrationsDir, sqlFiles[3]), "utf8");
    const m5 = fs.readFileSync(path.join(migrationsDir, sqlFiles[4]), "utf8");
    const m6 = fs.readFileSync(path.join(migrationsDir, sqlFiles[5]), "utf8");

    // Yükseltme güvenliği: yıkıcı DROP TABLE veya TRUNCATE yok
    for (const [label, sql] of [
      ["M1", m1],
      ["M2", m2],
      ["M3", m3],
      ["M4", m4],
      ["M5", m5],
      ["M6", m6],
    ] as const) {
      assert.ok(
        !/\bDROP\s+TABLE\b/i.test(sql),
        `${label} yıkıcı DROP TABLE içermemeli`
      );
      assert.ok(
        !/\bTRUNCATE\b/i.test(sql),
        `${label} yıkıcı TRUNCATE içermemeli`
      );
    }

    // M6 public_scrape_status en güncel sıralama (created_at DESC) ve error_detail koruması
    assert.ok(m6.includes("CREATE OR REPLACE FUNCTION private.get_public_scrape_status()"));
    assert.ok(m6.includes("sr.created_at DESC"));
    assert.ok(m6.includes("sr.started_at DESC"));
    const m6Body = m6.slice(m6.indexOf("AS $$"), m6.lastIndexOf("$$;"));
    assert.ok(!m6Body.includes("error_detail"), "M6 fonksiyonu error_detail içermemeli");
    assert.ok(
      !/\bDISABLE\s+ROW\s+LEVEL\s+SECURITY\b|\bDROP\s+POLICY\b/i.test(m6),
      "M6 mevcut RLS politikalarını zayıflatmamalı"
    );

    // M5 kategori bazlı eklemeli beden sütunları kontrolü (mevcut RLS politikalarını bozmaz)
    assert.ok(
      m5.includes("ADD COLUMN IF NOT EXISTS outerwear_sizes text[] NOT NULL DEFAULT '{}'::text[]")
    );
    assert.ok(
      m5.includes("ADD COLUMN IF NOT EXISTS pants_sizes text[] NOT NULL DEFAULT '{}'::text[]")
    );
    assert.ok(
      m5.includes("ADD COLUMN IF NOT EXISTS clothing_sizes text[] NOT NULL DEFAULT '{}'::text[]")
    );
    assert.ok(
      m5.includes("ADD COLUMN IF NOT EXISTS shoe_sizes text[] NOT NULL DEFAULT '{}'::text[]")
    );
    assert.ok(
      !/\bDISABLE\s+ROW\s+LEVEL\s+SECURITY\b|\bDROP\s+POLICY\b/i.test(m5),
      "M5 mevcut RLS politikalarını zayıflatmamalı"
    );

    // M4 kişisel hesap ve kaydedilen ürünler sıkı RLS kontrolü
    for (const accountTable of ["user_profiles", "saved_products"]) {
      assert.ok(
        m4.includes(`ALTER TABLE public.${accountTable} ENABLE ROW LEVEL SECURITY;`),
        `RLS eksik: ${accountTable}`
      );
      assert.ok(
        m4.includes(
          `REVOKE ALL ON TABLE public.${accountTable} FROM PUBLIC, anon, authenticated;`
        ),
        `REVOKE ALL eksik: ${accountTable}`
      );
    }
    assert.ok(m4.includes("auth.uid() = user_id"));
    assert.ok(
      m4.includes("ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users (id)")
    );

    // 5 çekirdek tablonun tamamında RLS etkin ve PUBLIC/anon yetkileri sıfırlanmış
    const tables = [
      "products",
      "scrape_runs",
      "product_events",
      "push_subscriptions",
      "notification_deliveries",
    ];
    for (const table of tables) {
      assert.ok(
        m3.includes(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`),
        `RLS eksik: ${table}`
      );
      assert.ok(
        m3.includes(
          `REVOKE ALL ON TABLE public.${table} FROM PUBLIC, anon, authenticated;`
        ),
        `REVOKE ALL eksik: ${table}`
      );
    }

    // anon yalnızca products ve public_scrape_status okuyabilir
    assert.ok(
      m3.includes("GRANT SELECT ON TABLE public.products TO anon, authenticated;")
    );
    assert.ok(
      m3.includes(
        "GRANT SELECT ON TABLE public.public_scrape_status TO anon, authenticated;"
      )
    );
    for (const restricted of [
      "scrape_runs",
      "product_events",
      "push_subscriptions",
      "notification_deliveries",
    ]) {
      assert.ok(
        !new RegExp(
          `GRANT\\s+\\w+\\s+ON\\s+TABLE\\s+public\\.${restricted}\\s+TO\\s+(anon|authenticated)`,
          "i"
        ).test(m3),
        `${restricted} tablosunda anon/authenticated yetkisi olmamalı`
      );
    }

    // public_scrape_status view'ı security_invoker + security_barrier, error_detail yok ve 14 sütun birebir eşleşiyor
    assert.ok(
      m3.includes("WITH (security_invoker = true, security_barrier = true)")
    );
    const viewSection = m3.slice(
      m3.indexOf("CREATE OR REPLACE VIEW public.public_scrape_status")
    );
    const viewDefEnd = viewSection.indexOf(";");
    const viewDef = viewSection.slice(0, viewDefEnd);
    assert.ok(!viewDef.includes("*"), "public_scrape_status SELECT * içermemeli");
    assert.ok(
      !viewDef.includes("error_detail"),
      "public_scrape_status error_detail içermemeli"
    );

    const expectedCols = PUBLIC_SCRAPE_STATUS_COLUMNS.split(",").map((c) =>
      c.trim()
    );
    assert.equal(expectedCols.length, 14);
    for (const col of expectedCols) {
      assert.ok(
        viewDef.includes(`s.${col}`),
        `public_scrape_status sütunu eksik: ${col}`
      );
    }

    // M2 indeks sayısı (10.000+ ürün ölçeği bileşik + kısmi + GIN)
    const indexCount = (m2.match(/CREATE\s+INDEX\s+idx_/gi) ?? []).length;
    assert.ok(indexCount >= 18, `En az 18 indeks bekleniyor, bulunan: ${indexCount}`);
  });
});

describe("Faz 11 — Uç Durum Dayanıklılığı (Boş Katalog, Çevrimdışı, Reddedilen Push, Bozuk Görsel, Bozuk localStorage)", () => {
  it("1) Boş katalogda çökmeden güvenli boş yanıt ve kullanıcı aksiyonları sunar", async () => {
    const emptyRepo = new InMemoryCatalogRepository([]);
    const res = await executeCatalogQuery(emptyRepo, { page: 1, pageSize: 24 });

    assert.equal(res.ok, true);
    assert.equal(res.errorCode, null);
    assert.deepEqual(res.items, []);
    assert.equal(res.totalMatched, 0);
    assert.equal(res.totalPages, 0);
    assert.deepEqual(res.overview, {
      totalActive: 0,
      verifiedDiscountCount: 0,
      criticalStockCount: 0,
    });

    const feedClientSrc = fs.readFileSync(
      path.join(WEB_ROOT, "src/components/catalog/CatalogFeedClient.tsx"),
      "utf8"
    );
    assert.ok(feedClientSrc.includes("Katalogda henüz aktif ürün bulunmuyor"));
    assert.ok(feedClientSrc.includes("Filtreleri Temizle"));
    assert.ok(feedClientSrc.includes("Tekrar Dene"));
  });

  it("2) Çevrimdışı / ağ hatası durumunda katalog ve push istemcisi çökmeden Türkçe hata döner", async () => {
    const offlineCatalogRepo: CatalogRepository = {
      async fetchPage() {
        throw new TypeError("Failed to fetch");
      },
      async fetchOverview() {
        throw new TypeError("Failed to fetch");
      },
    };
    const catalogErr = await executeCatalogQuery(offlineCatalogRepo, {
      page: 1,
      pageSize: 24,
    });
    assert.equal(catalogErr.ok, false);
    assert.equal(catalogErr.errorCode, "fetch_failed");
    assert.deepEqual(catalogErr.items, []);
    assert.match(catalogErr.errorMessage ?? "", /alınamadı|bağlantı/i);

    const offlineFetch = async () => {
      throw new TypeError("NetworkError when attempting to fetch resource.");
    };

    const subGetErr = await fetchCurrentSubscription(offlineFetch);
    assert.equal(subGetErr.ok, false);
    assert.equal(subGetErr.code, "network_error");
    assert.match(subGetErr.message, /bağlantı/i);

    const subCreateErr = await createPushSubscription(
      {
        endpoint: "https://fcm.googleapis.com/fcm/send/offline-test",
        keys: { p256dh: "p256dh-val", auth: "auth-val" },
      },
      DEFAULT_PUSH_PREFERENCES,
      offlineFetch
    );
    assert.equal(subCreateErr.ok, false);
    assert.equal(subCreateErr.code, "network_error");

    const testPushErr = await sendTestPushNotification(
      "00000000-0000-4000-8000-000000000001",
      offlineFetch
    );
    assert.equal(testPushErr.ok, false);
    assert.equal(testPushErr.code, "network_error");

    // CatalogFeedClient çevrimdışı mod olay dinleyicisini ve kullanıcı mesajını içerir
    const feedClientSrc = fs.readFileSync(
      path.join(WEB_ROOT, "src/components/catalog/CatalogFeedClient.tsx"),
      "utf8"
    );
    assert.ok(feedClientSrc.includes('window.addEventListener("offline"'));
    assert.ok(feedClientSrc.includes("çevrimdışı mod"));
  });

  it("3) Reddedilen push izninde (denied) kullanıcıya açık Türkçe yönerge sunar ve izin döngüsüne girmez", () => {
    const deniedEnv = detectPushEnvironment({
      userAgent: "Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36",
      isSecureContext: true,
      isStandalone: false,
      hasServiceWorker: true,
      hasPushManager: true,
      hasNotificationApi: true,
      notificationPermission: "denied",
    });

    assert.equal(deniedEnv.supportState, "ready");
    assert.equal(deniedEnv.permission, "denied");

    const settingsSrc = fs.readFileSync(
      path.join(WEB_ROOT, "src/components/settings/SettingsClient.tsx"),
      "utf8"
    );
    assert.ok(settingsSrc.includes('currentEnv.permission === "denied"'));
    assert.ok(settingsSrc.includes("Bildirim İzni Reddedildi"));
  });

  it("4) Bozuk veya güvensiz ürün görselleri güvenli null + sabit oranlı yedek görünüme düşer", () => {
    const brokenImageVariants: Array<string | null> = [
      null,
      "",
      "   ",
      "http://cdn.zara.net/insecure.jpg",
      "javascript:alert(1)",
      "data:image/svg+xml,<svg onload=alert(1)>",
      "https://user:pass@cdn.zara.net/auth.jpg",
      "not-a-valid-url",
    ];

    for (const badImage of brokenImageVariants) {
      const row: RawProductRow = {
        id: "00000000-0000-4000-8000-123456789012",
        brand: "zara",
        title: "Keten Ceket",
        gender: "women",
        category_type: "clothing",
        product_url: "https://www.zara.com/tr/keten-ceket-p1.html",
        image_url: badImage,
        currency: "TRY",
        list_price: 2000,
        current_price: 1200,
        prev_verified_price: 1600,
        discount_rate: 25,
        list_discount_rate: 40,
        in_stock_sizes: ["M"],
        critical_sizes: [],
        has_critical_stock: false,
        updated_at: "2026-12-15T12:00:00.000Z",
      };
      const sanitized = sanitizeCatalogProduct(row);
      assert.ok(sanitized, "Bozuk görsel geçerli ürünü düşürmemeli");
      assert.equal(sanitized.imageUrl, null);
      assert.equal(
        sanitized.productUrl,
        "https://www.zara.com/tr/keten-ceket-p1.html"
      );
    }

    // ProductCard çalışma zamanı onError durumunda yedek görünüme geçer ve sabit en-boy oranı kullanır
    const cardSrc = fs.readFileSync(
      path.join(WEB_ROOT, "src/components/catalog/ProductCard.tsx"),
      "utf8"
    );
    assert.ok(cardSrc.includes("onError={() => setImageFailed(true)}"));
    assert.ok(cardSrc.includes("ProductImageFallback"));
    assert.ok(cardSrc.includes("aspect-[3/4]"));
    assert.ok(cardSrc.includes('loading="lazy"'));
  });

  it("5) Bozuk localStorage yüklerinin tüm varyantlarında güvenli varsayılanlara döner", () => {
    const corruptedPayloads = [
      "",
      "{truncated",
      "null",
      "42",
      "true",
      "[]",
      JSON.stringify({ version: 0, filters: {} }),
      JSON.stringify({ version: 1, filters: null }),
      JSON.stringify({ version: 1, filters: "invalid" }),
    ];

    for (const payload of corruptedPayloads) {
      const storage: StorageLike = {
        getItem: (k) => (k === FEED_FILTERS_STORAGE_KEY ? payload : null),
        setItem: () => {},
        removeItem: () => {},
      };
      const result = readStoredFeedFilters(storage);
      assert.equal(
        result.wasCorrupted,
        true,
        `Bozuk yük işaretlenmeli: ${payload}`
      );
      assert.deepEqual(result.filters, DEFAULT_FEED_FILTERS);
    }

    // Prototype pollution / XSS içerikli ama şema uyumlu zarf alanları temizlenir
    const pollutedStorage: StorageLike = {
      getItem: (k) =>
        k === FEED_FILTERS_STORAGE_KEY
          ? JSON.stringify({
              version: 1,
              filters: {
                gender: "<script>alert(1)</script>",
                brand: "__proto__",
                size: "   ",
                q: "   keten   gömlek   ",
                onlyDiscounted: "invalid",
                onlyCritical: null,
                sort: "DROP TABLE products",
              },
            })
          : null,
      setItem: () => {},
      removeItem: () => {},
    };
    const sanitized = readStoredFeedFilters(pollutedStorage);
    assert.equal(sanitized.wasCorrupted, false);
    assert.deepEqual(sanitized.filters, {
      gender: "all",
      brand: "",
      size: "",
      q: "keten gömlek",
      onlyDiscounted: false,
      onlyCritical: false,
      sort: "discount_desc",
    });
  });
});

describe("Faz 11 — 10.000+ Ürün Ölçeği p95 Performans Kapısı ve WCAG 2.2 AA Kontrast Doğrulaması", () => {
  it("10.500 aktif üründe 24 ürünlük ilk sayfa filtreli sorguda 20 tekrarda p95 <= 500 ms hedefini sağlar", async () => {
    const rows: SyntheticProductRecord[] = [];
    const baseTimeMs = Date.parse("2026-12-15T18:00:00.000Z");

    for (let i = 0; i < 10_500; i += 1) {
      const brand = VALID_BRAND_SLUGS[i % VALID_BRAND_SLUGS.length];
      const gender = ADULT_GENDERS[Math.floor(i / 20) % ADULT_GENDERS.length];
      const discountRate = i % 2 === 0 ? 15 + (i % 45) : 0;
      const currentPrice = 500 + (i % 1800);

      rows.push({
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        brand,
        title: `Performans Test Ürünü ${brand} #${i + 1}`,
        gender,
        category_type: i % 20 >= 14 ? "shoes" : "clothing",
        product_url: `https://example.com/${brand}/item-${i + 1}`,
        image_url: `https://cdn.example.com/${brand}/item-${i + 1}.jpg`,
        currency: "TRY",
        list_price: currentPrice + 300,
        current_price: currentPrice,
        prev_verified_price:
          discountRate > 0
            ? Number((currentPrice / (1 - discountRate / 100)).toFixed(2))
            : null,
        discount_rate: discountRate,
        list_discount_rate: 25,
        in_stock_sizes: i % 2 === 0 ? ["S", "M", "L"] : ["M", "L", "42"],
        critical_sizes: i % 10 === 0 ? ["M"] : [],
        has_critical_stock: i % 10 === 0,
        updated_at: new Date(baseTimeMs - (i % 1000) * 60_000).toISOString(),
        is_active: true,
      });
    }

    const repo = new InMemoryCatalogRepository(rows);
    const timings: number[] = [];

    for (let run = 0; run < 20; run += 1) {
      const start = performance.now();
      const res = await executeCatalogQuery(repo, {
        brand: "zara",
        gender: "women",
        size: "M",
        onlyDiscounted: true,
        sort: "discount_desc",
        page: 1,
        pageSize: 24,
      });
      const elapsed = performance.now() - start;

      assert.equal(res.ok, true);
      assert.equal(res.overview.totalActive, 10_500);
      assert.ok(res.items.length > 0 && res.items.length <= 24);
      timings.push(elapsed);
    }

    const sorted = [...timings].sort((a, b) => a - b);
    const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1];
    assert.ok(
      p95 <= 500,
      `10.500 ürün filtreli sorgu p95 hedefi (<= 500 ms) aşıldı: ${p95.toFixed(2)} ms`
    );
  });

  it("koyu tema tasarım token'ları WCAG 2.2 AA kontrast ve erişilebilirlik gereksinimlerini karşılar", () => {
    const css = fs.readFileSync(
      path.join(WEB_ROOT, "src/app/globals.css"),
      "utf8"
    );

    const tokens = new Map<string, string>();
    for (const match of css.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})/g)) {
      tokens.set(match[1], match[2]);
    }

    // Saf siyah/beyaz sert kontrasttan kaçınılır
    assert.notEqual(tokens.get("--bg-base")?.toLowerCase(), "#000000");
    assert.notEqual(tokens.get("--text-primary")?.toLowerCase(), "#ffffff");

    const textPairs: Array<[string, string, number]> = [
      ["--text-primary", "--bg-base", 4.5],
      ["--text-primary", "--bg-surface", 4.5],
      ["--text-primary", "--bg-subtle", 4.5],
      ["--text-secondary", "--bg-base", 4.5],
      ["--text-secondary", "--bg-surface", 4.5],
      ["--text-secondary", "--bg-subtle", 4.5],
      ["--text-muted", "--bg-base", 4.5],
      ["--text-muted", "--bg-surface", 4.5],
      ["--text-muted", "--bg-subtle", 4.5],
      ["--accent-text", "--bg-surface", 4.5],
      ["--accent-text", "--accent-soft", 4.5],
      ["--accent-on-solid", "--accent", 4.5],
      ["--discount-text", "--discount-bg", 4.5],
      ["--critical-text", "--critical-bg", 4.5],
      ["--status-complete-text", "--status-complete-bg", 4.5],
      ["--status-partial-text", "--status-partial-bg", 4.5],
      ["--status-failed-text", "--status-failed-bg", 4.5],
    ];

    for (const [fg, bg, minRatio] of textPairs) {
      const fgHex = tokens.get(fg);
      const bgHex = tokens.get(bg);
      assert.ok(fgHex && bgHex, `Eksik CSS token: ${fg} veya ${bg}`);
      const ratio = contrastRatio(fgHex, bgHex);
      assert.ok(
        ratio >= minRatio,
        `WCAG AA metin kontrastı yetersiz: ${fg} (${fgHex}) / ${bg} (${bgHex}) = ${ratio.toFixed(2)}:1 (min ${minRatio}:1)`
      );
    }

    const uiPairs: Array<[string, string, number]> = [
      ["--border-strong", "--bg-surface", 3.0],
      ["--border-strong", "--bg-subtle", 3.0],
      ["--accent", "--bg-surface", 3.0],
      ["--discount-border", "--bg-surface", 3.0],
      ["--critical-border", "--bg-surface", 3.0],
    ];

    for (const [fg, bg, minRatio] of uiPairs) {
      const fgHex = tokens.get(fg);
      const bgHex = tokens.get(bg);
      assert.ok(fgHex && bgHex, `Eksik CSS token: ${fg} veya ${bg}`);
      const ratio = contrastRatio(fgHex, bgHex);
      assert.ok(
        ratio >= minRatio,
        `WCAG AA UI bileşen kontrastı yetersiz: ${fg} (${fgHex}) / ${bg} (${bgHex}) = ${ratio.toFixed(2)}:1 (min ${minRatio}:1)`
      );
    }

    // Responsive yatay taşma koruması, odak halkası ve reduced-motion
    assert.ok(css.includes("overflow-x: clip"));
    assert.ok(css.includes(":focus-visible"));
    assert.ok(css.includes("prefers-reduced-motion"));
    assert.ok(css.includes("env(safe-area-inset-bottom"));
  });
});
