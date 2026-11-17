"use client";

import Link from "next/link";

export default function CookiePolicyPage() {
  return (
    <div className="min-h-screen w-full bg-[#101110] text-[#F1EBDD] flex flex-col">
      <header className="sticky top-0 z-30 border-b px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-2 backdrop-blur-xl border-[rgba(241,235,221,0.06)] bg-[#101110]/90">
        <div className="flex items-center gap-2">
          <Link
            href="/"
            className="text-[13px] font-medium text-[#98958A] hover:text-[#F1EBDD] transition-colors sora"
          >
            ← Back to Home
          </Link>
        </div>
        <h1 className="sora text-[15px] font-bold text-[#F1EBDD]">Cookie Policy</h1>
        <div className="hidden sm:block w-8" />
      </header>

      <main className="w-full min-w-0 max-w-[720px] mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-8 flex-1 break-words">
        <article className="space-y-6">
          <div className="text-[13px] text-[#98958A] sora">
            <p>Last updated: November 2026</p>
            <p>
              This Cookie Policy explains what cookies are, how Coherence Inc.
              (&quot;we&quot;, &quot;us&quot;, &quot;our&quot;) uses them on the Coherence Service, and your
              choices regarding cookies.
            </p>
          </div>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">1. What Are Cookies</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              Cookies are small text files stored on your device by your web
              browser when you visit a website. They help the site remember your
              session, preferences, and authentication state.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">2. Cookies We Use</h2>
            <div className="max-w-full overflow-x-auto toolbar-scroll" role="region" aria-label="Necessary cookies" tabIndex={0}>
            <table className="w-full min-w-[480px] text-left border-collapse mt-2">
              <thead>
                <tr className="border-b border-[rgba(241,235,221,0.06)]">
                  <th className="py-3 text-[13px] font-semibold text-[#F1EBDD]">Cookie</th>
                  <th className="py-3 text-[13px] font-semibold text-[#F1EBDD]">Purpose</th>
                  <th className="py-3 text-[13px] font-semibold text-[#F1EBDD]">Type</th>
                  <th className="py-3 text-[13px] font-semibold text-[#F1EBDD]">Duration</th>
                </tr>
              </thead>
              <tbody className="text-[13px] text-[#D8C7A5]">
                <tr className="border-b border-[rgba(241,235,221,0.04)]">
                  <td className="py-3">coherence_token</td>
                  <td className="py-3">Session authentication — identifies you as a logged-in user.</td>
                  <td className="py-3">Strictly necessary</td>
                  <td className="py-3">30 days</td>
                </tr>
                <tr className="border-b border-[rgba(241,235,221,0.04)]">
                  <td className="py-3">coherence_oauth_state</td>
                  <td className="py-3">CSRF protection during Google / GitHub OAuth sign-in.</td>
                  <td className="py-3">Strictly necessary</td>
                  <td className="py-3">10 minutes</td>
                </tr>
              </tbody>
            </table>
            </div>
            <p className="text-[13px] text-[#98958A] mt-4">
              We do <strong>not</strong> use analytics cookies, advertising cookies,
              or third-party tracking cookies. We do not use Google Analytics,
              Meta Pixel, or similar services.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">3. Do You Need to Consent?</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              The cookies we use are <strong>strictly necessary</strong> for the
              Service to function (authentication and CSRF protection). Under most
              privacy frameworks — including India&apos;s DPDP Act — strictly necessary
              cookies do not require prior consent. However, we display a cookie
              notice so you are informed.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">4. Third-Party Cookies</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              When you click &quot;Sign in with Google&quot; or &quot;Sign in with GitHub&quot;, you
              are redirected to those providers&apos; websites. They may set their own
              cookies. We do not control those cookies — review Google&apos;s and
              GitHub&apos;s privacy policies for details.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">5. Your Choices</h2>
            <ul className="list-disc list-inside space-y-2 text-[14px] text-[#D8C7A5] mt-2">
              <li>You can block or delete cookies through your browser settings.</li>
              <li>Blocking session cookies will prevent you from logging in or using the Service.</li>
              <li>Clearing localStorage removes your cached session and user profile.</li>
              <li>Use &quot;Clear local data&quot; in the Profile page to clear IndexedDB document data from your device.</li>
            </ul>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">6. Contact</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              privacy@coherence.example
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
