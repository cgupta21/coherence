"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Send,
  RotateCcw,
  Edit2,
  Trash2,
  AlertCircle,
  ChevronDown,
  Loader2,
  X,
  MessageSquare,
} from "lucide-react";
import { api, type ChatMessage, type ChatMember } from "@/lib/api";
import { MentionTextarea } from "./MentionTextarea";
import type { SyncProvider, ChatBroadcastEvent } from "@/lib/sync/SyncProvider";
import { colorFor, type Peer } from "@/lib/sync/useCollabDoc";
import { useAppDialog } from "@/components/common/AppDialog";

export interface ClientMessage extends ChatMessage {
  localStatus?: "sending" | "sent" | "failed";
}

export interface ChatPanelProps {
  docId: string;
  role: "owner" | "editor" | "viewer";
  currentUserId: string;
  currentUserName: string;
  provider: SyncProvider | null;
  peers: Peer[];
  setTyping: (isTyping: boolean) => void;
  isOnline: boolean;
  isLight: boolean;
  onUnreadChanged?: (count: number) => void;
  onClose?: () => void;
  focusRequest?: { messageId: string; nonce: number };
}

const URL_REGEX = /(https?:\/\/[^\s<]+)/g;

export function getSessionChat(docId: string): ClientMessage[] {
  if (typeof window === "undefined" || !window.sessionStorage) return [];
  try {
    const raw = window.sessionStorage.getItem(`coherence_chat_${docId}`);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function setSessionChat(docId: string, messages: ClientMessage[]) {
  if (typeof window === "undefined" || !window.sessionStorage) return;
  try {
    window.sessionStorage.setItem(`coherence_chat_${docId}`, JSON.stringify(messages));
  } catch {
    /* ignore session storage quota / security exceptions */
  }
}

function renderMessageContent(text: string, isLight: boolean, members: ChatMember[], own = false) {
  const parts = text.split(URL_REGEX);
  return parts.map((part, index) => {
    if (/^https?:\/\//i.test(part)) {
      try {
        const u = new URL(part);
        if (u.protocol === "http:" || u.protocol === "https:") {
          return (
            <a
              key={index}
              href={part}
              target="_blank"
              rel="noopener noreferrer"
              className={`underline break-all transition-colors ${
                isLight ? "text-[#B86B3C] hover:text-[#8C4B21]" : "text-[#D88A58] hover:text-[#B86B3C]"
              }`}
            >
              {part}
            </a>
          );
        }
      } catch {
        /* invalid url */
      }
    }
    return <span key={index}>{part.split(/(@[a-z0-9_]+)/gi).map((token, i) => {
      const member = members.find((member) => `@${member.username}`.toLowerCase() === token.toLowerCase());
      return member ? <span key={i} title={member.name} className={`rounded px-0.5 font-semibold break-all ${own ? "bg-black/15 text-white" : "bg-[#B86B3C]/15 text-[#B86B3C]"}`}>{token}</span> : token;
    })}</span>;
  });
}

function formatDayLabel(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const isToday =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();
  if (isToday) return "Today";

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getDate() === yesterday.getDate() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getFullYear() === yesterday.getFullYear();
  if (isYesterday) return "Yesterday";

  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export const ChatPanel: React.FC<ChatPanelProps> = ({
  docId,
  role,
  currentUserId,
  currentUserName,
  provider,
  peers,
  setTyping,
  isOnline,
  isLight,
  onUnreadChanged,
  onClose,
  focusRequest,
}) => {
  const { confirmDialog, showMessage, dialog } = useAppDialog(isLight);
  const [messages, setMessages] = useState<ClientMessage[]>([]);
  const [inputText, setInputText] = useState("");
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [members, setMembers] = useState<ChatMember[]>([]);
  const [focusedMessage, setFocusedMessage] = useState<ChatMessage>();
  const [focusError, setFocusError] = useState("");

  const listRef = useRef<HTMLDivElement>(null);
  const isAtBottomRef = useRef(true);
  const pendingSends = useRef<Set<string>>(new Set());

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      if (!isOnline) return;
      void api.chatMembers(docId).then((result) => { if (!cancelled && Array.isArray(result.members)) setMembers(result.members); }).catch(() => {});
    };
    load(); const timer = setInterval(load, 30_000); window.addEventListener("focus", load);
    return () => { cancelled = true; clearInterval(timer); window.removeEventListener("focus", load); };
  }, [docId, isOnline]);
  useEffect(() => {
    let cancelled = false;
    setFocusedMessage(undefined); setFocusError("");
    if (focusRequest && isOnline) void api.chatMessage(docId, focusRequest.messageId).then((result) => {
      if (!cancelled) setFocusedMessage(result.message);
    }).catch((err) => { if (!cancelled) setFocusError(err instanceof Error ? err.message : "Could not open mentioned message"); });
    return () => { cancelled = true; };
  }, [docId, focusRequest, isOnline]);

  // Keep callback refs fresh
  const onUnreadRef = useRef(onUnreadChanged);
  useEffect(() => {
    onUnreadRef.current = onUnreadChanged;
  });

  const markRead = useCallback(async () => {
    try {
      await api.markChatRead(docId);
      onUnreadRef.current?.(0);
    } catch {
      /* offline or network issue */
    }
  }, [docId]);

  // Initial load of messages: load from browser sessionStorage for tab-session history, fallback to api.getChat
  useEffect(() => {
    let cancelled = false;
    setInitialLoaded(false);

    const cached = getSessionChat(docId);
    if (cached.length > 0) {
      setMessages(cached);
      setHasMore(false);
      setInitialLoaded(true);
      markRead();
    } else {
      setMessages([]);
      api
        .getChat(docId, { limit: 50 })
        .then((res) => {
          if (cancelled) return;
          const initial = res.messages.map((m) => ({ ...m, localStatus: "sent" as const }));
          setMessages(initial);
          if (initial.length > 0) {
            setSessionChat(docId, initial);
          }
          setHasMore(res.hasMore);
          setInitialLoaded(true);
          markRead();
        })
        .catch(() => {
          if (cancelled) return;
          setInitialLoaded(true);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [docId, markRead]);

  // Synchronize chat messages with sessionStorage whenever messages change
  useEffect(() => {
    if (initialLoaded) {
      setSessionChat(docId, messages);
    }
  }, [docId, messages, initialLoaded]);

  // Scroll to bottom helper
  const scrollToBottom = useCallback((smooth = true) => {
    if (!listRef.current) return;
    if (typeof listRef.current.scrollTo === "function") {
      listRef.current.scrollTo({
        top: listRef.current.scrollHeight,
        behavior: smooth ? "smooth" : "auto",
      });
    } else {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
    setShowScrollBottom(false);
    isAtBottomRef.current = true;
  }, []);

  // On initial load or document switch, scroll to bottom
  useEffect(() => {
    if (initialLoaded) {
      setTimeout(() => scrollToBottom(false), 50);
    }
  }, [initialLoaded, docId, scrollToBottom]);

  // Track scroll position
  const handleScroll = () => {
    if (!listRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = listRef.current;
    const atBottom = scrollHeight - scrollTop - clientHeight < 60;
    isAtBottomRef.current = atBottom;
    if (atBottom) {
      setShowScrollBottom(false);
    }
  };

  // Live WebSocket chat listener
  useEffect(() => {
    if (!provider) return;
    const unsubscribe = provider.onChat((event: ChatBroadcastEvent) => {
      if ((event.message?.docId ?? event.docId) !== docId) return;
      if (event.type === "message" && event.message) {
        const incoming = event.message;
        setFocusedMessage((current) => current?.id === incoming.id ? incoming : current);
        setMessages((prev) => {
          const existingIdx = prev.findIndex((m) => m.id === incoming.id);
          if (existingIdx !== -1) {
            const next = [...prev];
            next[existingIdx] = { ...incoming, localStatus: "sent" };
            return next;
          }
          return [...prev, { ...incoming, localStatus: "sent" }];
        });
        markRead();
        if (isAtBottomRef.current) {
          setTimeout(() => scrollToBottom(true), 30);
        } else {
          setShowScrollBottom(true);
        }
      } else if (event.type === "edit" && event.message) {
        const updated = event.message;
        setFocusedMessage((current) => current?.id === updated.id ? updated : current);
        setMessages((prev) =>
          prev.map((m) => (m.id === updated.id ? { ...m, ...updated, localStatus: "sent" } : m))
        );
      } else if (event.type === "delete" && event.messageId) {
        const mid = event.messageId;
        const delAt = event.deletedAt || Date.now();
        setFocusedMessage((current) => current?.id === mid ? undefined : current);
        setMessages((prev) =>
          prev.map((m) => (m.id === mid ? { ...m, text: "", deletedAt: delAt, localStatus: "sent" } : m))
        );
      }
    });
    return unsubscribe;
  }, [provider, docId, markRead, scrollToBottom]);

  // Reconnect handling: auto-retry pending and fetch missed messages
  useEffect(() => {
    if (!isOnline || !initialLoaded) return;

    // Retry failed or pending sends
    messages
      .filter((m) => m.localStatus === "failed" || m.localStatus === "sending")
      .forEach((m) => {
        if (pendingSends.current.has(m.id)) return;
        pendingSends.current.add(m.id);
        api
          .sendChat(docId, m.text, m.id)
          .then((res) => {
            setMessages((prev) =>
              prev.map((item) => (item.id === m.id ? { ...res.message, localStatus: "sent" } : item))
            );
          })
          .catch(() => {
            setMessages((prev) =>
              prev.map((item) => (item.id === m.id ? { ...item, localStatus: "failed" } : item))
            );
          })
          .finally(() => {
            pendingSends.current.delete(m.id);
          });
      });

    // Gap fill: fetch messages after latest message
    const latestSent = [...messages].reverse().find((m) => m.localStatus === "sent");
    if (latestSent) {
      api.getChat(docId, { after: latestSent.id }).then((res) => {
        if (res.messages.length > 0) {
          setMessages((prev) => {
            const map = new Map<string, ClientMessage>();
            for (const m of prev) map.set(m.id, m);
            for (const m of res.messages) {
              const ex = map.get(m.id);
              map.set(m.id, { ...m, localStatus: ex?.localStatus === "failed" ? ex.localStatus : "sent" });
            }
            return Array.from(map.values()).sort((a, b) => {
              if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
              return a.id.localeCompare(b.id);
            });
          });
          markRead();
        }
      });
    }
  }, [isOnline, initialLoaded, docId, markRead]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load older messages (pagination)
  const handleLoadOlder = async () => {
    if (messages.length === 0 || loadingOlder) return;
    setLoadingOlder(true);
    const oldest = messages[0];
    const prevHeight = listRef.current?.scrollHeight ?? 0;
    try {
      const res = await api.getChat(docId, { before: oldest.id, limit: 50 });
      setMessages((prev) => {
        const map = new Map<string, ClientMessage>();
        for (const m of res.messages) map.set(m.id, { ...m, localStatus: "sent" });
        for (const m of prev) map.set(m.id, m);
        return Array.from(map.values()).sort((a, b) => {
          if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
          return a.id.localeCompare(b.id);
        });
      });
      setHasMore(res.hasMore);
      setTimeout(() => {
        if (listRef.current) {
          const newHeight = listRef.current.scrollHeight;
          listRef.current.scrollTop = newHeight - prevHeight;
        }
      }, 20);
    } catch {
      /* ignore */
    } finally {
      setLoadingOlder(false);
    }
  };

  // Send message
  const handleSendMessage = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed) return;

    const clientId = `client_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    setInputText("");
    setTyping(false);

    const optimistic: ClientMessage = {
      id: clientId,
      docId,
      userId: currentUserId,
      userName: currentUserName,
      text: trimmed,
      createdAt: Date.now(),
      localStatus: isOnline ? "sending" : "failed",
    };

    setMessages((prev) => [...prev, optimistic]);
    setTimeout(() => scrollToBottom(true), 30);

    if (!isOnline) {
      return;
    }

    pendingSends.current.add(clientId);
    try {
      const res = await api.sendChat(docId, trimmed, clientId);
      setMessages((prev) =>
        prev.map((m) => (m.id === clientId ? { ...res.message, localStatus: "sent" } : m))
      );
    } catch {
      setMessages((prev) =>
        prev.map((m) => (m.id === clientId ? { ...m, localStatus: "failed" } : m))
      );
    } finally {
      pendingSends.current.delete(clientId);
    }
  };

  // Retry sending a failed message
  const handleRetryMessage = async (m: ClientMessage) => {
    if (!isOnline) return;
    setMessages((prev) =>
      prev.map((item) => (item.id === m.id ? { ...item, localStatus: "sending" } : item))
    );
    try {
      const res = await api.sendChat(docId, m.text, m.id);
      setMessages((prev) =>
        prev.map((item) => (item.id === m.id ? { ...res.message, localStatus: "sent" } : item))
      );
    } catch {
      setMessages((prev) =>
        prev.map((item) => (item.id === m.id ? { ...item, localStatus: "failed" } : item))
      );
    }
  };

  const handleTextChange = (value: string) => {
    setInputText(value);
    setTyping(true);
  };

  // Save edited message
  const handleSaveEdit = async (messageId: string) => {
    const trimmed = editText.trim();
    if (!trimmed) return;
    try {
      const res = await api.editChat(docId, messageId, trimmed);
      setFocusedMessage((current) => current?.id === messageId ? res.message : current);
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, ...res.message, localStatus: "sent" } : m))
      );
      setEditingId(null);
      setEditText("");
    } catch (err) {
      void showMessage({ title: "Could not edit message", description: err instanceof Error ? err.message : "Please try again." });
    }
  };

  // Delete message
  const handleDeleteMessage = async (messageId: string) => {
    if (!(await confirmDialog({ title: "Delete message?", description: "This message will be removed from the conversation for everyone.", confirmLabel: "Delete message", danger: true }))) return;
    try {
      await api.deleteChat(docId, messageId);
      setFocusedMessage((current) => current?.id === messageId ? undefined : current);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId ? { ...m, text: "", deletedAt: Date.now(), localStatus: "sent" } : m
        )
      );
    } catch (err) {
      void showMessage({ title: "Could not delete message", description: err instanceof Error ? err.message : "Please try again." });
    }
  };

  // Active typing peers
  const typingPeers = peers.filter((p) => p.typing && p.userId !== currentUserId);
  const typingText =
    typingPeers.length === 1
      ? `${typingPeers[0].name} is typing…`
      : typingPeers.length === 2
      ? `${typingPeers[0].name} and ${typingPeers[1].name} are typing…`
      : typingPeers.length > 2
      ? "Several people are typing…"
      : null;

  return (
    <div
      className={`flex flex-col h-full min-w-0 select-text transition-colors duration-200 ${
        isLight ? "bg-[#EDE9E1] text-[#1E1F1D]" : "bg-[#141513] text-[#F1EBDD]"
      }`}
    >
      {/* Header */}
      <div
        className={`px-4 py-3 border-b shrink-0 flex items-center justify-between ${
          isLight ? "border-[rgba(0,0,0,0.08)]" : "border-[rgba(241,235,221,0.06)]"
        }`}
      >
        <div className="flex items-center gap-2 text-[13px] font-semibold sora">
          <MessageSquare className="h-4 w-4 text-[#B86B3C]" />
          <span>Document Chat</span>
        </div>
        {onClose && (
          <button
            onClick={onClose}
            className={`p-1.5 rounded-lg transition-colors ${
              isLight
                ? "hover:bg-black/8 text-[#6B685F] hover:text-[#1E1F1D]"
                : "hover:bg-white/10 text-[#98958A] hover:text-[#F1EBDD]"
            }`}
            title="Close Chat"
            aria-label="Close Chat"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {focusError && <p role="alert" className="px-4 py-2 text-xs text-red-500">{focusError}</p>}
      {focusedMessage && <section aria-label="Mentioned message" className="mx-3 my-2 max-h-44 shrink-0 overflow-y-auto rounded-xl border border-[#B86B3C]/50 bg-[#B86B3C]/10 p-3">
        <div className="flex justify-between gap-2 text-xs"><strong>Mentioned message · {focusedMessage.userName}</strong><button aria-label="Dismiss mentioned message" onClick={() => setFocusedMessage(undefined)}><X className="h-3.5 w-3.5" /></button></div>
        <p className="mt-1 whitespace-pre-wrap break-words text-sm">{renderMessageContent(focusedMessage.text, isLight, members)}</p>
      </section>}

      {/* Offline banner */}
      {!isOnline && (
        <div className="px-3.5 py-2 text-[11px] bg-[#B86B3C]/15 border-b border-[#B86B3C]/30 text-[#B86B3C] flex items-center gap-2">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span>You&apos;re offline — messages will send when you reconnect</span>
        </div>
      )}

      {/* Messages list */}
      <div
        ref={listRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-4 py-3 space-y-3.5 min-w-0"
      >
        {/* Load older button */}
        {hasMore && (
          <div className="text-center py-1">
            <button
              onClick={handleLoadOlder}
              disabled={loadingOlder}
              className={`px-3 py-1 rounded-full text-[11px] font-medium transition-colors border ${
                isLight
                  ? "border-[rgba(0,0,0,0.12)] hover:bg-black/5 text-[#6B685F]"
                  : "border-[rgba(241,235,221,0.12)] hover:bg-white/5 text-[#98958A]"
              } disabled:opacity-50`}
            >
              {loadingOlder ? (
                <span className="flex items-center gap-1.5">
                  <Loader2 className="h-3 w-3 animate-spin" /> Loading…
                </span>
              ) : (
                "Load older messages"
              )}
            </button>
          </div>
        )}

        {/* Empty state */}
        {messages.length === 0 && initialLoaded && (
          <div className="h-full flex flex-col items-center justify-center text-center p-6 opacity-60">
            <MessageSquare className="h-8 w-8 mb-2 text-[#B86B3C]" />
            <p className="text-[13px] font-medium">No messages yet</p>
            <p className="text-[11.5px] mt-1 max-w-[200px]">
              Start the conversation with your collaborators.
            </p>
          </div>
        )}

        {/* Messages */}
        {messages.map((m, idx) => {
          const isOwn = m.userId === currentUserId;
          const isDeleted = !!m.deletedAt;
          const isEditing = editingId === m.id;
          const showAvatar = idx === 0 || messages[idx - 1].userId !== m.userId;
          const prevMsg = idx > 0 ? messages[idx - 1] : null;
          const showDaySep = !prevMsg || formatDayLabel(prevMsg.createdAt) !== formatDayLabel(m.createdAt);

          return (
            <React.Fragment key={m.id}>
              {showDaySep && (
                <div className="flex items-center gap-2 my-3 select-none">
                  <div
                    className={`flex-1 h-px ${
                      isLight ? "bg-[rgba(0,0,0,0.08)]" : "bg-[rgba(241,235,221,0.08)]"
                    }`}
                  />
                  <span
                    className={`text-[10px] font-semibold uppercase tracking-wider px-2 ${
                      isLight ? "text-[#6B685F]" : "text-[#98958A]"
                    }`}
                  >
                    {formatDayLabel(m.createdAt)}
                  </span>
                  <div
                    className={`flex-1 h-px ${
                      isLight ? "bg-[rgba(0,0,0,0.08)]" : "bg-[rgba(241,235,221,0.08)]"
                    }`}
                  />
                </div>
              )}

              <div className={`flex flex-col group ${isOwn ? "items-end" : "items-start"} min-w-0`}>
                {/* Author name & time (if top of group) */}
                {showAvatar && (
                  <div className="flex items-center gap-1.5 mb-1 px-1 text-[11px]">
                    {!isOwn && (
                      <span
                        className="h-4 w-4 rounded-full grid place-items-center text-[9px] font-bold text-[#101110] shrink-0"
                        style={{ backgroundColor: colorFor(m.userId) }}
                      >
                        {m.userName[0]?.toUpperCase() || "?"}
                      </span>
                    )}
                    <span
                      className="font-medium truncate max-w-[140px]"
                      style={{ color: isOwn ? "#B86B3C" : colorFor(m.userId) }}
                    >
                      {isOwn ? "You" : m.userName}
                    </span>
                    <span className={`text-[10px] ${isLight ? "text-[#6B685F]" : "text-[#98958A]"}`}>
                      {formatTime(m.createdAt)}
                    </span>
                  </div>
                )}

                {/* Message bubble / edit input */}
                {isEditing ? (
                  <div className="w-full max-w-[280px] p-2 rounded-xl border border-[#B86B3C] bg-white/5 space-y-2">
                    <MentionTextarea label="Edit chat message" members={members}
                      value={editText}
                      onChange={setEditText}
                      className={`w-full text-[12.5px] p-2 rounded-lg bg-transparent border outline-none resize-none ${
                        isLight
                          ? "border-[rgba(0,0,0,0.15)] text-[#1E1F1D]"
                          : "border-[rgba(241,235,221,0.15)] text-[#F1EBDD]"
                      }`}
                      rows={2}
                      autoFocus
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        onClick={() => setEditingId(null)}
                        className="px-2 py-1 rounded text-[11px] hover:bg-black/5 text-[#98958A]"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={() => handleSaveEdit(m.id)}
                        className="px-2.5 py-1 rounded bg-[#B86B3C] text-[#F1EBDD] text-[11px] font-medium"
                      >
                        Save
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="relative group/msg flex items-center gap-1.5 max-w-[85%]">
                    {/* Hover actions (on left for own, right for others) */}
                    {isOwn && !isDeleted && (
                      <div className="opacity-0 group-hover/msg:opacity-100 flex items-center gap-0.5 transition-opacity">
                        <button
                          onClick={() => {
                            setEditingId(m.id);
                            setEditText(m.text);
                          }}
                          className={`p-1 rounded hover:bg-black/10 transition-colors ${
                            isLight ? "text-[#6B685F]" : "text-[#98958A]"
                          }`}
                          title="Edit message"
                          aria-label="Edit message"
                        >
                          <Edit2 className="h-3 w-3" />
                        </button>
                        <button
                          onClick={() => handleDeleteMessage(m.id)}
                          className={`p-1 rounded hover:bg-black/10 transition-colors ${
                            isLight ? "text-[#6B685F]" : "text-[#98958A]"
                          }`}
                          title="Delete message"
                          aria-label="Delete message"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    )}

                    {!isOwn && !isDeleted && role === "owner" && (
                      <div className="opacity-0 group-hover/msg:opacity-100 flex items-center gap-0.5 transition-opacity order-last">
                        <button
                          onClick={() => handleDeleteMessage(m.id)}
                          className={`p-1 rounded hover:bg-black/10 transition-colors ${
                            isLight ? "text-[#6B685F]" : "text-[#98958A]"
                          }`}
                          title="Delete message (as owner)"
                          aria-label="Delete message"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    )}

                    {/* Bubble */}
                    <div
                      className={`px-3 py-2 rounded-2xl text-[12.5px] leading-relaxed break-words min-w-0 ${
                        isDeleted
                          ? isLight
                            ? "bg-black/5 text-[#8A8780] italic border border-black/5"
                            : "bg-white/5 text-[#737169] italic border border-white/5"
                          : isOwn
                          ? "bg-[#B86B3C] text-[#F1EBDD] rounded-tr-sm"
                          : isLight
                          ? "bg-white text-[#1E1F1D] border border-[rgba(0,0,0,0.08)] rounded-tl-sm shadow-xs"
                          : "bg-[#1C1D1B] text-[#F1EBDD] border border-[rgba(241,235,221,0.08)] rounded-tl-sm"
                      }`}
                    >
                      {isDeleted ? (
                        <span>This message was deleted</span>
                      ) : (
                        renderMessageContent(m.text, isLight, members, isOwn)
                      )}
                      {m.editedAt && !isDeleted && (
                        <span
                          className={`text-[9.5px] ml-1.5 select-none ${
                            isOwn ? "text-[#F1EBDD]/70" : isLight ? "text-[#6B685F]" : "text-[#98958A]"
                          }`}
                        >
                          (edited)
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {/* Delivery status / retry */}
                {isOwn && m.localStatus === "failed" && (
                  <div className="flex items-center gap-1.5 mt-1 text-[10px] text-red-500 font-medium">
                    <span>Failed to send</span>
                    <button
                      onClick={() => handleRetryMessage(m)}
                      className="underline flex items-center gap-0.5 hover:text-red-400"
                    >
                      <RotateCcw className="h-2.5 w-2.5" /> Retry
                    </button>
                  </div>
                )}
                {isOwn && m.localStatus === "sending" && (
                  <span className={`text-[9.5px] mt-0.5 ${isLight ? "text-[#6B685F]" : "text-[#98958A]"}`}>
                    Sending…
                  </span>
                )}
              </div>
            </React.Fragment>
          );
        })}
      </div>

      {/* Floating scroll to bottom / new messages pill */}
      {showScrollBottom && (
        <div className="relative flex justify-center">
          <button
            onClick={() => scrollToBottom(true)}
            className="absolute bottom-2 px-3 py-1 rounded-full bg-[#B86B3C] text-[#F1EBDD] text-[11px] font-semibold shadow-md flex items-center gap-1 hover:bg-[#A05C33] transition-transform animate-bounce"
          >
            <span>New messages</span>
            <ChevronDown className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Typing indicator */}
      {typingText && (
        <div className="px-4 py-1 text-[11px] italic text-[#B86B3C] animate-pulse shrink-0">
          {typingText}
        </div>
      )}

      {/* Input area */}
      <form
        onSubmit={handleSendMessage}
        className={`p-3 border-t shrink-0 ${
          isLight ? "border-[rgba(0,0,0,0.08)] bg-[#E6E1D8]/60" : "border-[rgba(241,235,221,0.06)] bg-[#111210]"
        }`}
      >
        <div
          className={`flex items-end gap-2 rounded-xl p-1.5 border transition-all ${
            isLight
              ? "bg-white border-[rgba(0,0,0,0.12)] focus-within:border-[#B86B3C]"
              : "bg-[#181917] border-[rgba(241,235,221,0.1)] focus-within:border-[#B86B3C]"
          }`}
        >
          <div className="min-w-0 flex-1"><MentionTextarea label="Chat message" members={members} placement="above" submitOnEnter
            value={inputText}
            onChange={handleTextChange}
            onSubmit={() => { void handleSendMessage(); }}
            placeholder="Type a message… (Enter to send, @ to mention)"
            rows={1}
            className={`block min-h-[28px] w-full text-[12.5px] bg-transparent outline-none resize-none px-2 py-1 max-h-[100px] leading-relaxed ${
              isLight ? "text-[#1E1F1D] placeholder-[#8A8780]" : "text-[#F1EBDD] placeholder-[#737169]"
            }`}
          /></div>
          <button
            type="submit"
            disabled={!inputText.trim()}
            className="p-1.5 rounded-lg bg-[#B86B3C] text-[#F1EBDD] hover:bg-[#A05C33] disabled:opacity-30 disabled:hover:bg-[#B86B3C] transition-colors shrink-0"
            title="Send Message"
            aria-label="Send Message"
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        </div>
      </form>
      {dialog}
    </div>
  );
};
