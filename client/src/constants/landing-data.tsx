import type {
  SidebarNavItem,
  WorkspaceItem,
  CollaboratorItem,
  ActivityItem,
  ObjectiveItem,
  FeatureItem,
} from "@/types/landing";
import { Zap, WifiOff, ShieldCheck, Users } from "lucide-react";

export const NAV_ITEMS = ["Home", "Features", "How it Works", "About"] as const;

export const SIDEBAR_NAV_ITEMS: SidebarNavItem[] = [
  {
    label: "Home",
    active: true,
    icon: "M3 9.5L12 3l9 6.5V20a1 1 0 01-1 1h-4v-5H8v5H4a1 1 0 01-1-1V9.5z",
  },
  {
    label: "My Workspace",
    icon: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  },
  {
    label: "Shared with me",
    icon: "M12 12a4 4 0 100-8 4 4 0 000 8zM4 20c0-4 3.5-6 8-6s8 2 8 6v1H4v-1z",
  },
  {
    label: "Recent",
    icon: "M12 3a9 9 0 100 18 9 9 0 000-18z M12 7v5l3 2",
  },
  {
    label: "Offline",
    icon: "M12 3L2 12l2 2 4-4v8h4v-8l4 4 2-2L12 3z",
  },
  {
    label: "Settings",
    icon: "M12 15a3 3 0 100-6 3 3 0 000 6z M19.4 12.9a1 1 0 00.1-1.8l-2-1.2a6 6 0 00-.5-1.2l.7-2.2-2-2-.7 2.2a6 6 0 00-1.1-.6L12.9 4a1 1 0 00-1.8 0l-1 2.1a6 6 0 00-1.1.6L8.3 4.5l-2 2 .7 2.2a6 6 0 00-.5 1.2l-2 1.2a1 1 0 000 1.8l2 1.2c.1.4.3.8.5 1.2l-.7 2.2 2 2 .7-2.2c.4.2.8.4 1.1.6l1 2.1a1 1 0 001.8 0l1-2.1c.4-.2.8-.4 1.1-.6l.7 2.2 2-2-.7-2.2c.2-.4.4-.8.5-1.2l2-1.2z",
  },
];

export const WORKSPACES: WorkspaceItem[] = [
  { name: "Project Coherence", color: "#B86B3C", active: true },
  { name: "Design", color: "#7A8B6F" },
  { name: "Development", color: "#5C7A9A" },
  { name: "Personal", color: "#D8C7A5" },
];

export const COLLABORATORS: CollaboratorItem[] = [
  { name: "Chandan", status: "Editing...", color: "#D8C7A5", dot: "#B86B3C" },
  { name: "Teammate", status: "Online", color: "#7A8B6F", dot: "#7A8B6F" },
  { name: "Archith", status: "Online", color: "#5C7A9A", dot: "#7A8B6F" },
  { name: "You", status: "Offline", color: "#B86B3C", dot: "#98958A" },
];

export const RECENT_ACTIVITIES: ActivityItem[] = [
  { who: "Chandan edited", time: "2 mins ago" },
  { who: "Teammate added image", time: "5 mins ago" },
  { who: "You went offline", time: "10 mins ago" },
];

export const OBJECTIVES: ObjectiveItem[] = [
  { text: "Define project scope and deliverables", checked: true },
  { text: "Identify key stakeholders and roles", checked: false },
  { text: "Create timeline and milestones", checked: false },
];

export const FEATURE_CARDS: FeatureItem[] = [
  {
    icon: <Zap className="h-[18px] w-[18px] text-[#B86B3C]" strokeWidth={1.75} />,
    bg: "rgba(241,235,221,0.05)",
    title: "Real-Time Collaboration",
    desc: "Exchange edits with authorized collaborators over a live connection; timing depends on the network and workload.",
  },
  {
    icon: <WifiOff className="h-[18px] w-[18px] text-[#B86B3C]" strokeWidth={1.75} />,
    bg: "rgba(241,235,221,0.05)",
    title: "Offline-First Architecture",
    desc: "Previously opened drafts can remain available to their account. Reconnection requires valid authorization.",
  },
  {
    icon: <ShieldCheck className="h-[18px] w-[18px] text-[#B86B3C]" strokeWidth={1.75} />,
    bg: "rgba(241,235,221,0.05)",
    title: "Access Controls",
    desc: "Owner, editor, and viewer roles control who can access each document.",
  },
  {
    icon: <Users className="h-[18px] w-[18px] text-[#B86B3C]" strokeWidth={1.75} />,
    bg: "rgba(241,235,221,0.05)",
    title: "Multi-User Collaboration",
    desc: "Share documents and view live presence within tested resource and synchronization limits.",
  },
];
