"use client";

import { useEffect } from "react";

/** Registers the service worker in production builds only (it would fight HMR in `next dev`). */
export function PWARegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch((e) => console.warn("SW registration failed", e));
  }, []);
  return null;
}
