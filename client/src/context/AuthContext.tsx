"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ApiError, NetworkError, api, setRemoteBlocked, setUnauthorizedHandler, type User } from "@/lib/api";
import { identityStore, logoutPending } from "@/lib/offlineStore";
import type { MediaProgress } from "@/lib/media";

/**
 * - loading:   reading the session
 * - validated: the SERVER confirmed the session cookie (remote operations allowed)
 * - offline:   the server could not be reached; the profile was restored from this device.
 *              This is a display identity only: it proves nothing to the server, no remote
 *              operation is allowed, and the real session is re-validated when the server is back.
 * - anonymous: no session
 */
export type SessionState = "loading" | "validated" | "offline" | "anonymous";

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
  updateProfile: (b: Partial<Pick<User, "name" | "bio" | "organization" | "location" | "avatar">>) => Promise<void>;
  uploadAvatar: (file: Blob, onProgress?: (progress: MediaProgress) => void) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

/** Server unreachable (network failure or a gateway/server error), as opposed to "not signed in". */
const isUnreachable = (e: unknown) => e instanceof NetworkError || (e instanceof ApiError && e.status >= 500);

const RETRY_MIN_MS = 3_000;
const RETRY_MAX_MS = 60_000;

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [sessionState, setSessionState] = useState<SessionState>("loading");
  const [ready, setReady] = useState(false);
  const userIdRef = useRef<string | null>(null);

  /** The server validated the session: allow remote operations and remember who this is. */
  const accept = useCallback((u: User) => {
    setRemoteBlocked(false);
    userIdRef.current = u.id;
    identityStore.save(u);
    setUser(u);
    setSessionState("validated");
  }, []);

  /** No session. Per-user caches and pending changes are deliberately KEPT (account isolation is by user id). */
  const clearSession = useCallback(() => {
    setRemoteBlocked(false);
    userIdRef.current = null;
    identityStore.clear();
    setUser(null);
    setSessionState("anonymous");
  }, []);

  const logout = useCallback(() => {
    clearSession();
    // Ending the session needs the server (it clears the HttpOnly cookie). If we are offline,
    // remember to finish it later so the cookie cannot silently log the user back in.
    api
      .logout()
      .then(() => logoutPending.clear())
      .catch((e) => {
        if (isUnreachable(e)) logoutPending.set();
      });
  }, [clearSession]);

  const handleExpired = useCallback(() => {
    clearSession();
    if (typeof window !== "undefined") {
      router.replace("/login?expired=1");
    }
  }, [clearSession, router]);

  useEffect(() => {
    setUnauthorizedHandler(handleExpired);
    return () => setUnauthorizedHandler(null);
  }, [handleExpired]);

  /** Ask the server who we are. Resolves to what happened; applies server-validated results. */
  const validate = useCallback(async (): Promise<"validated" | "unreachable" | "invalid"> => {
    try {
      const { user: u } = await api.me({ skipUnauthorizedHandler: true });
      accept(u); // also covers an account switch: the server's answer wins over the local identity
      return "validated";
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        clearSession();
        return "invalid";
      }
      if (!isUnreachable(e)) console.error(e);
      return "unreachable";
    }
  }, [accept, clearSession]);

  // ---- startup ----
  useEffect(() => {
    let cancelled = false;
    (async () => {
      // A logout that never reached the server is completed first and nobody is restored.
      if (logoutPending.get()) {
        try {
          await api.logout();
          logoutPending.clear();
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
      const r = await api.login({ email, password });
      accept(r.user);
    },
    signup: async (b) => {
      const r = await api.signup(b);
      accept(r.user);
    },
    logout,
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
