import { Suspense } from "react";
import { CatalogFeedClient } from "@/components/catalog/CatalogFeedClient";
import { CatalogFeedSkeleton } from "@/components/catalog/CatalogFeedSkeleton";
import { loadCatalogPage } from "@/lib/catalog/server";
import { DEFAULT_CATALOG_QUERY } from "@/lib/catalog/types";

async function CatalogFeedLoader() {
  const initialResult = await loadCatalogPage(DEFAULT_CATALOG_QUERY);
  return <CatalogFeedClient initialResult={initialResult} />;
}

export default function HomePage() {
  return (
    <Suspense fallback={<CatalogFeedSkeleton />}>
      <CatalogFeedLoader />
    </Suspense>
  );
}
