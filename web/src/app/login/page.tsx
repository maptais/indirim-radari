import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthFormClient } from "@/components/account/AuthFormClient";
import LoginLoading from "./loading";

export const metadata: Metadata = {
  title: "Giriş Yap",
  description:
    "İndirim Radarı hesabına giriş yap; kişisel beden akışını ve kaydettiğin ürünleri cihazlar arasında senkronize et.",
};

export default function LoginPage() {
  return (
    <Suspense fallback={<LoginLoading />}>
      <AuthFormClient mode="login" />
    </Suspense>
  );
}
