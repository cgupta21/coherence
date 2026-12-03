import React from "react";
import { Shield, SlidersHorizontal, Terminal, Cpu } from "lucide-react";

export const AboutSection: React.FC = () => {
  const highlights = [
    {
      icon: <Cpu className="h-5 w-5 text-[#B86B3C]" strokeWidth={1.5} />,
      title: "Local-First Speed",
      desc: "Edit local document state while synchronization and server persistence run separately.",
    },
    {
      icon: <Terminal className="h-5 w-5 text-[#B86B3C]" strokeWidth={1.5} />,
      title: "Open Format Sync",
      desc: "Export formats depend on the editor, including Markdown, office files, PDF and code ZIP archives.",
    },
    {
      icon: <Shield className="h-5 w-5 text-[#B86B3C]" strokeWidth={1.5} />,
      title: "Privacy by Design",
      desc: "Account-scoped drafts and server access controls separate accounts. Local copies are not encrypted.",
    },
    {
      icon: <SlidersHorizontal className="h-5 w-5 text-[#B86B3C]" strokeWidth={1.5} />,
      title: "Focused Interface",
      desc: "Designed to remove cognitive clutter and keep you in deep flow.",
    },
  ];

  return (
    <section id="about" aria-label="About" className="relative z-10 py-20">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 items-center">
        <div>
          <span className="text-[12px] font-medium text-[#B86B3C] sora">
            About Coherence
          </span>
          <h2 className="sora text-[28px] sm:text-[34px] font-semibold text-[#F1EBDD] mt-2 tracking-[-0.02em] leading-[1.25]">
            Productivity without connection anxiety.
          </h2>
          <p className="mt-4 text-[15px] leading-[1.7] text-[#98958A]">
            Coherence is an independently developed web workspace for documents, notes, code, spreadsheets and slides.
          </p>
          <p className="mt-3 text-[15px] leading-[1.7] text-[#98958A]">
            Previously opened documents can retain local drafts on this browser. The backend processes synchronized content; the application does not implement end-to-end encryption. Verified operator contacts and legal review remain pending.
          </p>
        </div>

        <div className="rounded-2xl border border-[rgba(241,235,221,0.08)] bg-[#181916] divide-y divide-[rgba(241,235,221,0.06)]">
          {highlights.map((item, idx) => (
            <div key={idx} className="p-5 flex items-start gap-4">
              <div className="shrink-0 mt-0.5 grid h-8 w-8 place-items-center rounded-lg bg-[rgba(241,235,221,0.05)] text-[#B86B3C]">
                {item.icon}
              </div>
              <div>
                <h3 className="sora text-[14.5px] font-semibold text-[#F1EBDD]">
                  {item.title}
                </h3>
                <p className="mt-1 text-[13px] leading-[1.6] text-[#98958A]">
                  {item.desc}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};
