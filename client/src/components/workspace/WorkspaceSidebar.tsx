"use client";

import React from "react";
import Link from "next/link";
import { UserAvatar } from "@/components/common/UserAvatar";
import { CoherenceLogo } from "@/components/common/CoherenceLogo";
import {
  Code2,
  Presentation,
  Table2,
  FileText,
  StickyNote,
  Star,
  Clock,
  Settings,
  Plus,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Trash2,
  Users,
  LogOut,
  Loader2,
  Pencil,
} from "lucide-react";
import { DocCategory, WorkspaceFolder } from "@/types/workspace";
import { NewMenu } from "./NewMenu";
import { useAuth } from "@/context/AuthContext";

interface WorkspaceSidebarProps {
  currentTab: string;
  onTabChange: (tab: string) => void;
  workspaces: WorkspaceFolder[];
  selectedWorkspace: string;
  onSelectWorkspace: (name: string) => void;
  onNewDoc: (category: DocCategory) => void;
  onNewWorkspace: () => void;
  onDeleteWorkspace?: (id: string) => void;
  onRenameWorkspace?: (id: string) => void;
  deletingWorkspaceId?: string | null;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  isOnline: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  isLight: boolean;
  userName: string;
  userEmail: string;
  userAvatar?: string | null;
}

export const WorkspaceSidebar: React.FC<WorkspaceSidebarProps> = ({
  currentTab,
  onTabChange,
  workspaces,
  selectedWorkspace,
  onSelectWorkspace,
  onNewDoc,
  onNewWorkspace,
  onDeleteWorkspace,
  onRenameWorkspace,
  deletingWorkspaceId,
  searchQuery,
  onSearchChange,
  isOnline,
  collapsed,
  onToggleCollapse,
  isLight,
  userName,
  userEmail,
  userAvatar,
}) => {
  const mainNav = [
    { id: "all", label: "All Documents", icon: FileText },
    { id: "notes", label: "Quick Notes", icon: StickyNote },
    { id: "code", label: "Code Workspaces", icon: Code2 },
    { id: "slides", label: "Presentations", icon: Presentation },
    { id: "sheets", label: "Spreadsheets", icon: Table2 },
    { id: "starred", label: "Starred", icon: Star },
    { id: "recent", label: "Recent", icon: Clock },
    { id: "shared", label: "Shared with me", icon: Users },
    { id: "trash", label: "Trash", icon: Trash2 },
  ];
  let logout: (() => void) | undefined;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    logout = useAuth().logout;
  } catch {
    logout = undefined;
  }

  const handleSignOut = () => {
    logout?.();
  };

  if (collapsed) {
    return (
      <aside
        className={`w-[68px] shrink-0 border-r flex flex-col h-full min-h-0 select-none items-center py-3.5 justify-between transition-all duration-200 ${
          isLight
            ? "border-[rgba(0,0,0,0.08)] bg-[#EDE9E1]"
            : "border-[rgba(241,235,221,0.06)] bg-[#141513]"
        }`}
      >
        <div className="flex flex-col items-center gap-4 w-full flex-1 min-h-0">
          <button
            onClick={onToggleCollapse}
            className={`p-2 rounded-xl transition-colors ${
              isLight
                ? "hover:bg-black/5 text-[#6B685F]"
                : "hover:bg-white/5 text-[#98958A]"
            }`}
            title="Expand Sidebar"
          >
            <PanelLeftOpen className="h-5 w-5" />
          </button>

          <NewMenu onCreate={onNewDoc} isLight={isLight} variant="icon" />

          <div className="w-8 h-px shrink-0 bg-current opacity-10 my-1" />

          <div className="w-full flex-1 min-h-0 overflow-y-auto overscroll-contain sidebar-scroll">
            <div className="flex flex-col items-center gap-4">
              {mainNav.map((item) => {
                const Icon = item.icon;
                const active = currentTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      onTabChange(item.id);
                      onSelectWorkspace("");
                    }}
                    className={`p-2.5 rounded-xl transition-colors ${
                      active
                        ? "bg-[#B86B3C] text-white"
                        : isLight
                        ? "text-[#6B685F] hover:bg-black/5"
                        : "text-[#98958A] hover:bg-white/5"
                    }`}
                    title={item.label}
                  >
                    <Icon className="h-4 w-4" />
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Bottom Profile Link & Sign out */}
        <div className="flex flex-col items-center gap-2 shrink-0 pt-4">
          <Link
            href="/profile"
            className="h-9 w-9 rounded-full bg-[#B86B3C] text-white grid place-items-center text-[12px] font-bold sora shadow-sm hover:opacity-90 transition-opacity overflow-hidden"
            title="Profile & Settings"
          >
            <UserAvatar avatar={userAvatar} name={userName} size={36} />
          </Link>
          <Link
            href="/"
            onClick={handleSignOut}
            className={`h-8 w-8 rounded-lg grid place-items-center transition-colors ${
              isLight ? "text-[#6B685F] hover:text-[#1E1F1D] hover:bg-black/5" : "text-[#98958A] hover:text-[#F1EBDD] hover:bg-white/5"
            }`}
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut className="h-4 w-4" />
          </Link>
        </div>
      </aside>
    );
  }

  return (
    <aside
      className={`w-[210px] xl:w-[250px] 2xl:w-[280px] shrink-0 border-r flex flex-col h-full min-h-0 select-none transition-all duration-200 ${
        isLight
          ? "border-[rgba(0,0,0,0.08)] bg-[#EDE9E1] text-[#1E1F1D]"
          : "border-[rgba(241,235,221,0.06)] bg-[#141513] text-[#F1EBDD]"
      }`}
    >
      {/* Top Brand Header */}
      <div
        className={`p-4 border-b flex items-center justify-between gap-2 shrink-0 ${
          isLight ? "border-[rgba(0,0,0,0.08)]" : "border-[rgba(241,235,221,0.06)]"
        }`}
      >
        <Link href="/" className="inline-flex items-center shrink-0 hover:opacity-90 transition-opacity">
          <CoherenceLogo size="sm" />
        </Link>

        <div className="flex items-center gap-1.5 shrink-0">
          <span
            role="status"
            aria-label={isOnline ? "Online" : "Offline"}
            title={isOnline ? "Online" : "Offline"}
            className={`h-5 flex items-center gap-1.5 px-2 rounded-full text-[10px] leading-none font-medium border ${
              isOnline
                ? "bg-[#7A8B6F]/15 border-[#7A8B6F]/30 text-[#7A8B6F]"
                : "bg-[#B86B3C]/15 border-[#B86B3C]/30 text-[#B86B3C]"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isOnline ? "bg-[#7A8B6F] animate-pulse" : "bg-[#B86B3C]"
              }`}
            />
            <span className="hidden xl:inline">{isOnline ? "Online" : "Offline"}</span>
          </span>

          <button
            onClick={onToggleCollapse}
            className={`h-7 w-7 grid place-items-center shrink-0 rounded-lg transition-colors ${
              isLight
                ? "hover:bg-black/5 text-[#6B685F]"
                : "hover:bg-white/5 text-[#98958A]"
            }`}
            title="Collapse Sidebar"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Primary Action Button */}
      <div className="p-4 pb-2 space-y-2 shrink-0">
        <NewMenu onCreate={onNewDoc} isLight={isLight} variant="full" />

        {/* Quick Search */}
        <div className="relative mt-2">
          <Search
            className={`absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 ${
              isLight ? "text-[#6B685F]" : "text-[#98958A]"
            }`}
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search docs, notes & tags..."
            className={`w-full h-[36px] rounded-lg border pl-8 pr-3 text-[12.5px] outline-none transition-colors ${
              isLight
                ? "border-[rgba(0,0,0,0.1)] bg-[#FAF8F5] text-[#1E1F1D] placeholder-[#6B685F]/50 focus:border-[#B86B3C]"
                : "border-[rgba(241,235,221,0.08)] bg-[#101110] text-[#F1EBDD] placeholder-[#98958A]/50 focus:border-[#B86B3C]"
            }`}
          />
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain sidebar-scroll">
        {/* Main Nav Items */}
        <div
          className={`px-3 py-3 space-y-1 border-b ${
            isLight ? "border-[rgba(0,0,0,0.06)]" : "border-[rgba(241,235,221,0.05)]"
          }`}
        >
          {mainNav.map((item) => {
            const Icon = item.icon;
            const active = currentTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  onTabChange(item.id);
                  onSelectWorkspace("");
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors ${
                  active
                    ? "bg-[#B86B3C]/15 text-[#B86B3C] border border-[#B86B3C]/30 font-semibold"
                    : isLight
                    ? "text-[#6B685F] hover:bg-black/5 hover:text-[#1E1F1D]"
                    : "text-[#98958A] hover:bg-[rgba(241,235,221,0.04)] hover:text-[#F1EBDD]"
                }`}
              >
                <Icon
                  className={`h-4 w-4 ${
                    active
                      ? "text-[#B86B3C]"
                      : isLight
                      ? "text-[#6B685F]"
                      : "text-[#98958A]"
                  }`}
                />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Workspaces List */}
        <div className="px-3 py-3 space-y-1">
          <div
            className={`flex items-center justify-between px-2 pb-1.5 text-[11px] font-semibold tracking-wider uppercase sora ${
              isLight ? "text-[#6B685F]" : "text-[#98958A]"
            }`}
          >
            <span>Workspaces</span>
            <button
              onClick={onNewWorkspace}
              className="hover:text-[#B86B3C] transition-colors p-1"
              title="Create Workspace"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {workspaces.map((ws) => {
            const isSelected = selectedWorkspace === ws.name;
            return (
              <div key={ws.id} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onSelectWorkspace(ws.name)}
                  className={`flex-1 min-w-0 flex items-center justify-between px-3 py-2 rounded-lg text-[12.5px] transition-colors group ${
                    isSelected
                      ? isLight
                        ? "bg-black/8 text-[#1E1F1D] font-semibold"
                        : "bg-[rgba(241,235,221,0.08)] text-[#F1EBDD] font-medium"
                      : isLight
                      ? "text-[#6B685F] hover:bg-black/4 hover:text-[#1E1F1D]"
                      : "text-[#98958A] hover:bg-[rgba(241,235,221,0.03)] hover:text-[#F1EBDD]"
                  }`}
                >
                  <div className="flex items-center gap-2.5 truncate">
                    <span
                      className="h-2 w-2 rounded-full shrink-0"
                      style={{ backgroundColor: ws.color }}
                    />
                    <span className="truncate">{ws.name}</span>
                  </div>
                  <span
                    className={`text-[11px] ${
                      isLight ? "text-[#6B685F]/70" : "text-[#98958A]/70"
                    }`}
                  >
                    {ws.count}
                  </span>
                </button>
                {onRenameWorkspace && (
                  <button
                    type="button"
                    aria-label={`Rename workspace ${ws.name}`}
                    title={`Rename workspace ${ws.name}`}
                    disabled={!isOnline || !!deletingWorkspaceId}
                    onClick={() => onRenameWorkspace(ws.id)}
                    className="shrink-0 p-2 rounded-lg text-[#98958A] hover:text-[#B86B3C] hover:bg-[#B86B3C]/10 disabled:opacity-30 disabled:cursor-not-allowed"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
                {onDeleteWorkspace && (
                  <button
                    type="button"
                    aria-label={`Delete workspace ${ws.name}`}
                    title={`Delete workspace ${ws.name}`}
                    disabled={!isOnline || !!deletingWorkspaceId}
                    aria-busy={deletingWorkspaceId === ws.id}
                    onClick={() => onDeleteWorkspace(ws.id)}
                    className={`shrink-0 rounded-lg p-1.5 hover:bg-red-500/10 hover:text-red-500 disabled:opacity-30 disabled:cursor-not-allowed ${isLight ? "text-[#6B685F]" : "text-[#98958A]"}`}
                  >
                    {deletingWorkspaceId === ws.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* User Profile Card & Sign out */}
      <div
        className={`p-3 border-t flex flex-col gap-2 shrink-0 ${
          isLight
            ? "border-[rgba(0,0,0,0.08)] bg-[#E6E1D8]"
            : "border-[rgba(241,235,221,0.06)] bg-[#111210]"
        }`}
      >
        <Link
          href="/profile"
          className={`flex items-center gap-2.5 rounded-xl p-2.5 transition-colors group ${
            isLight
              ? "bg-white/80 hover:bg-white text-[#1E1F1D] border border-[rgba(0,0,0,0.06)]"
              : "bg-[rgba(241,235,221,0.04)] hover:bg-[rgba(241,235,221,0.08)] text-[#F1EBDD]"
          }`}
          title="Open Profile & Settings"
        >
          <div className="h-8 w-8 rounded-full bg-[#B86B3C] grid place-items-center text-[12px] font-bold text-white shadow-inner overflow-hidden">
            <UserAvatar avatar={userAvatar} name={userName} size={32} />
          </div>
          <div className="flex-1 min-w-0 leading-tight">
            <div className="text-[12.5px] font-semibold truncate sora group-hover:text-[#B86B3C] transition-colors">
              {userName}
            </div>
            <div
              className={`text-[11px] truncate ${
                isLight ? "text-[#6B685F]" : "text-[#98958A]"
              }`}
            >
              {userEmail}
            </div>
          </div>
          <Settings className="h-4 w-4 opacity-50 group-hover:opacity-100 transition-opacity" />
        </Link>
        <Link
          href="/"
          onClick={handleSignOut}
          className={`flex items-center justify-center gap-2 w-full py-1.5 px-3 rounded-lg text-[12px] font-medium transition-colors ${
            isLight
              ? "text-[#6B685F] hover:text-[#1E1F1D] hover:bg-black/5"
              : "text-[#98958A] hover:text-[#F1EBDD] hover:bg-white/5"
          }`}
          title="Sign out of Coherence"
        >
          <LogOut className="h-3.5 w-3.5" />
          <span>Sign out</span>
        </Link>
      </div>
    </aside>
  );
};
