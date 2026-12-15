import type { Metadata } from "next";
import { Suspense } from "react";
import { StatusView } from "@/components/status/StatusView";
import { loadSystemStatus } from "@/lib/status/server";
import StatusLoading from "./loading";

export const metadata: Metadata = {
  title: "Sistem Durumu",
  description:
    "5 tarama grubu ve 20 marka için güvenli özet tarama sağlığı, aktif ürün sayısı ve süre görünümü.",
};

async function StatusLoader() {
  const result = await loadSystemStatus();
  return <StatusView result={result} />;
}

export default function StatusPage() {
  return (
    <Suspense fallback={<StatusLoading />}>
      <StatusLoader />
    </Suspense>
  );
}
