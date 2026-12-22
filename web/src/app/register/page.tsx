import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthFormClient } from "@/components/account/AuthFormClient";
import RegisterLoading from "./loading";

export const metadata: Metadata = {
  title: "Hesap Oluştur",
  description:
    "İndirim Radarı hesabı oluşturarak beden, cinsiyet ve favori marka tercihlerini kaydet.",
};

export default function RegisterPage() {
  return (
    <Suspense fallback={<RegisterLoading />}>
      <AuthFormClient mode="register" />
    </Suspense>
  );
}
