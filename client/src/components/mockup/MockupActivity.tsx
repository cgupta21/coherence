import React from "react";
import { COLLABORATORS, RECENT_ACTIVITIES } from "@/constants/landing-data";

export const MockupActivity: React.FC = () => {
  return (
    <div className="hidden lg:flex w-[176px] shrink-0 flex-col border-l border-[rgba(241,235,221,0.06)] bg-[#191A18] p-4">
      {/* Collaborators Header */}
      <div className="mb-4 flex items-center justify-between">
        <span className="text-[11px] font-semibold tracking-[0.8px] text-[#F1EBDD]">
          Collaborators
        </span>
        <span className="rounded-md bg-[rgba(122,139,111,0.15)] px-2 py-0.5 text-[10px] font-medium text-[#7A8B6F]">
          3 Online
        </span>
      </div>

      {/* Collaborators List */}
      <div className="space-y-3">
        {COLLABORATORS.map((collab) => (
          <div key={collab.name} className="flex items-center gap-2.5">
            <div className="relative">
              <div
                className="h-8 w-8 rounded-full grid place-items-center text-[11px] font-bold text-[#101110]"
                style={{ background: collab.color }}
              >
                {collab.name[0]}
              </div>
              <span
                className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#191A18]"
                style={{ background: collab.dot }}
              />
            </div>
            <div className="leading-tight">
              <div className="text-[11.5px] font-medium text-[#F1EBDD]">
                {collab.name}
              </div>
              <div
                className={`text-[10px] ${
                  collab.status === "Editing..."
                    ? "text-[#B86B3C]"
                    : "text-[#98958A]"
                }`}
              >
                {collab.status}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Activity Timeline */}
      <div className="mt-6">
        <div className="mb-3 text-[11px] font-semibold tracking-[0.8px] text-[#F1EBDD]">
          Activity
        </div>
        <div className="space-y-3 border-l border-[rgba(241,235,221,0.08)] pl-3">
          {RECENT_ACTIVITIES.map((activity, index) => (
            <div key={index} className="relative">
              <div className="absolute -left-[17px] top-1 h-2 w-2 rounded-full bg-[#1B1C19] border border-[#B86B3C]" />
              <div className="text-[11px] text-[#F1EBDD]/80">
                {activity.who}
              </div>
              <div className="text-[10px] text-[#98958A]">{activity.time}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Illustrative persistence status */}
      <div className="mt-auto rounded-[12px] bg-[#1E1F1C] border border-[rgba(241,235,221,0.06)] p-3">
        <div className="flex items-center gap-2 text-[11px] font-medium text-[#F1EBDD]">
          <span className="h-2 w-2 rounded-full bg-[#7A8B6F] animate-pulse" />
          Synced • Server acknowledged
        </div>
        <div className="mt-1 text-[10px] leading-[1.4] text-[#98958A]">
          Illustrative preview. Local drafts and server acknowledgements are separate.
        </div>
      </div>
    </div>
  );
};
