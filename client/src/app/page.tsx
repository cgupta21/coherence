"use client";

import { useState, useCallback, useEffect } from "react";
import { warmServer } from "@/lib/api";
import { Toast } from "@/components/common/Toast";
import { NoiseOverlay } from "@/components/common/NoiseOverlay";
import { Navbar } from "@/components/navigation/Navbar";
import { HeroSection } from "@/components/hero/HeroSection";
import { AppMockup } from "@/components/mockup/AppMockup";
import { FeaturesGrid } from "@/components/features/FeaturesGrid";
import { HowItWorksSection } from "@/components/how-it-works/HowItWorksSection";
import { AboutSection } from "@/components/about/AboutSection";
import { LandscapeSection } from "@/components/landscape/LandscapeSection";
import { Footer } from "@/components/navigation/Footer";

export default function Home() {
  const [activeNav, setActiveNav] = useState<string>("Home");
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [accountDeleted, setAccountDeleted] = useState("");

  useEffect(() => {
    warmServer();
    const url = new URL(window.location.href);
    const result = url.searchParams.get("account-deleted");
    if (result === "1" || result === "cleanup") {
      setAccountDeleted(result);
      url.searchParams.delete("account-deleted");
      window.history.replaceState(window.history.state, "", url);
    }
  }, []);

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
    setTimeout(() => {
      setToastMessage(null);
    }, 2200);
  }, []);

  const handleNavSelect = useCallback(
    (item: string) => {
      setActiveNav(item);
      const targetIdMap: Record<string, string> = {
        Home: "hero",
        Features: "features",
        "How it Works": "how-it-works",
        About: "about",
      };

      const targetId = targetIdMap[item];
      if (targetId) {
        const element = document.getElementById(targetId);
        if (element) {
          element.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
        }
      }
      showToast(`${item} section`);
    },
    [showToast]
  );

  return (
    <div className="landing-page min-h-screen w-full bg-[#101110] text-[#F1EBDD] relative selection:bg-[#B86B3C]/30 flex flex-col justify-between">
      {/* Toast Notification */}
      <Toast message={toastMessage} />

      {/* Ambient Radial Gradient & Subtle Noise Texture */}
      <NoiseOverlay />

      {/* Main Navigation Header */}
      <Navbar
        activeNav={activeNav}
        onNavSelect={handleNavSelect}
      />

      {/* Main Content Area */}
      <main className="relative z-10 mx-auto w-full min-w-0 max-w-[1360px] px-4 sm:px-6 lg:px-8 flex-1">
        {accountDeleted && <p role="status" className="mt-5 rounded-xl border border-[#B86B3C]/35 bg-[#20211E] p-4 text-sm">
          Your account was deleted. {accountDeleted === "cleanup" && "Browser cleanup is still pending. Close other Coherence tabs and reload to retry."}
        </p>}
        {/* Hero Section & Interactive App Mockup Showcase */}
        <section
          id="hero"
          aria-label="Hero"
          className="grid grid-cols-1 lg:grid-cols-[minmax(0,38fr)_minmax(0,62fr)] xl:grid-cols-[minmax(0,36fr)_minmax(0,64fr)] gap-8 lg:gap-12 pt-8 sm:pt-10 lg:pt-14 pb-16 lg:pb-24 items-center"
        >
          <HeroSection onActionClick={showToast} />
          <AppMockup />
        </section>

        {/* Feature Highlights Grid */}
        <FeaturesGrid />

        {/* How It Works Workflow Section */}
        <HowItWorksSection />

        {/* About Sovereign Local-First Section */}
        <AboutSection />
      </main>

      {/* Panoramic Mountain Landscape with Warm Glow */}
      <LandscapeSection />

      {/* Footer Navigation and Brand Signature */}
      <Footer onActionClick={showToast} />
    </div>
  );
}
