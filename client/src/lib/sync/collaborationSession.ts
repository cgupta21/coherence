import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { AuthenticationRequired, CollaborationAccessDenied, IncompatibleCodeWorkspace, LegacyDraftRequiresRecovery, SyncProvider } from "./SyncProvider";
import { CODE_FORMAT } from "../../../../server/src/codeWorkspace";
import { WS_URL } from "@/lib/config";
import { ApiError, api, reportSessionExpired } from "@/lib/api";
import { documentDatabaseName, migrateOwnedDraft } from "@/lib/offlineDrafts";
import { accountStoragePaused, watchAccountStorage } from "@/lib/offlineStore";

export interface Core {
  docId: string;
  userId: string;
  ydoc: Y.Doc;
  provider: SyncProvider;
  persistence: IndexeddbPersistence;
}

async function collaborationUrl(docId: string, codeWorkspace?: boolean) {
  let response: Awaited<ReturnType<typeof api.getWsTicket>>;
  // The provider checks the connection generation before handling a ticket 401.
  try { response = await api.getWsTicket(docId, { skipUnauthorizedHandler: true }); }
  catch (error) {
    if (error instanceof ApiError && error.status === 409 && error.code === "legacy-migrated") throw new LegacyDraftRequiresRecovery();
    if (error instanceof ApiError && error.status === 401) throw new AuthenticationRequired();
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) throw new CollaborationAccessDenied();
    throw error;
  }
  if (codeWorkspace && response.codeFormat !== CODE_FORMAT) throw new IncompatibleCodeWorkspace();
  return `${WS_URL}?doc=${encodeURIComponent(docId)}&ticket=${encodeURIComponent(response.ticket)}${codeWorkspace ? `&codeFormat=${CODE_FORMAT}` : ""}`;
}

/** Keep resource callbacks outside the hook render scope. Otherwise a live provider's
 * closures can retain the prior render's provider, chaining every disposed session.
 * Freeze the factory identity at module initialization: production minification must
 * not relocate its function expression into the hook's render/effect scope. */
export const bindCollaborationSession = Object.freeze(function bindCollaborationSession({ docId, userId, codeWorkspace, userName, userAvatar, color,
  forcedOffline, seed, onDeniedRef, setCore, setLocalLoaded, setHasState, setDenied }: {
  docId: string; userId: string; codeWorkspace?: boolean; userName: string;
  userAvatar: string | null; color: string; forcedOffline: boolean;
  seed?: { title: string; tags: string[] } | null;
  onDeniedRef: { current: (() => void) | undefined };
  setCore: (core: Core | null) => void; setLocalLoaded: (loaded: boolean) => void;
  setHasState: (hasState: boolean) => void; setDenied: (denied: boolean) => void;
}) {
  const ydoc = new Y.Doc();
  const migration = new AbortController();
  const provider = new SyncProvider(ydoc, {
    getUrl: () => collaborationUrl(docId, codeWorkspace),
    onAuthenticationRequired: reportSessionExpired,
    onAccessProblem: async () => {
      if (!navigator.onLine) return;
      try {
        await api.getDoc(docId, { skipUnauthorizedHandler: true });
      } catch (e) {
        if (migration.signal.aborted) return;
        if (e instanceof ApiError && e.status === 401) { reportSessionExpired(); return; }
        if (e instanceof ApiError && (e.status === 404 || e.status === 403)) {
          setDenied(true);
          onDeniedRef.current?.();
        }
      }
    },
  });
  provider.awareness.setLocalStateField("user", {
    id: userId,
    name: userName,
    avatar: userAvatar,
    color,
    colorLight: color + "44", // selection highlight in the code editor
  });
  provider.setForcedOffline(forcedOffline);

  let cancelled = false;
  let persistence: IndexeddbPersistence | undefined;
  const meta = ydoc.getMap("meta");
  const onMeta = () => setHasState(meta.has("title"));
  meta.observe(onMeta);

  // Read the seed now: by the time IndexedDB has loaded, the server may already have confirmed the new document
  // (and the page stops passing a seed), but this device still needs its starting title/tags.
  const s = seed;
  const onLocalSynced = () => {
    persistence?.off("synced", onLocalSynced);
    if (cancelled) return;
    if (s && !meta.has("title")) {
      ydoc.transact(() => {
        meta.set("title", s.title);
        meta.set("tags", s.tags);
      });
    }
    setLocalLoaded(true);
  };
  const initialize = async () => {
    // No content from an unscoped database enters this Y.Doc without trusted provenance.
    await migrateOwnedDraft(userId, docId, migration.signal).catch((error) => console.warn("Local draft recovery did not complete", error));
    if (cancelled || accountStoragePaused(userId)) return;
    persistence = new IndexeddbPersistence(documentDatabaseName(userId, docId), ydoc);
    setCore({ docId, userId, ydoc, provider, persistence });
    persistence.on("synced", onLocalSynced);
  };
  void initialize();
  setDenied(false);

  const dispose = () => {
    if (cancelled) return;
    cancelled = true;
    migration.abort();
    meta.unobserve(onMeta);
    provider.destroy();
    if (persistence) {
      persistence.off("synced", onLocalSynced);
      void persistence.destroy().catch(() => {});
      persistence = undefined;
    }
    ydoc.destroy();
    setCore(null);
    setLocalLoaded(false);
    setHasState(false);
  };
  const unwatch = watchAccountStorage(userId, () => { if (accountStoragePaused(userId)) dispose(); });
  return () => { unwatch(); dispose(); };
});
