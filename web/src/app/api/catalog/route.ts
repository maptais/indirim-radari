import { NextRequest, NextResponse } from "next/server";
import { loadCatalogPage } from "@/lib/catalog/server";
import {
  CATALOG_EXPIRE_SECONDS,
  CATALOG_REVALIDATE_SECONDS,
} from "@/lib/catalog/types";

const CATALOG_CACHE_HEADER = `public, s-maxage=${CATALOG_REVALIDATE_SECONDS}, stale-while-revalidate=${CATALOG_EXPIRE_SECONDS}`;

export async function GET(request: NextRequest): Promise<NextResponse> {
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
