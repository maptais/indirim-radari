import type { Metadata } from "next";
import { Suspense } from "react";
import { OnboardingClient } from "@/components/account/OnboardingClient";
import OnboardingLoading from "./loading";

export const metadata: Metadata = {
  title: "Profil Kurulumu",
  description:
    "Cinsiyet, giyim/ayakkabı bedenleri ve favori markalarını seçerek İndirim Radarı deneyimini kişiselleştir.",
};

export default function OnboardingPage() {
  return (
    <Suspense fallback={<OnboardingLoading />}>
      <OnboardingClient />
    </Suspense>
  );
}
