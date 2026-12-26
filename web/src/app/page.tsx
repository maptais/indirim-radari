import { Suspense } from "react";
import { connection } from "next/server";
import { CatalogFeedClient } from "@/components/catalog/CatalogFeedClient";
import { CatalogFeedSkeleton } from "@/components/catalog/CatalogFeedSkeleton";
import { loadCatalogPage } from "@/lib/catalog/server";
import { parseFeedStateFromSearchParams } from "@/lib/catalog/storage";
import { DEFAULT_PAGE_SIZE } from "@/lib/catalog/types";

type HomeSearchParams = Promise<Record<string, string | string[] | undefined>>;

async function CatalogFeedLoader({
  searchParams,
}: {
  searchParams: HomeSearchParams;
}) {
  await connection();
  const resolvedParams = await searchParams;
  const { filters, page } = parseFeedStateFromSearchParams(resolvedParams);
  const initialResult = await loadCatalogPage({
    ...filters,
    page,
    pageSize: DEFAULT_PAGE_SIZE,
  });
  return <CatalogFeedClient initialResult={initialResult} />;
}

export default function HomePage({
  searchParams,
}: {
  searchParams: HomeSearchParams;
}) {
  return (
    <Suspense fallback={<CatalogFeedSkeleton />}>
      <CatalogFeedLoader searchParams={searchParams} />
    </Suspense>
  );
}
