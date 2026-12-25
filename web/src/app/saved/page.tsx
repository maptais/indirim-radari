import type { Metadata } from "next";
import { Suspense } from "react";
import { SavedProductsView } from "@/components/saved/SavedProductsView";
import SavedLoading from "./loading";

export const metadata: Metadata = {
  title: "Kaydedilenler",
  description:
    "Kaydettiğiniz ürünlerde otomatik fiyat düşüşü ve 3 günde bir indirim hatırlatması takibi.",
};

export default function SavedPage() {
  return (
    <Suspense fallback={<SavedLoading />}>
      <SavedProductsView />
    </Suspense>
  );
}
