import { onSessionInvalidated } from "./session";
import { onCommandEvent } from "./commandEvents";

export interface TemporaryMessage {
  id: string;
  docId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: number;
  editedAt?: number;
  deletedAt?: number;
  mentions: string[];
}
export type ChatEvent = { type: "message" | "edit"; message: TemporaryMessage } |
  { type: "delete"; messageId: string; docId: string; deletedAt: number };

// A bounded process-local relay buffer supports retry, editing and reconnect.
// Browser sessionStorage is the history visible to each tab.
const messages = new Map<string, TemporaryMessage>();
const messageOrder = new Map<string, number>();
let sequence = 0;
const tabs = new Map<string, { start: number; touched: number }>();
const listeners = new Map<string, Set<(event: ChatEvent) => void>>();
const sessions = new Set<{ docId: string; userId: string; close: () => void }>();
onSessionInvalidated(userId => {
  for (const session of sessions) if (session.userId === userId) session.close();
});
onCommandEvent(event => {
  if (event.kind === "access") for (const session of sessions) {
    if ((!event.docId || event.docId === session.docId) && (!event.userId || event.userId === session.userId)) session.close();
  }
});
const retention = 6 * 60 * 60_000;
function prune() {
  const cutoff = Date.now() - retention;
  for (const [id, message] of messages) if (message.createdAt < cutoff) {
    messages.delete(id);
    messageOrder.delete(id);
  }
  for (const [key, tab] of tabs) if (tab.touched < cutoff) tabs.delete(key);
}
export function chatSessionStart(userId: string, tabId: string) {
  prune();
  const key = userId + ":" + tabId;
  const tab = tabs.get(key) ?? { start: sequence, touched: Date.now() };
  tab.touched = Date.now();
  tabs.set(key, tab);
  return tab.start;
}
export function visibleInChatSession(message: TemporaryMessage, start: number) {
  return (messageOrder.get(message.id) ?? 0) > start;
}
export function temporaryMessages(docId: string) {
  prune();
  return [...messages.values()].filter(message => message.docId === docId);
}
export function temporaryMessage(id: string) {
  prune();
  return messages.get(id);
}
export function saveTemporaryMessage(message: TemporaryMessage) {
  prune();
  if (!messages.has(message.id)) {
    if (messages.size >= 10_000) {
      const oldest = messages.keys().next().value!;
      messages.delete(oldest);
      messageOrder.delete(oldest);
    }
    messageOrder.set(message.id, ++sequence);
  }
  messages.set(message.id, message);
}
export function relayChat(docId: string, event: ChatEvent) {
  for (const listener of listeners.get(docId) ?? []) listener(event);
}
export function subscribeChat(docId: string, listener: (event: ChatEvent) => void, userId: string, close: () => void) {
  const subscribers = listeners.get(docId) ?? new Set();
  subscribers.add(listener);
  listeners.set(docId, subscribers);
  const session = { docId, userId, close };
  sessions.add(session);
  return () => {
    sessions.delete(session);
    subscribers.delete(listener);
    if (!subscribers.size) listeners.delete(docId);
  };
}
