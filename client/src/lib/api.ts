import { API_URL } from "./config";
import type { DocCategory } from "@/types/workspace";
import type { MediaProgress } from "./media";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
/** Network failure (server unreachable / offline) as opposed to an HTTP error. */
export class NetworkError extends Error {}

export const tokenStore = {
  get: () => null, // Tokens are HttpOnly cookies; not accessible from JS
  set: () => {},   // Token is set by server via Set-Cookie header
  clear: () => {}, // Token is cleared by server via Set-Cookie header
};

let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: (() => void) | null) => {
  onUnauthorized = fn;
};

/**
 * While the session is only an offline identity restored from this device, nothing may be sent
 * to the server except the calls that establish or end a real session. The local profile is never
 * proof of authorisation; the server must validate the actual cookie first.
 */
let remoteBlocked = false;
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

export function warmServer(): void {
  try {
    fetch(`${API_URL}/health`, { method: "GET", credentials: "omit" }).catch(() => {});
  } catch {}
}

export async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  options?: RequestOptions
): Promise<T> {
  if (remoteBlocked && !isSessionCall(path, method)) {
    throw new NetworkError("Offline - your session has not been verified with the server yet");
  }
  const timeoutMs = options?.timeoutMs ?? 20_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    if (options?.binary) options.onUploadProgress?.({ loaded: 0, total: (body as Blob).size, phase: "uploading" });
    res = options?.binary && typeof XMLHttpRequest !== "undefined"
      ? await uploadResponse(path, method, body as Blob, controller.signal, options.onUploadProgress)
      : await fetch(API_URL + path, {
      method,
      signal: controller.signal,
      credentials: "include", // Send HttpOnly cookies cross-origin
      headers: {
        ...(body !== undefined ? { "Content-Type": options?.binary ? (body as Blob).type : "application/json" } : {}),
      },
      body: body !== undefined ? options?.binary ? body as Blob : JSON.stringify(body) : undefined,
    });
  } catch (err: unknown) {
    if ((err as Error)?.name === "AbortError" || controller.signal.aborted) {
      throw new NetworkError("The server is waking up, please try again");
    }
    throw new NetworkError("Cannot reach the Coherence server");
  } finally {
    clearTimeout(timer);
  }

  let data: Record<string, unknown> | null = null;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    if (res.status === 401 && !options?.skipUnauthorizedHandler) {
      onUnauthorized?.();
    }
    const errorMsg = (typeof data?.error === "string" ? data.error : null) ?? `Request failed (${res.status})`;
    throw new ApiError(res.status, errorMsg);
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
export interface ApiDoc {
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
}

export interface ChatHistoryResponse {
  messages: ChatMessage[];
  hasMore: boolean;
  unreadCount: number;
}

export interface DiscussionMember { userId: string; name: string; email: string; username: string }
export interface DiscussionAnchor { kind: "rich"; start: Record<string, unknown>; end: Record<string, unknown> }
export interface DiscussionMessage { id: string; threadId: string; userId: string; userName: string; body: string; mentions: string[]; createdAt: number }
export interface DiscussionThread { id: string; docId: string; userId: string; quote: string; anchor: DiscussionAnchor | null; createdAt: number; resolvedAt: number | null; resolvedBy: string | null; messages: DiscussionMessage[] }
export interface MentionNotification { id: string; docId: string; threadId: string; actorName: string; docTitle: string; body: string; createdAt: number; readAt: number | null }

// ---------- endpoints ----------
export const api = {
  signup: (b: { name: string; email: string; password: string; workspaceName?: string }) =>
    request<{ user: User }>("/api/auth/signup", "POST", b),
  login: (b: { email: string; password: string }) =>
    request<{ user: User }>("/api/auth/login", "POST", b),
  me: (opts?: RequestOptions) => request<{ user: User }>("/api/me", "GET", undefined, opts),
  getWsTicket: (docId: string) =>
    request<{ ticket: string }>("/api/ws-ticket", "POST", { docId }),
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
  getDoc: (id: string) => request<{ doc: ApiDoc }>(`/api/docs/${id}`),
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

  activity: (id: string) => request<{ activity: ActivityEntry[] }>(`/api/docs/${id}/activity`),

  discussions: (docId: string, before?: string) => request<{ threads: DiscussionThread[]; members: DiscussionMember[]; hasMore: boolean }>(`/api/docs/${docId}/discussions${before ? `?before=${encodeURIComponent(before)}` : ""}`),
  discussion: (docId: string, id: string) => request<{ thread: DiscussionThread }>(`/api/docs/${docId}/discussions/${id}`),
  comment: (docId: string, body: { id: string; body: string; quote?: string; anchor?: DiscussionAnchor | null }) => request<{ thread: DiscussionThread }>(`/api/docs/${docId}/discussions`, "POST", body),
  reply: (docId: string, threadId: string, body: string, id: string) => request<{ thread: DiscussionThread }>(`/api/docs/${docId}/discussions/${threadId}/replies`, "POST", { body, id }),
  resolveDiscussion: (docId: string, id: string, resolved: boolean) => request<{ thread: DiscussionThread }>(`/api/docs/${docId}/discussions/${id}`, "PATCH", { resolved }),
  notifications: (before?: string) => request<{ notifications: MentionNotification[]; hasMore: boolean; unreadCount: number }>(`/api/notifications${before ? `?before=${encodeURIComponent(before)}` : ""}`),
  readNotifications: (id?: string) => request<{ ok: true }>("/api/notifications/read", "POST", { id }),

  getChat: (docId: string, opts?: { before?: string; after?: string; limit?: number }) => {
    const params = new URLSearchParams();
    if (opts?.before) params.set("before", opts.before);
    if (opts?.after) params.set("after", opts.after);
    if (opts?.limit) params.set("limit", String(opts.limit));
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
