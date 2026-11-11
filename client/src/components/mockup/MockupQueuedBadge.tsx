import React from "react";

export const MockupQueuedBadge: React.FC = () => {
  return (
    <div className="absolute -bottom-4 -left-4 hidden lg:flex items-center gap-2 rounded-full border border-[rgba(241,235,221,0.08)] bg-[#1B1C19] px-4 py-2 shadow-xl">
      <span className="grid h-6 w-6 place-items-center rounded-full bg-[#7A8B6F]">
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="white"
          strokeWidth="2"
        >
          <path d="M12 3v18M3 12h18" />
        </svg>
      </span>
      <span className="text-[12px] text-[#F1EBDD]">Offline changes queued</span>
      <span className="ml-2 h-1.5 w-1.5 rounded-full bg-[#7A8B6F]" />
    </div>
  );
};
