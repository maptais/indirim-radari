import { cacheLife, cacheTag } from "next/cache";
import {
  createConfigMissingResult,
  executeCatalogQuery,
  SupabaseCatalogRepository,
} from "./repository";
import { normalizeCatalogQuery } from "./sanitize";
import {
  CATALOG_EXPIRE_SECONDS,
  CATALOG_REVALIDATE_SECONDS,
  type CatalogPageResult,
  type CatalogQuery,
} from "./types";

function readPublicSupabaseConfig(): { url: string; anonKey: string } | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!url || !anonKey) {
    return null;
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
  } catch {
    return null;
  }

  return { url, anonKey };
}

async function fetchCachedCatalogSlice(
  query: CatalogQuery
): Promise<CatalogPageResult> {
  "use cache";
  cacheLife({
    stale: CATALOG_REVALIDATE_SECONDS,
    revalidate: CATALOG_REVALIDATE_SECONDS,
    expire: CATALOG_EXPIRE_SECONDS,
  });
  cacheTag("catalog-feed");

  const config = readPublicSupabaseConfig();
  if (!config) {
    return createConfigMissingResult(query);
  }

  const repo = new SupabaseCatalogRepository(config.url, config.anonKey);
  return executeCatalogQuery(repo, query);
}

/**
 * Katalog sayfası ve özet verisini açık `revalidate` TTL (60 sn) ile getirir.
 * Ortam değişkeni eksikse veya Supabase erişilemezse çökmeden güvenli Türkçe
 * hata nesnesi döner.
 */
export async function loadCatalogPage(
  input?: Partial<CatalogQuery> | Record<string, unknown> | URLSearchParams
): Promise<CatalogPageResult> {
  const query = normalizeCatalogQuery(input);
  return fetchCachedCatalogSlice(query);
}
