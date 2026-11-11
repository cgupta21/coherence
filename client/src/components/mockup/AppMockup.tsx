import React from "react";
import { MockupSidebar } from "./MockupSidebar";
import { MockupEditor } from "./MockupEditor";
import { MockupActivity } from "./MockupActivity";

export const AppMockup: React.FC = () => {
  return (
    <div className="relative z-10 w-full max-w-full">
      {/* Grounded App Window Shell */}
      <div className="relative w-full max-w-full rounded-2xl border border-[rgba(241,235,221,0.08)] bg-[#181916] shadow-2xl overflow-hidden">
        {/* Mockup app body layout */}
        <div className="flex h-[560px] sm:h-[600px] lg:h-[576px]">
          <MockupSidebar />
          <MockupEditor />
          <MockupActivity />
        </div>
      </div>
    </div>
  );
};
