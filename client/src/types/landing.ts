import type { ReactNode } from "react";

export interface NavItem {
  label: string;
}

export interface SidebarNavItem {
  label: string;
  active?: boolean;
  icon: string;
}

export interface WorkspaceItem {
  name: string;
  color: string;
  active?: boolean;
}

export interface CollaboratorItem {
  name: string;
  status: string;
  color: string;
  dot: string;
}

export interface ActivityItem {
  who: string;
  time: string;
}

export interface ObjectiveItem {
  text: string;
  checked: boolean;
}

export interface FeatureItem {
  icon: ReactNode;
  bg: string;
  title: string;
  desc: string;
}
