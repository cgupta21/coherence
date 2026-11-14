"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Users,
  Activity,
  Shield,
  Wifi,
  HardDrive,
  PanelRightClose,
  MessageSquare,
} from "lucide-react";
import type { SyncStatus } from "@/lib/sync/SyncProvider";
import type { SyncProvider } from "@/lib/sync/SyncProvider";
import { colorFor, type Peer } from "@/lib/sync/useCollabDoc";
import type { Collaborator } from "@/lib/api";
import { ChatPanel } from "./ChatPanel";

interface PersonRow {
  key: string;
  name: string;
  status: string;
  color: string;
  dot: string;
}

interface DocumentMetaPanelProps {
  isOnline: boolean;
  onToggleOnline: () => void;
  isLight: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  status: SyncStatus;
  pendingLocal: boolean;
  peers: Peer[];
  members: Collaborator[];
  currentUserId: string;
  currentUserName: string;
  activity: { who: string; time: string }[];
  docId?: string;
  role?: "owner" | "editor" | "viewer";
  provider?: SyncProvider | null;
  setTyping?: (isTyping: boolean) => void;
  unreadCount?: number;
  activeTab?: "collab" | "chat";
  onTabChange?: (tab: "collab" | "chat") => void;
  onUnreadChanged?: (count: number) => void;
}

export const DocumentMetaPanel: React.FC<DocumentMetaPanelProps> = ({
  isOnline,
  onToggleOnline,
  isLight,
  collapsed = false,
  onToggleCollapse,
  status,
  pendingLocal,
  peers,
  members,
  currentUserId,
  currentUserName,
  activity,
  docId,
  role = "viewer",
  provider = null,
  setTyping = () => {},
  unreadCount = 0,
  activeTab,
  onTabChange,
  onUnreadChanged,
}) => {
  const [internalTab, setInternalTab] = useState<"collab" | "chat">("collab");
  const tab = activeTab ?? internalTab;
  const setTab = onTabChange ?? setInternalTab;
  const GREEN = "#7A8B6F";
  const TERRA = "#B86B3C";
  const GREY = "#98958A";
  const meOnline = status === "synced" || status === "syncing";

  // Deduplicate remote active peers by unique userId (excluding self)
  const activeRemoteUsers = useMemo(() => {
    const map = new Map<string, {
      userId: string;
      name: string;
      color: string;
      editing: boolean;
      typing: boolean;
    }>();

    for (const p of peers) {
      if (!p.userId || p.userId === currentUserId) continue;
      const existing = map.get(p.userId);
      if (!existing) {
        map.set(p.userId, {
          userId: p.userId,
          name: p.name,
          color: p.color || colorFor(p.userId),
          editing: !!p.editing,
          typing: !!p.typing,
        });
      } else {
        if (p.editing) existing.editing = true;
        if (p.typing) existing.typing = true;
      }
    }
    return map;
  }, [peers, currentUserId]);

  type KnownUser = { userId: string; name: string; color: string };
  const [knownUsers, setKnownUsers] = useState<Map<string, KnownUser>>(() => {
    const init = new Map<string, KnownUser>();
    for (const m of members) {
      if (m.userId && m.userId !== currentUserId) {
        init.set(m.userId, { userId: m.userId, name: m.name, color: colorFor(m.userId) });
      }
    }
    return init;
  });

  useEffect(() => {
    setKnownUsers((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const u of activeRemoteUsers.values()) {
        const existing = next.get(u.userId);
        if (!existing || existing.name !== u.name || existing.color !== u.color) {
          next.set(u.userId, { userId: u.userId, name: u.name, color: u.color });
          changed = true;
        }
      }
      for (const m of members) {
        if (m.userId && m.userId !== currentUserId && !next.has(m.userId)) {
          next.set(m.userId, { userId: m.userId, name: m.name, color: colorFor(m.userId) });
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activeRemoteUsers, members, currentUserId]);

  // Active count: current user (if online) + unique active remote collaborators
  const activeCount = (meOnline ? 1 : 0) + activeRemoteUsers.size;

  // Build the complete collaborator list:
  // 1. Current user ("You")
  // 2. Active remote collaborators ("Online" or "Editing...")
  // 3. Offline collaborators ("Offline")
  const people: PersonRow[] = [
    {
      key: "me",
      name: `${currentUserName.split(" ")[0] || "You"} (You)`,
      status: meOnline ? "Online" : status === "connecting" ? "Connecting…" : "Offline",
      color: colorFor(currentUserId),
      dot: meOnline ? GREEN : GREY,
    },
    ...Array.from(activeRemoteUsers.values()).map((p) => ({
      key: `user-${p.userId}`,
      name: p.name,
      status: p.editing ? "Editing..." : "Online",
      color: p.color,
      dot: p.editing ? TERRA : GREEN,
    })),
    ...(Array.from(knownUsers.values()) as KnownUser[])
      .filter((u: KnownUser) => !activeRemoteUsers.has(u.userId))
      .map((u: KnownUser) => ({
        key: `offline-${u.userId}`,
        name: u.name,
        status: "Offline",
        color: u.color,
        dot: GREY,
      })),
  ];

  const statusText: Record<SyncStatus, string> = {
    offline: "Working offline. Changes are saved on this device and will sync automatically.",
    connecting: "Connecting to the sync server…",
    syncing: "Syncing changes with your collaborators…",
    synced: "Connected. Changes stream in real-time.",
  };
  if (collapsed) {
    return (
      <aside
        className={`w-[48px] shrink-0 border-l hidden xl:flex flex-col h-full select-none items-center py-3.5 justify-between transition-all duration-200 ${
          isLight
            ? "border-[rgba(0,0,0,0.08)] bg-[#EDE9E1] text-[#1E1F1D]"
            : "border-[rgba(241,235,221,0.06)] bg-[#141513] text-[#F1EBDD]"
        }`}
      >
        <div className="flex flex-col items-center gap-3 w-full">
          {onToggleCollapse && (
            <button
              onClick={() => {
                setTab("collab");
                onToggleCollapse();
              }}
              className={`p-2 rounded-xl transition-colors ${
                isLight
                  ? "hover:bg-black/5 text-[#6B685F] hover:text-[#1E1F1D]"
                  : "hover:bg-white/5 text-[#98958A] hover:text-[#F1EBDD]"
              }`}
              title="Expand Collaboration & Sync Panel"
              aria-label="Expand Collaboration Panel"
            >
              <Users className="h-4 w-4 text-[#B86B3C]" />
            </button>
          )}

          {onToggleCollapse && (
            <button
              onClick={() => {
                setTab("chat");
                onToggleCollapse();
              }}
              className={`p-2 rounded-xl transition-colors relative ${
                isLight
                  ? "hover:bg-black/5 text-[#6B685F] hover:text-[#1E1F1D]"
                  : "hover:bg-white/5 text-[#98958A] hover:text-[#F1EBDD]"
              }`}
              title="Document Chat"
              aria-label="Expand Chat Panel"
            >
              <MessageSquare className="h-4 w-4 text-[#B86B3C]" />
              {unreadCount > 0 && (
                <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-[#B86B3C]" />
              )}
            </button>
          )}

          <div className="w-6 h-px bg-current opacity-10 my-0.5" />

          {/* Collaborator Avatars (stacked/compact) */}
          <div className="flex flex-col items-center gap-2">
            {people.slice(0, 3).map((user) => (
              <div
                key={user.key}
                className="relative group cursor-pointer"
                title={`${user.name} (${user.status})`}
              >
                <div
                  className="h-6 w-6 rounded-full grid place-items-center text-[9px] font-bold text-[#101110]"
                  style={{ backgroundColor: user.color }}
                >
                  {user.name[0]}
                </div>
                <span
                  className="absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full border border-[#141513]"
                  style={{ backgroundColor: user.dot }}
                />
              </div>
            ))}
          </div>

          <div className="w-6 h-px bg-current opacity-10 my-0.5" />

          {/* Activity icon indicator */}
          <div
            className="p-1.5 rounded-lg text-[#7A8B6F]"
            title="Sync Timeline Active"
          >
            <Activity className="h-4 w-4" />
          </div>
        </div>

        {/* Bottom Online / SQLite indicator */}
        <div className="flex flex-col items-center gap-2">
          <button
            onClick={onToggleOnline}
            className={`p-1.5 rounded-lg transition-colors ${
              isOnline
                ? "text-[#7A8B6F] hover:bg-[#7A8B6F]/20"
                : "text-[#B86B3C] hover:bg-[#B86B3C]/20"
            }`}
            title={isOnline ? "Online Sync (Click to toggle)" : "Offline Mode (Click to toggle)"}
          >
            {isOnline ? <Wifi className="h-4 w-4" /> : <HardDrive className="h-4 w-4" />}
          </button>
        </div>
      </aside>
    );
  }

  return (
    <aside
      className={`w-[230px] 2xl:w-[260px] shrink-0 border-l hidden xl:flex flex-col h-full select-none transition-all duration-200 ${
        isLight
          ? "border-[rgba(0,0,0,0.08)] bg-[#EDE9E1] text-[#1E1F1D]"
          : "border-[rgba(241,235,221,0.06)] bg-[#141513] text-[#F1EBDD]"
      }`}
    >
      {/* Tabs Header */}
      <div
        className={`px-3 py-2 border-b flex items-center justify-between gap-1 shrink-0 ${
          isLight ? "border-[rgba(0,0,0,0.08)] bg-black/2" : "border-[rgba(241,235,221,0.06)] bg-white/2"
        }`}
      >
        <div className="flex items-center gap-1 min-w-0">
          <button
            onClick={() => setTab("collab")}
            className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-medium transition-colors ${
              tab === "collab"
                ? isLight
                  ? "bg-white text-[#B86B3C] shadow-xs font-semibold"
                  : "bg-[#1E1F1D] text-[#B86B3C] font-semibold"
                : isLight
                ? "text-[#6B685F] hover:text-[#1E1F1D]"
                : "text-[#98958A] hover:text-[#F1EBDD]"
            }`}
            title="Collaboration Panel"
            aria-label="Collaboration Tab"
          >
            <Users className="h-3 w-3 text-[#B86B3C]" />
            <span>Collab</span>
          </button>
          <button
            onClick={() => setTab("chat")}
            className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-medium transition-colors relative ${
              tab === "chat"
                ? isLight
                  ? "bg-white text-[#B86B3C] shadow-xs font-semibold"
                  : "bg-[#1E1F1D] text-[#B86B3C] font-semibold"
                : isLight
                ? "text-[#6B685F] hover:text-[#1E1F1D]"
                : "text-[#98958A] hover:text-[#F1EBDD]"
            }`}
            title="Document Chat"
            aria-label="Chat Tab"
          >
            <MessageSquare className="h-3 w-3 text-[#B86B3C]" />
            <span>Chat</span>
            {unreadCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-[#B86B3C] text-[#F1EBDD] text-[9.5px] font-bold">
                {unreadCount}
              </span>
            )}
          </button>
        </div>
        {onToggleCollapse && (
          <button
            onClick={onToggleCollapse}
            className={`p-1 rounded-md transition-colors ${
              isLight
                ? "hover:bg-black/8 text-[#6B685F] hover:text-[#1E1F1D]"
                : "hover:bg-white/10 text-[#98958A] hover:text-[#F1EBDD]"
            }`}
            title="Collapse Panel"
            aria-label="Collapse Collaboration Panel"
          >
            <PanelRightClose className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {tab === "chat" && docId ? (
        <div className="flex-1 min-h-0 flex flex-col">
          <ChatPanel
            docId={docId}
            role={role}
            currentUserId={currentUserId}
            currentUserName={currentUserName}
            provider={provider}
            peers={peers}
            setTyping={setTyping}
            isOnline={isOnline}
            isLight={isLight}
            onUnreadChanged={onUnreadChanged}
          />
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto flex flex-col min-h-0">
          {/* Collaborators Header */}
          <div
            className={`p-4 border-b ${
              isLight ? "border-[rgba(0,0,0,0.08)]" : "border-[rgba(241,235,221,0.06)]"
            }`}
          >
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold sora">
                <Users className="h-3.5 w-3.5 text-[#B86B3C]" />
                <span>Collaborators</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="px-2 py-0.5 rounded-full bg-[#7A8B6F]/20 text-[#7A8B6F] text-[10px] font-medium">
                  {activeCount} Active
                </span>
              </div>
            </div>

            {/* Collaborators List */}
            <div className="space-y-2.5">
              {people.map((user) => (
                <div key={user.key} className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="relative">
                      <div
                        className="h-7 w-7 rounded-full grid place-items-center text-[10px] font-bold text-[#101110]"
                        style={{ backgroundColor: user.color }}
                      >
                        {user.name[0]}
                      </div>
                      <span
                        className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border border-[#141513]"
                        style={{ backgroundColor: user.dot }}
                      />
                    </div>
                    <div className="leading-none">
                      <div
                        className={`text-[12px] font-medium ${
                          isLight ? "text-[#1E1F1D]" : "text-[#F1EBDD]"
                        }`}
                      >
                        {user.name}
                      </div>
                      <div
                        className={`text-[10px] mt-0.5 ${
                          user.status === "Editing..."
                            ? "text-[#B86B3C]"
                            : "text-[#98958A]"
                        }`}
                      >
                        {user.status}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Realtime Activity Stream */}
          <div
            className={`p-4 border-b ${
              isLight ? "border-[rgba(0,0,0,0.08)]" : "border-[rgba(241,235,221,0.06)]"
            }`}
          >
            <div className="flex items-center gap-1.5 text-[12px] font-semibold mb-3 sora">
              <Activity className="h-3.5 w-3.5 text-[#7A8B6F]" />
              <span>Sync Timeline</span>
            </div>

            <div
              className={`space-y-3 border-l pl-3 ${
                isLight ? "border-[rgba(0,0,0,0.12)]" : "border-[rgba(241,235,221,0.08)]"
              }`}
            >
              {activity.length === 0 && (
                <p className={`text-[11px] ${isLight ? "text-[#6B685F]" : "text-[#98958A]"}`}>No activity yet.</p>
              )}
              {activity.map((act, index) => (
                <div key={index} className="relative">
                  <div
                    className={`absolute -left-[17px] top-1 h-2 w-2 rounded-full border border-[#B86B3C] ${
                      isLight ? "bg-[#EDE9E1]" : "bg-[#161715]"
                    }`}
                  />
                  <p
                    className={`text-[11.5px] font-medium leading-tight ${
                      isLight ? "text-[#1E1F1D]" : "text-[#F1EBDD]/90"
                    }`}
                  >
                    {act.who}
                  </p>
                  <span
                    className={`text-[10px] ${
                      isLight ? "text-[#6B685F]" : "text-[#98958A]"
                    }`}
                  >
                    {act.time}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Network & Local Vault Simulation Card */}
          <div className="p-4 mt-auto space-y-3">
            <div
              className={`rounded-xl border p-3.5 space-y-2 transition-colors ${
                isLight
                  ? "border-[rgba(0,0,0,0.08)] bg-white text-[#1E1F1D] shadow-sm"
                  : "border-[rgba(241,235,221,0.08)] bg-[#191A18] text-[#F1EBDD]"
              }`}
            >
              <div className="flex items-center justify-between text-[11px]">
                <span className={isLight ? "text-[#6B685F]" : "text-[#98958A]"}>
                  Connection Mode
                </span>
                <button
                  onClick={onToggleOnline}
                  className={`px-2 py-0.5 rounded text-[10px] font-semibold transition-colors ${
                    isOnline
                      ? "bg-[#7A8B6F]/20 text-[#7A8B6F] hover:bg-[#7A8B6F]/30"
                      : "bg-[#B86B3C]/20 text-[#B86B3C] hover:bg-[#B86B3C]/30"
                  }`}
                >
                  {isOnline ? "Go offline" : "Go online"}
                </button>
              </div>

              <div className="flex items-center gap-2 text-[12px] font-semibold sora">
                <HardDrive
                  className={`h-3.5 w-3.5 ${
                    isLight ? "text-[#B86B3C]" : "text-[#D8C7A5]"
                  }`}
                />
                <span>Local Vault (IndexedDB)</span>
              </div>

              <p
                className={`text-[11px] leading-[1.4] ${
                  isLight ? "text-[#6B685F]" : "text-[#98958A]"
                }`}
              >
                {statusText[status]}
                {pendingLocal && status !== "synced" ? " Unsynced edits are waiting." : ""}
              </p>
            </div>

            <div
              className={`rounded-xl border p-2.5 flex items-center gap-2 text-[11px] transition-colors ${
                isLight
                  ? "border-[rgba(0,0,0,0.08)] bg-[#E6E1D8] text-[#3B5B30]"
                  : "border-[rgba(241,235,221,0.06)] bg-[#111210] text-[#7A8B6F]"
              }`}
            >
              <Shield className="h-3.5 w-3.5 shrink-0" />
              <span className="font-medium">Every edit is saved on this device first</span>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
