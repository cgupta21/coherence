import React from "react";
import { FEATURE_CARDS } from "@/constants/landing-data";

export const FeaturesGrid: React.FC = () => {
  const leadFeature = FEATURE_CARDS[1]; // Offline-First Architecture
  const otherFeatures = [FEATURE_CARDS[0], FEATURE_CARDS[2], FEATURE_CARDS[3]];

  return (
    <section id="features" aria-label="Features" className="relative z-10 pt-12 pb-20">
      <div className="mb-8">
        <span className="text-[12px] font-medium text-[#B86B3C] sora">
          Local resilience
        </span>
        <h2 className="sora text-[28px] sm:text-[32px] font-semibold text-[#F1EBDD] mt-2 tracking-[-0.02em]">
          Engineered for focus and instant response
        </h2>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Lead anchor feature */}
        <div className="lg:col-span-6 rounded-2xl border border-[rgba(241,235,221,0.08)] bg-[#181916] p-7 flex flex-col justify-between">
          <div>
            <div className="mb-6 grid h-10 w-10 place-items-center rounded-xl bg-[rgba(241,235,221,0.05)] border border-[rgba(241,235,221,0.08)] text-[#B86B3C]">
              {leadFeature.icon}
            </div>
            <h3 className="sora text-[19px] font-semibold text-[#F1EBDD]">
              {leadFeature.title}
            </h3>
            <p className="mt-3 text-[14px] leading-[1.65] text-[#98958A]">
              {leadFeature.desc}
            </p>
          </div>

          <div className="mt-8 pt-6 border-t border-[rgba(241,235,221,0.06)] grid grid-cols-3 gap-4 text-[12px]">
            <div>
              <div className="text-[#A8A398] font-medium">Local Store</div>
              <div className="text-[#807B70] mt-0.5">IndexedDB</div>
            </div>
            <div>
              <div className="text-[#A8A398] font-medium">Conflict Res</div>
              <div className="text-[#807B70] mt-0.5">Yjs CRDTs</div>
            </div>
            <div>
              <div className="text-[#A8A398] font-medium">Persistence</div>
              <div className="text-[#807B70] mt-0.5">Server PostgreSQL</div>
            </div>
          </div>
        </div>

        {/* Supporting features stack */}
        <div className="lg:col-span-6 flex flex-col gap-4">
          {otherFeatures.map((card, index) => (
            <div
              key={index}
              className="rounded-2xl border border-[rgba(241,235,221,0.08)] bg-[#181916] p-5 flex items-start gap-4"
            >
              <div className="shrink-0 mt-0.5 grid h-9 w-9 place-items-center rounded-lg bg-[rgba(241,235,221,0.05)] border border-[rgba(241,235,221,0.08)] text-[#B86B3C]">
                {card.icon}
              </div>
              <div>
                <h3 className="sora text-[15px] font-semibold text-[#F1EBDD]">
                  {card.title}
                </h3>
                <p className="mt-1 text-[13px] leading-[1.6] text-[#98958A]">
                  {card.desc}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};
