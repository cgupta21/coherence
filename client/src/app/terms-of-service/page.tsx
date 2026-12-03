import { PublicInformation } from "@/components/common/PublicInformation";

export default function Page() {
  return <PublicInformation title="Terms of Service" sections={[
  {
    "title": "Current project status",
    "content": "Coherence is an independently developed web application. Operator identity, contact information and legal review are pending. These project-use notes do not establish a registered company, a paid plan, a service-level agreement or professionally reviewed legal terms."
  },
  {
    "title": "Accounts and sharing",
    "content": "Use your own account and protect its credentials. Only share content you are entitled to share. Owners, editors and viewers have different server-authorized permissions. Configured Google and GitHub sign-in retain their provider authentication flows."
  },
  {
    "title": "Saving and recovery",
    "content": "Edits may remain only on this browser while offline, awaiting authorization or awaiting persistence. Synced means the server acknowledged the appropriate saved revision. Storage failures, revoked access, expired sessions and unsupported sizes can prevent synchronization. Export important work and preserve drafts until recovery is verified. Zero data loss and uninterrupted availability are not guaranteed."
  },
  {
    "title": "Offline and size limits",
    "content": "Offline work depends on account-specific local copies. Unopened documents and private media are not guaranteed offline. Synchronization and full-state persistence have finite resource limits. Local tests do not establish unlimited collaborators or document sizes. An oversized draft can require export, reduction and explicit retry."
  },
  {
    "title": "Editors and available formats",
    "content": "The web application includes rich documents and notes, code workspaces, spreadsheets and slides. Formats vary by editor: text, Markdown, Word and PDF for rich content; ZIP for code projects; XLSX and CSV for spreadsheets; PPTX and PDF for slides. Compatibility with every third-party file feature is not guaranteed. No downloadable desktop client is advertised here."
  },
  {
    "title": "Removal and owner actions",
    "content": "Owners can trash, restore and permanently delete trashed documents. Profile can clear this account’s local browser data, discarding unsynchronized work. Sign-out does not clear drafts. Self-service account erasure, support commitments, hosting guarantees, applicable legal terms and professional review remain pending owner actions."
  }
]} />;
}
