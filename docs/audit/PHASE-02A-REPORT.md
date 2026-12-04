# Phase 02A — Stable file identity and lossless collaborative rename

**Resolution** AUD-002 is fixed in this checkout for format 2 workspaces and compatible legacy drafts. Incompatible legacy structural drafts enter an explicit recovery state. The verified change is ready for review.

## Baseline

- Repository `https://github.com/cgupta21/coherence.git`, local branch `main`, HEAD and `origin/main` at `3c55640dd6480206bf866e9242df34bb58b13d87`. Fetch and push remotes matched. There were no commits since the audit and no staged or unstaged tracked changes. `docs/audit/` and `output/` were already untracked.
- Read [Phase 01 audit](PHASE-01-AUDIT.md) and [Phase 01 browser evidence](browser-evidence.md). Re-ran the Phase 01 production-build harness against the baseline checkout before application edits. It reproduced the failure. The collaborator typed `ConcurrentRenameMarker` offline, then reconnected after `README.md` became `RENAMED.md`. Coherence displayed Synced, but decoded PostgreSQL state contained the renamed file without the marker. The searchable preview also omitted it.
- Verification ran in isolated checkout copies with locked dependencies, loopback PostgreSQL 18.6 and synthetic browser accounts. The browser database and the PostgreSQL server-test data were separate. No production Neon connections, dependency upgrades, commits, tags, pushes or deployments.

## Root cause and design

Format 1 used the file path as both the lookup key and the identity of a nested Y.Text. Renaming constructed a new Y.Text from the visible string and deleted the old CRDT type. A concurrent character operation addressed the old type even after the rename. Tabs, the active editor and presence also used that path, so a remote rename could switch tabs or rebuild the editor.

Format 2 uses an immutable entry ID throughout the explorer, tabs, presence and editor model. It separates shared paths from text and updates only paths on rename or move. The CodeMirror language compartment changes with the extension while the same view, selection, undo manager and Y.Text remain attached. Media records continue to retain their existing upload IDs. The server and client use the same runtime-independent schema module for the path projection and searchable preview.

| Yjs storage | Contents |
| --- | --- |
| `codePathsV2` | ID → current shared path. New entries have an ID prefixed by kind. The initial README gets the stable per-document ID `text:readme`. Other newly created entries use a UUID. |
| `codeTextV2:<id>` | Shared text root for each new text file or a legacy snapshot slot that no longer has its original root. |
| `codeAssetsV2` | Entry ID → media reference for a new asset or an overridden legacy asset. |
| `codeRemovedV2` | Entry ID → hidden flag. Path changes never change visibility. Explicit restore can clear this flag. |
| `files`, `assets`, `folders` | Legacy storage slots. A legacy entry receives a deterministic `legacy:<kind>:<original path>` ID. Its existing Y.Text or media reference remains in place. |

A file can move to a different directory or extension without changing ID. Folder renames move descendants known to that replica in a single transaction. A destination already occupied locally is refused. If two collaborators rename the same file concurrently, Yjs chooses one shared path while both collaborators' text changes continue to merge. If distinct entries concurrently claim the same path, IDs sort deterministically, with a directory taking precedence over a file where the path must remain a parent. Remaining claimants receive names such as `name (conflict 1).md`. Both remain editable and exportable. Explicit deletion takes precedence over rename. Recreating a path makes a new ID.

## Migration, persistence and compatibility

- Migration is a read-through projection. It requires no database schema change, global rewrite or client election. Two tabs opening the same legacy data see the same IDs, and repeated opens leave the stored Yjs state unchanged. Subsequent operations record format 2 metadata as needed.
- IndexedDB stays on its existing document key. A pre-upgrade draft editing a character range in a legacy text slot keeps those Yjs operations. The server accepts the draft against that original slot even after a format 2 rename. New documents created offline use format 2 entries immediately. The starter README remains server-seeded when no local initialization exists.
- A legacy client without the format 2 handshake cannot read or write a code room through the old sync protocol. A format 2 client checks the ticket response before sending its draft. When an upgraded client brings a stale legacy structural update, the server rejects the entire incompatible frame, withholds its state until the initial draft passes and sends no successful persistence acknowledgement. The UI shows **Code sync blocked**, retains the local IndexedDB draft and points to local ZIP export. Edits addressed to an already-discarded legacy slot are also blocked when its stale reference is detectable. Other document kinds continue to use the existing handshake.
- Snapshot restoration applies a new CRDT edit into the live document. Legacy and format 2 snapshots project through the same schema. Existing file IDs and text bindings are retained when the snapshot identifies the same file. Restore can bring a hidden ID back, including assets and empty folders. Historical snapshot rows are kept as written.
- PostgreSQL continues to store one document binary and searchable preview. Server authorization, viewer restrictions and the existing batched persistence fence remain in the path. In the verified production build, browser convergence and Synced were followed by independent reads of `documents.document_state` and `documents.content_text`.

## Regression coverage

| Requested scenario | Verification |
| --- | --- |
| Basic file rename, folder rename and cross-directory move | Model tests assert identity and relative selection. The DOM test verifies the same CodeMirror view and selection after a remote move across extensions. |
| Simultaneous online typing during rename | Ten authenticated Chrome contexts typed into one shared file while the owner renamed it. All editor models converged. |
| Offline file rename and nested folder rename | Both browser cases assert the same selected ID after reconnect and the local marker in the decoded PostgreSQL file and searchable preview. An explicit nested empty directory survived. |
| File move while another session types, same-account tabs, restart | A second tab stayed on the active file while the first moved it. A separate collaborator then typed with the backend down and persisted after restart at the moved path. |
| Concurrent rename, destination conflicts, rename then delete | Model tests verify convergence on one path per ID, preservation of both colliding files and tombstone behavior. |
| Legacy, repeated and concurrent migration, IndexedDB | Model tests compare two fresh replicas, confirm projection does not mutate encoded state and reopen an IndexedDB draft from a legacy text slot. The browser verifies a stored legacy draft through rename. |
| Historical and format 2 snapshots | Model, server and real browser/SQL assertions verify restoration, stable IDs and preserved binary assets. |
| Import and ZIP export | The legacy projection round trip updates an existing file, adds a new file and preserves ZIP paths, bytes and empty folders. The existing folder and attachment import path remains covered by the code DOM suite. |
| Rejected or incompatible updates | Provider tests assert blocked status and retained draft. Server tests cover old socket format, legacy structure refusal and lost legacy anchors. Chrome reopened an incompatible IndexedDB draft, verified no Synced indication and checked the marker remained on the device and absent from PostgreSQL. |

## PostgreSQL and screenshots

The targeted production-build run passed 9 checks. Each sample below followed browser convergence or its equivalent post-restore condition. SQL was read directly and the returned binary was decoded through Yjs. The test also checked the searchable preview independently.

| Case | File ID | Persisted path and evidence |
| --- | --- | --- |
| Original two-browser reproduction | `legacy:text:README.md` | `RENAMED.md` contains `ConcurrentRenameMarker`, 408-byte document state. [Offline edit](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02a-screenshots/legacy-offline-draft.png) · [After reconnect](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02a-screenshots/legacy-rename-reconnect.png) |
| Offline nested editor and folder rename | `legacy:text:project/lib/main.ts` | `moved/lib/main.ts` contains `NestedOfflineEdit`, 555 bytes. [After folder rename](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02a-screenshots/nested-rename-reconnect.png) |
| Ten browser contexts | `text:readme` | `TEAM.md` contains all `Editor0Marker`–`Editor9Marker`, 737 bytes. [Ten editors](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02a-screenshots/ten-collaborators.png) |
| Move, second tab and backend restart | `text:readme` | `src/TEAM.md` contains `SecondTabEdit` after the move and retains it alongside `RestartOfflineEdit` after restart, 823 bytes. |
| Legacy recovery | Device-only draft | Chrome displayed **Code sync blocked**, retained `RecoverableLocalMarker` locally and did not persist it to the PostgreSQL preview. [Recovery screen](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02a-screenshots/legacy-recovery.png) |

## Changes by area

| Files | Purpose |
| --- | --- |
| `server/src/codeWorkspace.ts`, `client/src/lib/code/files.ts` | Shared schema, legacy projection, stable text, path conflict rules, file operations, import/export, search summary and snapshot restore. |
| `client/src/components/workspace/CodeWorkspace.tsx`, `CodeEditor.tsx` | Identity-based tabs, selection, presence and editor lifecycle. |
| `client/src/app/app/page.tsx`, `client/src/components/workspace/DocumentEditor.tsx`, `client/src/lib/api.ts`, `client/src/lib/sync/useCollabDoc.ts`, `SyncProvider.ts` | Code format negotiation and recoverable blocked status. |
| `server/src/codeWorkspaceSync.ts`, `server/src/index.ts`, `api.ts`, `sync.ts`, `kinds.ts` | Legacy slot integrity, format handshake, authorization-aware synchronization, persistence, seeding and snapshot restoration. |
| `client/next.config.ts`, `client/package.json` | Repository build root for the shared module and two test commands. Lockfiles did not change. |
| `client/test/code-identity.e2e.ts`, `code-rename-browser.ts`, `code-ui.dom.tsx`, `provider.unit.ts`, `shell-ui.dom.tsx` | Model, browser/SQL and UI regressions. Existing fixture writes were updated to use the appropriate format while retaining their assertions. |
| `server/test/code-workspace-sync.test.ts`, `sync.test.ts` | Legacy guard, wire handshake, concurrent edits, persistence and snapshot regressions. |
| `docs/collaboration.md`, this report and phase-specific screenshots | Architecture, rollout, recovery and evidence. |

## Rollout, rollback and remaining limits

1. Before rollout, take a database backup and retain legacy IndexedDB on active devices. Have users sync reachable drafts while they still run the legacy release, or export a copy of projects edited offline.
2. Deploy the backend first using the existing single-owner handover. Deploy the frontend from the same commit and ensure Vercel includes source outside the client root. A legacy bundle loses code-room connectivity during the window and must reload. A new client checks format support before uploading a draft.
3. Verify opposite-order rollout and recovery in staging. For a blocked legacy structural draft, use its local ZIP to recover files into a fresh workspace or merge them manually. Keep the browser profile until recovered files are visibly present and durably saved. Do not treat the rollback as a simple binary downgrade: legacy software cannot project format 2 paths or new identities. Prefer a forward fix. If restoration is unavoidable, stop writes, preserve the current binary states and drafts, then use a controlled backup recovery with explicit reconciliation of edits made after the backup.
4. Concurrent additions under an old directory can remain at the old path if the other replica moved only descendants it knew about. Rapid overlapping moves can distribute descendants across paths, while distinct IDs remain readable. Deleted identities retain prior CRDT text as part of the document history. Storage growth and interaction with large directories need operational measurement.
5. Browser ZIP export and folder import are supported. The existing file picker treats a ZIP archive itself as an attachment. It does not unpack it. Recovery imports the files after extraction. Hosted rollout, long-run performance and offline drafts whose pre-existing data was already destroyed before this change are outside the verified result.

## Test results

| Directory | Command | Count and result |
| --- | --- | --- |
| Client | `bun install --frozen-lockfile` | Exit 0, 595 packages. Bun blocked one dependency postinstall. |
| Server | `bun install --frozen-lockfile` | Exit 0, 25 packages. |
| Server | `bun --no-env-file test` | First run, before adding the two legacy guard unit cases, 239 pass, 0 fail, 11 opt-in skips. Final default-timeout attempt while browser suites were live, 136 pass, 7 fail, 11 skip. Several subprocess-heavy suites timed out or aborted before running their cases. |
| Server | `bun --no-env-file test --timeout 20000` without `PG_TEST_URL` | 241 pass, 0 fail, 11 opt-in skips, 26 files. |
| Server | `bun --no-env-file test --timeout 20000` with loopback `PG_TEST_URL` | 251 pass, 0 fail, 0 reported skips, 26 files. |
| Server | `bun --no-env-file test test/code-workspace-sync.test.ts` | 2 pass, 0 fail, 0 skip. |
| Server | `bun --no-env-file test test/sync.test.ts --timeout 20000` | Initial targeted run 40 pass, 1 fail, 0 skip. The media fixture attempted a direct write to the legacy map. Updated the fixture to write format 2 metadata while retaining restore and index assertions. The final full suites passed that test. |
| Client and server | `bun x --no-install tsc --noEmit --incremental false` | Both exit 0. |
| Client | `bun run lint` | Exit 0. |
| Client | `bun run build` | Exit 0 with network access for the public fonts. Build and production start used `API_PROXY_TARGET=http://localhost:4651`, `NEXT_PUBLIC_WS_URL=ws://localhost:4651/ws` and `NEXT_TELEMETRY_DISABLED=1`. |
| Client | `bun run test:logic` | 6 passed scripts, 0 failed, 0 skipped. |
| Client | `bun run test:collab` | 7 passed scripts, 0 failed, 0 skipped. Includes provider rejection and code edit regressions. |
| Client | `bun run test:sync` | 2 passed scripts, 0 failed, 0 skipped, 14 reported checks. |
| Client | `bun x --no-install tsx test/code-editor.dom.ts` | 1 passed script, 0 failed, 0 skipped. |
| Client | `bun x --no-install tsx test/code-ui.dom.tsx` | 18 passed checks, 0 failed, 0 skipped. |
| Client | `bun run test:history` | 1 passed script, 0 failed, 0 skipped, 6 reported checks. Server and browser suites covered code snapshot restoration. |
| Client | `bun run test:dom` | 13 passed scripts, 0 failed, 0 skipped. Final run printed 145 passing checkmarks. The spreadsheet timing failure observed in Phase 01 did not recur. |
| Client | `bun run test:browser` | Exit 0, all 12 printed checkpoints passed, plus final Yjs state equality. Dev logs included transient proxy resets and public font fallback warnings. The Phase 01 fatal convergence and second-tab navigation failures did not recur. |
| Client | `bun run test:code-identity` | 9 pass, 0 fail, 0 skip. |
| Client | `bun run test:code-browser` | Final 9 pass, 0 fail, 0 skip with production frontend on 4650 and an isolated browser database. The first run had 7 pass and 1 fail: comparing rendered content included cursor labels even though PostgreSQL held all ten markers. The final harness asserts CodeMirror's document model for each browser and keeps the independent SQL check. |

The default-timeout failure reported four unnamed startup or hook failures, including real-time suites that did not get to their assertions. The named failures were the invalid upload limit startup check, the ten-user presence setup and Render-style handover. Phase 01 had already recorded Windows subprocess timing failures under load. The complete 20-second retries passed with both database modes. No test was disabled.

The isolated browser verification can be repeated by starting the built client with `bun run start --hostname 127.0.0.1 --port 4650`, then running `bun run test:code-browser` with `CODE_TEST_DATABASE_URL` pointed at a dedicated loopback PostgreSQL database named `coherence_phase02_*`. The harness starts and restarts Bun on 4651, reads and seeds only that disposable database and stops its server on completion. It uses a locally installed Chromium browser or `PLAYWRIGHT_EXECUTABLE_PATH`. Raw logs and temporary build copies are under the ignored `.cache/phase02` directory.

## Final change state

Working tree changes are limited to the AUD-002 implementation, its test coverage and documentation. Phase 01 files and existing untracked work were preserved. There were no staged changes or new commits. The supported production rollout and rollback remain operational instructions for review.

