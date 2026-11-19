"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { SyncProvider, type SyncSnapshot, type SyncStatus } from "./SyncProvider";
import { WS_URL } from "@/lib/config";
import { ApiError, api, type User } from "@/lib/api";
import { trackDocumentPresence } from "./presence";

export interface Peer {
  clientId: number;
  userId: string;
  name: string;
  avatar?: string | null;
  color: string;
  editing: boolean;
  away?: boolean;
  /** path of the file this person has open (code workspaces) */
  file?: string;
  typing?: boolean;
  /** slide ID (slides editor) */
  slide?: string;
  /** element ID currently selected (slides editor) */
  selected?: string | null;
  /** element ID currently being edited (slides editor) */
  editingElement?: string | null;
  /** full selection range (sheet editor) */
  sheetRange?: { sheetId: string; r1: number; c1: number; r2: number; c2: number } | null;
  /** active cell (sheet editor) */
  sheetActive?: { sheetId: string; r: number; c: number } | null;
  /** in-progress cell edit (sheet editor) */
  sheetEditing?: { sheetId: string; r: number; c: number; value: string } | null;
}

export const colorFor = (id: string) => {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  // A six-color palette repeated frequently with ten collaborators. Hash across RGB
  // values while keeping colors bright enough for carets in both themes.
  return "#" + [80 + h % 130, 80 + (h >>> 8) % 130, 80 + (h >>> 16) % 130]
    .map((channel) => channel.toString(16).padStart(2, "0")).join("");
};

interface Core {
  docId: string;
  ydoc: Y.Doc;
  provider: SyncProvider;
  persistence: IndexeddbPersistence;
}

export interface CollabState {
  docId: string | null;
  ydoc: Y.Doc | null;
  provider: SyncProvider | null;
  meta: Y.Map<unknown> | null;
  status: SyncStatus;
  /** edits made while disconnected that the server has not seen yet */
  pendingLocal: boolean;
  peers: Peer[];
  /** this device already holds the document (from IndexedDB or the server) */
  hasState: boolean;
  /** IndexedDB has finished loading */
  localLoaded: boolean;
  denied: boolean;
  markEditing: () => void;
  setTyping: (isTyping: boolean) => void;
}

const EMPTY = () => () => {};
const OFFLINE_SNAPSHOT: SyncSnapshot = { status: "offline", pendingLocal: false, awarenessStates: [] };

export function useCollabDoc(opts: {
  docId: string | null;
  user: User | null;
  /** false while the document only exists locally and has not been created on the server yet */
  enabled: boolean;
  forcedOffline: boolean;
  /** brand-new offline document: seed its title/tags locally */
  seed?: { title: string; tags: string[] } | null;
  onDenied?: () => void;
}): CollabState {
  const { docId, user, enabled, forcedOffline, seed } = opts;
  const [core, setCore] = useState<Core | null>(null);
  const [localLoaded, setLocalLoaded] = useState(false);
  const [denied, setDenied] = useState(false);
  const [hasState, setHasState] = useState(false);

  const onDeniedRef = useRef(opts.onDenied);
  const seedRef = useRef(seed);
  const forcedRef = useRef(forcedOffline);
  const userNameRef = useRef(user?.name ?? "");
  const userAvatarRef = useRef(user?.avatar ?? null);
  useEffect(() => {
    onDeniedRef.current = opts.onDenied;
    seedRef.current = seed;
    forcedRef.current = forcedOffline;
    userNameRef.current = user?.name ?? "";
    userAvatarRef.current = user?.avatar ?? null;
  });

  const userId = user?.id ?? null;
  const userName = user?.name ?? "";
  const userAvatar = user?.avatar ?? null;

  // (re)create the CRDT + persistence + provider whenever the open document changes
  useEffect(() => {
    if (!docId || !userId) return;
    const ydoc = new Y.Doc();
    const persistence = new IndexeddbPersistence(`coherence-doc-${docId}`, ydoc);
    const provider = new SyncProvider(ydoc, {
      getUrl: async () => {
        try {
          const { ticket } = await api.getWsTicket(docId);
          return `${WS_URL}?doc=${encodeURIComponent(docId)}&ticket=${encodeURIComponent(ticket)}`;
        } catch {
          return `${WS_URL}?doc=${encodeURIComponent(docId)}`;
        }
      },
      onAccessProblem: async () => {
        if (!navigator.onLine) return;
        try {
          await api.getDoc(docId);
        } catch (e) {
          if (e instanceof ApiError && (e.status === 404 || e.status === 403 || e.status === 401)) {
            setDenied(true);
            onDeniedRef.current?.();
          }
        }
      },
    });
    provider.awareness.setLocalStateField("user", {
      id: userId,
      name: userNameRef.current,
      avatar: userAvatarRef.current,
      color: colorFor(userId),
      colorLight: colorFor(userId) + "44", // selection highlight in the code editor
    });
    provider.setForcedOffline(forcedRef.current);

    let cancelled = false;
    const meta = ydoc.getMap("meta");
    const onMeta = () => setHasState(meta.has("title"));
    meta.observe(onMeta);

    // Read the seed now: by the time IndexedDB has loaded, the server may already have confirmed the new document
    // (and the page stops passing a seed), but this device still needs its starting title/tags.
    const s = seedRef.current;
    persistence.whenSynced.then(() => {
      if (cancelled) return;
      if (s && !meta.has("title")) {
        ydoc.transact(() => {
          meta.set("title", s.title);
          meta.set("tags", s.tags);
        });
      }
      setLocalLoaded(true);
    });

    setCore({ docId, ydoc, provider, persistence });
    setDenied(false);

    return () => {
      cancelled = true;
      meta.unobserve(onMeta);
      provider.destroy();
      persistence.destroy();
      ydoc.destroy();
      setCore(null);
      setLocalLoaded(false);
      setHasState(false);
    };
  }, [docId, userId]);

  useEffect(() => {
    if (!core) return;
    const current = core.provider.awareness.getLocalState()?.user;
    core.provider.awareness.setLocalStateField("user", { ...current, name: userName, avatar: userAvatar });
  }, [core, userName, userAvatar]);

  // Hydrate local edits before opening the socket or exposing an editable document.
  useEffect(() => {
    if (core && enabled && localLoaded) core.provider.connect();
    else core?.provider.disconnect();
  }, [core, enabled, localLoaded]);

  useEffect(() => {
    core?.provider.setForcedOffline(forcedOffline);
  }, [core, forcedOffline]);

  const provider = core?.provider ?? null;
  useEffect(() => provider ? trackDocumentPresence(provider.awareness) : undefined, [provider]);
  const subscribe = useCallback((cb: () => void) => (provider ? provider.subscribe(cb) : EMPTY()), [provider]);
  const snapshot = useSyncExternalStore(
    subscribe,
    () => provider?.getSnapshot() ?? OFFLINE_SNAPSHOT,
    () => OFFLINE_SNAPSHOT
  );

  const editTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markEditing = useCallback(() => {
    if (!provider) return;
    provider.awareness.setLocalStateField("editing", true);
    if (editTimer.current) clearTimeout(editTimer.current);
    editTimer.current = setTimeout(() => {
      provider.awareness.setLocalStateField("editing", false);
    }, 2500);
  }, [provider]);

  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setTyping = useCallback(
    (isTyping: boolean) => {
      if (!provider) return;
      provider.awareness.setLocalStateField("typing", isTyping);
      if (typingTimer.current) clearTimeout(typingTimer.current);
      if (isTyping) {
        typingTimer.current = setTimeout(() => {
          provider.awareness.setLocalStateField("typing", false);
        }, 3000);
      }
    },
    [provider]
  );

  const valid = !!core && core.docId === docId;
  useEffect(() => () => {
    if (editTimer.current) clearTimeout(editTimer.current);
    if (typingTimer.current) clearTimeout(typingTimer.current);
  }, [provider]);
  // Derive peers from the notified snapshot, not from mutable awareness state.
  // React Compiler can safely reuse this list only while the snapshot is unchanged.
  const peers: Peer[] = [];
  if (valid && provider) {
    snapshot.awarenessStates.forEach(([clientId, state]) => {
      if (clientId === core!.ydoc.clientID) return;
      const raw = state as Record<string, unknown>;
      const u = (raw.user as { id?: string; name?: string; color?: string; avatar?: string | null } | undefined) ?? (raw.id ? (raw as { id?: string; name?: string; color?: string; avatar?: string | null }) : undefined);
      const peerUserId = String(u?.id ?? raw.userId ?? "").trim();
      const peerName = String(u?.name ?? raw.name ?? "").trim() || "Collaborator";
      const peerColor = String(u?.color ?? raw.color ?? "").trim() || colorFor(peerUserId || String(clientId));
      peers.push({
        clientId,
        userId: peerUserId,
        name: peerName,
        avatar: typeof u?.avatar === "string" || u?.avatar === null ? u.avatar : undefined,
        color: peerColor,
        editing: !raw.away && !!raw.editing,
        away: !!raw.away,
        file: typeof raw.file === "string" ? raw.file : undefined,
        typing: !raw.away && !!raw.typing,
        slide: typeof raw.slide === "string" ? raw.slide : undefined,
        selected: typeof raw.selected === "string" ? raw.selected : null,
        editingElement: typeof raw.editing === "string" ? raw.editing : null,
        sheetRange: (raw.sheetRange as Peer["sheetRange"]) ?? null,
        sheetActive: (raw.sheetActive as Peer["sheetActive"]) ?? null,
        sheetEditing: (raw.sheetEditing as Peer["sheetEditing"]) ?? null,
      });
    });
  }

  return {
    docId: valid ? core!.docId : null,
    ydoc: valid ? core!.ydoc : null,
    provider: valid ? core!.provider : null,
    meta: valid ? core!.ydoc.getMap("meta") : null,
    status: valid ? snapshot.status : "offline",
    pendingLocal: valid ? snapshot.pendingLocal : false,
    peers,
    hasState: valid && hasState,
    localLoaded: valid && localLoaded,
    denied,
    markEditing,
    setTyping,
  };
}
