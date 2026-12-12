"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Menu, Files, Users } from "lucide-react";
import { CoherenceLogo } from "@/components/common/CoherenceLogo";
import { UserAvatar } from "@/components/common/UserAvatar";
import { WorkspacePanel } from "@/components/workspace/WorkspacePanel";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { WorkspaceSidebar } from "@/components/workspace/WorkspaceSidebar";
import { CreateWorkspaceDialog } from "@/components/workspace/CreateWorkspaceDialog";
import { DocumentBrowser } from "@/components/workspace/DocumentBrowser";
import { DocumentEditor } from "@/components/workspace/DocumentEditor";
import { DocumentMetaPanel } from "@/components/workspace/DocumentMetaPanel";
import { Toast } from "@/components/common/Toast";
import { useAppDialog } from "@/components/common/AppDialog";
import { DocCategory, DocumentItem, WorkspaceFolder } from "@/types/workspace";
import { useTheme } from "@/context/ThemeContext";
import { useAuth } from "@/context/AuthContext";
import { ApiError, NetworkError, api, type ActivityEntry, type ApiDoc, type Collaborator } from "@/lib/api";
import { accountStorageState, docCache, pendingCreates, watchAccountStorage, wsCache, type LocalDoc } from "@/lib/offlineStore";
import { dailyTimeline, relativeTime, timelineDayStart } from "@/lib/time";
import { useCollabDoc } from "@/lib/sync/useCollabDoc";
import { useWorkspacePresence } from "@/lib/sync/useWorkspacePresence";
import { connectSessionChat, onSessionChat } from "@/lib/sessionChat";
import { workspaceEditor } from "@/lib/anchored/format";
import type { AnchoredState } from "@/lib/anchored/state";

type WsInfo = { id: string; name: string; color: string };

function pollWorkspace(refresh: () => void, period: number, stagger: boolean) {
  if (!stagger) {
    const timer = window.setInterval(refresh, period);
    return () => window.clearInterval(timer);
  }
  // Tabs that opened together keep the same interval with independent phases.
  let repeating: number | undefined;
  const first = window.setTimeout(() => {
    refresh();
    repeating = window.setInterval(refresh, period);
  }, Math.random() * period);
  return () => { window.clearTimeout(first); window.clearInterval(repeating); };
}

function mergeActivity(previous: ActivityEntry[], incoming: ActivityEntry[]) {
  const entries = new Map<string, ActivityEntry>();
  for (const entry of [...previous, ...incoming]) entries.set(entry.id === undefined ? JSON.stringify([entry.text, entry.at]) : `id:${entry.id}`, entry);
  return [...entries.values()].sort((a, b) => b.at - a.at || (b.id ?? 0) - (a.id ?? 0));
}

const toItem = (d: LocalDoc, now: number): DocumentItem => ({
  id: d.id,
  title: d.title,
  category: d.category,
  workspace: d.workspace,
  lastEdited: relativeTime(d.updatedAt, now),
  updatedAt: d.updatedAt,
  content: d.content,
  wordCount: d.wordCount,
  starred: d.starred,
  coverImage: d.coverImage === "/image_20261007_225227.jpg" ? undefined : d.coverImage,
  tags: d.tags,
  role: d.role,
  ownerName: d.ownerName,
  collaboratorCount: d.collaboratorCount,
  deletedAt: d.deletedAt,
  pendingCreate: d.pendingCreate,
  contentFormat: d.contentFormat,
  experimentalAuthority: d.experimentalAuthority,
  experimentalMigration: d.experimentalMigration,
  authorityPreviewApproval: d.authorityPreviewApproval,
  authorityProductionApproval: d.authorityProductionApproval,
});

/**
 * Keyed by the signed-in user's id: if the server later reports a DIFFERENT account than the one
 * restored from this device, all in-memory workspace state is thrown away instead of being mixed.
 */
export default function WorkspaceAppPage() {
  const { user } = useAuth();
  const account = user?.id ?? "";
  return <AccountWorkspace key={account} account={account} />;
}

function AccountWorkspace({ account }: { account: string }) {
  const storage = useSyncExternalStore(
    (change) => account ? watchAccountStorage(account, change) : () => {},
    () => account ? accountStorageState(account) : "",
    () => "",
  );
  const [openedAt, setOpenedAt] = useState(storage);
  if (storage.startsWith("pending:")) {
    return <main className="p-6"><p role="status">Offline data cleanup is pending.</p><Link href="/profile">Open settings</Link></main>;
  }
  if (storage && storage !== openedAt) {
    return <main className="p-6"><p role="status">Offline data was cleared for this account.</p><button type="button" onClick={() => setOpenedAt(storage)}>Reopen workspace</button></main>;
  }
  return <WorkspaceApp key={JSON.stringify([account, storage])} />;
}

function WorkspaceApp() {
  const router = useRouter();
  const { resolvedTheme } = useTheme();
  const { user, ready, validated, sessionState } = useAuth();
  const isLight = resolvedTheme === "light";
  const { confirmDialog, dialog } = useAppDialog(isLight);

  const [docs, setDocs] = useState<LocalDoc[]>([]);
  const [trashDocs, setTrashDocs] = useState<LocalDoc[]>([]);
  const [wsList, setWsList] = useState<WsInfo[]>([]);
  const [showCreateWorkspace, setShowCreateWorkspace] = useState(false);
  const [renamingWorkspace, setRenamingWorkspace] = useState<WsInfo | null>(null);
  const [deletingWorkspaceId, setDeletingWorkspaceId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [currentTab, setCurrentTab] = useState<string>("all");
  const [selectedWorkspace, setSelectedWorkspace] = useState<string>("");
  const [selectedDocId, setSelectedDocId] = useState<string>("");
  const [anchoredPresence, setAnchoredPresence] = useState<{ id: string; state: AnchoredState }>();
  const anchoredTyping = useRef<(value: boolean) => void>(() => {});
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [browserOnline, setBrowserOnline] = useState<boolean>(true);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [collabCollapsed, setCollabCollapsed] = useState<boolean>(false);
  const [listCollapsed, setListCollapsed] = useState<boolean>(false);
  const [listWidth, setListWidth] = useState<number>(300);
  const [focusMode, setFocusMode] = useState<boolean>(false);
  const compact = useMediaQuery("(max-width: 1279px)");
  const [compactPanel, setCompactPanel] = useState<"navigation" | "documents" | "people" | null>(null);
  useEffect(() => { if (!compact) setCompactPanel(null); }, [compact]);
  const beforeFocus = useRef({ sidebar: false, list: false, collab: false });
  const [clock, setClock] = useState(0);
  const activityDayStart = clock ? timelineDayStart(clock) : 0;
  const [activityServer, setActivityServer] = useState<ActivityEntry[]>([]);
  const [activityHasMore, setActivityHasMore] = useState(false);
  const [activityLoadingOlder, setActivityLoadingOlder] = useState(false);
  const activityEpoch = useRef(0);
  const activityExhausted = useRef(false);
  const activityLoadingEpoch = useRef<number | null>(null);
  const [localEvents, setLocalEvents] = useState<ActivityEntry[]>([]);
  const [members, setMembers] = useState<Collaborator[]>([]);
  const [rightPanelTab, setRightPanelTab] = useState<"collab" | "chat">("collab");
  const [unreadChatCount, setUnreadChatCount] = useState<number>(0);

  // A profile restored from this device is not a validated session: behave as offline (no remote
  // calls, no WebSocket) until the server confirms the real session.
  const sessionOffline = !validated;
  const isOnline = browserOnline && !sessionOffline;
  const inTrash = currentTab === "trash";

  // remember how wide the user made the list
  useEffect(() => {
    const saved = Number(localStorage.getItem("coherence_list_width"));
    if (saved >= 200 && saved <= 560) setListWidth(saved);
  }, []);
  useEffect(() => {
    const t = setTimeout(() => localStorage.setItem("coherence_list_width", String(listWidth)), 300);
    return () => clearTimeout(t);
  }, [listWidth]);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = listWidth;
    const move = (ev: PointerEvent) => setListWidth(Math.min(560, Math.max(200, startW + ev.clientX - startX)));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const toggleFocus = () => {
    if (!focusMode) {
      beforeFocus.current = { sidebar: sidebarCollapsed, list: listCollapsed, collab: collabCollapsed };
      setSidebarCollapsed(true);
      setListCollapsed(true);
      setCollabCollapsed(true);
    } else {
      setSidebarCollapsed(beforeFocus.current.sidebar);
      setListCollapsed(beforeFocus.current.list);
      setCollabCollapsed(beforeFocus.current.collab);
    }
    setFocusMode(!focusMode);
  };

  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);
  const showToast = useCallback((msg: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToastMessage(msg);
    toastTimer.current = setTimeout(() => setToastMessage(null), 2500);
  }, []);

  // ---- session guard ----
  useEffect(() => {
    if (ready && !user) router.replace("/login");
  }, [ready, user, router]);

  // ---- browser connectivity + relative-time ticker ----
  useEffect(() => {
    setBrowserOnline(navigator.onLine);
    setClock(Date.now());
    const on = () => setBrowserOnline(true);
    const off = () => setBrowserOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const t = setInterval(() => setClock(Date.now()), 30_000);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      clearInterval(t);
    };
  }, []);

  const openDocRef = useRef<string | null>(null);

  // ---- offline-created documents -> server ----
  const pendingFlush = useRef<Promise<void> | null>(null);
  const flushPending = useCallback(async () => {
    if (!user) return;
    if (pendingFlush.current) return pendingFlush.current;
    const flush = async () => {
      const queue = pendingCreates.load(user.id);
      if (!queue.length) return;
      for (const item of queue) {
        try {
          const { doc } = await api.createDoc({ ...item, clientInitialized: true });
          pendingCreates.save(user.id, pendingCreates.load(user.id).filter((q) => q.id !== item.id));
          setDocs((prev) => prev.map((d) => (d.id === item.id ? {
            ...d, pendingCreate: false, contentFormat: doc.contentFormat,
            experimentalAuthority: doc.experimentalAuthority, experimentalMigration: doc.experimentalMigration,
            authorityPreviewApproval: doc.authorityPreviewApproval,
            authorityProductionApproval: doc.authorityProductionApproval,
          } : d)));
        } catch (e) {
          if (e instanceof NetworkError) return; // still offline — keep the queue
          // A gateway error or expired session must never erase a locally created document.
          showToast(e instanceof Error ? e.message : "Could not create a document");
          return;
        }
      }
    };
    pendingFlush.current = flush();
    try { await pendingFlush.current; } finally { pendingFlush.current = null; }
  }, [user, showToast]);

  // ---- load + refresh the document list ----
  const load = useCallback(async () => {
    if (!user) return;
    try {
      await flushPending();
      const [d, t, w] = await Promise.all([api.docs(), api.docs(true), api.workspaces()]);
      const pending = pendingCreates.load(user.id).map((p) => p.id);
      // Persist the last authorized list immediately so a quick offline reload
      // can restore it and a revoked document does not remain in the offline list.
      docCache.save(user.id, [
        ...d.docs,
        ...docCache.load(user.id).filter((item) => item.pendingCreate &&
          pending.includes(item.id) && !d.docs.some((serverDoc) => serverDoc.id === item.id)),
      ]);
      setDocs((prev) => {
        const local = new Map(prev.map((x) => [x.id, x]));
        const merged: LocalDoc[] = d.docs.map((sd: ApiDoc) => {
          const mine = local.get(sd.id);
          // the open document is driven by the CRDT — don't let a list refresh flicker it
          if (mine && sd.id === openDocRef.current && workspaceEditor(sd) === "legacy" && workspaceEditor(mine) === "legacy") {
            return { ...sd, title: mine.title, tags: mine.tags, content: mine.content, wordCount: mine.wordCount, updatedAt: Math.max(mine.updatedAt, sd.updatedAt) };
          }
          return sd;
        });
        prev.forEach((p) => {
          if (p.pendingCreate && pending.includes(p.id) && !merged.some((m) => m.id === p.id)) merged.push(p);
        });
        return merged;
      });
      setTrashDocs(t.docs);
      setWsList(w.workspaces);
      wsCache.save(user.id, w.workspaces);
    } catch (e) {
      if (e instanceof NetworkError) {
        // offline start: fall back to what this device already has
        setDocs((prev) => (prev.length ? prev : docCache.load(user.id)));
        setWsList((prev) => (prev.length ? prev : wsCache.load(user.id)));
      } else if (!(e instanceof ApiError && e.status === 401)) {
        showToast(e instanceof Error ? e.message : "Could not load your documents");
      }
    } finally {
      setLoaded(true);
    }
  }, [user, flushPending, showToast]);

  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });

  // initial load (falls back to the on-device cache when offline), then refresh when
  // connectivity returns, on tab focus and every 30 s
  const loadedRef = useRef(false);
  const staggerWorkspacePolling = docs.some(doc => doc.experimentalAuthority);
  useEffect(() => {
    loadedRef.current = loaded;
  });
  useEffect(() => {
    if (!user) return;
    if (isOnline || !loadedRef.current) loadRef.current();
    if (!isOnline) return;
    const onFocus = () => loadRef.current();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [user, isOnline]);
  useEffect(() => {
    if (user && isOnline) return pollWorkspace(() => { void loadRef.current(); }, 30_000, staggerWorkspacePolling);
  }, [user, isOnline, staggerWorkspacePolling]);

  // cache for the next offline start (debounced)
  useEffect(() => {
    if (!user || !loaded) return;
    const t = setTimeout(() => docCache.save(user.id, docs), 600);
    return () => clearTimeout(t);
  }, [docs, user, loaded]);

  useEffect(() => {
    if (user && loaded) wsCache.save(user.id, wsList);
  }, [wsList, user, loaded]);

  // ---- derived lists ----
  const documents: DocumentItem[] = useMemo(
    () => docs.map((d) => toItem(d, clock)).sort((a, b) => b.updatedAt - a.updatedAt),
    [docs, clock]
  );
  const trashItems: DocumentItem[] = useMemo(
    () => trashDocs.map((d) => toItem(d, clock)),
    [trashDocs, clock]
  );

  const workspaces: WorkspaceFolder[] = useMemo(
    () =>
      wsList.map((w) => ({
        ...w,
        count: docs.filter((d) => d.workspace === w.name).length,
      })),
    [wsList, docs]
  );

  const filteredDocuments = useMemo(() => {
    const source = inTrash ? trashItems : documents;
    return source.filter((doc) => {
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hit =
          doc.title.toLowerCase().includes(q) ||
          doc.content.toLowerCase().includes(q) ||
          (doc.tags || []).some((t) => t.toLowerCase().includes(q));
        if (!hit) return false;
      }
      if (inTrash) return true;
      if (selectedWorkspace) return doc.workspace === selectedWorkspace;
      if (currentTab === "notes") return doc.category === "note";
      if (currentTab === "code") return doc.category === "code";
      if (currentTab === "slides") return doc.category === "slides";
      if (currentTab === "sheets") return doc.category === "sheet";
      if (currentTab === "starred") return !!doc.starred;
      if (currentTab === "shared") return doc.role !== "owner";
      return true;
    });
  }, [documents, trashItems, inTrash, searchQuery, selectedWorkspace, currentTab]);

  const activeDocument = useMemo(() => {
    if (inTrash) return null;
    return (
      documents.find((d) => d.id === selectedDocId) ||
      (filteredDocuments.length > 0 ? filteredDocuments[0] : null)
    );
  }, [documents, selectedDocId, filteredDocuments, inTrash]);

  const activeId = activeDocument?.id ?? null;
  const editorKind = workspaceEditor(activeDocument);
  const anchoredState = anchoredPresence?.id === activeId ? anchoredPresence.state : undefined;
  const workspacePeers = useWorkspacePresence(user?.id ?? null, activeId, isOnline);
  useEffect(() => {
    openDocRef.current = activeId;
  });

  // ---- real-time document (Yjs + IndexedDB + WebSocket) ----
  const collab = useCollabDoc({
    docId: editorKind === "legacy" ? activeId : null,
    codeWorkspace: activeDocument?.category === "code",
    user,
    enabled: editorKind === "legacy" && !activeDocument?.pendingCreate,
    forcedOffline: sessionOffline,
    seed: activeDocument?.pendingCreate
      ? { title: activeDocument.title, tags: activeDocument.tags }
      : null,
    onDenied: () => {
      showToast("You no longer have access to this document");
      if (user && activeId) docCache.remove(user.id, activeId);
      setDocs((prev) => prev.filter((d) => d.id !== activeId));
    },
  });
  const refreshDocument = useCallback(async (id: string) => {
    const { doc } = await api.getDoc(id);
    setDocs(current => current.map(item => item.id === id ? doc : item));
  }, []);
  useEffect(() => {
    if (!activeId || !isOnline || collab.status !== "legacy-recovery") return;
    void refreshDocument(activeId).catch(() => {});
  }, [activeId, collab.status, isOnline, refreshDocument]);

  // activity + member list for the open document
  useEffect(() => {
    activityEpoch.current++;
    activityExhausted.current = false;
    activityLoadingEpoch.current = null;
    setActivityServer([]); setLocalEvents([]); setActivityHasMore(false); setActivityLoadingOlder(false);
  }, [activeId]);
  useEffect(() => {
    if (!activityDayStart) return;
    activityEpoch.current++;
    activityExhausted.current = false;
    activityLoadingEpoch.current = null;
    setActivityServer((current) => dailyTimeline(current, activityDayStart));
    setLocalEvents((current) => dailyTimeline(current, activityDayStart));
    setActivityHasMore(false); setActivityLoadingOlder(false);
    const updateClock = () => setClock(Date.now());
    const timer = setTimeout(updateClock, Math.max(1, activityDayStart + 86_400_000 - Date.now() + 25));
    window.addEventListener("focus", updateClock);
    const visibility = () => { if (document.visibilityState === "visible") updateClock(); };
    document.addEventListener("visibilitychange", visibility);
    return () => { clearTimeout(timer); window.removeEventListener("focus", updateClock); document.removeEventListener("visibilitychange", visibility); };
  }, [activityDayStart]);
  const refreshSide = useCallback(async () => {
    if (!activeId || !isOnline || activeDocument?.pendingCreate || !activityDayStart) {
      return;
    }
    const epoch = activityEpoch.current;
    try {
      const [a, c] = await Promise.all([api.activity(activeId), api.collaborators(activeId)]);
      if (epoch !== activityEpoch.current || openDocRef.current !== activeId) return;
      setActivityServer((current) => dailyTimeline(mergeActivity(current, a.activity), a.dayStart ?? activityDayStart));
      if (!a.hasMore) activityExhausted.current = true;
      setActivityHasMore(!!a.hasMore && !activityExhausted.current);
      setMembers(c.collaborators);
      const collaboratorCount = c.collaborators.filter((member) => member.role !== "owner").length;
      setDocs((prev) => prev.map((doc) => doc.id === activeId && doc.collaboratorCount !== collaboratorCount ? { ...doc, collaboratorCount } : doc));
    } catch {
      /* offline or no access: keep what we have */
    }
  }, [activeId, isOnline, activeDocument?.pendingCreate, activityDayStart]);

  const staggerSidePolling = activeDocument?.experimentalAuthority === true;
  useEffect(() => {
    setMembers([]);
    refreshSide();
    return pollWorkspace(refreshSide, 20_000, staggerSidePolling);
  }, [refreshSide, staggerSidePolling]);

  const loadOlderActivity = useCallback(async () => {
    if (!activeId || !isOnline || !activityHasMore || activityLoadingEpoch.current !== null) return;
    const oldest = activityServer.at(-1)?.id;
    if (oldest === undefined) return;
    const epoch = activityEpoch.current;
    activityLoadingEpoch.current = epoch; setActivityLoadingOlder(true);
    try {
      const result = await api.activity(activeId, oldest);
      if (epoch !== activityEpoch.current || openDocRef.current !== activeId) return;
      setActivityServer((current) => dailyTimeline(mergeActivity(current, result.activity), result.dayStart ?? activityDayStart));
      if (!result.hasMore) activityExhausted.current = true;
      setActivityHasMore(!!result.hasMore && !activityExhausted.current);
    } catch (err) {
      if (epoch === activityEpoch.current) showToast(err instanceof Error ? err.message : "Could not load older activity");
    } finally {
      if (activityLoadingEpoch.current === epoch) { activityLoadingEpoch.current = null; setActivityLoadingOlder(false); }
    }
  }, [activeId, isOnline, activityHasMore, activityServer, activityDayStart, showToast]);

  // log connectivity changes in the sync timeline + refresh once synced
  const prevStatus = useRef(collab.status);
  const lastSyncedDoc = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevStatus.current;
    prevStatus.current = collab.status;
    if (prev === collab.status || !collab.docId) return;
    if (collab.status === "offline" || collab.status === "connecting") lastSyncedDoc.current = null;
    if (collab.status === "offline" && prev !== "offline") {
      setLocalEvents((e) => [{ text: "You went offline", at: Date.now() }, ...e].slice(0, 5));
    } else if (collab.status === "synced" && prev !== "synced") {
      if (lastSyncedDoc.current === collab.docId) return;
      lastSyncedDoc.current = collab.docId;
      if (prev === "syncing") setLocalEvents((e) => [{ text: "You synced changes", at: Date.now() }, ...e].slice(0, 5));
      refreshSide();
    }
  }, [collab.status, collab.docId, refreshSide]);

  const activity = useMemo(
    () =>
      dailyTimeline([...localEvents, ...activityServer], activityDayStart)
        .map((a) => ({ who: a.text, time: relativeTime(a.at, clock) })),
    [localEvents, activityServer, clock, activityDayStart]
  );

  const activeDocId = activeDocument?.id;
  useEffect(() => {
    if (user && activeDocId && isOnline) return connectSessionChat(user.id, activeDocId);
  }, [user, activeDocId, isOnline]);
  useEffect(() => {
    if (!activeDocId) {
      setUnreadChatCount(0);
      return;
    }
    api
      .getChatUnread(activeDocId)
      .then((r) => setUnreadChatCount(r.unreadCount))
      .catch(() => {});
  }, [activeDocId]);

  useEffect(() => {
    if (!user) return;
    return onSessionChat(user.id, (ev) => {
      if (ev.type === "message" && ev.message?.userId !== user.id) {
        setUnreadChatCount((prev) => (rightPanelTab === "chat" && !collabCollapsed ? 0 : prev + 1));
      }
    });
  }, [user, rightPanelTab, collabCollapsed]);

  // ---- actions ----
  const handleCreateDocument = (category: DocCategory = "doc") => {
    if (!user) return;
    if (inTrash) setCurrentTab("all");
    const id = crypto.randomUUID();
    const workspace = selectedWorkspace || wsList[0]?.name || "";
    const NEW = {
      doc: { title: "Untitled Document", tag: "Draft", label: "document" },
      note: { title: "Untitled Quick Note", tag: "QuickNote", label: "note" },
      code: { title: "Untitled Code Workspace", tag: "Code", label: "code workspace" },
      slides: { title: "Untitled Presentation", tag: "Slides", label: "presentation" },
      sheet: { title: "Untitled Spreadsheet", tag: "Sheet", label: "spreadsheet" },
    }[category];
    const title = NEW.title;
    const newDoc: LocalDoc = {
      id,
      title,
      category,
      workspace,
      tags: [NEW.tag],
      content: "",
      wordCount: 0,
      updatedAt: Date.now(),
      deletedAt: null,
      starred: false,
      role: "owner",
      ownerName: user.name,
      collaboratorCount: 0,
      pendingCreate: true,
    };
    // queue first (survives a refresh), then try to reach the server right away
    pendingCreates.save(user.id, [...pendingCreates.load(user.id), { id, title, category, workspace }]);
    docCache.save(user.id, [newDoc, ...docCache.load(user.id)]);
    setDocs((prev) => [newDoc, ...prev]);
    setSelectedDocId(id);
    showToast(`Created new ${NEW.label}`);
    if (isOnline) flushPending();
  };

  /** Fields coming from the editor (local typing or remote CRDT changes). */
  const handleUpdateDocument = useCallback(
    (fields: Partial<DocumentItem>, opts?: { touch?: boolean }) => {
      const id = activeId;
      if (!id) return;
      const { lastEdited: _ignored, ...rest } = fields;
      void _ignored;
      const touch = opts?.touch !== false;
      setDocs((prev) =>
        prev.map((d) =>
          d.id === id ? ({ ...d, ...rest, updatedAt: touch ? Date.now() : d.updatedAt } as LocalDoc) : d
        )
      );
    },
    [activeId]
  );

  const needOnline = (what: string) => {
    if (isOnline) return true;
    showToast(`You're offline — ${what} needs a connection`);
    return false;
  };

  const handleToggleStar = async (docId: string) => {
    const doc = docs.find((d) => d.id === docId);
    if (!doc || !needOnline("starring")) return;
    if (doc.pendingCreate) return showToast("Still syncing this new document — try again in a moment");
    const next = !doc.starred;
    setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, starred: next } : d)));
    try {
      await api.patchDoc(docId, { starred: next });
      showToast(next ? "Added to Starred" : "Removed from Starred");
    } catch (e) {
      setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, starred: !next } : d)));
      showToast(e instanceof Error ? e.message : "Could not update");
    }
  };

  const handleDeleteDocument = async (docId: string) => {
    const doc = docs.find((d) => d.id === docId);
    if (!doc) return;
    if (doc.role !== "owner") return showToast("Only the owner can delete a document");
    if (doc.pendingCreate) {
      // never reached the server: just forget it
      if (user) pendingCreates.save(user.id, pendingCreates.load(user.id).filter((p) => p.id !== docId));
      setDocs((prev) => prev.filter((d) => d.id !== docId));
      return showToast("Document deleted");
    }
    if (!needOnline("deleting")) return;
    try {
      await api.trashDoc(docId);
      setDocs((prev) => prev.filter((d) => d.id !== docId));
      setTrashDocs((prev) => [{ ...doc, deletedAt: Date.now() }, ...prev]);
      if (selectedDocId === docId) setSelectedDocId("");
      showToast("Moved to Trash");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Could not delete");
    }
  };

  const handleRestoreDocument = async (docId: string) => {
    if (!needOnline("restoring")) return;
    try {
      const { doc } = await api.restoreDoc(docId);
      setTrashDocs((prev) => prev.filter((d) => d.id !== docId));
      setDocs((prev) => [doc, ...prev]);
      showToast("Document restored");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Could not restore");
    }
  };

  const handlePurgeDocument = async (docId: string) => {
    if (!needOnline("deleting")) return;
    if (!(await confirmDialog({ title: "Delete document forever?", description: "This document and its history will be permanently deleted. This cannot be undone.", confirmLabel: "Delete forever", danger: true }))) return;
    try {
      await api.purgeDoc(docId);
      setTrashDocs((prev) => prev.filter((d) => d.id !== docId));
      showToast("Document permanently deleted");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Could not delete");
    }
  };

  const handleNewWorkspace = () => {
    if (!needOnline("creating a workspace")) return;
    setShowCreateWorkspace(true);
  };

  const createWorkspace = async (name: string) => {
    if (!isOnline) throw new Error("You're offline. Connect to create a workspace.");
    const { workspace } = await api.createWorkspace(name);
    setWsList((prev) => [...prev, workspace]);
    setSelectedWorkspace(workspace.name);
    showToast("Workspace created");
  };

  const renameWorkspace = async (name: string) => {
    if (!renamingWorkspace || !user) return;
    if (!isOnline) throw new Error("You're offline. Connect to rename a workspace.");
    const result = await api.renameWorkspace(renamingWorkspace.id, name);
    setWsList((prev) => prev.map((item) => item.id === result.workspace.id ? result.workspace : item));
    if (result.documentsMoved) {
      const move = (items: LocalDoc[]) => items.map((doc) => doc.role === "owner" && doc.workspace === result.previousName ? { ...doc, workspace: result.workspace.name } : doc);
      setDocs(move);
      setTrashDocs(move);
      docCache.save(user.id, move(docCache.load(user.id)));
      pendingCreates.save(user.id, pendingCreates.load(user.id).map((doc) => doc.workspace === result.previousName ? { ...doc, workspace: result.workspace.name } : doc));
    }
    if (selectedWorkspace === result.previousName) setSelectedWorkspace(result.workspace.name);
    showToast("Workspace renamed");
  };

  const handleDeleteWorkspace = async (id: string) => {
    const workspace = wsList.find((item) => item.id === id);
    if (!workspace || deletingWorkspaceId || !needOnline("deleting a workspace")) return;
    if (!(await confirmDialog({
      title: "Delete workspace?",
      description: `Delete “${workspace.name}” from your workspaces? Its documents will be kept in All Documents.`,
      confirmLabel: "Delete workspace", danger: true,
    }))) return;
    setDeletingWorkspaceId(id);
    try {
      const result = await api.deleteWorkspace(id);
      setWsList((prev) => prev.filter((item) => item.id !== id));
      if (result.documentsUnassigned) {
        const unassign = (items: LocalDoc[]) => items.map((doc) => doc.role === "owner" && doc.workspace === result.name ? { ...doc, workspace: "" } : doc);
        setDocs(unassign);
        setTrashDocs(unassign);
        if (user) pendingCreates.save(user.id, pendingCreates.load(user.id).map((doc) => doc.workspace === result.name ? { ...doc, workspace: "" } : doc));
        if (selectedWorkspace === result.name) {
          setSelectedWorkspace("");
          setCurrentTab("all");
        }
      }
      showToast("Workspace deleted. Your documents are kept.");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not delete the workspace");
    } finally {
      setDeletingWorkspaceId(null);
    }
  };

  const activeFilterTitle = useMemo(() => {
    if (inTrash) return "Trash";
    if (selectedWorkspace) return selectedWorkspace;
    if (currentTab === "notes") return "Quick Notes";
    if (currentTab === "code") return "Code Workspaces";
    if (currentTab === "slides") return "Presentations";
    if (currentTab === "sheets") return "Spreadsheets";
    if (currentTab === "starred") return "Starred Documents";
    if (currentTab === "shared") return "Shared with me";
    if (currentTab === "recent") return "Recent Documents";
    return "All Documents";
  }, [selectedWorkspace, currentTab, inTrash]);

  if (!ready || !user) {
    return <div className={`h-dvh w-full ${isLight ? "bg-[#FAF8F5]" : "bg-[#101110]"}`} />;
  }

  return (
    <div
      className={`workspace-app h-dvh w-full overflow-hidden flex flex-col select-none transition-colors duration-200 ${
        isLight ? "bg-[#FAF8F5] text-[#1E1F1D]" : "bg-[#101110] text-[#F1EBDD]"
      }`}
    >
      <Toast message={toastMessage} />
      {dialog}
      {showCreateWorkspace && (
        <CreateWorkspaceDialog
          isLight={isLight}
          isOnline={isOnline}
          onCreate={createWorkspace}
          onClose={() => setShowCreateWorkspace(false)}
        />
      )}
      {renamingWorkspace && (
        <CreateWorkspaceDialog
          key={renamingWorkspace.id}
          isLight={isLight}
          isOnline={isOnline}
          initialName={renamingWorkspace.name}
          onCreate={renameWorkspace}
          onClose={() => setRenamingWorkspace(null)}
        />
      )}

      {sessionOffline && (
        <div
          role="status"
          data-testid="offline-session-banner"
          className={`shrink-0 px-4 py-1.5 text-center text-[12px] font-medium ${
            isLight ? "bg-amber-100 text-amber-900" : "bg-amber-900/40 text-amber-200"
          }`}
        >
          {sessionState === "expired" ? <>
            Session expired. Changes stay on this device until you sign in again.{" "}
            <button className="underline" onClick={() => router.push("/login?expired=1")}>Sign in to sync</button>
          </> : "Offline - showing documents saved on this device. Your session will be verified when the server is reachable."}
        </div>
      )}

      <header className={`flex min-h-14 shrink-0 items-center justify-between gap-2 border-b px-2 xl:hidden ${isLight ? "border-black/10 bg-white" : "border-white/10 bg-[#171816]"}`}>
        <div className="flex items-center gap-1">
          <button aria-label="Open workspace navigation" aria-expanded={compactPanel === "navigation"} onClick={() => setCompactPanel("navigation")} className="grid h-11 w-11 place-items-center rounded-xl hover:bg-[#B86B3C]/10"><Menu className="h-5 w-5" /></button>
          <CoherenceLogo size="sm" />
        </div>
        <div className="flex items-center gap-1">
          <button aria-label="Open documents" aria-expanded={compactPanel === "documents"} onClick={() => setCompactPanel("documents")} className="grid h-11 w-11 place-items-center rounded-xl hover:bg-[#B86B3C]/10"><Files className="h-5 w-5" /></button>
          <button aria-label="Open people and chat" aria-expanded={compactPanel === "people"} onClick={() => setCompactPanel("people")} className="relative grid h-11 w-11 place-items-center rounded-xl hover:bg-[#B86B3C]/10"><Users className="h-5 w-5" />{unreadChatCount > 0 && <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-[#B86B3C]" />}</button>
          <Link href="/profile" aria-label="Profile & Settings" className="grid h-11 w-11 place-items-center"><UserAvatar name={user.name} avatar={user.avatar} size={28} /></Link>
        </div>
      </header>
      <div className="flex-1 min-h-0 min-w-0 flex overflow-hidden">
        <WorkspacePanel label="Workspace navigation" open={compactPanel === "navigation"} compact={compact} isLight={isLight} onClose={() => setCompactPanel(null)}>
        <WorkspaceSidebar
          currentTab={currentTab}
          onTabChange={(tab) => { setCurrentTab(tab); if (compact) setCompactPanel("documents"); }}
          workspaces={workspaces}
          selectedWorkspace={selectedWorkspace}
          onSelectWorkspace={(name) => { setSelectedWorkspace(name); if (compact) setCompactPanel("documents"); }}
          onNewDoc={(kind) => { handleCreateDocument(kind); setCompactPanel(null); }}
          onNewWorkspace={() => { setCompactPanel(null); handleNewWorkspace(); }}
          onRenameWorkspace={(id) => {
            if (deletingWorkspaceId || !needOnline("renaming a workspace")) return;
            const workspace = wsList.find((item) => item.id === id);
            if (workspace) { setCompactPanel(null); setRenamingWorkspace(workspace); }
          }}
          onDeleteWorkspace={(id) => { setCompactPanel(null); void handleDeleteWorkspace(id); }}
          deletingWorkspaceId={deletingWorkspaceId}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          isOnline={isOnline}
          collapsed={compact ? false : sidebarCollapsed}
          onToggleCollapse={() => compact ? setCompactPanel(null) : setSidebarCollapsed(!sidebarCollapsed)}
          isLight={isLight}
          userName={user.name}
          userEmail={user.email}
          userAvatar={user.avatar}
        />
        </WorkspacePanel>
        <WorkspacePanel label="Documents" open={compactPanel === "documents"} compact={compact} isLight={isLight} onClose={() => setCompactPanel(null)}>
        <DocumentBrowser
          documents={filteredDocuments}
          selectedDocId={activeDocument?.id || ""}
          onSelectDoc={(id) => { setSelectedDocId(id); setCompactPanel(null); }}
          onNewDoc={(kind) => { handleCreateDocument(kind); setCompactPanel(null); }}
          onToggleStar={handleToggleStar}
          onDeleteDoc={handleDeleteDocument}
          activeFilterTitle={activeFilterTitle}
          isLight={isLight}
          trashMode={inTrash}
          onRestoreDoc={handleRestoreDocument}
          onPurgeDoc={handlePurgeDocument}
          loading={!loaded}
          collapsed={compact ? false : listCollapsed}
          onToggleCollapse={() => compact ? setCompactPanel(null) : setListCollapsed(!listCollapsed)}
          width={listWidth}
          maxWidth={compact ? undefined : `calc(100vw - ${sidebarCollapsed ? 68 : 280}px - ${collabCollapsed ? 48 : 260}px - 400px)`}
        />
        </WorkspacePanel>
        {!listCollapsed && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize document list"
            onPointerDown={startResize}
            onDoubleClick={() => setListWidth(300)}
            title="Drag to resize · double-click to reset"
            className="hidden xl:block w-[5px] -ml-[3px] -mr-[2px] z-10 shrink-0 cursor-col-resize hover:bg-[#B86B3C]/40 active:bg-[#B86B3C]/60 transition-colors"
          />
        )}

        <div className="flex min-h-0 min-w-0 flex-1" inert={compact && compactPanel !== null}>
        <DocumentEditor
          key={activeId}
          document={activeDocument}
          onUpdateDocument={handleUpdateDocument}
          onTriggerToast={showToast}
          isOnline={isOnline}
          isLight={isLight}
          collabCollapsed={collabCollapsed}
          onToggleCollab={() => setCollabCollapsed(!collabCollapsed)}
          focusMode={focusMode}
          onToggleFocus={toggleFocus}
          collab={collab}
          currentUserId={user.id}
          currentUserName={user.name}
          emptyMessage={
            inTrash
              ? "Documents in Trash can't be opened. Restore one to keep working on it."
              : "Select an existing document or create a new one."
          }
          onMembersChanged={refreshSide}
          forcedOffline={sessionOffline}
          onFormatChanged={refreshDocument}
          onAnchoredState={(id, state) => setAnchoredPresence({ id, state })}
          onAnchoredTyping={handler => { anchoredTyping.current = handler; }}
        />
        </div>
        <WorkspacePanel label="People & chat" side="right" open={compactPanel === "people"} compact={compact} isLight={isLight} onClose={() => setCompactPanel(null)}>
        <DocumentMetaPanel
          isOnline={isOnline}
          isLight={isLight}
          collapsed={compact ? false : collabCollapsed}
          onToggleCollapse={() => compact ? setCompactPanel(null) : setCollabCollapsed(!collabCollapsed)}
          status={editorKind === "anchored" ? anchoredState?.connected ? "synced" : "offline" : collab.status}
          peers={editorKind === "anchored" ? anchoredState?.peers ?? [] : collab.peers}
          workspacePeers={workspacePeers}
          members={members}
          currentUserId={user.id}
          currentUserName={user.name}
          currentUserAvatar={user.avatar}
          activity={activity}
          activityHasMore={activityHasMore}
          activityLoadingOlder={activityLoadingOlder}
          onLoadOlderActivity={loadOlderActivity}
          docId={activeDocument?.id}
          role={activeDocument?.role}
          provider={collab.provider}
          setTyping={editorKind === "anchored" ? (value => anchoredTyping.current(value)) : collab.setTyping}
          unreadCount={unreadChatCount}
          activeTab={rightPanelTab}
          onTabChange={setRightPanelTab}
          onUnreadChanged={setUnreadChatCount}
        />
        </WorkspacePanel>
      </div>
    </div>
  );
}
