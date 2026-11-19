"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { MessageSquare, X, Check, RotateCcw, Plus } from "lucide-react";
import { api, type DiscussionMember, type DiscussionThread } from "@/lib/api";
import type { SyncProvider } from "@/lib/sync/SyncProvider";
import { captureDiscussionAnchor, discussionHighlightsKey, resolveDiscussionAnchor, showDiscussionAnchor } from "@/lib/discussionAnchors";
import { MentionTextarea } from "./MentionTextarea";

export function DocumentDiscussions({ docId, editor, provider, isOnline, isLight, openRequest }: {
  docId: string; editor: Editor | null; provider: SyncProvider; isOnline: boolean; isLight: boolean;
  openRequest?: { threadId: string; nonce: number };
}) {
  const [open, setOpen] = useState(false), [threads, setThreads] = useState<DiscussionThread[]>([]), [members, setMembers] = useState<DiscussionMember[]>([]);
  const [filter, setFilter] = useState("open"), [activeId, setActiveId] = useState<string>(), [hasMore, setHasMore] = useState(false);
  const [draft, setDraft] = useState(""), [context, setContext] = useState<ReturnType<typeof captureDiscussionAnchor>>(null), [creating, setCreating] = useState(false);
  const [replies, setReplies] = useState<Record<string, string>>({}), [busy, setBusy] = useState<string>(), [error, setError] = useState(""), [loaded, setLoaded] = useState(false);
  const [canSelect, setCanSelect] = useState(false);
  const sequence = useRef(0), mounted = useRef(true), draftId = useRef(crypto.randomUUID()), replyIds = useRef<Record<string, string>>({});
  const loadedPages = useRef(1);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const merge = useCallback((thread: DiscussionThread) => {
    setThreads((current) => [thread, ...current.filter((row) => row.id !== thread.id)].sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id)));
  }, []);
  const refresh = useCallback(async () => {
    if (!isOnline) return;
    const request = ++sequence.current;
    try {
      const result = await api.discussions(docId);
      if (!Array.isArray(result.threads) || !Array.isArray(result.members)) throw new Error("Could not read the server's comments response");
      for (let page = 1; page < loadedPages.current && result.hasMore && result.threads.length; page++) {
        const older = await api.discussions(docId, result.threads[result.threads.length - 1].id);
        result.threads.push(...older.threads); result.hasMore = older.hasMore;
      }
      if (!mounted.current || request !== sequence.current) return;
      setThreads((current) => [...result.threads, ...current.filter((thread) => !result.threads.some((next) => next.id === thread.id))]);
      setMembers(result.members); setHasMore(result.hasMore); setLoaded(true);
    } catch (err) { if (mounted.current && request === sequence.current) setError(err instanceof Error ? err.message : "Could not load comments"); }
  }, [docId, isOnline]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 10_000);
    const focus = () => { void refresh(); };
    window.addEventListener("focus", focus);
    const unbind = provider.onDiscussion((threadId) => {
      if (!isOnline) return;
      void api.discussion(docId, threadId).then((result) => { if (mounted.current) { sequence.current++; merge(result.thread); } }).catch(() => { void refresh(); });
      window.dispatchEvent(new Event("coherence:notifications"));
    });
    return () => { clearInterval(timer); window.removeEventListener("focus", focus); unbind(); };
  }, [refresh, provider, docId, isOnline, merge]);
  const openThread = useCallback((threadId: string) => {
    setOpen(true); setFilter("all"); setActiveId(threadId); setCreating(false);
    if (isOnline) void api.discussion(docId, threadId).then((result) => { if (mounted.current) merge(result.thread); }).catch((err) => { if (mounted.current) setError(err.message); });
  }, [docId, isOnline, merge]);
  useEffect(() => { if (openRequest) openThread(openRequest.threadId); }, [openRequest, openThread]);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const selection = () => setCanSelect(!!captureDiscussionAnchor(editor));
    selection(); editor.on("selectionUpdate", selection);
    const click = (event: Event) => openThread((event as CustomEvent<string>).detail);
    const dom = editor.view.dom;
    dom.addEventListener("coherence:discussion", click);
    return () => { editor.off("selectionUpdate", selection); dom.removeEventListener("coherence:discussion", click); };
  }, [editor, openThread]);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta(discussionHighlightsKey, threads));
  }, [editor, threads]);
  useEffect(() => {
    if (open && activeId) Array.from(panel.current?.querySelectorAll("[data-thread-id]") ?? [])
      .find((element) => element.getAttribute("data-thread-id") === activeId)?.scrollIntoView({ block: "nearest" });
  }, [open, activeId, threads]);
  const begin = (selected: boolean) => {
    if (!creating) draftId.current = crypto.randomUUID();
    setContext(selected && editor ? captureDiscussionAnchor(editor) : null);
    setCreating(true); setOpen(true); setError("");
  };
  const post = async () => {
    if (!isOnline || !draft.trim() || busy) return;
    setBusy("new"); setError("");
    try {
      const result = await api.comment(docId, { id: draftId.current, body: draft, ...context });
      if (!mounted.current) return;
      sequence.current++; merge(result.thread); setDraft(""); setContext(null); setCreating(false); setFilter("open"); setActiveId(result.thread.id);
      window.dispatchEvent(new Event("coherence:notifications"));
    } catch (err) { if (mounted.current) setError(err instanceof Error ? err.message : "Could not post comment"); }
    finally { if (mounted.current) setBusy(undefined); }
  };
  const reply = async (id: string) => {
    if (!isOnline || !replies[id]?.trim() || busy) return;
    setBusy(id); setError(""); replyIds.current[id] ??= crypto.randomUUID();
    try {
      const result = await api.reply(docId, id, replies[id], replyIds.current[id]);
      if (!mounted.current) return;
      sequence.current++; merge(result.thread); setReplies((current) => ({ ...current, [id]: "" })); delete replyIds.current[id];
    } catch (err) { if (mounted.current) setError(err instanceof Error ? err.message : "Could not reply"); }
    finally { if (mounted.current) setBusy(undefined); }
  };
  const resolve = async (thread: DiscussionThread) => {
    if (!isOnline || busy) return;
    setBusy(thread.id); setError("");
    try { const result = await api.resolveDiscussion(docId, thread.id, !thread.resolvedAt); if (mounted.current) { sequence.current++; merge(result.thread); } }
    catch (err) { if (mounted.current) setError(err instanceof Error ? err.message : "Could not update discussion"); }
    finally { if (mounted.current) setBusy(undefined); }
  };
  const older = async () => {
    if (!isOnline || busy || !threads.length) return;
    setBusy("older");
    try {
      const result = await api.discussions(docId, threads[threads.length - 1].id);
      if (mounted.current) { loadedPages.current++; setThreads((current) => [...current, ...result.threads.filter((thread) => !current.some((old) => old.id === thread.id))]); setHasMore(result.hasMore); }
    } catch (err) { if (mounted.current) setError(err instanceof Error ? err.message : "Could not load older comments"); }
    finally { if (mounted.current) setBusy(undefined); }
  };
  const visible = threads.filter((thread) => filter === "all" || (filter === "resolved" ? !!thread.resolvedAt : !thread.resolvedAt));
  const filterColors = { backgroundColor: isLight ? "#FFFFFF" : "#1B1C19", color: isLight ? "#1E1F1D" : "#F1EBDD" };
  const renderBody = (body: string) => body.split(/(@[a-z0-9_]+)/gi).map((part, i) => {
    const member = members.find((member) => `@${member.username}`.toLowerCase() === part.toLowerCase());
    return member ? <span key={i} className="font-medium text-[#B86B3C]" title={member.name}>{part}</span> : part;
  });
  return <>
    <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => setOpen(!open)} aria-label="Comments" aria-expanded={open}
      className="flex h-8 items-center gap-1.5 rounded-lg border border-current/15 px-2 text-xs hover:border-[#B86B3C]">
      <MessageSquare className="h-3.5 w-3.5" /><span>Comments</span><span>{threads.filter((thread) => !thread.resolvedAt).length || ""}</span>
    </button>
    {canSelect && <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => begin(true)} disabled={!isOnline}
      aria-label="Comment on selection" className="rounded-lg bg-[#B86B3C] px-2 py-1.5 text-xs text-white disabled:opacity-50">Comment on selection</button>}
    {open && <>
      <button aria-label="Close comments backdrop" className="fixed inset-0 z-40 bg-black/10" onClick={() => setOpen(false)} />
      <aside aria-label="Document comments" className={`fixed right-3 top-16 bottom-6 z-50 flex w-[min(380px,calc(100vw-24px))] flex-col rounded-xl border shadow-2xl select-text ${isLight ? "border-black/15 bg-white text-[#1E1F1D]" : "border-white/15 bg-[#1B1C19] text-[#F1EBDD]"}`}>
        <div className="flex items-center justify-between border-b border-current/15 px-4 py-3"><h2 className="font-semibold">Comments</h2><button onClick={() => setOpen(false)} aria-label="Close comments"><X className="h-4 w-4" /></button></div>
        <div className="flex items-center justify-between gap-2 px-4 py-3">
          <select aria-label="Discussion filter" value={filter} onChange={(event) => setFilter(event.target.value)}
            style={{ ...filterColors, colorScheme: isLight ? "light" : "dark" }} className="rounded border border-current/20 px-2 py-1 text-sm">
            <option value="open" style={filterColors}>Open</option>
            <option value="resolved" style={filterColors}>Resolved</option>
            <option value="all" style={filterColors}>All discussions</option>
          </select>
          <button onClick={() => begin(canSelect)} disabled={!isOnline} className="flex items-center gap-1 text-xs text-[#B86B3C] disabled:opacity-50"><Plus className="h-3.5 w-3.5" />New comment</button>
        </div>
        <div ref={panel} className="min-h-0 flex-1 overflow-y-auto space-y-3 px-4 pb-4">
          {!isOnline && <p role="status" className="text-xs text-[#B86B3C]">Connect to post comments, reply, or resolve discussions.</p>}
          {error && <div role="alert" className="rounded border border-red-500/30 p-2 text-sm text-red-500">{error} <button className="underline" onClick={() => { setError(""); void refresh(); }}>Retry</button></div>}
          {creating && <section aria-label="New discussion" className="rounded-lg border border-[#B86B3C]/40 p-3 space-y-2">
            {context && <blockquote className="border-l-2 border-[#B86B3C] pl-2 text-xs opacity-75">{context.quote}</blockquote>}
            <MentionTextarea label="New comment" autoFocus members={members} value={draft} onChange={setDraft} disabled={!isOnline || !!busy} onSubmit={() => { void post(); }} />
            <div className="flex justify-end gap-3"><button className="text-xs" onClick={() => setCreating(false)}>Cancel</button><button disabled={!draft.trim() || !isOnline || !!busy} onClick={() => { void post(); }} className="rounded bg-[#B86B3C] px-3 py-1.5 text-xs text-white disabled:opacity-50">{busy === "new" ? "Posting…" : "Post comment"}</button></div>
          </section>}
          {!loaded && isOnline && !error && <p role="status" className="text-sm opacity-60">Loading comments…</p>}
          {loaded && !visible.length && <p className="text-sm opacity-60">{filter === "resolved" ? "No resolved discussions." : threads.length ? "No open discussions. Choose Resolved to view completed conversations." : "No discussions yet. Select text to start a conversation."}</p>}
          {visible.map((thread) => <section key={thread.id} data-thread-id={thread.id} aria-label="Discussion" className={`rounded-lg border p-3 space-y-3 ${activeId === thread.id ? "border-[#B86B3C]" : "border-current/15"}`}>
            {thread.quote && <button className="w-full border-l-2 border-[#B86B3C] pl-2 text-left text-xs opacity-75" onClick={() => { if (editor) showDiscussionAnchor(editor, thread.anchor); }}>
              <span className="block">{thread.quote}</span>
              {editor && !resolveDiscussionAnchor(editor.state, thread.anchor) && <span className="block mt-1 italic">Original text was removed</span>}
            </button>}
            {thread.messages.map((message) => <div key={message.id} className="space-y-1">
              <div className="flex justify-between gap-2 text-xs"><strong>{message.userName}</strong><time className="opacity-50" dateTime={new Date(message.createdAt).toISOString()}>{new Date(message.createdAt).toLocaleString()}</time></div>
              <p className="whitespace-pre-wrap break-words text-sm">{renderBody(message.body)}</p>
            </div>)}
            <div className="flex items-center justify-between text-xs">
              {thread.resolvedAt ? <span className="flex items-center gap-1 text-[#7A8B6F]"><Check className="h-3 w-3" />Resolved</span> : <span className="opacity-50">{thread.messages.length - 1} {thread.messages.length === 2 ? "reply" : "replies"}</span>}
              <button aria-label={thread.resolvedAt ? "Reopen discussion" : "Resolve discussion"} disabled={!isOnline || !!busy} onClick={() => { void resolve(thread); }} className="flex items-center gap-1 text-[#B86B3C] disabled:opacity-50">{thread.resolvedAt ? <RotateCcw className="h-3 w-3" /> : <Check className="h-3 w-3" />}{thread.resolvedAt ? "Reopen" : "Resolve"}</button>
            </div>
            {!thread.resolvedAt && <div className="space-y-1">
              <MentionTextarea label={`Reply to discussion ${thread.id}`} members={members} value={replies[thread.id] ?? ""} onChange={(value) => setReplies((current) => ({ ...current, [thread.id]: value }))} disabled={!isOnline || !!busy} onSubmit={() => { void reply(thread.id); }} />
              <button disabled={!replies[thread.id]?.trim() || !isOnline || !!busy} onClick={() => { void reply(thread.id); }} className="rounded bg-[#B86B3C] px-3 py-1 text-xs text-white disabled:opacity-50">Reply</button>
            </div>}
          </section>)}
          {hasMore && <button disabled={!isOnline || !!busy} className="w-full text-sm text-[#B86B3C] disabled:opacity-50" onClick={() => { void older(); }}>Load older discussions</button>}
        </div>
      </aside>
    </>}
  </>;
}
