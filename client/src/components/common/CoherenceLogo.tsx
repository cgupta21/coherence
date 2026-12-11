import React from "react";
import Image from "next/image";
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
    <div className={cn("flex items-center", isSm ? "gap-2" : "gap-[10px]", className)}>
      <Image
        src="/logos/Coherence_Logo_Icon.svg"
        alt={showText ? "" : "Coherence"}
        width={isSm ? 24 : 32}
        height={isSm ? 24 : 32}
        unoptimized
        className={cn(
          "shrink-0",
          isSm ? "h-6 w-6" : "h-8 w-8"
        )}
      />

      {showText && (
        <span
          className={cn(
            "sora font-semibold text-current whitespace-nowrap leading-none",
            isSm
              ? "text-[14px]"
              : "text-[19px] tracking-[-0.02em]"
          )}
        >
          coherence
        </span>
      )}
    </div>
  );
};
