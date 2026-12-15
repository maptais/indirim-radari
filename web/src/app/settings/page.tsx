import type { Metadata } from "next";
import { Suspense } from "react";
import { SettingsClient } from "@/components/settings/SettingsClient";
import SettingsLoading from "./loading";

export const metadata: Metadata = {
  title: "Ayarlar",
  description:
    "Web Push bildirim tercihleri, oran sınırlı test bildirimi ve iOS Safari 16.4+ PWA kurulum rehberi.",
};

export default function SettingsPage() {
  return (
    <Suspense fallback={<SettingsLoading />}>
      <SettingsClient />
    </Suspense>
  );
}
