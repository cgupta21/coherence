import type { ApiDoc, User } from "./api";
import type { DocCategory } from "@/types/workspace";

/** Small localStorage-backed cache so the document list is available offline. */

const key = (userId: string, name: string) => `coherence_${name}_${userId}`;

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

export interface LocalDoc extends ApiDoc {
  /** created while offline; the server has not seen it yet */
  pendingCreate?: boolean;
}

export const docCache = {
  load: (userId: string) => read<LocalDoc[]>(key(userId, "docs"), []),
  save: (userId: string, docs: LocalDoc[]) =>
    write(
      key(userId, "docs"),
      // keep only a preview of content: the full text lives in IndexedDB (Yjs)
      docs.map((d) => ({ ...d, content: d.content.slice(0, 2000) }))
    ),
};

export const wsCache = {
  load: (userId: string) =>
    read<{ id: string; name: string; color: string }[]>(key(userId, "workspaces"), []),
  save: (userId: string, v: { id: string; name: string; color: string }[]) =>
    write(key(userId, "workspaces"), v),
};

export interface PendingCreate {
  id: string;
  title: string;
  category: DocCategory;
  workspace: string;
}
export const pendingCreates = {
  load: (userId: string) => read<PendingCreate[]>(key(userId, "pending"), []),
  save: (userId: string, v: PendingCreate[]) => write(key(userId, "pending"), v),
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

export function wipeLocalData(keepSession = false) {
  try {
    Object.keys(localStorage)
      .filter(
        (k) =>
          k.startsWith("coherence_") &&
          k !== "coherence_app_theme" &&
          // keepSession: stay signed in on this device (identity + pending-logout marker survive)
          !(keepSession && (k === IDENTITY_KEY || k === LOGOUT_PENDING_KEY))
      )
      .forEach((k) => localStorage.removeItem(k));
    const idb = indexedDB as IDBFactory & { databases?: () => Promise<{ name?: string }[]> };
    idb.databases?.().then((dbs) =>
      dbs.forEach((d) => {
        if (d.name?.startsWith("coherence-doc-")) indexedDB.deleteDatabase(d.name);
      })
    );
  } catch {
    /* ignore */
  }
}
