import React from "react";
import Link from "next/link";
import { CoherenceLogo } from "@/components/common/CoherenceLogo";
interface FooterProps { onActionClick?: (message: string) => void; }
export const Footer: React.FC<FooterProps> = () => <footer className="relative z-10 border-t border-white/10 bg-[#101110]/95 pt-16 pb-12 mt-20">
  <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-8"><div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-10 pb-10 border-b border-white/10">
    <div className="lg:col-span-2 space-y-4"><Link href="/" aria-label="Coherence home"><CoherenceLogo /></Link><p className="max-w-[340px] text-[14px] leading-relaxed text-[#98958A]">An independently developed web workspace for shared documents and account-specific offline drafts.</p></div>
    <nav aria-label="Product"><h2 className="sora text-[14px] font-semibold mb-3">Product</h2><ul className="space-y-2 text-[14px] text-[#D8C7A5]"><li><a className="inline-flex min-h-11 items-center" href="#features">Features</a></li><li><a className="inline-flex min-h-11 items-center" href="#how-it-works">How it Works</a></li><li><Link className="inline-flex min-h-11 items-center" href="/app">Open Workspace</Link></li></ul></nav>
    <nav aria-label="Project notices"><h2 className="sora text-[14px] font-semibold mb-3">Project</h2><ul className="space-y-2 text-[14px] text-[#D8C7A5]"><li><a className="inline-flex min-h-11 items-center" href="#about">About Coherence</a></li><li><Link className="inline-flex min-h-11 items-center" href="/privacy-policy">Privacy Policy</Link></li><li><Link className="inline-flex min-h-11 items-center" href="/terms-of-service">Terms of Service</Link></li><li><Link className="inline-flex min-h-11 items-center" href="/cookie-policy">Cookie Policy</Link></li></ul></nav>
    <div><h2 className="sora text-[14px] font-semibold mb-3">Contact information</h2><p className="text-[14px] leading-relaxed text-[#98958A]">Verified operator identity and dedicated support and privacy contacts have not yet been published. Legal review is pending.</p></div>
  </div><p className="pt-7 text-[13px] text-[#98958A]">Coherence · Independent software project · Web application</p></div>
</footer>;
