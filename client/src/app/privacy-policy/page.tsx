import { PublicInformation } from "@/components/common/PublicInformation";

export default function Page() {
  return <PublicInformation title="Privacy Policy" sections={[
  {
    "title": "Project and operator",
    "content": "Coherence is independently developed. A verified operator identity, dedicated privacy contact, provider inventory and formal legal review have not yet been published. This notice does not claim compliance with a particular privacy law."
  },
  {
    "title": "Information handled",
    "content": "Accounts use a name, email, hashed password for password sign-in, or configured OAuth provider identity. Optional profiles include a bio, organization, location and avatar. The backend processes document state, titles, tags, workspace names, uploaded files, chat, memberships, activity and timestamps. Hosting and diagnostic logs may process network information; their configuration and retention need an operator inventory."
  },
  {
    "title": "Local drafts and server saves",
    "content": "The web client retains account-scoped drafts in IndexedDB when browser storage is available. Limited profile and workspace metadata use browser storage. The backend uses PostgreSQL, including embedded PGlite for local development. Local edits and server persistence are different states: Synced requires a successful acknowledgement. Storage can fail or be cleared, so export important work."
  },
  {
    "title": "Offline availability and authorization",
    "content": "Previously opened documents may be available to their account on the same browser. A retained display profile is not authentication. Server access requires a valid session and document permission. Unopened documents and private media uploads are not guaranteed offline. Revocation disables server access but cannot remotely erase an already downloaded offline copy."
  },
  {
    "title": "Security boundaries",
    "content": "Passwords are hashed before storage. Browser session credentials use HttpOnly cookies, not JavaScript localStorage. Local copies are not encrypted by the application. Coherence does not implement end-to-end encryption: the backend can process synchronized content. HTTPS/WSS protection and database encryption at rest depend on deployment configuration and have not been independently verified here."
  },
  {
    "title": "Sharing and external services",
    "content": "Authorized collaborators can see shared content and relevant identities, presence, chat and activity. Configured Google or GitHub sign-in redirects to external providers and their policies apply. Remote avatar images and hosting can involve external requests. The repository does not integrate advertising or analytics SDKs; this is not a zero-telemetry guarantee for a deployment."
  },
  {
    "title": "Retention and deletion",
    "content": "Sign-out keeps account-specific drafts. Clear local data in Profile removes that account’s browser copies and unsynchronized work. Trash allows owners to recover documents until permanent removal. Profile’s Danger Zone permanently deletes the account and its owned documents, including shared documents, from the live database. The service removes the account’s messages, uploaded files, snapshots, memberships and activity on other people’s documents. Shared edits and text entered by other people can remain. The initiating browser attempts to clear this account’s offline data. Copies on other devices, exports, service logs and retained backups follow their own retention or cleanup processes."
  },
  {
    "title": "Pending contacts and review",
    "content": "Verified operator identity, support and privacy contacts, deployment details and professional legal review remain pending owner actions. No placeholder email or office address is presented as an operational contact."
  }
]} />;
}
