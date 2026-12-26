"use client";

import { useEffect } from "react";
import { registerAppServiceWorker } from "@/lib/push/client";

/**
 * Uygulama açılışında `/sw.js` Service Worker'ı sessizce kaydeder.
 * Tarayıcı bildirim izni kesinlikle otomatik istenmez.
 */
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    void registerAppServiceWorker();
  }, []);

  return null;
}
