"use client";


import Link from "next/link";
import { CoherenceLogo } from "@/components/common/CoherenceLogo";
import { NoiseOverlay } from "@/components/common/NoiseOverlay";
import {
  Compass,
  Home,
  LayoutDashboard,
  WifiOff
} from "lucide-react";

export default function NotFound() {
  return (
    <div className="relative h-screen w-full bg-[#101110] text-[#F1EBDD] flex flex-col justify-between selection:bg-[#B86B3C]/30 overflow-hidden">
      {/* Noise Texture & Ambient Glow */}
      <NoiseOverlay />

      {/* Warm Ambient Radial Blurs */}
      <div className="pointer-events-none absolute -top-40 left-1/2 -translate-x-1/2 h-[500px] w-[500px] rounded-full bg-[#B86B3C]/12 blur-[120px]" />
      <div className="pointer-events-none absolute bottom-0 right-10 h-[340px] w-[340px] rounded-full bg-[#7A8B6F]/10 blur-[100px]" />

      {/* Top Header */}
      <header className="relative z-20 flex items-center justify-between px-6 py-4 max-w-[1360px] mx-auto w-full shrink-0">
        <Link href="/" className="inline-block transition-transform hover:opacity-90">
          <CoherenceLogo size="sm" />
        </Link>
        <div className="flex items-center gap-2 px-3 py-1 rounded-full border border-[rgba(241,235,221,0.08)] bg-[#1B1C19]/80 text-[11px] text-[#98958A] sora">
          <WifiOff className="h-3.5 w-3.5 text-[#B86B3C]" />
          <span>Local Partition Intact</span>
        </div>
      </header>

      {/* Center 404 Visual Content */}
      <main className="relative z-10 mx-auto max-w-[720px] w-full px-4 py-2 sm:py-4 flex flex-col items-center text-center my-auto shrink-0">
        {/* Compact Compass + 404 Hero Lockup */}
        <div className="flex flex-col items-center gap-2.5 mb-3">
          <div className="relative grid h-14 w-14 place-items-center rounded-2xl border border-[rgba(241,235,221,0.12)] bg-[rgba(27,28,25,0.85)] shadow-[0_15px_40px_rgba(0,0,0,0.5)] backdrop-blur-xl">
            <Compass className="h-7 w-7 text-[#B86B3C] animate-[spin_24s_linear_infinite]" />
            <span className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-[#7A8B6F] animate-ping" />
            <span className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-[#7A8B6F]" />
          </div>

          <div className="sora font-extrabold text-[54px] sm:text-[64px] leading-none tracking-tight text-[#F1EBDD] select-none">
            4<span className="text-[#B86B3C]">0</span>4
          </div>
        </div>

        {/* Badge Indicator */}
        <div className="inline-flex items-center gap-2 rounded-full border border-[rgba(241,235,221,0.08)] bg-[#1B1C19]/90 px-3 py-0.5 mb-2.5">
          <span className="h-1.5 w-1.5 rounded-full bg-[#B86B3C]" />
          <span className="text-[10px] font-semibold tracking-[1.8px] text-[#D8C7A5] sora uppercase">
            Document Not Found
          </span>
        </div>

        {/* Heading & Narrative */}
        <h1 className="sora text-[24px] sm:text-[32px] font-bold text-[#F1EBDD] tracking-[-0.03em] leading-[1.15]">
          Lost in the decentralised void.
        </h1>
        <p className="mt-2.5 max-w-[460px] text-[13.5px] sm:text-[14px] leading-[1.55] text-[#98958A]">
          This route or cryptographic key does not map to any active workspace partition. It might have been relocated, deleted, or never synced.
        </p>

        {/* Action Buttons */}
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/app"
            className="flex h-[40px] items-center gap-2 rounded-full bg-[#B86B3C] px-5 text-[13px] font-semibold text-[#F1EBDD] shadow-[0_8px_20px_rgba(184,107,60,0.25)] hover:bg-[#a75f35] transition-all sora"
          >
            <LayoutDashboard className="h-3.5 w-3.5" />
            Open Workspace
          </Link>

          <Link
            href="/"
            className="flex h-[40px] items-center gap-2 rounded-full border border-[rgba(241,235,221,0.12)] bg-transparent px-5 text-[13px] font-medium text-[#F1EBDD] hover:bg-[rgba(241,235,221,0.05)] transition-colors sora"
          >
            <Home className="h-3.5 w-3.5 text-[#98958A]" />
            Back to Home
          </Link>
        </div>

        {/* Helpful Shortcuts Matrix */}
        <div className="mt-7 grid grid-cols-1 sm:grid-cols-3 gap-2.5 w-full max-w-[580px] text-left">
          <Link
            href="/app"
            className="group rounded-xl border border-[rgba(241,235,221,0.06)] bg-[rgba(27,28,25,0.6)] p-3 hover:border-[rgba(241,235,221,0.15)] hover:bg-[rgba(32,33,30,0.8)] transition-all backdrop-blur-md"
          >
            <div className="text-[11.5px] font-semibold text-[#F1EBDD] sora group-hover:text-[#B86B3C] transition-colors">
              Recent Documents →
            </div>
            <div className="text-[10.5px] text-[#98958A] mt-0.5">
              Resume your local drafts and notes
            </div>
          </Link>

          <Link
            href="/profile"
            className="group rounded-xl border border-[rgba(241,235,221,0.06)] bg-[rgba(27,28,25,0.6)] p-3 hover:border-[rgba(241,235,221,0.15)] hover:bg-[rgba(32,33,30,0.8)] transition-all backdrop-blur-md"
          >
            <div className="text-[11.5px] font-semibold text-[#F1EBDD] sora group-hover:text-[#B86B3C] transition-colors">
              Account &amp; Vault →
            </div>
            <div className="text-[10.5px] text-[#98958A] mt-0.5">
              Inspect storage and theme toggles
            </div>
          </Link>

          <Link
            href="/login"
            className="group rounded-xl border border-[rgba(241,235,221,0.06)] bg-[rgba(27,28,25,0.6)] p-3 hover:border-[rgba(241,235,221,0.15)] hover:bg-[rgba(32,33,30,0.8)] transition-all backdrop-blur-md"
          >
            <div className="text-[11.5px] font-semibold text-[#F1EBDD] sora group-hover:text-[#B86B3C] transition-colors">
              Switch Workspace →
            </div>
            <div className="text-[10.5px] text-[#98958A] mt-0.5">
              Authenticate into another cluster
            </div>
          </Link>
        </div>
      </main>

      {/* Footer Branding */}
      <footer className="relative z-10 py-3 text-center text-[11px] text-[#98958A] shrink-0">
        Error Code 404 • Deterministic State Safe • Coherence Engine
      </footer>
    </div>
  );
}
