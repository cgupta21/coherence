"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import type { SyncProvider, SyncSnapshot, SyncStatus } from "./SyncProvider";
import { bindCollaborationSession, type Core } from "./collaborationSession";
import { CODE_FORMAT } from "../../../../server/src/codeWorkspace";
import { WS_URL } from "@/lib/config";
import type { User } from "@/lib/api";
import { trackDocumentPresence } from "./presence";
import { documentDatabaseName, migrateOwnedDraft } from "@/lib/offlineDrafts";
import { accountStoragePaused } from "@/lib/offlineStore";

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
  codeWorkspace?: boolean;
  /** false while the document only exists locally and has not been created on the server yet */
  enabled: boolean;
  forcedOffline: boolean;
  /** brand-new offline document: seed its title/tags locally */
  seed?: { title: string; tags: string[] } | null;
  onDenied?: () => void;
}): CollabState {
  const { docId, user, codeWorkspace, enabled, forcedOffline, seed } = opts;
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
    if (!docId || !userId || accountStoragePaused(userId)) return;
    return bindCollaborationSession({ docId, userId, codeWorkspace,
      userName: userNameRef.current, userAvatar: userAvatarRef.current, color: colorFor(userId),
      forcedOffline: forcedRef.current, seed: seedRef.current, onDeniedRef,
      setCore, setLocalLoaded, setHasState, setDenied });
  }, [docId, userId, codeWorkspace]);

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
    if (!forcedOffline && enabled && localLoaded) core?.provider.resumeAfterAuthentication();
  }, [core, forcedOffline, enabled, localLoaded]);

  const provider = core?.provider ?? null;
  // Stable activity callbacks must not anchor old render scopes/providers through
  // a parent's memoized callbacks. Only this ref follows the current live session.
  const providerRef = useRef<SyncProvider | null>(null);
  useEffect(() => {
    providerRef.current = provider;
    return () => { if (providerRef.current === provider) providerRef.current = null; };
  }, [provider]);
  useEffect(() => provider ? trackDocumentPresence(provider.awareness) : undefined, [provider]);
  const subscribe = useCallback((cb: () => void) => (provider ? provider.subscribe(cb) : EMPTY()), [provider]);
  const snapshot = useSyncExternalStore(
    subscribe,
    () => provider?.getSnapshot() ?? OFFLINE_SNAPSHOT,
    () => OFFLINE_SNAPSHOT
  );

  const editTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markEditing = useCallback(() => {
    const provider = providerRef.current;
    if (!provider) return;
    provider.awareness.setLocalStateField("editing", true);
    if (editTimer.current) clearTimeout(editTimer.current);
    editTimer.current = setTimeout(() => {
      provider.awareness.setLocalStateField("editing", false);
    }, 2500);
  }, []);

  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setTyping = useCallback(
    (isTyping: boolean) => {
      const provider = providerRef.current;
      if (!provider) return;
      provider.awareness.setLocalStateField("typing", isTyping);
      if (typingTimer.current) clearTimeout(typingTimer.current);
      if (isTyping) {
        typingTimer.current = setTimeout(() => {
          provider.awareness.setLocalStateField("typing", false);
        }, 3000);
      }
    },
    []
  );

  const valid = !!core && core.docId === docId && core.userId === userId;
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
