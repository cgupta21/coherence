import React from "react";
import Link from "next/link";

interface HeroSectionProps {
  onActionClick?: (message: string) => void;
}

export const HeroSection: React.FC<HeroSectionProps> = () => {
  return (
    <div className="relative z-10 flex flex-col justify-center w-full max-w-full">
      <div className="mb-4 sm:mb-6 inline-flex items-center gap-2">
        <span className="text-[12px] font-medium text-[#A8A398] sora">
          Real-time · Offline-first · Collaborative
        </span>
      </div>

      <h1 className="sora text-[38px] sm:text-[48px] lg:text-[54px] xl:text-[60px] leading-[1.05] tracking-[-0.03em] font-semibold text-[#F1EBDD]">
        Work together.
        <br />
        <span className="text-[#B86B3C]">Stay in sync.</span>
      </h1>

      <p className="mt-6 max-w-[440px] text-[15px] sm:text-[16px] leading-[1.6] text-[#98958A]">
        Coherence is a modern collaborative workspace that keeps your ideas,
        notes, and projects in sync — anytime, anywhere. Work together in
        real-time or offline, without losing a single update.
      </p>

      <div className="mt-8 flex flex-wrap items-center gap-4">
        <Link
          href="/signup"
          className="inline-flex h-12 items-center gap-2 rounded-xl bg-[#B86B3C] px-6 text-[14px] sm:text-[15px] font-semibold text-[#F1EBDD] transition-colors duration-150 hover:bg-[#a75f35] sora shadow-sm"
        >
          Get Started
          <span className="grid h-6 w-6 place-items-center rounded-lg bg-[#F1EBDD]/15">
            →
          </span>
        </Link>

        <Link
          href="/app"
          className="inline-flex h-12 items-center gap-2 rounded-xl border border-[rgba(241,235,221,0.14)] bg-transparent px-6 text-[14px] sm:text-[14.5px] font-medium text-[#F1EBDD] hover:bg-[rgba(241,235,221,0.06)] transition-colors duration-150 sora"
        >
          Open Workspace
        </Link>
      </div>
    </div>
  );
};
