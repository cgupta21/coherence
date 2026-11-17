import React from "react";
import { CoherenceLogo } from "@/components/common/CoherenceLogo";
import { SIDEBAR_NAV_ITEMS, WORKSPACES } from "@/constants/landing-data";

export const MockupSidebar: React.FC = () => {
  return (
    <div className="hidden sm:flex w-[200px] shrink-0 flex-col border-r border-[rgba(241,235,221,0.06)] bg-[#191A18] p-4">
      <CoherenceLogo size="sm" className="px-1 mb-5" />

      {/* Main navigation list */}
      <div className="space-y-1">
        {SIDEBAR_NAV_ITEMS.map((item) => (
          <div
            key={item.label}
            className={`flex items-center gap-3 rounded-[10px] px-3 py-2 text-[12.5px] ${
              item.active
                ? "bg-[#B86B3C] text-[#F1EBDD] font-medium"
                : "text-[#98958A] hover:bg-[rgba(241,235,221,0.06)] hover:text-[#F1EBDD]"
            } transition-colors cursor-pointer`}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d={item.icon} />
            </svg>
            {item.label}
          </div>
        ))}
      </div>

      {/* Workspaces list */}
      <div className="mt-6">
        <div className="mb-3 flex items-center justify-between px-1">
          <span className="text-[11px] font-medium text-[#98958A]">
            Workspaces
          </span>
          <span className="text-[14px] text-[#98958A] cursor-pointer hover:text-[#F1EBDD] transition-colors">
            +
          </span>
        </div>
        <div className="space-y-1">
          {WORKSPACES.map((workspace) => (
            <div
              key={workspace.name}
              className={`flex items-center gap-2.5 rounded-[10px] px-3 py-2 text-[12.5px] ${
                workspace.active
                  ? "bg-[rgba(241,235,221,0.07)] text-[#F1EBDD]"
                  : "text-[#98958A] hover:bg-[rgba(241,235,221,0.04)] hover:text-[#F1EBDD]"
              } transition-colors cursor-pointer`}
            >
              <span
                className="h-2 w-2 rounded-full shrink-0"
                style={{ background: workspace.color }}
              />
              <span className="truncate">{workspace.name}</span>
            </div>
          ))}
        </div>
      </div>

      {/* User profile card */}
      <div className="mt-auto flex items-center gap-2 rounded-[12px] bg-[rgba(241,235,221,0.06)] p-2.5">
        <div className="h-7 w-7 rounded-full bg-[#D8C7A5] grid place-items-center text-[11px] font-bold text-[#101110]">
          Y
        </div>
        <div className="flex-1 leading-none">
          <div className="text-[12px] font-medium text-[#F1EBDD]">You</div>
          <div className="text-[10px] text-[#98958A]">you@coherence.co</div>
        </div>
      </div>
    </div>
  );
};
