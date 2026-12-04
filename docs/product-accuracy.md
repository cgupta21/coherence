# Project status and product behavior

Updated 3 December 2026. Coherence is an independently developed web application.
No registered company identity, business address, dedicated support/privacy contact
or reviewed legal agreement is currently available. Those are pending owner actions;
no replacement contact, certification or company details have been invented.

## Storage and authorization

Yjs edits change the local document in memory. Account-scoped IndexedDB retains
drafts asynchronously when browser storage is available. Pending synchronization
is distinct from server acknowledgement: the PostgreSQL backend acknowledges
successful persistence through revision-specific fences. Local retention is not
proof of server persistence, and browser storage can be unavailable or removed.
The application does not use SQLite for document persistence.

Previously opened documents can retain offline copies for their original account.
An offline display profile is not a credential. Reauthentication, server permission
and a connection are required to synchronize. Private uploaded media requires
authorized server access. Revocation stops server access; it cannot remotely erase
an existing offline copy. Logout preserves account-specific drafts, while Profile's
Clear local data removes that account's browser copies and unsynchronized work.
Document trash, restore and permanent deletion are separate server operations.
Profile’s Danger Zone provides permanent self-service account deletion (`POST /api/me/delete-account`), removing the account, owned documents (including shared documents), uploaded media, messages, snapshots, memberships, and activity from the live database and clearing the initiating browser's offline data; copies on other devices, exports, service logs, and backups follow separate retention, and shared edits by other collaborators can remain. There is no self-service password-reset service in the current application.

Local copies are not encrypted by this application. There is no end-to-end
encryption: the backend can process synchronized content. Passwords are hashed;
browser credentials use HttpOnly cookies. TLS and database encryption at rest
depend on deployment configuration, which this local verification does not certify.

## Availability and formats

Synchronization depends on authorization, connection, workload and finite resource
limits. There is no guarantee of instant synchronization, zero data loss, unlimited
collaborators or unlimited document size. Oversized drafts may need export,
reduction and explicit retry. See [performance and limits](performance.md), including
the Phase 04A memory, single-client SQL overhead and large-state latency concerns.
No downloadable desktop application or paid service guarantee is advertised.

Rich documents/notes export TXT, Markdown, DOCX and PDF; text, Markdown and DOCX
imports are supported. Code projects export ZIP, spreadsheets XLSX/CSV, and slides
PPTX/PDF. Feature fidelity varies by editor and third-party file; format availability
does not guarantee preservation of every feature. Export important work.

The repository contains no advertising/analytics integration. Configured Google
and GitHub authentication uses external providers. Hosting logs, provider behavior,
actual retention/backups, jurisdiction and consent requirements require an operator
inventory and legal review; no statutory exemption or compliance claim is made.

## Required owner actions

- Publish verified operator identity and any applicable registered business details.
- Supply verified support and privacy contacts and an actionable request process.
- Confirm deployed hosting/providers, logging, backups, retention and deletion rules.
- Obtain professional review of privacy, terms and cookie information before relying
  on them as service agreements or jurisdiction-specific legal notices.

Public notices describe current behavior; they are not professionally reviewed
legal advice. AUD-011 remains partially resolved until necessary facts and review
are available. Historical audit reports preserve the statements observed at their
original checkpoints and are not current product marketing.
