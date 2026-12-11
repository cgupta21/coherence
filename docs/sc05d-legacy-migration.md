# SC-05D legacy migration and history

## Operating contract

- In development or test, enable both `COHERENCE_EXPERIMENTAL_AUTHORITY=1` and `COHERENCE_EXPERIMENTAL_MIGRATION=1`. Keep the existing database instance guard on. These flags cannot enable migration in production.
- The document owner submits `POST /api/docs/:id/authority/migrate` with a stable `requestId`. The server stops legacy admission on that document and flushes all edits already applied to its room. A request arriving during the pause can retry with the same ID. A completed request returns the original migration receipt even after later editing or snapshot restoration.
- The server validates the stored format, canonical content and ownership of every media reference. One transaction saves the exact original checkpoint, creates a generation at revision zero, and updates the live format, checkpoint and derived summary. It preserves document identity, title, tags, owning account, workspace, and collaborator permissions. Legacy browser tickets cannot join the migrated document. The command endpoint accepts bounded editor commands and rejects legacy binary submissions.
- The owner can retrieve the archived original from `GET /api/docs/:id/authority/migration`. The archive contains the original binary checkpoint or Markdown text and its SHA-256 digest. It has no reverse-migration operation. A reopened connection in an already verified legacy editor stops syncing and offers its account-scoped browser draft as a separate Yjs file. That file is for explicit reconciliation.

## Compatibility

| Source | Result |
| --- | --- |
| Legacy Yjs Documents and Quick Notes | Canonical rich text, marks, typed breaks, supported nested blocks, and document-owned media convert to anchored slices. |
| Markdown-only Documents, Quick Notes and versions | Converts the historical paragraph, heading, list, task, quote and inline-mark dialect. Original Markdown stays in the archive or version row. |
| Legacy Yjs `Y.Text("content")` | Uses the same Markdown converter if an unformatted `content` value is the sole body. An ambiguous or mixed body fails conversion. |
| Anchored-slice snapshots | Read and restore through the same canonical reader. Restore creates a new generation from the current CRDT history and adds a backup version. |
| Unsupported or unsafe input | Incomplete, mixed or corrupt checkpoints, unexpected shared structures, unsupported block or mark shapes, and external, missing or foreign media fail closed. Markdown syntax outside the historical subset can also require manual conversion. |

The broad Markdown dialect, table conversion, HTML, external Markdown links and images, and automatic reconciliation are outside this qualification. The legacy reader interprets ordinary paragraph line wrapping using its historical semantics. Conversion verifies the resulting canonical document and retains the source bytes or text for review.

## History and recovery

The snapshot list identifies the stored format. Authorized collaborators can read a canonical version at `GET /api/docs/:id/snapshots/:sid`. Existing version rows keep their original bytes. Owners can capture an anchored version or restore a compatible legacy or anchored version into a migrated document.

An anchored restore requires the exact live fence and either writer acknowledgement or an explicit decision to revoke outstanding writers. It retains the displaced checkpoint within the existing history budget as an archived generation and a named backup version. A stale restore request fails before changing the document. Missing media, invalid content, quota failures and interrupted transactions roll back the entire operation. A surviving legacy copy can be reviewed or exported without sending its raw update to the anchored authority, even after the migration flag is switched off.

Account and document erasure apply the existing ownership rules to the new archive through the document foreign key. Authorized media retrieval and the existing treatment of shared text are unchanged. Local copies on other devices follow their existing cleanup process.

## Verification

The isolated PGlite and PostgreSQL qualification covered both categories and both legacy source formats. A second socket observed a legacy edit before acknowledgement and the migrated canonical state included it. The old socket, an unused old ticket and an attempted binary command could not write to the new generation.

The database tests injected an exception after staging migration and killed a separate migration process before commit. PGlite reopened the original database and the native PostgreSQL postmaster was restarted. In both cases the original rows, formats and snapshots survived and the same requested conversion could complete on retry. SQL inspection independently verified stored checkpoint digests, original version bytes, media ownership and erasure cascades.

Targeted client checks compared TXT, Markdown with media, DOCX and print export output across the conversion. They also reopened an account-scoped legacy IndexedDB draft, exercised both migration recovery signals, and ran one five-user Chromium offline collaboration regression.

## Remaining integration requirements

- Owner controls for provisioning and generation-aware version restoration are available through the gated API. The regular workspace still needs an experimental editor handoff and a version-restore interface that presents the exact fence and writer revocation decision.
- Recovery is a downloadable legacy copy and a readable archived checkpoint. Interactive comparison and reconciliation of legacy offline edits remain manual.
- Migration depends on a single guarded server instance and the optional editor compiler in the workspace. Hosted artifact packaging, migration of a production-shaped corpus, and multi-instance coordination remain unqualified.
