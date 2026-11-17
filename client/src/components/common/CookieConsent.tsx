"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

const CONSENT_KEY = "coherence_cookie_consent";

export function CookieConsent() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    // Only show if user hasn't already consented
    const consent = localStorage.getItem(CONSENT_KEY);
    if (!consent) {
      setShow(true);
    }
  }, []);

  const accept = () => {
    localStorage.setItem(
      CONSENT_KEY,
      JSON.stringify({ necessary: true, analytics: false, timestamp: Date.now() })
    );
    setShow(false);
  };

  if (!show) return null;

  return (
    <div
      className="fixed bottom-0 left-0 right-0 z-[1000] max-h-[80dvh] overflow-y-auto bg-[#161715] border border-[rgba(241,235,221,0.08)] p-4 sm:p-8 backdrop-blur-xl"
      role="dialog"
      aria-modal="true"
      aria-label="Cookie consent"
    >
      <div className="mx-auto max-w-[720px] px-4">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div className="space-y-2">
            <p className="text-[13px] leading-relaxed text-[#D8C7A5]">
              We use cookies that are strictly necessary to keep you signed in and
              to protect against cross-site request forgery during sign-in. We do
              not use analytics or advertising cookies.
            </p>
          </div>
          <div className="flex items-center gap-3 sm:gap-4 pt-2 sm:pt-0">
            <button
              onClick={accept}
              className="flex h-10 items-center justify-center rounded-xl bg-[#B86B3C] px-4 text-[13px] font-semibold text-[#F1EBDD] hover:bg-[#a75f35] transition-colors sora"
            >
              I Accept
            </button>
            <Link
              href="/cookie-policy"
              className="text-[12.5px] text-[#98958A] hover:text-[#F1EBDD] underline sora"
            >
              Cookie Policy
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
