# Collaboration reliability audit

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
| 2 | Existing Chat events, including mentions |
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

Existing Chat and mentions remain. Comments, duplicate header Chat and mention
notification UI remain removed. Timeline retention still preserves all current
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
