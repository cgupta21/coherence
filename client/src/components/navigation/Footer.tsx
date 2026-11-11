import React from "react";
import { CoherenceLogo } from "@/components/common/CoherenceLogo";
import { ArrowUpRight } from "lucide-react";

interface FooterProps {
  onActionClick?: (message: string) => void;
}

export const Footer: React.FC<FooterProps> = ({ onActionClick }) => {
  const handleLink = (name: string) => {
    if (onActionClick) {
      onActionClick(`Opening ${name}...`);
    }
  };

  return (
    <footer className="relative z-10 border-t border-[rgba(241,235,221,0.08)] bg-[#101110]/95 backdrop-blur-md pt-16 pb-12 mt-20">
      <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-12 pb-12 border-b border-[rgba(241,235,221,0.06)]">
          {/* Logo & Pitch */}
          <div className="lg:col-span-2 space-y-4">
            <CoherenceLogo size="default" />
            <p className="max-w-[340px] text-[14px] leading-[1.6] text-[#98958A]">
              The offline-first collaborative workspace designed for high-agency teams who value ownership, reliability, and speed.
            </p>
            <div className="flex items-center gap-3 pt-2">
              <button
                onClick={() => handleLink("GitHub")}
                className="grid h-9 w-9 place-items-center rounded-full border border-[rgba(241,235,221,0.1)] text-[#98958A] hover:text-[#F1EBDD] hover:bg-[rgba(241,235,221,0.05)] transition-colors"
                aria-label="GitHub"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                  <path fillRule="evenodd" clipRule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
                </svg>
              </button>
              <button
                onClick={() => handleLink("Twitter / X")}
                className="grid h-9 w-9 place-items-center rounded-full border border-[rgba(241,235,221,0.1)] text-[#98958A] hover:text-[#F1EBDD] hover:bg-[rgba(241,235,221,0.05)] transition-colors"
                aria-label="Twitter / X"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                </svg>
              </button>
              <button
                onClick={() => handleLink("Community")}
                className="grid h-9 w-9 place-items-center rounded-full border border-[rgba(241,235,221,0.1)] text-[#98958A] hover:text-[#F1EBDD] hover:bg-[rgba(241,235,221,0.05)] transition-colors"
                aria-label="Community"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.929 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.894.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157-2.42 0 1.333-.956 2.418-2.157-2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157-2.42 0 1.333-.946 2.418-2.157-2.418z" />
                </svg>
              </button>
            </div>
          </div>

          {/* Product links */}
          <div>
            <h5 className="sora text-[13px] font-semibold text-[#F1EBDD] mb-4">
              Product
            </h5>
            <ul className="space-y-3 text-[13.5px] text-[#98958A]">
              <li>
                <a href="#features" className="hover:text-[#F1EBDD] transition-colors">
                  Features
                </a>
              </li>
              <li>
                <a href="#how-it-works" className="hover:text-[#F1EBDD] transition-colors">
                  How it Works
                </a>
              </li>
              <li>
                <button
                  onClick={() => handleLink("Desktop App")}
                  className="hover:text-[#F1EBDD] transition-colors inline-flex items-center gap-1"
                >
                  Desktop Client <ArrowUpRight className="h-3 w-3 opacity-60" />
                </button>
              </li>
              <li>
                <button
                  onClick={() => handleLink("Roadmap")}
                  className="hover:text-[#F1EBDD] transition-colors"
                >
                  Release Notes
                </button>
              </li>
            </ul>
          </div>

          {/* Resources links */}
          <div>
            <h5 className="sora text-[13px] font-semibold text-[#F1EBDD] mb-4">
              Resources
            </h5>
            <ul className="space-y-3 text-[13.5px] text-[#98958A]">
              <li>
                <button
                  onClick={() => handleLink("Documentation")}
                  className="hover:text-[#F1EBDD] transition-colors"
                >
                  Documentation
                </button>
              </li>
              <li>
                <button
                  onClick={() => handleLink("CRDT Architecture Whitepaper")}
                  className="hover:text-[#F1EBDD] transition-colors inline-flex items-center gap-1"
                >
                  Sync Whitepaper <ArrowUpRight className="h-3 w-3 opacity-60" />
                </button>
              </li>
              <li>
                <a href="/cookie-policy" className="hover:text-[#F1EBDD] transition-colors">
                  Cookie Policy
                </a>
              </li>
              <li>
                <a href="/refund-policy" className="hover:text-[#F1EBDD] transition-colors">
                  Refund Policy
                </a>
              </li>
            </ul>
          </div>

          {/* Company links */}
          <div>
            <h5 className="sora text-[13px] font-semibold text-[#F1EBDD] mb-4">
              Company
            </h5>
            <ul className="space-y-3 text-[13.5px] text-[#98958A]">
              <li>
                <a href="#about" className="hover:text-[#F1EBDD] transition-colors">
                  About Us
                </a>
              </li>
              <li>
                <a href="/privacy-policy" className="hover:text-[#F1EBDD] transition-colors">
                  Privacy Policy
                </a>
              </li>
              <li>
                <a href="/terms-of-service" className="hover:text-[#F1EBDD] transition-colors">
                  Terms of Service
                </a>
              </li>
            </ul>
          </div>

          {/* Legal & Contact */}
          <div>
            <h5 className="sora text-[13px] font-semibold text-[#F1EBDD] mb-4">
              Legal &amp; Contact
            </h5>
            <ul className="space-y-3 text-[13.5px] text-[#98958A]">
              <li>
                <a href="mailto:privacy@coherence.example" className="hover:text-[#F1EBDD] transition-colors">
                  privacy@coherence.example
                </a>
              </li>
              <li>
                <a href="mailto:legal@coherence.example" className="hover:text-[#F1EBDD] transition-colors">
                  legal@coherence.example
                </a>
              </li>
              <li className="text-[12.5px] leading-relaxed">
                Coherence Inc. — Register your business address and include it here before launch.
              </li>
            </ul>
          </div>
        </div>

        {/* Bottom copyright line */}
        <div className="pt-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-[12.5px] text-[#98958A]">
          <div>
            © 2026 Coherence Inc. All rights reserved.
          </div>
          <div className="flex items-center gap-4 text-[11px]">
            <a href="/privacy-policy" className="hover:text-[#F1EBDD] transition-colors">
              Privacy
            </a>
            <a href="/terms-of-service" className="hover:text-[#F1EBDD] transition-colors">
              Terms
            </a>
            <a href="/cookie-policy" className="hover:text-[#F1EBDD] transition-colors">
              Cookies
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
};
