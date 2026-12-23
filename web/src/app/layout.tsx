import type { Metadata, Viewport } from "next";
import { AccountProvider } from "@/components/account/AccountProvider";
import { AppHeader } from "@/components/AppHeader";
import { BottomNav } from "@/components/BottomNav";
import "./globals.css";

export const viewport: Viewport = {
  themeColor: "#09090b",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  applicationName: "İndirim Radarı",
  title: {
    default: "İndirim Radarı",
    template: "%s | İndirim Radarı",
  },
  description:
    "20+ moda ve ayakkabı markasında doğrulanmış gerçek indirim ve kritik stok radarı.",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "İndirim Radarı",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192x192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512x512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
  other: {
    "mobile-web-app-capable": "yes",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="tr" className="h-full dark antialiased">
      <body className="flex min-h-dvh flex-col bg-[var(--bg-base)] text-[var(--text-primary)]">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-[var(--accent)] focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-[var(--accent-on-solid)]"
        >
          Ana içeriğe geç
        </a>
        <AccountProvider>
          <AppHeader />
          <main
            id="main-content"
            className="safe-main-padding mx-auto w-full max-w-7xl flex-1 px-4 pt-4 sm:px-6 sm:pt-6"
          >
            {children}
          </main>
          <BottomNav />
        </AccountProvider>
      </body>
    </html>
  );
}
