import React from "react";
import { HardDriveDownload, RefreshCw, Layers } from "lucide-react";

export const HowItWorksSection: React.FC = () => {
  const steps = [
    {
      step: "01",
      icon: <HardDriveDownload className="h-5 w-5 text-[#B86B3C]" strokeWidth={1.5} />,
      title: "Keep account-specific drafts",
      desc: "The web client retains account-scoped drafts in IndexedDB when storage is available. Local copies are not encrypted; export important work.",
    },
    {
      step: "02",
      icon: <Layers className="h-5 w-5 text-[#B86B3C]" strokeWidth={1.5} />,
      title: "Conflict-free CRDT sync",
      desc: "Yjs merges authorized concurrent edits. Rejected writes and incompatible or oversized states require recovery rather than a false saved indicator.",
    },
    {
      step: "03",
      icon: <RefreshCw className="h-5 w-5 text-[#B86B3C]" strokeWidth={1.5} />,
      title: "Background synchronization",
      desc: "When connection and authorization are available, edits synchronize with PostgreSQL on the server. Synced requires a persistence acknowledgement.",
    },
  ];

  return (
    <section id="how-it-works" aria-label="How it works" className="relative z-10 py-20">
      <div className="mb-12 max-w-[640px]">
        <span className="text-[12px] font-medium text-[#7A8B6F] sora">
          How it works
        </span>
        <h2 className="sora text-[28px] sm:text-[32px] font-semibold text-[#F1EBDD] mt-2 tracking-[-0.02em]">
          Offline by design. Connected by default.
        </h2>
        <p className="mt-3 text-[15px] leading-[1.6] text-[#98958A]">
          Local drafts and server saves are separate. Unopened documents and private media are not guaranteed offline.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-8 pt-8 border-t border-[rgba(241,235,221,0.08)]">
        {steps.map((item, index) => (
          <div key={index} className="flex flex-col">
            <div className="flex items-center gap-3 mb-4">
              <span className="font-mono text-[13px] font-semibold text-[#B86B3C]">
                {item.step}
              </span>
              <div className="h-px flex-1 bg-[rgba(241,235,221,0.08)]" />
              <div className="grid h-8 w-8 place-items-center rounded-lg bg-[rgba(241,235,221,0.05)] border border-[rgba(241,235,221,0.08)] text-[#B86B3C]">
                {item.icon}
              </div>
            </div>

            <h3 className="sora text-[16px] font-semibold text-[#F1EBDD] mb-2">
              {item.title}
            </h3>
            <p className="text-[13.5px] leading-[1.65] text-[#98958A]">
              {item.desc}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
};
