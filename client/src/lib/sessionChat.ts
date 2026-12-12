import type { ChatMessage } from "./api";
import type { ChatBroadcastEvent } from "./sync/SyncProvider";
import { accountStoragePaused, accountStorageState, chatCachePrefix, identityStore } from "./offlineStore";
import { API_URL } from "./config";

export interface ClientMessage extends ChatMessage {
  localStatus?: "sending" | "sent" | "failed";
}
const key = (account: string, doc: string) => chatCachePrefix(account) + encodeURIComponent(accountStorageState(account)) + ":" + encodeURIComponent(doc);
const listeners = new Set<(account: string, event: ChatBroadcastEvent) => void>();
export function sessionChatId(account: string) {
  const key = chatCachePrefix(account) + ":session";
  let id = sessionStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID();
    sessionStorage.setItem(key, id);
  }
  return id;
}
export function getSessionChat(account: string, doc: string): ClientMessage[] {
  try {
    const value = JSON.parse(sessionStorage.getItem(key(account, doc)) ?? "[]");
    return Array.isArray(value) ? value.filter(m => m.docId === doc) : [];
  } catch { return []; }
}
export function setSessionChat(account: string, doc: string, messages: ClientMessage[]) {
  try {
    if (!accountStoragePaused(account) && identityStore.load()?.id === account) {
      sessionStorage.setItem(key(account, doc), JSON.stringify(messages));
    }
  } catch { /* Keep the visible history if browser storage is unavailable. */ }
}
export function sessionNotifications() {
  const account = identityStore.load()?.id;
  if (!account) return { notifications: [], hasMore: false, unreadCount: 0 };
  const notifications = Object.keys(sessionStorage).filter(k => k.startsWith(chatCachePrefix(account)) && !k.endsWith(":reads"))
    .flatMap(k => { try { const rows = JSON.parse(sessionStorage.getItem(k) ?? "[]"); return Array.isArray(rows) ? rows as ClientMessage[] : []; } catch { return []; } })
    .filter(m => !m.deletedAt && m.mentions?.includes(account))
    .map(m => ({ id: m.id, messageId: m.id, docId: m.docId, docTitle: "Document chat", actorName: m.userName,
      body: m.text, createdAt: m.createdAt, readAt: sessionStorage.getItem(chatCachePrefix(account) + ":reads:" + m.id) ? 1 : null }));
  return { notifications, hasMore: false, unreadCount: notifications.filter(n => !n.readAt).length };
}
export function readSessionNotifications(id?: string) {
  const account = identityStore.load()?.id;
  if (account) for (const n of sessionNotifications().notifications) {
    if (!id || n.id === id) sessionStorage.setItem(chatCachePrefix(account) + ":reads:" + n.id, "1");
  }
  return { ok: true };
}
export function sessionChatRead(doc: string, mark: boolean) {
  const account = identityStore.load()?.id;
  if (!account) return { success: true, unreadCount: 0 };
  const marker = chatCachePrefix(account) + ":read-document:" + encodeURIComponent(doc);
  try {
    if (mark) sessionStorage.setItem(marker, String(Date.now()));
    const since = Number(sessionStorage.getItem(marker) ?? 0);
    return { success: true, unreadCount: getSessionChat(account, doc).filter(m =>
      m.userId !== account && !m.deletedAt && m.createdAt > since).length };
  } catch { return { success: true, unreadCount: 0 }; }
}
export function onSessionChat(account: string, callback: (event: ChatBroadcastEvent) => void) {
  const listener = (id: string, event: ChatBroadcastEvent) => { if (id === account) callback(event); };
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function connectSessionChat(account: string, doc: string) {
  let closed = false;
  const epoch = accountStorageState(account);
  const valid = () => !closed && identityStore.load()?.id === account && accountStorageState(account) === epoch;
  const apply = (event: ChatBroadcastEvent) => {
    if (!valid() || (event.message?.docId ?? event.docId) !== doc) return;
    const messages = getSessionChat(account, doc);
    const id = event.message?.id ?? event.messageId;
    const index = messages.findIndex(m => m.id === id);
    if (event.message) {
      const next = { ...event.message, localStatus: "sent" as const };
      if (index >= 0) messages[index] = next;
      else if (event.type === "message") messages.push(next);
    } else if (event.type === "delete" && index >= 0) {
      messages[index] = { ...messages[index], text: "", deletedAt: event.deletedAt, localStatus: "sent" };
    }
    setSessionChat(account, doc, messages);
    for (const listener of listeners) listener(account, event);
  };
  const source = new EventSource(API_URL + "/api/docs/" + encodeURIComponent(doc) + "/chat/events?chatSession=" + encodeURIComponent(sessionChatId(account)), { withCredentials: true });
  source.onmessage = event => {
    try { apply(JSON.parse(event.data)); } catch { /* Ignore malformed relay events. */ }
  };
  source.onopen = () => {
    // Refresh only messages already known to this tab and messages following its cursor.
    const cached = getSessionChat(account, doc).filter(m => m.localStatus === "sent");
    const last = cached.at(-1);
    if (!last) return;
    void import("./api").then(async ({ api }) => {
      const result = await api.getChat(doc, { after: last.id, known: cached.map(m => m.id) });
      for (const message of result.messages) apply({ type: "message", message });
    }).catch(() => {});
  };
  return () => { closed = true; source.close(); };
}
