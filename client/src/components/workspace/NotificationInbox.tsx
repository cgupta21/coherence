"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Bell, X } from "lucide-react";
import { api, type MentionNotification } from "@/lib/api";

export function NotificationInbox({ isOnline, isLight, onOpen, onNotify }: {
  isOnline: boolean; isLight: boolean; onOpen: (docId: string, threadId: string) => void; onNotify: (message: string) => void;
}) {
  const [open, setOpen] = useState(false), [items, setItems] = useState<MentionNotification[]>([]), [unread, setUnread] = useState(0);
  const [hasMore, setHasMore] = useState(false), [error, setError] = useState(""), [busy, setBusy] = useState(false), [loaded, setLoaded] = useState(false);
  const known = useRef<Set<string> | null>(null), sequence = useRef(0), live = useRef(true), notify = useRef(onNotify);
  useEffect(() => { notify.current = onNotify; }, [onNotify]);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const refresh = useCallback(async () => {
    if (!isOnline) return;
    const request = ++sequence.current;
    try {
      const result = await api.notifications();
      if (!live.current || request !== sequence.current) return;
      const fresh = result.notifications.filter((item) => !item.readAt && known.current && !known.current.has(item.id));
      if (fresh.length) notify.current(`${fresh[0].actorName} mentioned you in ${fresh[0].docTitle}`);
      known.current ??= new Set();
      result.notifications.forEach((item) => known.current!.add(item.id));
      setItems(result.notifications); setUnread(result.unreadCount); setHasMore(result.hasMore); setError(""); setLoaded(true);
    } catch (err) { if (live.current && request === sequence.current) setError(err instanceof Error ? err.message : "Could not load notifications"); }
  }, [isOnline]);
  useEffect(() => {
    void refresh(); const timer = setInterval(() => { void refresh(); }, 10_000);
    const update = () => { void refresh(); };
    window.addEventListener("coherence:notifications", update); window.addEventListener("focus", update);
    return () => { clearInterval(timer); window.removeEventListener("coherence:notifications", update); window.removeEventListener("focus", update); };
  }, [refresh]);
  const read = async (item?: MentionNotification) => {
    if (!isOnline || busy) return;
    setBusy(true);
    try {
      await api.readNotifications(item?.id);
      if (!live.current) return;
      if (item) { setOpen(false); onOpen(item.docId, item.threadId); }
      await refresh();
    } catch (err) { if (live.current) setError(err instanceof Error ? err.message : "Could not mark notifications read"); }
    finally { if (live.current) setBusy(false); }
  };
  const older = async () => {
    if (!isOnline || busy || !items.length) return;
    setBusy(true);
    try {
      const result = await api.notifications(items[items.length - 1].id);
      if (live.current) { setItems((current) => [...current, ...result.notifications.filter((item) => !current.some((old) => old.id === item.id))]); setHasMore(result.hasMore); }
    } catch (err) { if (live.current) setError(err instanceof Error ? err.message : "Could not load older notifications"); }
    finally { if (live.current) setBusy(false); }
  };
  return <>
    <button type="button" aria-label="Mention notifications" aria-expanded={open} onClick={() => { setOpen(!open); if (!open) void refresh(); }}
      className="flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs hover:bg-[#B86B3C]/10"><Bell className="h-4 w-4" />Mentions
      {!!unread && <span aria-label={`${unread} unread mentions`} className="rounded-full bg-[#B86B3C] px-1.5 text-white">{unread}</span>}
    </button>
    {open && <>
      <button aria-label="Close notifications backdrop" onClick={() => setOpen(false)} className="fixed inset-0 z-40 bg-black/10" />
      <aside aria-label="Mention inbox" className={`fixed right-3 top-12 z-50 flex max-h-[calc(100dvh-64px)] w-[min(380px,calc(100vw-24px))] flex-col rounded-xl border shadow-xl select-text ${isLight ? "border-black/15 bg-white" : "border-white/15 bg-[#1B1C19]"}`}>
        <div className="flex items-center justify-between gap-2 border-b border-current/15 p-4"><h2 className="font-semibold">Mentions</h2><button disabled={!isOnline || busy || !unread} onClick={() => { void read(); }} className="text-xs text-[#B86B3C] disabled:opacity-50">Mark all read</button><button aria-label="Close notifications" onClick={() => setOpen(false)}><X className="h-4 w-4" /></button></div>
        <div className="overflow-y-auto p-3 space-y-2">
          {!isOnline && <p role="status" className="text-xs">Connect to refresh your mention inbox.</p>}
          {error && <p role="alert" className="text-sm text-red-500">{error} <button className="underline" onClick={() => { void refresh(); }}>Retry</button></p>}
          {!loaded && isOnline && !error && <p role="status" className="text-sm opacity-60">Loading mentions…</p>}
          {loaded && !items.length && <p className="text-sm opacity-60">No mentions yet. You’ll be notified when a member mentions you in a comment or reply.</p>}
          {items.map((item) => <button key={item.id} onClick={() => { void read(item); }} disabled={!isOnline || busy} className={`block w-full rounded-lg border p-3 text-left disabled:opacity-50 ${item.readAt ? "border-current/10" : "border-[#B86B3C]/40 bg-[#B86B3C]/10"}`}>
            <p className="text-sm"><strong>{item.actorName}</strong> mentioned you in <strong>{item.docTitle}</strong></p>
            <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-xs opacity-70">{item.body}</p>
            <time className="mt-2 block text-[11px] opacity-50">{new Date(item.createdAt).toLocaleString()}</time>
          </button>)}
          {hasMore && <button disabled={!isOnline || busy} onClick={() => { void older(); }} className="w-full text-sm text-[#B86B3C] disabled:opacity-50">Load older mentions</button>}
        </div>
      </aside>
    </>}
  </>;
}
