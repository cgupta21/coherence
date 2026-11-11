import React from "react";
import { cn } from "@/utils/cn";

interface CoherenceLogoProps {
  size?: "default" | "sm";
  showText?: boolean;
  className?: string;
}

export const CoherenceLogo: React.FC<CoherenceLogoProps> = ({
  size = "default",
  showText = true,
  className,
}) => {
  const isSm = size === "sm";

  return (
    <div className={cn("flex items-center", isSm ? "gap-2 px-1 pb-5" : "gap-[10px]", className)}>
      <div
        className={cn(
          "relative",
          isSm ? "h-[22px] w-[28px]" : "h-[28px] w-[36px]"
        )}
      >
        <div
          className={cn(
            "absolute left-0 top-0 rounded-full",
            isSm
              ? "h-[18px] w-[18px] border-[2px] border-[#B86B3C]"
              : "h-[24px] w-[24px] border-[3px] border-[#B86B3C]"
          )}
        />
        <div
          className={cn(
            "absolute rounded-full",
            isSm
              ? "left-[9px] top-[3px] h-[18px] w-[18px] border-[2px] border-[#7A8B6F]"
              : "left-[12px] top-[4px] h-[24px] w-[24px] border-[3px] border-[#7A8B6F]"
          )}
        />
      </div>

      {showText && (
        <span
          className={cn(
            "sora font-semibold text-current",
            isSm
              ? "text-[14px]"
              : "text-[19px] tracking-[-0.02em]"
          )}
        >
          Coherence
        </span>
      )}
    </div>
  );
};
