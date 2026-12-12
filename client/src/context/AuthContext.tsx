"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ApiError, NetworkError, api, invalidateAccountRequests, setRemoteBlocked, setUnauthorizedHandler, type User } from "@/lib/api";
import { accountStoragePaused, clearTabChat, identityStore, logoutPending, retryDeletedAccountCleanup, watchAccountStorage, wipeDeletedAccount } from "@/lib/offlineStore";
import type { MediaProgress } from "@/lib/media";

/**
 * - loading:   reading the session
 * - validated: the SERVER confirmed the session cookie (remote operations allowed)
 * - offline:   the server could not be reached; the profile was restored from this device.
 *              This is a display identity only: it proves nothing to the server, no remote
 *              operation is allowed, and the real session is re-validated when the server is back.
 * - anonymous: no session
 * - expired: keep the account's local editor; block remote work until explicit sign-in
 */
export type SessionState = "loading" | "validated" | "offline" | "expired" | "anonymous";

interface AuthContextType {
  user: User | null;
  /** false until the stored session has been read */
  ready: boolean;
  sessionState: SessionState;
  /** true only when the server has validated the session (never for a locally restored profile) */
  validated: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (b: { name: string; email: string; password: string; workspaceName?: string }) => Promise<void>;
  logout: () => void;
  deleteAccount: (confirmation: string) => Promise<void>;
  updateProfile: (b: Partial<Pick<User, "name" | "bio" | "organization" | "location" | "avatar">>) => Promise<void>;
  uploadAvatar: (file: Blob, onProgress?: (progress: MediaProgress) => void) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

/** Server unreachable (network failure or a gateway/server error), as opposed to "not signed in". */
const isUnreachable = (e: unknown) => e instanceof NetworkError || (e instanceof ApiError && e.status >= 500);

const RETRY_MIN_MS = 3_000;
const RETRY_MAX_MS = 60_000;
async function sessionLock<T>(operation: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request("coherence-session-v2", operation) : operation();
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [sessionState, setSessionState] = useState<SessionState>("loading");
  const [ready, setReady] = useState(false);
  const userIdRef = useRef<string | null>(null);
  const generation = useRef(0);
  const logoutFlight = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => { void retryDeletedAccountCleanup(); }, []);

  /** The server validated the session: allow remote operations and remember who this is. */
  const accept = useCallback((u: User) => {
    if (userIdRef.current !== u.id) {
      const previous = userIdRef.current ?? identityStore.load()?.id;
      if (previous && previous !== u.id) { try { clearTabChat(previous); } catch { /* storage unavailable */ } }
      invalidateAccountRequests();
    }
    setRemoteBlocked(false);
    userIdRef.current = u.id;
    identityStore.save(u);
    setUser(u);
    setSessionState("validated");
  }, []);

  /** No session. Per-user caches and pending changes are deliberately KEPT (account isolation is by user id). */
  const clearSession = useCallback((clearStored = true) => {
    generation.current++;
    invalidateAccountRequests();
    setRemoteBlocked(true);
    if (userIdRef.current) { try { clearTabChat(userIdRef.current); } catch { /* storage unavailable */ } }
    userIdRef.current = null;
    if (clearStored) identityStore.clear();
    setUser(null);
    setSessionState("anonymous");
  }, []);

  const logout = useCallback(() => {
    logoutPending.set();
    clearSession();
    // Ending the session needs the server (it clears the HttpOnly cookie). If we are offline,
    // remember to finish it later so the cookie cannot silently log the user back in.
    logoutFlight.current = sessionLock(async () => {
      if (!logoutPending.get()) return;
      try { await api.logout(); logoutPending.clear(); }
      catch { /* keep the sign-out pending until connectivity returns */ }
    });
  }, [clearSession]);

  const handleExpired = useCallback(() => {
    // Keep the current account's editor and IndexedDB binding alive for local recovery.
    // The display identity grants no remote access; only explicit sign-in can restore it.
    generation.current++;
    invalidateAccountRequests();
    setRemoteBlocked(true);
    if (userIdRef.current) setSessionState("expired");
    else router.replace("/login?expired=1");
  }, [router]);

  useEffect(() => {
    setUnauthorizedHandler(handleExpired);
    return () => setUnauthorizedHandler(null);
  }, [handleExpired]);

  /** Ask the server who we are. Resolves to what happened; applies server-validated results. */
  const validate = useCallback(async (): Promise<"validated" | "unreachable" | "invalid"> => {
    const started = generation.current;
    try {
      const { user: u } = await api.me({ skipUnauthorizedHandler: true });
      if (generation.current !== started || logoutPending.get()) return "invalid";
      accept(u); // also covers an account switch: the server's answer wins over the local identity
      return "validated";
    } catch (e) {
      if (generation.current !== started) return "invalid";
      if (e instanceof ApiError && e.status === 401) {
        clearSession();
        return "invalid";
      }
      if (!isUnreachable(e)) console.error(e);
      return "unreachable";
    }
  }, [accept, clearSession]);

  useEffect(() => {
    const reconcile = () => {
      const identity = identityStore.load();
      if (!logoutPending.get() && identity?.id === userIdRef.current) {
        if (sessionState === "expired") void validate();
        return;
      }
      if (logoutPending.get() || !identity) clearSession(false);
      else {
        clearSession(false);
        void validate();
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === identityStore.key || event.key === logoutPending.key || event.key === null) reconcile();
    };
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) reconcile(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [clearSession, validate, sessionState]);

  const account = user?.id;
  useEffect(() => {
    if (!account) return;
    const clear = () => {
      if (accountStoragePaused(account)) {
        try { clearTabChat(account); } catch { /* storage is disabled */ }
      }
    };
    clear();
    return watchAccountStorage(account, clear);
  }, [account]);

  // ---- startup ----
  useEffect(() => {
    let cancelled = false;
    (async () => {
      // A logout that never reached the server is completed first and nobody is restored.
      if (logoutPending.get()) {
        try {
          await sessionLock(async () => {
            if (!logoutPending.get()) return;
            await api.logout();
            logoutPending.clear();
          });
        } catch {
          /* still unreachable: stay signed out locally */
        }
        if (!cancelled) {
          clearSession();
          setReady(true);
        }
        return;
      }
      const result = await validate();
      if (cancelled) return;
      if (result === "unreachable") {
        const stored = identityStore.load();
        if (stored) {
          // Offline restart: restore the display identity, but block every remote call until
          // the server has validated the real session.
          setRemoteBlocked(true);
          userIdRef.current = stored.id;
          setUser(identityStore.toUser(stored));
          setSessionState("offline");
        } else {
          setSessionState("anonymous");
        }
      }
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [validate, clearSession]);

  // ---- revalidate when connectivity returns ----
  useEffect(() => {
    if (sessionState !== "offline") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let delay = RETRY_MIN_MS;
    const schedule = () => {
      if (stopped) return;
      timer = setTimeout(attempt, delay);
      delay = Math.min(delay * 2, RETRY_MAX_MS);
    };
    const attempt = async () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const result = await validate();
      if (!stopped && result === "unreachable") schedule();
    };
    const onOnline = () => {
      delay = RETRY_MIN_MS;
      void attempt();
    };
    window.addEventListener("online", onOnline);
    schedule();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener("online", onOnline);
    };
  }, [sessionState, validate]);

  const value: AuthContextType = {
    user,
    ready,
    sessionState,
    validated: sessionState === "validated",
    login: async (email, password) => {
      generation.current++;
      await logoutFlight.current;
      await sessionLock(async () => {
        const r = await api.login({ email, password });
        logoutPending.clear();
        accept(r.user);
      });
    },
    signup: async (b) => {
      generation.current++;
      await logoutFlight.current;
      await sessionLock(async () => {
        const r = await api.signup(b);
        logoutPending.clear();
        accept(r.user);
      });
    },
    logout,
    deleteAccount: async (confirmation) => {
      if (!user || sessionState !== "validated") throw new Error("Sign in before deleting your account");
      await sessionLock(async () => {
        if (userIdRef.current !== user.id) throw new Error("The active account changed");
        const { challenge } = await api.requestAccountDeletionChallenge(user.email);
        if (userIdRef.current !== user.id) throw new Error("The active account changed");
        await api.deleteAccount({ email: user.email, confirmation, challenge });
        setRemoteBlocked(true);
        const cleanup = await wipeDeletedAccount(user.id);
        clearSession();
        logoutPending.clear();
        window.location.replace(cleanup === "cleared" ? "/?account-deleted=1" : "/?account-deleted=cleanup");
      });
    },
    updateProfile: async (b) => {
      const r = await api.updateMe(b);
      accept(r.user);
    },
    uploadAvatar: async (file, onProgress) => {
      const r = await api.uploadAvatar(file, onProgress);
      accept(r.user);
    },
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
};
