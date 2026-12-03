import React, { useRef, useState } from "react";
import Link from "next/link";
import { CoherenceLogo } from "@/components/common/CoherenceLogo";
import { NAV_ITEMS } from "@/constants/landing-data";
import { X, ArrowRight, LayoutDashboard, LogIn, UserPlus } from "lucide-react";

interface NavbarProps {
  activeNav: string;
  onNavSelect: (item: string) => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  activeNav,
  onNavSelect,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);

  const handleMobileNav = (item: string) => {
    onNavSelect(item);
    setMobileMenuOpen(false);
    menuButton.current?.focus();
  };

  return (
    <header className="sticky top-0 z-50 w-full border-b border-[rgba(241,235,221,0.08)] bg-[#101110]/95 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-[1360px] items-center justify-between px-4 sm:px-6 lg:px-8">
        <CoherenceLogo />

        <nav className="hidden items-center gap-8 md:flex" aria-label="Main Navigation">
          {NAV_ITEMS.map((item) => {
            const isActive = activeNav === item;
            return (
              <button
                key={item}
                aria-current={isActive ? "location" : undefined}
                onClick={() => onNavSelect(item)}
                className={`relative sora text-[13.5px] font-medium transition-colors ${
                  isActive
                    ? "text-[#F1EBDD] after:absolute after:-bottom-1 after:left-0 after:h-0.5 after:w-full after:bg-[#98532F]"
                    : "text-[#98958A] hover:text-[#F1EBDD]"
                }`}
              >
                {item}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-4">
          <Link
            href="/login"
            className="hidden sm:inline-flex text-[13.5px] font-medium text-[#98958A] hover:text-[#F1EBDD] transition-colors sora px-3 py-2"
          >
            Sign In
          </Link>
          <Link
            href="/signup"
            className="hidden md:flex h-11 items-center rounded-xl bg-[#98532F] px-5 text-[13.5px] font-semibold text-[#F1EBDD] hover:bg-[#864929] transition-colors sora shadow-sm"
          >
            Get Started
          </Link>
          <button
            ref={menuButton} aria-expanded={mobileMenuOpen} aria-controls="mobile-navigation"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="md:hidden h-11 w-11 grid place-items-center rounded-xl border border-[rgba(241,235,221,0.12)] bg-[#191A18] transition-colors hover:bg-[rgba(241,235,221,0.08)] text-[#F1EBDD]"
            aria-label="Navigation Menu"
          >
            {mobileMenuOpen ? (
              <X className="h-5 w-5 text-[#F1EBDD]" />
            ) : (
              <div className="space-y-1.5 flex flex-col items-center justify-center">
                <div className="h-0.5 w-5 rounded-full bg-[#F1EBDD]" />
                <div className="h-0.5 w-5 rounded-full bg-[#F1EBDD]" />
                <div className="h-0.5 w-3.5 rounded-full bg-[#98532F] ml-auto" />
              </div>
            )}
          </button>
        </div>
      </div>

      {/* Mobile Drawer Menu */}
      {mobileMenuOpen && (
        <div id="mobile-navigation" onKeyDown={(event) => { if (event.key === "Escape") { setMobileMenuOpen(false); menuButton.current?.focus(); } }} className="md:hidden border-b border-[rgba(241,235,221,0.08)] bg-[#141513]/98 backdrop-blur-2xl px-6 py-6 space-y-6 animate-in slide-in-from-top-4 duration-200">
          <div className="space-y-2">
            <span className="text-[10px] font-semibold tracking-wider text-[#98958A] uppercase sora">
              Navigation
            </span>
            <div className="space-y-1 pt-1">
              {NAV_ITEMS.map((item) => {
                const isActive = activeNav === item;
                return (
                  <button
                    key={item}
                    onClick={() => handleMobileNav(item)}
                    className={`w-full flex items-center justify-between px-4 py-2.5 rounded-xl text-[14px] font-medium transition-colors ${
                      isActive
                        ? "bg-[#98532F]/15 text-[#B86B3C] font-semibold border border-[#B86B3C]/30"
                        : "text-[#98958A] hover:bg-[rgba(241,235,221,0.05)] hover:text-[#F1EBDD]"
                    }`}
                  >
                    <span>{item}</span>
                    <ArrowRight className="h-3.5 w-3.5 opacity-60" />
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pt-3 border-t border-[rgba(241,235,221,0.06)] space-y-3">
            <Link
              href="/app"
              onClick={() => setMobileMenuOpen(false)}
              className="w-full flex items-center justify-center gap-2 h-11 rounded-xl border border-[rgba(241,235,221,0.12)] bg-[#191A18] text-[#F1EBDD] font-semibold text-[13.5px] hover:bg-[rgba(241,235,221,0.06)] transition-colors sora"
            >
              <LayoutDashboard className="h-4 w-4 text-[#B86B3C]" />
              Open App Workspace
            </Link>

            <div className="grid grid-cols-2 gap-3">
              <Link
                href="/login"
                onClick={() => setMobileMenuOpen(false)}
                className="flex items-center justify-center gap-2 h-11 rounded-xl border border-[rgba(241,235,221,0.1)] bg-transparent text-[13px] font-medium text-[#F1EBDD] hover:bg-[rgba(241,235,221,0.05)] transition-colors sora"
              >
                <LogIn className="h-3.5 w-3.5 text-[#98958A]" />
                Sign In
              </Link>
              <Link
                href="/signup"
                onClick={() => setMobileMenuOpen(false)}
                className="flex items-center justify-center gap-2 h-11 rounded-xl bg-[#98532F] text-[13px] font-semibold text-[#F1EBDD] hover:bg-[#864929] transition-colors sora shadow-sm"
              >
                <UserPlus className="h-3.5 w-3.5" />
                Get Started
              </Link>
            </div>
          </div>
        </div>
      )}
    </header>
  );
};
