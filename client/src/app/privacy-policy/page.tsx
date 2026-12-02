"use client";

import Link from "next/link";

export default function PrivacyPolicyPage() {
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
        <h1 className="sora text-[15px] font-bold text-[#F1EBDD]">Privacy Policy</h1>
        <div className="hidden sm:block w-8" />
      </header>

      <main className="w-full min-w-0 max-w-[720px] mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-8 flex-1 break-words">
        <article className="space-y-6">
          <div className="text-[13px] text-[#98958A] sora">
            <p>Last updated: November 2026</p>
            <p>
              Coherence Inc. (&quot;we&quot;, &quot;us&quot;, &quot;our&quot;) operates the Coherence workspace
              application (the &quot;Service&quot;). This Privacy Policy explains what
              personal data we collect, how we use it, and your rights under
              applicable law, including India&apos;s Digital Personal Data Protection
              Act, 2023 (DPDP Act).
            </p>
          </div>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">1. Data Controller</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              Coherence Inc. is the data controller responsible for your personal
              data. If you have questions about this policy or wish to exercise
              your rights, contact us at privacy@coherence.example.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">2. Data We Collect</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              We only collect data necessary to provide the Service:
            </p>
            <ul className="list-disc list-inside space-y-2 text-[14px] text-[#D8C7A5] mt-2">
              <li><strong>Account data:</strong> name, email address, password hash (salted), and provider (local, Google, or GitHub).</li>
              <li><strong>Profile data:</strong> optional bio, organization, location, and avatar URL.</li>
              <li><strong>Document content:</strong> titles, tags, workspace names, and Yjs CRDT document state that you create. This content is stored on your device (IndexedDB) first and synchronized to our server when you are online.</li>
              <li><strong>Media files:</strong> images, video, audio, and documents you upload to a workspace.</li>
              <li><strong>Session data:</strong> JWT authentication token and cookies (session and OAuth state).</li>
              <li><strong>Usage metadata:</strong> document created_at, updated_at, and deleted_at timestamps; chat messages; activity logs (who edited what, when).</li>
            </ul>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed mt-4">
              We do <strong>not</strong> collect: government IDs, payment card numbers (we do not process payments), health data, or biometric data.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">3. How We Use Your Data</h2>
            <ul className="list-disc list-inside space-y-2 text-[14px] text-[#D8C7A5] mt-2">
              <li>To create and manage your account and workspaces.</li>
              <li>To authenticate you (including Google and GitHub OAuth).</li>
              <li>To sync your documents across devices and collaborators.</li>
              <li>To display your profile and avatar to collaborators.</li>
              <li>To operate chat, version history, and activity logs within shared documents.</li>
              <li>To comply with legal obligations and resolve disputes.</li>
            </ul>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">4. Legal Basis (India DPDP Act)</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              Under the Digital Personal Data Protection Act, 2023, we process your
              personal data based on your <strong>consent</strong> (for account creation,
              profile updates, and document sharing) and <strong>legitimate interests</strong>
              (to operate, secure, and improve the Service). You may withdraw consent
              at any time by contacting privacy@coherence.example or by deleting your
              account. Withdrawing consent does not affect the lawfulness of processing
              before withdrawal.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">5. Data Sharing &amp; Third Parties</h2>
            <ul className="list-disc list-inside space-y-2 text-[14px] text-[#D8C7A5] mt-2">
              <li><strong>Collaborators:</strong> When you share a document, your name, avatar, and edits are visible to collaborators you invite.</li>
              <li><strong>OAuth providers (Google / GitHub):</strong> If you sign in via Google or GitHub, we receive your profile ID, email, name, and avatar from that provider. We do not share your data with them beyond standard OAuth flows.</li>
              <li><strong>No analytics or advertising:</strong> We do not use Google Analytics, Meta Pixel, or any advertising network. We do not sell your data.</li>
              <li><strong>Service providers:</strong> We may use hosting and database providers to run the Service. They process data only on our instructions.</li>
            </ul>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">6. Data Storage &amp; Location</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              Your account data, document state, media, chat, and activity logs are
              stored on our PostgreSQL database. A copy of document content is kept
              locally on your device in IndexedDB under the account that opened it. The public application shell is cached separately. Profile responses, shared document API responses, and private uploads require the server. We do not guarantee
              a specific geographic location for the server database unless you
              self-host the application yourself.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">7. Your Rights (DPDP Act)</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              You have the right to:
            </p>
            <ul className="list-disc list-inside space-y-2 text-[14px] text-[#D8C7A5] mt-2">
              <li>Access the personal data we hold about you.</li>
              <li>Correct inaccurate or incomplete data.</li>
              <li>Request erasure (deletion) of your account and associated data.</li>
              <li>Withdraw consent at any time.</li>
              <li>Lodge a complaint with the Data Protection Board of India.</li>
            </ul>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed mt-4">
              To exercise these rights, email privacy@coherence.example with your
              registered email address. We will respond within a reasonable time.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">8. Cookies</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              We use session cookies (`coherence_token`) and OAuth state cookies
              (`coherence_oauth_state`) for authentication. These are strictly
              necessary for the Service to function. See our
              <Link href="/cookie-policy" className="text-[#B86B3C] hover:underline">Cookie Policy</Link>
              for details.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">9. Data Retention &amp; Deletion</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              We retain your data for as long as your account is active. When you
              delete your account, we permanently remove your user record, OAuth
              links, documents you own, and associated chat and activity data.
              Documents where you are a collaborator (but not the owner) will have
              your collaborator record removed. Revocation stops server access after the device reconnects, but cannot remotely erase a downloaded copy. Use &quot;Clear local data&quot; in Profile to remove this account&apos;s drafts and cached data from this browser. Unsynced changes will be lost. Normal sign-out keeps drafts for the same account.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">10. Security</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              Passwords are hashed with Argon2id. Session tokens are JWT-signed and
              stored in HttpOnly cookies and localStorage. Data in transit is
              protected by TLS. Local IndexedDB copies are <strong>not encrypted</strong>. Account separation in the app does not protect the data from someone who controls your browser profile. Use &quot;Clear local data&quot; on shared computers. No system is 100% secure,
              and we cannot guarantee absolute security.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">11. Children</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              The Service is not intended for individuals under 18. We do not
              knowingly collect personal data from children. If you believe a child
              has provided us with personal data, contact privacy@coherence.example.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">12. Changes to This Policy</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              We may update this policy from time to time. We will notify you by
              email or through the Service before changes take effect. Your continued
              use of the Service constitutes acceptance of the updated policy.
            </p>
          </section>

          <section>
            <h2 className="sora text-[18px] font-bold text-[#F1EBDD] mt-2">13. Contact</h2>
            <p className="text-[14px] text-[#D8C7A5] leading-relaxed">
              Coherence Inc.<br />
              Email: privacy@coherence.example<br />
              Address: To be updated — please see our Terms of Service for registered business details.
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
