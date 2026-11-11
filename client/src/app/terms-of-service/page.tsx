"use client";

import Link from "next/link";

export default function TermsOfServicePage() {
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
        <h1 className="sora text-[15px] font-bold text-[#F1EBDD]">Terms of Service</h1>
        <div className="w-8" />
      </header>

      <main className="max-w-[720px] mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-8 flex-1">
        <article className="space-y-6">
          <div className="text-[13px] text-[#98958A] sora">
            <p>Last updated: November 2026</p>
            <p>
              These Terms of Service (&quot;Terms&quot;) govern your use of the Coherence
              workspace application (the &quot;Service&quot;), operated by Coherence Inc.
              (&quot;we&quot;, &quot;us&quot;, &quot;our&quot;). By accessing or using the Service, you agree
              to these Terms. If you do not agree, you may not use the Service.
            </p>
          </div>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">1. Acceptance of Terms</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              By creating an account or using the Service, you represent that you
              are at least 18 years old and have the legal capacity to enter into
              these Terms. You agree to comply with all applicable laws, including
              India&apos;s Digital Personal Data Protection Act, 2023 (DPDP Act).
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">2. Accounts</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              You may register using email/password or via Google or GitHub OAuth.
              You are responsible for keeping your credentials secure and for all
              activity under your account. We do not know your password; it is
              stored as a salted hash. If you use OAuth, your account is linked
              to your provider email.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">3. User Content &amp; Ownership</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              You retain ownership of all documents, notes, code, slides, sheets,
              and media you create or upload. By uploading content to the Service,
              you grant us a limited license to store, sync, and display that
              content solely to provide the Service to you and your collaborators.
              We do not claim ownership of your content.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">4. Collaboration &amp; Sharing</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              You may invite collaborators by email. You are responsible for
              ensuring you have the right to share any content and that invitees
              have consented to being invited. We do not verify the identity of
              invitees beyond email address matching.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">5. No Warranty</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              THE SERVICE IS PROVIDED &quot;AS IS&quot; AND &quot;AS AVAILABLE&quot; WITHOUT
              WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
              MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, OR
              NON-INFRINGEMENT. We do not guarantee uptime, data integrity, or
              error-free operation. Local IndexedDB copies are not encrypted —
              use &quot;Purge Local Vault&quot; on shared computers.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">6. Limitation of Liability</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              TO THE FULLEST EXTENT PERMITTED BY LAW, COHERENCE INC. SHALL NOT
              BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL,
              OR PUNITIVE DAMAGES, OR FOR ANY LOSS OF DATA, USE, GOODWILL, OR
              PROFITS, ARISING OUT OF OR RELATED TO YOUR USE OF THE SERVICE,
              EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGES.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">7. Termination</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              We may suspend or terminate your account at any time, with or
              without notice, for violation of these Terms. Upon termination,
              your access to the Service ends immediately. You may delete your
              account at any time from the Profile page or by contacting us.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">8. Refunds</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              The Service is currently offered without paid subscriptions. If
              paid plans are introduced in the future, refund terms will be
              disclosed before purchase. See our
              <Link href="/refund-policy" className="text-[#B86B3C] hover:underline">Refund Policy</Link>.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">9. Governing Law &amp; Disputes</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              These Terms are governed by the laws of India. Any dispute arising
              under these Terms shall be subject to the exclusive jurisdiction
              of the courts in the city where our registered office is located.
              Data protection matters may also be referred to the Data Protection
              Board of India under the DPDP Act.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">10. Changes to These Terms</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              We may revise these Terms at any time. We will notify you by email
              or through the Service before material changes take effect. Your
              continued use constitutes acceptance of the revised Terms.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">11. Contact</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              Coherence Inc.<br />
              Email: legal@coherence.example<br />
              Address: To be updated — please register your business address and include it here before launch.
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
