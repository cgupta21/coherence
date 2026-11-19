"use client";

import React, { useCallback, useState, useSyncExternalStore } from "react";
import {
  Users,
  Activity,
  PanelRightClose,
  MessageSquare,
} from "lucide-react";
import type { SyncStatus } from "@/lib/sync/SyncProvider";
import type { SyncProvider } from "@/lib/sync/SyncProvider";
import { colorFor, type Peer } from "@/lib/sync/useCollabDoc";
import type { Collaborator } from "@/lib/api";
import type { WorkspacePeer } from "@/lib/sync/useWorkspacePresence";
import { ChatPanel } from "./ChatPanel";
import { UserAvatar } from "@/components/common/UserAvatar";

interface PersonRow {
  key: string;
  name: string;
  avatar?: string | null;
  status: string;
  color: string;
  dot: string;
}

interface DocumentMetaPanelProps {
  isOnline: boolean;
  isLight: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  status: SyncStatus;
  peers: Peer[];
  workspacePeers?: WorkspacePeer[];
  members: Collaborator[];
  currentUserId: string;
  currentUserName: string;
  currentUserAvatar?: string | null;
  activity: { who: string; time: string }[];
  activityHasMore?: boolean;
  activityLoadingOlder?: boolean;
  onLoadOlderActivity?: () => void;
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
  isLight,
  collapsed = false,
  onToggleCollapse,
  status,
  peers,
  workspacePeers = [],
  members,
  currentUserId,
  currentUserName,
  currentUserAvatar,
  activity,
  activityHasMore = false,
  activityLoadingOlder = false,
  onLoadOlderActivity,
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
  const subscribe = useCallback((notify: () => void) => provider?.subscribe(notify) ?? (() => {}), [provider]);
  const presenceSnapshot = useSyncExternalStore(subscribe, () => provider?.getSnapshot() ?? null, () => null);
  const meState = presenceSnapshot?.awarenessStates.find(([id]) => id === provider?.doc.clientID)?.[1];
  const meAway = !!meState?.away;

  // Deduplicate remote active peers by unique userId (excluding self)
  const activeRemoteUsers = new Map<string, {
    userId: string;
    name: string;
    avatar?: string | null;
    color: string;
    editing: boolean;
    typing: boolean;
    away: boolean;
  }>();

  for (const p of peers) {
    if (!p.userId || p.userId === currentUserId) continue;
    const existing = activeRemoteUsers.get(p.userId);
    if (!existing) {
      activeRemoteUsers.set(p.userId, {
        userId: p.userId,
        name: p.name,
        avatar: p.avatar,
        color: p.color || colorFor(p.userId),
        editing: !!p.editing,
        typing: !!p.typing,
        away: !!p.away,
      });
    } else {
      if (existing.avatar === undefined && p.avatar !== undefined) existing.avatar = p.avatar;
      if (p.editing) existing.editing = true;
      if (p.typing) existing.typing = true;
      existing.away = existing.away && !!p.away;
    }
  }

  const membersById = new Map(members.map((member) => [member.userId, member]));
  type KnownUser = { userId: string; name: string; avatar?: string | null; color: string };
  const knownUsers = new Map<string, KnownUser>();
  for (const u of activeRemoteUsers.values()) {
    knownUsers.set(u.userId, {
      userId: u.userId,
      name: u.name,
      avatar: u.avatar !== undefined ? u.avatar : membersById.get(u.userId)?.avatar,
      color: u.color,
    });
  }
  for (const m of members) {
    if (m.userId && m.userId !== currentUserId && !knownUsers.has(m.userId)) {
      knownUsers.set(m.userId, {
        userId: m.userId,
        name: m.name,
        avatar: m.avatar,
        color: colorFor(m.userId),
      });
    }
  }

  // Active count: current user (if online) + unique active remote collaborators
  const activeCount = (meOnline && !meAway ? 1 : 0) + [...activeRemoteUsers.values()].filter((peer) => !peer.away).length;

  // Build the complete collaborator list:
  // 1. Current user ("You")
  // 2. Active remote collaborators ("Online" or "Editing...")
  // 3. Offline collaborators ("Offline")
  const people: PersonRow[] = [
    {
      key: "me",
      name: `${currentUserName.split(" ")[0] || "You"} (You)`,
      avatar: currentUserAvatar,
      status: meOnline ? (meAway ? "Away" : meState?.editing ? "Editing..." : "Online · Viewing") : status === "connecting" ? "Connecting…" : "Offline",
      color: colorFor(currentUserId),
      dot: meOnline && !meAway ? meState?.editing ? TERRA : GREEN : GREY,
    },
    ...Array.from(activeRemoteUsers.values()).map((p) => ({
      key: `user-${p.userId}`,
      name: p.name,
      avatar: p.avatar !== undefined ? p.avatar : membersById.get(p.userId)?.avatar,
      status: p.away ? "Away" : p.editing ? "Editing..." : "Online · Viewing",
      color: p.color,
      dot: p.away ? GREY : p.editing ? TERRA : GREEN,
    })),
    ...(Array.from(knownUsers.values()) as KnownUser[])
      .filter((u: KnownUser) => !activeRemoteUsers.has(u.userId))
      .map((u: KnownUser) => ({
        key: `offline-${u.userId}`,
        name: u.name,
        avatar: u.avatar,
        status: workspacePeers.some((peer) => peer.userId === u.userId)
          ? workspacePeers.find((peer) => peer.userId === u.userId)?.away ? "Away · Workspace" : "Online · Workspace"
          : "Offline",
        color: u.color,
        dot: workspacePeers.some((peer) => peer.userId === u.userId && !peer.away) ? GREEN : GREY,
      })),
  ];

  if (collapsed) {
    return (
      <aside
        className={`w-[48px] shrink-0 border-l hidden xl:flex flex-col h-full select-none items-center py-3.5 transition-all duration-200 ${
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
                <UserAvatar avatar={user.avatar} name={user.name} size={24} />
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
      </aside>
    );
  }

  return (
    <aside
      className={`w-[230px] 2xl:w-[260px] shrink-0 border-l hidden xl:flex flex-col h-full min-h-0 overflow-hidden select-none transition-all duration-200 ${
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
        <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
          <ChatPanel
            key={docId}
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
        <div role="region" aria-label="Collaborators and sync timeline" tabIndex={0} className="panel-scroll flex-1 min-h-0 overflow-y-auto focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#B86B3C]">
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
                      <UserAvatar avatar={user.avatar} name={user.name} size={28} />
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
          <div className="p-4">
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
            {activityHasMore && onLoadOlderActivity && <button type="button" disabled={!isOnline || activityLoadingOlder}
              onClick={onLoadOlderActivity} className="mt-4 w-full rounded-lg border border-[#B86B3C]/30 px-3 py-2 text-xs text-[#B86B3C] disabled:opacity-50">
              {activityLoadingOlder ? "Loading activity…" : "Load older activity"}
            </button>}
          </div>

        </div>
      )}
    </aside>
  );
};
