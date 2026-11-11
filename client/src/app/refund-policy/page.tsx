"use client";

import Link from "next/link";

export default function RefundPolicyPage() {
  return (
    <div className="min-h-screen w-full bg-[#101110] text-[#F1EBDD] flex flex-col">
      <header className="sticky top-0 z-30 border-b px-6 py-4 flex items-center justify-between backdrop-blur-xl border-[rgba(241,235,221,0.06)] bg-[#101110]/90">
        <div className="flex items-center gap-2">
          <Link
            href="/"
            className="text-[13px] font-medium text-[#98958A] hover:text-[#F1EBDD] transition-colors sora"
          >
            ← Back to Home
          </Link>
        </div>
        <h1 className="sora text-[15px] font-bold text-[#F1EBDD]">Refund Policy</h1>
        <div className="w-8" />
      </header>

      <main className="max-w-[720px] mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-8 flex-1">
        <article className="space-y-6">
          <div className="text-[13px] text-[#98958A] sora">
            <p>Last updated: November 2026</p>
            <p>
              This Refund Policy explains your rights regarding refunds for the
              Coherence Service, operated by Coherence Inc.
            </p>
          </div>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">1. Current Pricing</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              The Coherence Service is currently offered <strong>free of charge</strong>.
              There are no paid subscriptions, no paid tiers, and no paid features.
              Because no payment is collected, no refunds are currently applicable.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">2. Future Paid Plans</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              If we introduce paid plans in the future, we will:
            </p>
            <ul className="list-disc list-inside space-y-2 text-[14px] text-[#D8C7A5] mt-2">
              <li>Display the price and billing terms before you purchase.</li>
              <li>Offer a free trial period where clearly stated.</li>
              <li>Process refunds according to the terms disclosed at the time of purchase.</li>
              <li>Honor any refund request made within 14 days of purchase for unused subscription periods, unless local law requires otherwise.</li>
            </ul>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">3. How to Request a Refund</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              Should paid plans be introduced, submit refund requests to
              billing@coherence.example with your account email and order details.
              We will respond within a reasonable time.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">4. No Refund for Account Termination</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              If your account is terminated for violation of our Terms of Service,
              no refund will be issued for any unused paid period (if paid plans exist).
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">5. Contact</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              Coherence Inc.<br />
              Email: billing@coherence.example
            </p>
          </section>
        </article>
      </main>

      <footer className="border-t border-[rgba(241,235,221,0.06)] bg-[#101110]/95 backdrop-blur-md py-8 px-6 text-center text-[12px] text-[#98958A]">
        © 2026 Coherence Inc. All rights reserved.
      </footer>
    </div>
  );
}
