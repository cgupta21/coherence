import type { ReactNode } from "react";
import Link from "next/link";

export function PublicInformation({ title, sections }: { title: string; sections: { title: string; content: ReactNode }[] }) {
  return <div className="public-page min-h-screen w-full bg-[#101110] text-[#F1EBDD] flex flex-col">
    <header className="border-b border-white/10 px-4 sm:px-6 py-4"><Link href="/" className="inline-flex min-h-11 items-center text-[14px] text-[#D8C7A5]">← Back to Home</Link></header>
    <main className="w-full min-w-0 max-w-[720px] mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-7 flex-1 break-words">
      <h1 className="sora text-[30px] font-semibold">{title}</h1>
      <p className="text-[14px] leading-relaxed text-[#D8C7A5]">Updated 3 December 2026. Coherence is an independently developed software project. Verified operator identity, support and privacy contacts, and legal review are pending. These notices describe the current project; they are not a professionally reviewed service agreement or a compliance certification.</p>
      {sections.map(section => <section key={section.title} className="space-y-3"><h2 className="sora text-[19px] font-semibold">{section.title}</h2><div className="text-[15px] leading-[1.75] text-[#D8C7A5] space-y-3">{section.content}</div></section>)}
      <nav aria-label="Project information" className="flex flex-wrap gap-4 text-[14px] underline"><Link href="/privacy-policy">Privacy Policy</Link><Link href="/terms-of-service">Terms of Service</Link><Link href="/cookie-policy">Cookie Policy</Link></nav>
    </main><footer className="px-4 py-6 text-center text-[13px] text-[#98958A]">Coherence · Independent software project</footer>
  </div>;
}
