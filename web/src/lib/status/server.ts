import { cacheLife, cacheTag } from "next/cache";
import {
  createStatusConfigMissingResult,
  executeStatusQuery,
  SupabaseStatusRepository,
} from "./repository";
import {
  STATUS_EXPIRE_SECONDS,
  STATUS_REVALIDATE_SECONDS,
  type SystemStatusResult,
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

async function fetchCachedSystemStatus(): Promise<SystemStatusResult> {
  "use cache";
  cacheLife({
    stale: STATUS_REVALIDATE_SECONDS,
    revalidate: STATUS_REVALIDATE_SECONDS,
    expire: STATUS_EXPIRE_SECONDS,
  });
  cacheTag("scrape-status");

  const config = readPublicSupabaseConfig();
  if (!config) {
    return createStatusConfigMissingResult();
  }

  const repo = new SupabaseStatusRepository(config.url, config.anonKey);
  return executeStatusQuery(repo);
}

/**
 * `/status` ekranı için güvenli `public_scrape_status` özetini ve katalog
 * sayılarını açık `revalidate` TTL (60 sn) ile paralel olarak yükler.
 */
export async function loadSystemStatus(): Promise<SystemStatusResult> {
  return fetchCachedSystemStatus();
}
