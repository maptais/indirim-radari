import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const WEB_ROOT = process.cwd();
const REPO_ROOT = path.resolve(WEB_ROOT, "..");

function parseEnvTemplate(content: string): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    assert.ok(eqIndex > 0, `Geçersiz .env.example satırı: ${line}`);
    const key = line.slice(0, eqIndex).trim();
    const value = line.slice(eqIndex + 1).trim();
    entries[key] = value;
  }
  return entries;
}

describe("Faz 12 — Vercel, Ortam Değişkenleri ve Canlı Dağıtım Sözleşmesi", () => {
  it("web/vercel.json ve web/package.json Node 24.x / Next.js kök dağıtımını doğrular", () => {
    const vercelConfigPath = path.join(WEB_ROOT, "vercel.json");
    assert.ok(fs.existsSync(vercelConfigPath), "web/vercel.json bulunmalıdır");

    const vercelConfig = JSON.parse(
      fs.readFileSync(vercelConfigPath, "utf8")
    ) as {
      framework?: string;
      regions?: string[];
    };
    assert.equal(vercelConfig.framework, "nextjs");
    assert.ok(
      Array.isArray(vercelConfig.regions) && vercelConfig.regions.includes("fra1"),
      "Vercel bölgesi Türkiye/AB gecikmesi için fra1 içermelidir"
    );

    const pkg = JSON.parse(
      fs.readFileSync(path.join(WEB_ROOT, "package.json"), "utf8")
    ) as {
      engines?: { node?: string };
      scripts?: Record<string, string>;
    };
    assert.equal(pkg.engines?.node, "24.x");
    assert.ok(
      pkg.scripts?.["verify:live"]?.includes("verify-live-deployment.mjs"),
      "package.json içinde verify:live komutu tanımlı olmalıdır"
    );
  });

  it("Tarayıcı (NEXT_PUBLIC_*), Vercel Sunucu ve GitHub Secrets ortam değişkeni eşlemesi eksiksiz ve sızıntısızdır", () => {
    const envTemplate = parseEnvTemplate(
      fs.readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8")
    );

    const browserKeys = [
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "NEXT_PUBLIC_VAPID_PUBLIC_KEY",
    ];
    const serverSecretKeys = [
      "SUPABASE_URL",
      "SUPABASE_SERVICE_ROLE_KEY",
      "VAPID_PRIVATE_KEY",
      "VAPID_CLAIMS_SUB",
    ];

    for (const key of [...browserKeys, ...serverSecretKeys]) {
      assert.ok(
        key in envTemplate,
        `.env.example içinde ${key} tanımlı olmalıdır`
      );
      assert.equal(
        envTemplate[key],
        "",
        `.env.example içindeki ${key} boş şablon olarak kalmalıdır`
      );
    }

    const scrapeWorkflow = fs.readFileSync(
      path.join(REPO_ROOT, ".github", "workflows", "scrape.yml"),
      "utf8"
    );
    for (const secretKey of serverSecretKeys) {
      assert.ok(
        scrapeWorkflow.includes(`secrets.${secretKey}`),
        `.github/workflows/scrape.yml içinde secrets.${secretKey} kullanılmalıdır`
      );
    }

    // İstemci ("use client") bileşenlerinde sunucu sırları kesinlikle yer almamalıdır
    const componentsDir = path.join(WEB_ROOT, "src", "components");
    const stack = [componentsDir];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
          continue;
        }
        if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) {
          continue;
        }
        const content = fs.readFileSync(full, "utf8");
        assert.ok(
          !content.includes("SUPABASE_SERVICE_ROLE_KEY"),
          `${entry.name} içinde SUPABASE_SERVICE_ROLE_KEY bulunamaz`
        );
        assert.ok(
          !content.includes("VAPID_PRIVATE_KEY"),
          `${entry.name} içinde VAPID_PRIVATE_KEY bulunamaz`
        );
      }
    }
  });

  it("iOS 16.4+ PWA dosyaları ve canlı dağıtım doğrulama betiği eksiksizdir", () => {
    const requiredPublicFiles = [
      "manifest.json",
      "sw.js",
      "apple-touch-icon.png",
      path.join("icons", "icon-192x192.png"),
      path.join("icons", "icon-512x512.png"),
      path.join("icons", "icon-maskable-512x512.png"),
    ];

    for (const relPath of requiredPublicFiles) {
      const fullPath = path.join(WEB_ROOT, "public", relPath);
      assert.ok(
        fs.existsSync(fullPath) && fs.statSync(fullPath).size > 0,
        `web/public/${relPath} mevcut ve boş olmamalıdır`
      );
    }

    const manifest = JSON.parse(
      fs.readFileSync(path.join(WEB_ROOT, "public", "manifest.json"), "utf8")
    ) as {
      display?: string;
      start_url?: string;
      scope?: string;
      lang?: string;
    };
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.start_url, "/");
    assert.equal(manifest.scope, "/");
    assert.equal(manifest.lang, "tr");

    const liveScript = fs.readFileSync(
      path.join(WEB_ROOT, "scripts", "verify-live-deployment.mjs"),
      "utf8"
    );
    assert.ok(liveScript.includes("inspectTlsCertificate"));
    assert.ok(liveScript.includes("checkHttpToHttpsRedirect"));
    assert.ok(liveScript.includes("upgrade-insecure-requests"));
    assert.ok(liveScript.includes("/api/push/subscriptions"));
    assert.ok(liveScript.includes("/sw.js"));
  });
});
