import type { ApiDoc, User } from "./api";
import type { DocCategory } from "@/types/workspace";
import { ownedDraftDatabases } from "./offlineDrafts";

/** Small localStorage-backed cache so the document list is available offline. */

const key = (userId: string, name: string) => `coherence_${name}_${userId}`;
export const chatCachePrefix = (userId: string) => `coherence_chat_v2:${encodeURIComponent(userId)}:`;
export const commandOutboxPrefix = (userId: string) => `coherence_command_outbox_v1:${encodeURIComponent(userId)}:`;

function read<T>(k: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(k);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(k: string, v: unknown) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* quota exceeded — the cache is best-effort */
  }
}

const WIPE_EVENT = "coherence-offline-wipe";
const wipeKey = (account: string) => key(account, "wipe_v2");
export function accountStorageState(account: string): string {
  try { return localStorage.getItem(wipeKey(account)) ?? ""; }
  catch { return ""; }
}
export const accountStoragePaused = (account: string) => accountStorageState(account).startsWith("pending:");
export function watchAccountStorage(account: string, change: () => void) {
  const notify = (event: Event) => {
    if (event.type === "storage" && (event as StorageEvent).key !== wipeKey(account)) return;
    change();
  };
  window.addEventListener(WIPE_EVENT, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(WIPE_EVENT, notify);
    window.removeEventListener("storage", notify);
  };
}

export interface LocalDoc extends ApiDoc {
  /** created while offline; the server has not seen it yet */
  pendingCreate?: boolean;
}

export const docCache = {
  load: (userId: string) => read<LocalDoc[]>(key(userId, "docs"), []),
  save: (userId: string, docs: LocalDoc[]) =>
    !accountStoragePaused(userId) && write(
      key(userId, "docs"),
      // keep only a preview of content: the full text lives in IndexedDB (Yjs)
      docs.map((d) => ({ ...d, content: d.content.slice(0, 2000) }))
    ),
  remove: (userId: string, docId: string) => {
    const name = key(userId, "docs");
    write(name, read<LocalDoc[]>(name, []).filter((doc) => doc.id !== docId));
  },
};

export const wsCache = {
  load: (userId: string) =>
    read<{ id: string; name: string; color: string }[]>(key(userId, "workspaces"), []),
  save: (userId: string, v: { id: string; name: string; color: string }[]) =>
    !accountStoragePaused(userId) && write(key(userId, "workspaces"), v),
};

export interface PendingCreate {
  id: string;
  title: string;
  category: DocCategory;
  workspace: string;
}
export const pendingCreates = {
  load: (userId: string) => read<PendingCreate[]>(key(userId, "pending"), []),
  save: (userId: string, v: PendingCreate[]) => !accountStoragePaused(userId) && write(key(userId, "pending"), v),
};

/**
 * The last server-validated identity, kept so the app can reopen offline.
 *
 * This is a NON-SECRET display profile (id, name, email, small avatar). It is never a credential:
 * requests are authenticated only by the HttpOnly session cookie, and a profile restored from
 * here is treated as "offline identity" until the server validates the real session again.
 */
export interface StoredIdentity {
  v: 1;
  id: string;
  name: string;
  email: string;
  avatar?: string | null;
  savedAt: number;
}
const IDENTITY_KEY = "coherence_identity";
const LOGOUT_PENDING_KEY = "coherence_logout_pending";
const MAX_AVATAR_CHARS = 2048; // keeps big data: URLs out of the identity record

export const identityStore = {
  key: IDENTITY_KEY,
  load(): StoredIdentity | null {
    const v = read<Partial<StoredIdentity> | null>(IDENTITY_KEY, null);
    if (!v || v.v !== 1 || typeof v.id !== "string" || !v.id || typeof v.name !== "string" || typeof v.email !== "string") {
      return null;
    }
    return { v: 1, id: v.id, name: v.name, email: v.email, avatar: typeof v.avatar === "string" ? v.avatar : null, savedAt: Number(v.savedAt) || 0 };
  },
  save(u: Pick<User, "id" | "name" | "email" | "avatar">) {
    const avatar = typeof u.avatar === "string" && u.avatar.length <= MAX_AVATAR_CHARS ? u.avatar : null;
    write(IDENTITY_KEY, { v: 1, id: u.id, name: u.name, email: u.email, avatar, savedAt: Date.now() } satisfies StoredIdentity);
  },
  clear() {
    try {
      localStorage.removeItem(IDENTITY_KEY);
    } catch {
      /* ignore */
    }
  },
  /** Build a display-only User from the stored identity. */
  toUser(i: StoredIdentity): User {
    return { id: i.id, name: i.name, email: i.email, avatar: i.avatar ?? null, bio: "", organization: "", location: "" };
  },
};

/** A logout that could not reach the server (offline) is finished when connectivity returns. */
export const logoutPending = {
  key: LOGOUT_PENDING_KEY,
  get: () => read<boolean>(LOGOUT_PENDING_KEY, false) === true,
  set: () => write(LOGOUT_PENDING_KEY, true),
  clear: () => {
    try {
      localStorage.removeItem(LOGOUT_PENDING_KEY);
    } catch {
      /* ignore */
    }
  },
};

export function clearTabChat(account: string) {
  const prefix = chatCachePrefix(account);
  Object.keys(sessionStorage).filter((name) => name.startsWith(prefix)).forEach((name) => sessionStorage.removeItem(name));
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    // An open tab can delay deletion. Only onsuccess confirms completion.
  });
}

export type WipeResult = "cleared" | "incomplete";

const DELETED_ACCOUNT_PREFIX = "coherence-deleted-cleanup:";
export async function wipeDeletedAccount(account: string): Promise<WipeResult> {
  const marker = DELETED_ACCOUNT_PREFIX + account;
  try { localStorage.setItem(marker, "1"); } catch { /* cleanup can still be attempted */ }
  const result = await wipeLocalData(account);
  if (result === "cleared") {
    try { localStorage.removeItem(marker); } catch { /* harmless retry on reload */ }
  }
  return result;
}

export async function retryDeletedAccountCleanup(): Promise<void> {
  try {
    const pending = Object.keys(localStorage).filter(name => name.startsWith(DELETED_ACCOUNT_PREFIX));
    await Promise.all(pending.map(name => wipeDeletedAccount(name.slice(DELETED_ACCOUNT_PREFIX.length))));
  } catch { /* browser storage is unavailable */ }
}

export async function wipeLocalData(account: string, waitMs = 3500): Promise<WipeResult> {
  const pending = "pending:" + crypto.randomUUID();
  const keyName = wipeKey(account);
  try {
    localStorage.setItem(keyName, pending);
    window.dispatchEvent(new Event(WIPE_EVENT));
  } catch { return "incomplete"; }
  const finish = async (): Promise<WipeResult> => {
    try {
      clearTabChat(account);
      const names = await ownedDraftDatabases(account);
      const oldCaches = typeof caches === "undefined" ? [] : (await caches.keys())
        .filter((name) => /^coherence-(?:pages|static)-v[12]$/.test(name));
      await Promise.all([
        ...names.map(deleteDatabase),
        ...oldCaches.map((name) => caches.delete(name)),
      ]);
      if (localStorage.getItem(keyName) !== pending) return "incomplete";
      for (const name of ["docs", "workspaces", "pending"]) localStorage.removeItem(key(account, name));
      for (const name of Object.keys(localStorage)) {
        if (name.startsWith(commandOutboxPrefix(account))) localStorage.removeItem(name);
      }
      localStorage.setItem(keyName, "cleared:" + pending.slice(8));
      window.dispatchEvent(new Event(WIPE_EVENT));
      return "cleared";
    } catch { return "incomplete"; }
  };
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      finish(),
      new Promise<WipeResult>((resolve) => { timeout = setTimeout(() => resolve("incomplete"), waitMs); }),
    ]);
  } finally { clearTimeout(timeout); }
}
