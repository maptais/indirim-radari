import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

const REPETITIONS = 20;
const TARGET_P95_MS = 500;

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 3000;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(baseUrl, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/manifest.json`, { cache: "no-store" });
      if (res.status === 200) {
        return;
      }
    } catch {
      // Sunucu henüz hazır değil
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Üretim sunucusu ${timeoutMs} ms içinde hazır olmadı.`);
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function percentile(sorted, p) {
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

function assertSecurityHeaders(headers, routeLabel) {
  const csp = headers.get("content-security-policy") ?? "";
  assert.ok(csp.includes("default-src 'self'"), `${routeLabel}: CSP default-src eksik`);
  assert.ok(csp.includes("frame-ancestors 'none'"), `${routeLabel}: CSP frame-ancestors eksik`);
  assert.ok(csp.includes("object-src 'none'"), `${routeLabel}: CSP object-src eksik`);
  assert.ok(csp.includes("worker-src 'self'"), `${routeLabel}: CSP worker-src eksik`);
  assert.ok(!csp.includes("'unsafe-eval'"), `${routeLabel}: üretim CSP unsafe-eval içermemeli`);

  assert.equal(
    headers.get("x-content-type-options"),
    "nosniff",
    `${routeLabel}: X-Content-Type-Options nosniff olmalı`
  );
  assert.equal(
    headers.get("referrer-policy"),
    "strict-origin-when-cross-origin",
    `${routeLabel}: Referrer-Policy eksik`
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
    headers.get("x-powered-by"),
    null,
    `${routeLabel}: X-Powered-By gizlenmeli`
  );
}

function assertHtmlA11y(html, routeLabel) {
  assert.ok(html.includes('<html lang="tr"'), `${routeLabel}: html lang="tr" eksik`);
  assert.ok(html.includes('href="#main-content"'), `${routeLabel}: skip-link eksik`);
  assert.ok(html.includes('id="main-content"'), `${routeLabel}: main landmark eksik`);
  assert.ok(html.includes('aria-label="Ana gezinme"'), `${routeLabel}: nav landmark eksik`);
  assert.ok(html.includes('aria-current="page"'), `${routeLabel}: aktif sekme aria-current eksik`);
  assert.ok(html.includes("<h1"), `${routeLabel}: h1 başlığı eksik`);
  assert.ok(html.includes('/manifest.json'), `${routeLabel}: manifest linki eksik`);
  assert.ok(html.includes('/apple-touch-icon.png'), `${routeLabel}: apple-touch-icon eksik`);
}

async function measureRoute(baseUrl, routePath, expectedStatus, options = {}) {
  const samples = [];
  let firstBody = "";
  let firstHeaders = null;

  for (let i = 0; i < REPETITIONS; i += 1) {
    const start = performance.now();
    const res = await fetch(`${baseUrl}${routePath}`, {
      cache: "no-store",
      redirect: "manual",
    });
    const text = await res.text();
    const elapsed = performance.now() - start;

    assert.equal(
      res.status,
      expectedStatus,
      `${routePath} beklenen HTTP ${expectedStatus}, alınan ${res.status}`
    );

    if (i === 0) {
      firstBody = text;
      firstHeaders = res.headers;
    }
    samples.push(elapsed);
  }

  assert.ok(firstHeaders);
  assertSecurityHeaders(firstHeaders, routePath);

  if (options.checkHtmlA11y) {
    assertHtmlA11y(firstBody, routePath);
  }
  if (options.expectNoStore) {
    const cc = firstHeaders.get("cache-control") ?? "";
    assert.match(cc, /no-store/i, `${routePath}: Cache-Control no-store olmalı (${cc})`);
  }
  if (options.expectServiceWorker) {
    assert.equal(firstHeaders.get("service-worker-allowed"), "/");
    assert.match(firstHeaders.get("cache-control") ?? "", /no-store/i);
  }

  const sorted = [...samples].sort((a, b) => a - b);
  const p95Ms = percentile(sorted, 95);
  assert.ok(
    p95Ms <= TARGET_P95_MS,
    `${routePath} p95 hedefi aşıldı: ${round2(p95Ms)} ms`
  );

  return {
    route: routePath,
    status: expectedStatus,
    repetitions: REPETITIONS,
    coldMs: round2(samples[0]),
    minMs: round2(sorted[0]),
    medianMs: round2(percentile(sorted, 50)),
    p95Ms: round2(p95Ms),
    maxMs: round2(sorted[sorted.length - 1]),
    bodyBytes: Buffer.byteLength(firstBody, "utf8"),
    cacheControl: firstHeaders.get("cache-control"),
  };
}

async function main() {
  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const nextCli = path.join(
    process.cwd(),
    "node_modules",
    "next",
    "dist",
    "bin",
    "next"
  );

  const child = spawn(
    process.execPath,
    [nextCli, "start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: process.cwd(),
      env: { ...process.env, NODE_ENV: "production" },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  let stderrBuf = "";
  child.stderr.on("data", (chunk) => {
    stderrBuf += chunk.toString("utf8");
  });

  try {
    await waitForServer(baseUrl);

    const metrics = [];
    metrics.push(await measureRoute(baseUrl, "/", 200, { checkHtmlA11y: true }));
    metrics.push(
      await measureRoute(baseUrl, "/status", 200, { checkHtmlA11y: true })
    );
    metrics.push(
      await measureRoute(baseUrl, "/settings", 200, { checkHtmlA11y: true })
    );
    metrics.push(
      await measureRoute(
        baseUrl,
        "/api/catalog?brand=zara&gender=women&size=M&page=1&pageSize=24",
        503,
        { expectNoStore: true }
      )
    );
    metrics.push(
      await measureRoute(baseUrl, "/api/push/subscriptions", 401, {
        expectNoStore: true,
      })
    );
    metrics.push(
      await measureRoute(baseUrl, "/sw.js", 200, { expectServiceWorker: true })
    );
    metrics.push(await measureRoute(baseUrl, "/manifest.json", 200));

    const summary = {
      status: "OK",
      environment: {
        platform: `${os.platform()} ${os.release()} (${os.arch()})`,
        cpu: os.cpus()[0]?.model ?? "unknown",
        cores: os.cpus().length,
        nodeVersion: process.version,
        networkCondition: "Yerel loopback (127.0.0.1), Next.js 16.5.1 üretim sunucusu (next start)",
      },
      securityHeadersVerified: [
        "Content-Security-Policy (no unsafe-eval, frame-ancestors 'none', worker-src 'self')",
        "X-Content-Type-Options: nosniff",
        "Referrer-Policy: strict-origin-when-cross-origin",
        "X-Frame-Options: DENY",
        "Permissions-Policy",
        "X-Powered-By: removed",
      ],
      htmlA11yVerifiedRoutes: ["/", "/status", "/settings"],
      routes: metrics,
    };

    console.log(JSON.stringify(summary, null, 2));
  } catch (err) {
    if (stderrBuf) {
      console.error("next start stderr:", stderrBuf);
    }
    throw err;
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Zaten kapandı
        }
        resolve();
      }, 2000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

void main();
