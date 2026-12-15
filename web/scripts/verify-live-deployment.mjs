import assert from "node:assert/strict";
import tls from "node:tls";
import { performance } from "node:perf_hooks";

const DEFAULT_REPETITIONS = 10;
const TARGET_P95_MS = 1500;

function round2(value) {
  return Math.round(value * 100) / 100;
}

function percentile(sorted, p) {
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  let targetUrl = process.env.LIVE_URL?.trim() ?? "";
  let repetitions = DEFAULT_REPETITIONS;
  let expectCatalogOk = true;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === "--repetitions" && args[i + 1]) {
      const parsed = Number.parseInt(args[i + 1], 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 50) {
        repetitions = parsed;
      }
      i += 1;
    } else if (token === "--allow-unconfigured-catalog") {
      expectCatalogOk = false;
    } else if (!token.startsWith("--") && !targetUrl) {
      targetUrl = token;
    }
  }

  if (!targetUrl) {
    throw new Error(
      "Kullanım: node scripts/verify-live-deployment.mjs https://<canli-alan-adiniz> [--repetitions 20]"
    );
  }

  const parsed = new URL(targetUrl);
  if (parsed.protocol !== "https:") {
    throw new Error(
      `Canlı doğrulama yalnızca https:// URL ile çalıştırılır (verilen: ${targetUrl}).`
    );
  }

  return {
    baseUrl: parsed.origin,
    hostname: parsed.hostname,
    port: parsed.port ? Number.parseInt(parsed.port, 10) : 443,
    repetitions,
    expectCatalogOk,
  };
}

function inspectTlsCertificate(hostname, port) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect(
      {
        host: hostname,
        port,
        servername: hostname,
        rejectUnauthorized: true,
        timeout: 15_000,
      },
      () => {
        try {
          const cert = socket.getPeerCertificate(false);
          const protocol = socket.getProtocol();
          const authorized = socket.authorized;
          const validFrom = cert.valid_from ? new Date(cert.valid_from) : null;
          const validTo = cert.valid_to ? new Date(cert.valid_to) : null;
          const daysRemaining = validTo
            ? Math.floor((validTo.getTime() - Date.now()) / (1000 * 60 * 60 * 24))
            : null;

          assert.equal(authorized, true, "TLS sertifikası güvenilir/doğrulanmış olmalı");
          assert.ok(
            protocol === "TLSv1.2" || protocol === "TLSv1.3",
            `Beklenmeyen TLS protokolü: ${protocol}`
          );
          assert.ok(
            daysRemaining !== null && daysRemaining > 0,
            `SSL sertifikası süresi dolmuş veya geçersiz (${cert.valid_to})`
          );

          socket.end();
          resolve({
            authorized,
            protocol,
            subjectCN: cert.subject?.CN ?? null,
            issuerO: cert.issuer?.O ?? null,
            issuerCN: cert.issuer?.CN ?? null,
            validFrom: validFrom ? validFrom.toISOString() : null,
            validTo: validTo ? validTo.toISOString() : null,
            daysRemaining,
          });
        } catch (err) {
          socket.destroy();
          reject(err);
        }
      }
    );

    socket.on("timeout", () => {
      socket.destroy();
      reject(new Error("TLS bağlantısı zaman aşımına uğradı."));
    });
    socket.on("error", (err) => {
      reject(err);
    });
  });
}

async function checkHttpToHttpsRedirect(hostname) {
  const res = await fetch(`http://${hostname}/`, {
    redirect: "manual",
    cache: "no-store",
  });
  const location = res.headers.get("location") ?? "";
  assert.ok(
    res.status >= 300 && res.status < 400,
    `HTTP -> HTTPS yönlendirmesi 3xx dönmeli (alınan: ${res.status})`
  );
  assert.ok(
    location.startsWith("https://"),
    `HTTP yönlendirme hedefi https:// olmalı (alınan: ${location})`
  );
  return { status: res.status, location };
}

function assertSecurityHeaders(headers, routeLabel) {
  const csp = headers.get("content-security-policy") ?? "";
  assert.ok(csp.includes("default-src 'self'"), `${routeLabel}: CSP default-src eksik`);
  assert.ok(csp.includes("frame-ancestors 'none'"), `${routeLabel}: CSP frame-ancestors eksik`);
  assert.ok(csp.includes("object-src 'none'"), `${routeLabel}: CSP object-src eksik`);
  assert.ok(csp.includes("worker-src 'self'"), `${routeLabel}: CSP worker-src eksik`);
  assert.ok(csp.includes("manifest-src 'self'"), `${routeLabel}: CSP manifest-src eksik`);
  assert.ok(
    csp.includes("upgrade-insecure-requests"),
    `${routeLabel}: Vercel canlı CSP upgrade-insecure-requests içermeli`
  );
  assert.ok(!csp.includes("'unsafe-eval'"), `${routeLabel}: üretim CSP unsafe-eval içermemeli`);

  assert.equal(
    headers.get("x-content-type-options"),
    "nosniff",
    `${routeLabel}: X-Content-Type-Options nosniff olmalı`
  );
  assert.equal(
    headers.get("referrer-policy"),
    "strict-origin-when-cross-origin",
    `${routeLabel}: Referrer-Policy strict-origin-when-cross-origin olmalı`
  );
  assert.equal(
    headers.get("x-frame-options"),
    "DENY",
    `${routeLabel}: X-Frame-Options DENY olmalı`
  );
  assert.ok(
    (headers.get("permissions-policy") ?? "").includes("camera=()"),
    `${routeLabel}: Permissions-Policy eksik`
  );
  assert.equal(
    headers.get("cross-origin-opener-policy"),
    "same-origin",
    `${routeLabel}: Cross-Origin-Opener-Policy same-origin olmalı`
  );
  assert.equal(
    headers.get("x-powered-by"),
    null,
    `${routeLabel}: X-Powered-By gizlenmeli`
  );
}

function assertHtmlA11yAndPwa(html, routeLabel) {
  assert.ok(html.includes('<html lang="tr"'), `${routeLabel}: html lang="tr" eksik`);
  assert.ok(html.includes('href="#main-content"'), `${routeLabel}: skip-link eksik`);
  assert.ok(html.includes('id="main-content"'), `${routeLabel}: main landmark eksik`);
  assert.ok(html.includes('aria-label="Ana gezinme"'), `${routeLabel}: nav landmark eksik`);
  assert.ok(html.includes('aria-current="page"'), `${routeLabel}: aktif sekme aria-current eksik`);
  assert.ok(html.includes("<h1"), `${routeLabel}: h1 başlığı eksik`);
  assert.ok(html.includes("/manifest.json"), `${routeLabel}: manifest linki eksik`);
  assert.ok(html.includes("/apple-touch-icon.png"), `${routeLabel}: apple-touch-icon eksik`);
}

async function verifyRoute(baseUrl, routePath, repetitions, options = {}) {
  const samples = [];
  let firstBody = "";
  let firstHeaders = null;
  let firstStatus = 0;

  for (let i = 0; i < repetitions; i += 1) {
    const start = performance.now();
    const res = await fetch(`${baseUrl}${routePath}`, {
      cache: "no-store",
      redirect: "manual",
    });
    const text = await res.text();
    const elapsed = performance.now() - start;

    if (i === 0) {
      firstStatus = res.status;
      firstBody = text;
      firstHeaders = res.headers;
    }

    if (options.allowedStatuses) {
      assert.ok(
        options.allowedStatuses.includes(res.status),
        `${routePath} beklenen HTTP ${options.allowedStatuses.join("/")}, alınan ${res.status}`
      );
    } else if (options.expectedStatus !== undefined) {
      assert.equal(
        res.status,
        options.expectedStatus,
        `${routePath} beklenen HTTP ${options.expectedStatus}, alınan ${res.status}`
      );
    }

    samples.push(elapsed);
  }

  assert.ok(firstHeaders);
  if (options.checkSecurityHeaders !== false) {
    assertSecurityHeaders(firstHeaders, routePath);
  }
  if (options.checkHtmlA11y) {
    assertHtmlA11yAndPwa(firstBody, routePath);
  }
  if (options.expectNoStore) {
    const cc = firstHeaders.get("cache-control") ?? "";
    assert.match(cc, /no-store/i, `${routePath}: Cache-Control no-store olmalı (${cc})`);
  }
  if (options.expectServiceWorker) {
    assert.equal(firstHeaders.get("service-worker-allowed"), "/");
    assert.match(firstHeaders.get("cache-control") ?? "", /no-store/i);
    assert.ok(firstBody.includes('addEventListener("push"'));
    assert.ok(firstBody.includes('addEventListener("notificationclick"'));
  }
  if (options.expectManifest) {
    const manifest = JSON.parse(firstBody);
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.start_url, "/");
    assert.equal(manifest.lang, "tr");
  }
  if (options.expectPng) {
    const contentType = firstHeaders.get("content-type") ?? "";
    assert.match(contentType, /image\/png/i, `${routePath}: image/png bekleniyor`);
  }

  const sorted = [...samples].sort((a, b) => a - b);
  const p95Ms = percentile(sorted, 95);

  return {
    route: routePath,
    status: firstStatus,
    repetitions,
    coldMs: round2(samples[0]),
    minMs: round2(sorted[0]),
    medianMs: round2(percentile(sorted, 50)),
    p95Ms: round2(p95Ms),
    maxMs: round2(sorted[sorted.length - 1]),
    p95WithinBudget: p95Ms <= TARGET_P95_MS,
    cacheControl: firstHeaders.get("cache-control"),
    vercelCache: firstHeaders.get("x-vercel-cache"),
    strictTransportSecurity: firstHeaders.get("strict-transport-security"),
  };
}

async function main() {
  const { baseUrl, hostname, port, repetitions, expectCatalogOk } =
    parseCliArgs(process.argv);

  const tlsInfo = await inspectTlsCertificate(hostname, port);
  const httpRedirect = await checkHttpToHttpsRedirect(hostname);

  const routes = [];
  routes.push(
    await verifyRoute(baseUrl, "/", repetitions, {
      expectedStatus: 200,
      checkHtmlA11y: true,
    })
  );
  routes.push(
    await verifyRoute(baseUrl, "/status", repetitions, {
      expectedStatus: 200,
      checkHtmlA11y: true,
    })
  );
  routes.push(
    await verifyRoute(baseUrl, "/settings", repetitions, {
      expectedStatus: 200,
      checkHtmlA11y: true,
    })
  );
  routes.push(
    await verifyRoute(
      baseUrl,
      "/api/catalog?page=1&pageSize=24",
      Math.min(repetitions, 5),
      {
        allowedStatuses: expectCatalogOk ? [200] : [200, 503],
      }
    )
  );
  routes.push(
    await verifyRoute(baseUrl, "/api/push/subscriptions", 3, {
      expectedStatus: 401,
      expectNoStore: true,
    })
  );
  routes.push(
    await verifyRoute(baseUrl, "/sw.js", 3, {
      expectedStatus: 200,
      expectServiceWorker: true,
    })
  );
  routes.push(
    await verifyRoute(baseUrl, "/manifest.json", 3, {
      expectedStatus: 200,
      expectManifest: true,
    })
  );
  routes.push(
    await verifyRoute(baseUrl, "/apple-touch-icon.png", 1, {
      expectedStatus: 200,
      expectPng: true,
      checkSecurityHeaders: false,
    })
  );

  const report = {
    status: "OK",
    verifiedAt: new Date().toISOString(),
    targetUrl: baseUrl,
    tls: tlsInfo,
    httpToHttpsRedirect: httpRedirect,
    routes,
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error("[verify-live-deployment] HATA:", err instanceof Error ? err.message : err);
  process.exit(1);
});
