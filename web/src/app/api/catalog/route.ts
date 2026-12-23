import { NextRequest, NextResponse } from "next/server";
import { loadCatalogPage } from "@/lib/catalog/server";
import {
  CATALOG_EXPIRE_SECONDS,
  CATALOG_REVALIDATE_SECONDS,
} from "@/lib/catalog/types";
import { catalogRateLimiter, extractClientIp } from "@/lib/rate-limit";

const CATALOG_CACHE_HEADER = `public, s-maxage=${CATALOG_REVALIDATE_SECONDS}, stale-while-revalidate=${CATALOG_EXPIRE_SECONDS}`;

export async function GET(request: NextRequest): Promise<NextResponse> {
  const clientIp = extractClientIp(request.headers);
  const decision = catalogRateLimiter.checkAndConsume(clientIp);
  if (!decision.allowed) {
    return NextResponse.json(
      {
        ok: false,
        errorCode: "rate_limited",
        errorMessage:
          "Çok fazla katalog sorgusu gönderildi. Lütfen kısa süre sonra tekrar deneyin.",
        retry_after_seconds: decision.retryAfterSeconds,
      },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
          Pragma: "no-cache",
          "Retry-After": String(decision.retryAfterSeconds),
          "X-Content-Type-Options": "nosniff",
        },
      }
    );
  }

  const result = await loadCatalogPage(request.nextUrl.searchParams);

  const cacheControl = result.ok
    ? CATALOG_CACHE_HEADER
    : "no-store, no-cache, must-revalidate";

  return NextResponse.json(result, {
    status: result.ok ? 200 : 503,
    headers: {
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
