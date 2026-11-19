"use client";
import { useEffect, useState } from "react";
import { request } from "@/lib/api";
import { API_URL } from "@/lib/config";

export interface WorkspacePeer { userId: string; away: boolean }

/** Lightweight authenticated workspace heartbeat; document content still travels only via Yjs. */
export function useWorkspacePresence(userId: string | null, docId: string | null, enabled: boolean) {
  const [result, setResult] = useState<{ docId: string | null; members: WorkspacePeer[] } | null>(null);
  useEffect(() => {
    if (!userId || !enabled) return;
    const tabId = crypto.randomUUID();
    let cancelled = false;
    let running = false;
    let away = document.visibilityState === "hidden";
    let idle: ReturnType<typeof setTimeout> | undefined;
    const heartbeat = async () => {
      if (running || cancelled) return;
      running = true;
      try {
        await request("/api/presence", "POST", { tabId, away });
        const data = docId ? await request<{ members: WorkspacePeer[] }>(`/api/docs/${encodeURIComponent(docId)}/presence`) : { members: [] };
        if (!cancelled) setResult({ docId, members: data.members });
      } catch {
        if (!cancelled) setResult(null);
      } finally { running = false; }
    };
    const becomeAway = () => { away = true; void heartbeat(); };
    const activity = () => {
      if (idle) clearTimeout(idle);
      const wasAway = away;
      away = document.visibilityState === "hidden";
      if (!away) idle = setTimeout(becomeAway, 60_000);
      if (wasAway !== away) void heartbeat();
    };
    const leave = () => {
      // Keepalive handles navigation. If delivery fails, the 45-second lease expires.
      void fetch(`${API_URL}/api/presence`, { method: "POST", credentials: "include", keepalive: true,
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tabId, leave: true }) }).catch(() => {});
    };
    const resume = () => { activity(); void heartbeat(); };
    const events = ["pointerdown", "pointermove", "keydown", "focus"] as const;
    events.forEach((event) => window.addEventListener(event, activity, { passive: true }));
    document.addEventListener("visibilitychange", activity);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", resume);
    const interval = setInterval(() => void heartbeat(), 15_000);
    activity(); void heartbeat();
    return () => {
      cancelled = true;
      clearInterval(interval);
      if (idle) clearTimeout(idle);
      events.forEach((event) => window.removeEventListener(event, activity));
      document.removeEventListener("visibilitychange", activity);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", resume);
      leave();
    };
  }, [userId, docId, enabled]);
  return enabled && result?.docId === docId ? result.members : [];
}
