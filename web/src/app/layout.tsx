import type { Metadata, Viewport } from "next";
import { AccountProvider } from "@/components/account/AccountProvider";
import { AppHeader } from "@/components/AppHeader";
import { BottomNav } from "@/components/BottomNav";
import { FeedSearchProvider } from "@/components/catalog/FeedSearchContext";
import { ServiceWorkerRegistrar } from "@/components/pwa/ServiceWorkerRegistrar";
import {
  THEME_INIT_SCRIPT,
  ThemeProvider,
} from "@/components/theme/ThemeProvider";
import "./globals.css";

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FFFFFF" },
    { media: "(prefers-color-scheme: dark)", color: "#0B0B0C" },
  ],
  colorScheme: "light dark",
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
    statusBarStyle: "default",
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
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="tr" className="h-full antialiased" suppressHydrationWarning>
      <head>
        <script>{THEME_INIT_SCRIPT}</script>
      </head>
      <body className="flex min-h-dvh flex-col bg-[var(--bg-base)] text-[var(--text-primary)]">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-[2px] focus:bg-[var(--accent)] focus:px-4 focus:py-2 focus:text-xs focus:font-semibold focus:uppercase focus:tracking-[0.06em] focus:text-[var(--accent-on-solid)]"
        >
          Ana içeriğe geç
        </a>
        <ThemeProvider>
          <ServiceWorkerRegistrar />
          <AccountProvider>
            <FeedSearchProvider>
              <AppHeader />
              <main
                id="main-content"
                className="safe-main-padding mx-auto w-full max-w-[1440px] flex-1 px-3.5 pt-2.5 sm:px-6 sm:pt-5 lg:px-8 lg:pt-6"
              >
                {children}
              </main>
              <BottomNav />
            </FeedSearchProvider>
          </AccountProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
