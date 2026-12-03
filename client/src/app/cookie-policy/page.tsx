import { PublicInformation } from "@/components/common/PublicInformation";

export default function Page() {
  return <PublicInformation title="Cookie Policy" sections={[
  {
    "title": "Authentication cookies",
    "content": "coherence_token is an HttpOnly session credential. Its browser lifetime can be up to 30 days, while server token expiry or generation invalidation may end authorization earlier. coherence_oauth_state binds an OAuth sign-in attempt to its browser, with a short lifetime of about 10 minutes. Security attributes depend on deployment settings."
  },
  {
    "title": "Other device storage",
    "content": "Account-scoped IndexedDB stores document drafts. Browser localStorage keeps a non-secret display profile, settings and limited account-specific metadata, not the browser session token. Session storage may keep account-specific chat state. The public service-worker cache is separate from private drafts and does not make private media universally available offline."
  },
  {
    "title": "Your choices",
    "content": "Browser settings can block or delete cookies; blocking authentication cookies can prevent sign-in. Sign-out ends the local session and attempts server invalidation while keeping drafts. Profile’s Clear local data removes this account’s browser data and unsynchronized work. Clearing cookies alone does not reliably clear IndexedDB drafts."
  },
  {
    "title": "External providers and deployment",
    "content": "Configured Google and GitHub sign-in redirects to external sites with their own cookies and policies. The repository has no advertising or analytics cookie integration. Hosting behavior and applicable consent requirements need operator review; no legal exemption or compliance certification is claimed."
  },
  {
    "title": "Pending contact details",
    "content": "Verified operator identity, dedicated privacy/support contacts and legal review have not yet been published and remain owner actions."
  }
]} />;
}
