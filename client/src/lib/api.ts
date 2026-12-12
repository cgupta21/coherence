import { API_URL } from "./config";
import { sessionNotifications, readSessionNotifications, sessionChatRead, sessionChatId } from "./sessionChat";
import { identityStore } from "./offlineStore";
import type { DocCategory, DocumentEditingFormat } from "@/types/workspace";
import type { MediaProgress } from "./media";

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}
/** Network failure (server unreachable / offline) as opposed to an HTTP error. */
export class NetworkError extends Error {
  constructor(message: string, public kind: "network" | "timeout" = "network") { super(message); }
}
export { warmServer } from "./readiness";

export const tokenStore = {
  get: () => null, // Tokens are HttpOnly cookies; not accessible from JS
  set: () => {},   // Token is set by server via Set-Cookie header
  clear: () => {}, // Token is cleared by server via Set-Cookie header
};

let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: (() => void) | null) => {
  onUnauthorized = fn;
};
/** WebSocket 4401 is authoritative even when a follow-up HTTP request cannot run. */
export const reportSessionExpired = () => onUnauthorized?.();

/**
 * While the session is only an offline identity restored from this device, nothing may be sent
 * to the server except the calls that establish or end a real session. The local profile is never
 * proof of authorisation; the server must validate the actual cookie first.
 */
let remoteBlocked = false;
let accountEpoch = 0;
export const invalidateAccountRequests = () => { accountEpoch++; };
export const setRemoteBlocked = (blocked: boolean) => {
  remoteBlocked = blocked;
};
const SESSION_PATHS = new Set(["/api/auth/login", "/api/auth/signup", "/api/auth/logout"]);
/** Only session establishment/teardown and the read-only "who am I" check may bypass the block. */
const isSessionCall = (path: string, method: string) => {
  const p = path.split("?")[0];
  return p === "/api/me" ? method === "GET" : SESSION_PATHS.has(p);
};

export interface RequestOptions {
  skipUnauthorizedHandler?: boolean;
  timeoutMs?: number;
  binary?: boolean;
  onUploadProgress?: (progress: MediaProgress) => void;
}

function uploadResponse(path: string, method: string, file: Blob, signal: AbortSignal, progress?: (progress: MediaProgress) => void): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const cleanup = () => signal.removeEventListener("abort", abort);
    xhr.open(method, API_URL + path);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", file.type);
    xhr.upload.onprogress = (event) => progress?.({ loaded: event.loaded, total: event.lengthComputable ? event.total : 0, phase: "uploading" });
    xhr.upload.onload = () => progress?.({ loaded: file.size, total: file.size, phase: "processing" });
    xhr.onload = () => { cleanup(); resolve(new Response(xhr.responseText || null, { status: xhr.status })); };
    xhr.onerror = () => { cleanup(); reject(new NetworkError("Cannot reach the Coherence server")); };
    xhr.onabort = () => { cleanup(); reject(new DOMException("Upload cancelled", "AbortError")); };
    signal.addEventListener("abort", abort, { once: true });
    xhr.send(file);
  });
}

export async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  options?: RequestOptions
): Promise<T> {
  const epoch = accountEpoch;
  if (path.split("?")[0] === "/api/notifications") return sessionNotifications() as T;
  if (path === "/api/notifications/read") return readSessionNotifications((body as { id?: string })?.id) as T;
  const chatRead = path.match(/^\/api\/docs\/([^/]+)\/chat\/(read|unread)$/);
  if (chatRead) return sessionChatRead(decodeURIComponent(chatRead[1]), chatRead[2] === "read") as T;
  if (remoteBlocked && !isSessionCall(path, method)) {
    throw new NetworkError("Offline - your session has not been verified with the server yet");
  }
  const timeoutMs = options?.timeoutMs ?? 20_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  let data: Record<string, unknown> | null = null;
  try {
    if (options?.binary) options.onUploadProgress?.({ loaded: 0, total: (body as Blob).size, phase: "uploading" });
    res = options?.binary && typeof XMLHttpRequest !== "undefined"
      ? await uploadResponse(path, method, body as Blob, controller.signal, options.onUploadProgress)
      : await fetch(API_URL + path, {
      method,
      signal: controller.signal,
      cache: "no-store",
      credentials: "include", // Send HttpOnly cookies cross-origin
      headers: {
        ...(path.includes("/chat") && identityStore.load()?.id
          ? { "X-Coherence-Chat-Session": sessionChatId(identityStore.load()!.id) } : {}),
        ...(body !== undefined ? { "Content-Type": options?.binary ? (body as Blob).type : "application/json" } : {}),
      },
      body: body !== undefined ? options?.binary ? body as Blob : JSON.stringify(body) : undefined,
    });
    try { data = await res.json() as Record<string, unknown>; }
    catch (error) { if (controller.signal.aborted) throw error; }
  } catch (err: unknown) {
    if ((err as Error)?.name === "AbortError" || controller.signal.aborted) {
      throw new NetworkError("The request timed out. Check your connection, then retry.", "timeout");
    }
    throw new NetworkError("Cannot reach the Coherence server");
  } finally {
    clearTimeout(timer);
  }

  if (epoch !== accountEpoch && !SESSION_PATHS.has(path)) {
    throw new NetworkError("The active account changed");
  }
  if (!res.ok) {
    if (res.status === 401 && !options?.skipUnauthorizedHandler) {
      onUnauthorized?.();
    }
    const errorMsg = (typeof data?.error === "string" ? data.error : null) ?? `Request failed (${res.status})`;
    throw new ApiError(res.status, errorMsg, typeof data?.code === "string" ? data.code : undefined);
  }
  if (options?.binary) options.onUploadProgress?.({ loaded: (body as Blob).size, total: (body as Blob).size, phase: "complete" });
  return data as T;
}

// ---------- types ----------
export interface User {
  id: string;
  name: string;
  email: string;
  bio: string;
  organization: string;
  location: string;
  avatar?: string | null;
  provider?: string;
}
export type Role = "owner" | "editor" | "viewer";
export interface ApiDoc extends DocumentEditingFormat {
  id: string;
  title: string;
  category: DocCategory;
  workspace: string;
  tags: string[];
  coverImage?: string;
  content: string;
  wordCount: number;
  updatedAt: number;
  deletedAt: number | null;
  starred: boolean;
  role: Role;
  ownerName: string;
  /** People granted access, excluding the owner; absent in older device caches. */
  collaboratorCount?: number;
}
export interface Collaborator {
  userId: string;
  name: string;
  email: string;
  avatar?: string | null;
  role: Role;
}
export interface SnapshotInfo {
  id: string;
  name: string;
  createdAt: number;
  createdBy: string;
  size: number;
}
export interface ActivityEntry {
  id?: number;
  text: string;
  at: number;
}

export interface ChatMessage {
  id: string;
  docId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: number;
  editedAt?: number;
  deletedAt?: number;
  mentions?: string[];
}

export interface ChatHistoryResponse {
  messages: ChatMessage[];
  hasMore: boolean;
  unreadCount: number;
}

export interface ChatMember { userId: string; name: string; email: string; username: string }

// ---------- endpoints ----------
export const api = {
  signup: (b: { name: string; email: string; password: string; workspaceName?: string }) =>
    request<{ user: User }>("/api/auth/signup", "POST", b),
  login: (b: { email: string; password: string }) =>
    request<{ user: User }>("/api/auth/login", "POST", b, { skipUnauthorizedHandler: true }),
  me: (opts?: RequestOptions) => request<{ user: User }>("/api/me", "GET", undefined, opts),
  requestAccountDeletionChallenge: (email: string) =>
    request<{ challenge: string }>("/api/me/delete-account/challenge", "POST", { email }, { skipUnauthorizedHandler: true }),
  deleteAccount: (body: { email: string; confirmation: string; challenge: string }) =>
    request<{ success: true }>("/api/me/delete-account", "POST", body, { skipUnauthorizedHandler: true }),
  getWsTicket: (docId: string, options?: RequestOptions) =>
    request<{ ticket: string; codeFormat?: number }>("/api/ws-ticket", "POST", { docId }, options),
  updateMe: (b: Partial<Pick<User, "name" | "bio" | "organization" | "location" | "avatar">>) =>
    request<{ user: User }>("/api/me", "PATCH", b),
  uploadAvatar: (file: Blob, onUploadProgress?: (progress: MediaProgress) => void) =>
    request<{ user: User }>("/api/me/avatar", "PUT", file, { binary: true, onUploadProgress }),

  workspaces: () => request<{ workspaces: { id: string; name: string; color: string }[] }>("/api/workspaces"),
  createWorkspace: (name: string) =>
    request<{ workspace: { id: string; name: string; color: string } }>("/api/workspaces", "POST", { name }),
  deleteWorkspace: (id: string) =>
    request<{ id: string; name: string; documentsUnassigned: boolean }>(`/api/workspaces/${encodeURIComponent(id)}`, "DELETE"),
  renameWorkspace: (id: string, name: string) =>
    request<{ workspace: { id: string; name: string; color: string }; previousName: string; documentsMoved: boolean }>(`/api/workspaces/${encodeURIComponent(id)}`, "PATCH", { name }),

  docs: (trash = false) => request<{ docs: ApiDoc[] }>(`/api/docs${trash ? "?trash=1" : ""}`),
  createDoc: (b: { id?: string; title?: string; category: DocCategory; workspace: string; clientInitialized?: boolean }) =>
    request<{ doc: ApiDoc }>("/api/docs", "POST", b),
  patchDoc: (id: string, b: { starred?: boolean; workspace?: string; category?: string }) =>
    request<{ doc: ApiDoc }>(`/api/docs/${id}`, "PATCH", b),
  getDoc: (id: string, options?: RequestOptions) => request<{ doc: ApiDoc }>(`/api/docs/${id}`, "GET", undefined, options),
  trashDoc: (id: string) => request<{ ok: true }>(`/api/docs/${id}`, "DELETE"),
  restoreDoc: (id: string) => request<{ doc: ApiDoc }>(`/api/docs/${id}/restore`, "POST", {}),
  purgeDoc: (id: string) => request<{ ok: true }>(`/api/docs/${id}/permanent`, "DELETE"),

  collaborators: (id: string) => request<{ collaborators: Collaborator[] }>(`/api/docs/${id}/collaborators`),
  invite: (id: string, email: string, role: "viewer" | "editor") =>
    request<{ ok: true }>(`/api/docs/${id}/collaborators`, "POST", { email, role }),
  removeCollaborator: (id: string, userId: string) =>
    request<{ ok: true }>(`/api/docs/${id}/collaborators/${userId}`, "DELETE"),

  snapshots: (id: string) => request<{ snapshots: SnapshotInfo[] }>(`/api/docs/${id}/snapshots`),
  createSnapshot: (id: string, name: string) =>
    request<{ ok: true }>(`/api/docs/${id}/snapshots`, "POST", { name }),
  restoreSnapshot: (id: string, sid: string) =>
    request<{ ok: true }>(`/api/docs/${id}/snapshots/${sid}/restore`, "POST", {}),
  deleteSnapshot: (id: string, sid: string) =>
    request<{ ok: true }>(`/api/docs/${id}/snapshots/${sid}`, "DELETE"),

  activity: (id: string, before?: number) => request<{ activity: ActivityEntry[]; hasMore?: boolean; dayStart?: number }>(`/api/docs/${id}/activity${before === undefined ? "" : `?before=${before}`}`),

  chatMembers: (docId: string) => request<{ members: ChatMember[] }>(`/api/docs/${docId}/chat/members`),

  getChat: (docId: string, opts?: { before?: string; after?: string; limit?: number; known?: string[] }) => {
    const params = new URLSearchParams();
    if (opts?.before) params.set("before", opts.before);
    if (opts?.after) params.set("after", opts.after);
    if (opts?.limit) params.set("limit", String(opts.limit));
    if (opts?.known?.length) params.set("known", opts.known.join(","));
    const qs = params.toString();
    return request<ChatHistoryResponse>(`/api/docs/${docId}/chat${qs ? `?${qs}` : ""}`);
  },
  sendChat: (docId: string, text: string, id?: string) =>
    request<{ message: ChatMessage }>(`/api/docs/${docId}/chat`, "POST", { text, id }),
  editChat: (docId: string, messageId: string, text: string) =>
    request<{ message: ChatMessage }>(`/api/docs/${docId}/chat/${messageId}`, "PATCH", { text }),
  deleteChat: (docId: string, messageId: string) =>
    request<{ success: true; messageId: string }>(`/api/docs/${docId}/chat/${messageId}`, "DELETE"),
  markChatRead: (docId: string) =>
    request<{ success: true; unreadCount: 0 }>(`/api/docs/${docId}/chat/read`, "POST", {}),
  getChatUnread: (docId: string) =>
    request<{ unreadCount: number }>(`/api/docs/${docId}/chat/unread`),

  logout: () => request<{ success: true }>("/api/auth/logout", "POST"),
};
