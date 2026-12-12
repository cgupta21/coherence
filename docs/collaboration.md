# Collaboration reliability audit

## Account deletion

Profile & Settings → Danger Zone requires a valid session and the exact
confirmation `DELETE`. Email/password, Google and GitHub users follow the
same steps. The client requests a challenge on submit and immediately sends
it with the confirmation. The server binds the challenge to the account and
the signed session credential. It expires after two minutes or when the
session expires, whichever comes first. A replacement challenge or backend
restart invalidates outstanding challenges for the affected session. The
server consumes an accepted challenge before deletion starts, including
when the transaction later rolls back. Both requests require the configured
Origin and are rate-limited per account and IP. The server selects the account
from the verified session and checks the email displayed in the dialog.

Session-only authorization removes the separate password or provider check.
A person who controls a valid session, including a stolen session or an
unattended signed-in browser, can request a fresh challenge and delete that
account. The challenge prevents replay of a prior confirmation and provides
no additional proof of identity.

The single active backend drains admitted mutations and fences writes from
the deleting account and to its owned rooms. PostgreSQL or PGlite removes the
account, its owned documents, and dependent rows in one transaction. Messages,
uploads, saved versions, activity and memberships attributable to the account
are removed from other owners' documents. References in structured chat
mentions are pruned and affected media counters are recalculated. Content
already incorporated into a shared document, and text written by other
people, can remain. If removal fails, the database rolls back and the fence
is released. After commit, active sockets lose access and owned rooms are
discarded. Existing Yjs saves use updates, and the schema records retired
document IDs so queued creates cannot reuse them.

Startup applies the additive `erased_document_ids` table automatically. It
stores document IDs alone. The backend role needs permission to create the
table and write to it. The deletion endpoint becomes available when the
backend starts, even before the frontend is updated. Deploy the backend first.
Account deletion requires matching frontend and backend versions for the
challenge flow. The previously deployed dialog cannot delete against the
new backend, and the new dialog cannot request a challenge from the old one.
Keep the table when rolling back the frontend. After a deletion, roll back
the backend only to a revision that enforces retired IDs. The initiating browser clears account-scoped drafts and sign-in
state, and retries blocked cleanup on reload. Offline copies on other
devices, exported files, provider accounts, service logs and retained
database backups are outside live database deletion. Restoring a backup can
restore records deleted after its recovery point. Reconcile those deletions
and retired IDs before bringing a restored database back into service.

Phase 04A adds batched authorization reads, bounded query/retirement behavior,
linear sheet-preview assembly, projection-failure fence cleanup and explicit
oversized-state recovery. The existing full-state saver, revision-specific ACKs,
session enforcement and single-owner handover remain. See
[performance and limits](performance.md) and the
[Phase 04A measurements](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-04A-REPORT.md) for separate server-function,
real-wire and sustained browser evidence and their limits.

This change preserves Next.js, Bun, PostgreSQL, TipTap/CodeMirror and Yjs.
Verification uses ten isolated Chromium browser contexts, ten authenticated
users, the real application, real WebSockets and a persistent test PGlite
database. It does not establish production Neon/Render latency guarantees.

## Root causes and changes

| Finding | Fix |
| --- | --- |
| Save acknowledgements bypassed the 800 ms write batch. | Revision-specific durability fences share the batch and resolve only after the database write. Failed writes reject fences and retain dirty edits. |
| A zero-row UPDATE counted as a successful save. | Persistence fails when the document row disappears, preventing false durable acknowledgements. |
| Optional activity logging could reject without a handler. | Activity failures are reported without becoming unhandled rejections in the sync path. |
| No application heartbeat remained after initial sync. | A 15-second heartbeat detects silent OPEN sockets; clients reconnect after missing responses. |
| Slow recipients accumulated buffered messages; dropped sends were ignored. | Bun closes excessive backpressure; dropped sends close for resynchronization. Browser drafts stay in the Y.Doc. |
| Cursor updates broadcast at input frequency. | Cursor/selection bursts coalesce over 50 ms. Editing, typing, identity, away and disconnect changes remain immediate. |
| Clients could submit other sessions' Awareness IDs. | Each connection controls one ID; another tab's ID or the server ID is rejected. Awareness packets are bounded to 64 KiB. |
| A socket closing during async room setup could join afterward. | Closed sockets cannot enter room connection sets or apply late frames. |
| Hidden and idle tabs continued to look active. | Hiding or 60 seconds idle marks a tab Away, clearing cursors, editing and typing. Activity restores viewing presence. |
| Document presence was the only online signal. | Authenticated workspace leases distinguish app presence elsewhere from document viewing. Leases expire after 45 seconds without a heartbeat and clear on logout. |
| Six colors repeated with larger groups. | A deterministic RGB hash supplies a larger color space; the browser test checks ten distinct colors. |
| Room-load cleanup could create an unhandled rejected promise. | Both room-load outcomes remove the in-flight entry with explicit rejection handling. |
| Full rich-text preview and word counts recomputed for every rapid update. | Preview/statistics work runs once per display frame while Yjs and editor updates remain immediate. |

Earlier native-input and IME fixes remain: incoming edits flush pending native
input, and rendering waits for an active composition to finish. Shared plain
fields retain relative cursor anchors. These predate this audit and remain
covered by regressions.

## Architecture and persistence

One active document session owns one Y.Doc, one IndexedDB binding and one
SyncProvider. Hydration finishes before connecting or exposing editable
content. Switching documents removes old subscriptions, timers and sockets.
Native TextDraft copies are local buffers, not additional network sessions.
TipTap binds the `default` Y.XmlFragment and the same provider's Awareness.
CodeMirror binds Y.Text. Collaborative undo remains local to the author.

The server owns one room per document and coalesces concurrent loads. Yjs
incremental updates broadcast within authorized rooms. Persistence retains the
existing binary snapshot in `documents.document_state`; serialized batched
writes cannot land an old snapshot after a newer one. There is no separate
REST document replacement during typing.

| Wire type | Purpose |
| --- | --- |
| 0 | Standard Yjs step1, step2 or incremental update |
| 1 | Standard Yjs Awareness |
| 2 | Reserved legacy chat frame type |
| 3 | Revision-specific durable persistence acknowledgement |
| 4 | Application heartbeat request/response |

Synced status requires both handshake directions and successful persistence.
An old acknowledgement cannot clear a newer revision. Reconnect exchanges
missing CRDT edits. Viewers remain read-only; rejected drafts are not reported
as saved. Explicit close/shutdown still forces saving; graceful handover drains
accepted work, closes sockets, persists and releases ownership.

Workspace presence uses authenticated `POST /api/presence` per-tab leases and
`GET /api/docs/:id/presence`, scoped to that document's authorized members. It
does not expose global user lookup. Existing workspaces remain personal folders;
this does not invent shared workspace memberships. Leases refresh through HTTP
every 15 seconds; document state remains entirely on Yjs/WebSockets. Presence
elsewhere can take one heartbeat interval to appear. Presence has no DB table.

Chat and mentions use the authenticated HTTP relay. Timeline retention preserves all current
India-calendar-day activity and the latest three older entries.

## Scenario coverage

| Scenario | Verification |
| --- | --- |
| Two simultaneous editors | Provider integration and rich/code same-line regressions |
| Ten simultaneous editors | Ten real browser contexts; all native keystrokes and atomic inserts retained |
| Concurrent insertion/deletion | Same-position typing and overlapping offline selection deletion |
| Concurrent formatting/blocks | Real-browser bold/italic, headings/lists; font-size/undo regressions |
| Cursors/selections | Relative Awareness selections and rendered carets survive nearby edits |
| Disconnect/reconnect | Actual browser networking disabled, then reconnect and presence cleanup |
| Offline edits and refresh | IndexedDB draft reload while another browser continues editing |
| Backend restart | Abrupt restart with the same PGlite directory; ten downtime drafts merge |
| Duplicate/out-of-order delivery | Reversed duplicate frames over real sockets leave content unchanged |
| Unauthorized access | Private document/ticket/presence refusal, viewer/revocation server tests |
| Document switching | Real UI switching isolates edits and cleans subscriptions |
| Multiple tabs for one user | Separate cursor sessions; closing one preserves the other |
| Simultaneous persistence | Ten fences share one database batch; writes never overlap |
| Rapid editing | 300 labeled edits from ten browsers; all retained after convergence/restart |
| Larger document | More than 40,000 characters across ten real browser editors |
| Stalled/slow sockets | Heartbeat timeout, browser buffer retention and dropped server sends |
| Final CRDT state | Ten actual browser clock vectors agree before a full-state probe; reconstructed state vectors and binary states agree afterward |

The final complete-state request is a test-only protocol probe including
structs already cached in IndexedDB. Normal typing uses incremental updates.

## Code workspace file identity (Phase 02A)

Code workspaces use format 2. Tabs, the active editor, file presence and Yjs
text resolve by an immutable entry ID. A rename or move updates shared path
metadata. It keeps the CodeMirror view, selection, undo history and text
binding when the filename extension changes. Folder moves update known
descendants in one transaction. Simultaneous path claims keep both files
under deterministic conflict names. A deletion hides the ID from the tree
and exports. An explicit history restore can make it visible again.

Existing code files keep their original Y.Text objects. The format 2 adapter
uses each legacy slot as a deterministic ID and applies a path override only
when needed. Cached character edits still address the original text and can
merge after upgrade. A legacy draft that changes the path maps or refers to
a removed slot is blocked before the server sends its document state or
acknowledges a write. Export that device's local ZIP and import the needed
files into a fresh workspace. Keep IndexedDB until recovery is verified.

Deploy the format 2 backend before serving the updated frontend. A backend
requires format 2 for code sessions and older frontends need a reload.
Configure the frontend build to include the repository's server source
directory so both sides use the same schema module. Before reverting to a
legacy frontend or backend, stop code edits and preserve format 2 database
state and offline drafts. A legacy deployment cannot display the renamed
paths or files created in format 2. Use a forward fix for an active format 2
database. See the [Phase 02A report](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-02A-REPORT.md) for verification
and recovery details.

## Public shell and account-scoped offline storage (Phase 02B)

The service worker stores anonymous HTML for the explicitly public shell
routes and approved build assets and icons. API requests go to the network.
Responses marked private or no-store are ineligible for the public caches.
Upgrade activation removes the known version 1 and 2 Coherence caches and
refreshes open shell tabs. IndexedDB survives activation.

Each account and document pair has its own Yjs database. Pending creation and
workspace metadata also use account keys. Session chat is scoped to the account
and document in `sessionStorage` and clears on logout or account change. Sign-out
closes the active workspace and leaves drafts on this browser. When a device
reconnects, the server validates the account and document access before it
accepts edits. Previously downloaded data can remain available offline
until the application learns about a revocation.

The old document-keyed databases lack reliable writer ownership. Coherence
keeps them separate from active editors. A controlled recovery can transfer
the original Yjs updates after independent verification of the draft's
account and document. Unattributed drafts remain on disk. The Phase 02A
incompatible-draft warning and ZIP export still apply to an account's
attributed code drafts. See the [Phase 02B report](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-02B-REPORT.md).

## Verification commands

From `server`: `bun x tsc --noEmit`, then `bun test`.

From `client`:

```sh
bun x tsc --noEmit
bun run lint
bun run test:collab
bun run test:sync
bun run test:dom
bun run test:logic
bun run test:history
bun run test:mentions
bun run test:timeline
bun run test:browser
bun run build
```

The browser test needs Node, Bun and Chromium, and free ports 4630/4631. It
automatically uses installed Windows Chrome/Edge. Elsewhere install Chromium
with `bun x playwright install chromium`, or set `PLAYWRIGHT_EXECUTABLE_PATH`
for the test command. Each run creates an isolated temporary PGlite database
and generated test credentials. No developer/production DB is used. Run builds
separately from browser/tsx UI tests because Next generated files are shared.

## Results

Local Windows verification, November 20, 2026:

- Backend full suite: **237 passed, 11 skipped, 0 failed**, 25 files.
- Frontend/backend TypeScript and frontend ESLint: passed without errors or lint warnings.
- Provider, collaboration, full DOM UI, logic/models, history, Chat mentions and
  timeline scripts: passed. Existing experimental/React act warnings are not
  failed assertions.
- Ten-browser verification: passed, including more than 40,000 characters,
  ten distinct cursor colors, simultaneous editing, cursor/selection, offline
  refresh, duplicate delivery, switching, 300 rapid edits, backend restart and
  identical final Yjs state across all ten sessions.
- Optimized production build: passed, including TypeScript and static generation.

The 11 skipped tests require `PG_TEST_URL`: real PostgreSQL advisory locks and
cross-pool quota concurrency. They are not passes. Browser restart verification
uses persistent PGlite, not Neon. This is behavioral verification, not a
percentile-latency, sustained-load or production memory benchmark.

## Modified files

Client source: `client/src/app/app/page.tsx`,
`client/src/components/workspace/DocumentMetaPanel.tsx`,
`client/src/components/workspace/RichEditor.tsx`,
`client/src/lib/sync/SyncProvider.ts`, `client/src/lib/sync/useCollabDoc.ts`,
`client/src/lib/sync/presence.ts`, `client/src/lib/sync/useWorkspacePresence.ts`.

Server source: `server/src/api.ts`, `server/src/index.ts`, `server/src/saver.ts`,
`server/src/sync.ts`, `server/src/workspacePresence.ts`.

Tests: `client/test/provider.unit.ts`, `client/test/presence-lifecycle.dom.tsx`,
`client/test/browser-collaboration.ts`, `client/test/rich-ui.dom.tsx`,
`server/test/saver.test.ts`, `server/test/collaboration-hardening.test.ts`.

Dependency/scripts: `client/package.json`, `client/bun.lock`.
Documentation: this report, `client/README.md`, `server/README.md`.

## Deployment and limits

Deploy the backend first, then frontend. Older clients still use types 0–3.
New clients against an older backend lack workspace presence and heartbeat
responses, so idle sockets reconnect. No database migration, deployment URL,
production environment variable, credential change or Redis service is needed.
Playwright is a development dependency.

Keep one active Bun synchronization instance per database. Rooms, Awareness and
workspace leases are in memory. The existing PostgreSQL ownership lock and
Render handover remain necessary. Horizontal scaling needs cross-instance
update delivery and room ownership before adding replicas.

Batched persistence still writes full binary snapshots; cost grows with document
size. Broadcast cost grows with recipients; ten collaborators are tested.
Frames and per-socket buffers are limited to 16 MiB. Deferred IME traffic is
limited to 32 MiB or 4,096 frames, then resynchronizes. Larger-than-frame state
needs chunked initial sync or an explicit size policy before being supported.
Unlimited document sizes/collaborator counts are not claimed.

Acknowledged changes survive the tested abrupt restart. Unacknowledged drafts
remain on clients/IndexedDB and merge when those clients return. Server memory
alone cannot survive a machine failure before persistence. Graceful shutdown
uses the existing tested drain path.

No commit/push was made. The handoff prompt stages this change only, preserves
unrelated work, commits descriptively and pushes the current branch without force.

## Session expiry and authentication recovery

Ticket and access-probe responses are handled by their owning collaboration
session. A retired session ignores late authentication errors. IndexedDB
hydration listeners are removed on retirement. Closing a document releases its
live provider resources while preserving its account-scoped draft.

See [authentication lifecycle](authentication.md) for verified session deadlines,
ticket generation binding, asynchronous admission, revocation bounds, retained
account-scoped drafts and reauthentication. Socket 4401 stops credential retries;
the expired workspace remains available locally until explicit sign-in.

## Awareness schema and CSP

The server now constructs an allowlisted Awareness state rather than forwarding
arbitrary client objects. Identity, avatar and colors come from authenticated
admission metadata. Relative cursors, immutable code text/asset IDs, slide elements
and worksheet coordinates are validated against their editor context. A null state
removes presence while retaining that socket's ID reservation until close.

Awareness payloads are limited to 16 KiB and a per-socket burst of 80 / refill of
40 frames per second. Excess ephemeral frames are dropped; durable updates and
persistence acknowledgements are unaffected. Client cursor/file/slide/sheet bursts
coalesce over 50 ms. Away clears cursors, typing and editing. See the complete
[security contract](security.md) for normalization, bounds and deployment limits.

Production CSP authorizes static hydration/Flight script text using build-specific
hashes and blocks other inline scripts, evaluation, handlers, objects and blob
workers. Required inline styles remain; AUD-005 is partially resolved. The v6
anonymous shell cache preserves each HTML response with its own CSP, rejects
diagnostic policies and retires known v3/v4/v5 HTML only after replacement shells
are cached. Account drafts and approved assets survive; no request nonce is reused.
Use the [verified two-pass build](csp-deployment.md) and retain all earlier server,
account-isolation and persistence conditions.

## Anchored Documents and Quick Notes

Documents and Quick Notes in `anchored-slices/1` use stable source identities,
relative anchors and a generation fence. The authenticated command authority
admits registered writers, commits checkpoints, journals and receipts together,
and returns the same durable receipt for duplicate requests. Preserve request
IDs and authoring fences when replaying the browser outbox. Undo and Redo
eligibility is tracked for each writer in the active generation. Separate
recovery branches preserve pending edits the authority cannot safely admit.

The [server authority](../server/src/commandAuthority.ts), [compiler entry
point](../client/test/prototypes/sc04d/authority-compiler.ts) and client modules
under `client/test/prototypes/` are part of the production implementation.
The [release manifest](../server/authority-release.json) pins the checked-in
compiler bundle and notices. Use `bun --no-env-file run build` in `server`
to verify the shipped package. Use the source check when changing compiler
inputs. Legacy documents retain their separate Yjs editing path.

The two-fixture production qualification verified both editors' durable
replay, peer edits, original anchors, writer history, duplicate receipts and
continued legacy access. The original format-change notice, regular Chrome
HTTP status on reopen, classification of historical Incognito Console
messages and CSP on a confirmed CDN cache MISS were not captured. Hosted
capacity and authenticated cold-start recovery with pending edits were outside
that qualification. Private evidence remains with the recovery materials.
[Deployment and recovery](deployment.md#format-aware-rollback)
