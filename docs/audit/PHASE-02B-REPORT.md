# Phase 02B — Service-worker security and offline account isolation

**Verified on** 2 December 2026 · **Scope** AUD-001 and the related offline account boundary

## Baseline

The working branch was `main`. HEAD and `origin/main` were `3c55640dd6480206bf866e9242df34bb58b13d87`. Fetch and push remotes both pointed to `https://github.com/cgupta21/coherence.git`. The baseline included 19 modified tracked Phase 02A files and five new Phase 02A source/test files. The audit reports, their screenshots and the existing `output/` artifacts were already untracked. Nothing was staged.

The pre-change binary diff and complete porcelain output are in the ignored `.cache/phase02b` directory with the initial Phase 02A new-file hashes. Changes shared with Phase 02A extend account scoping and adjust tests to open the same scoped databases the application uses. The Phase 02A code format, wire handshake and migration implementation were preserved. [Phase 01 audit](PHASE-01-AUDIT.md) · [Phase 02A report](PHASE-02A-REPORT.md) · [Phase 01 browser evidence](browser-evidence.md)

## Original defect

The version 2 worker fetched same-origin GETs through network-first or static cache branches. A successful response could enter origin-wide Cache Storage regardless of account, pathname or privacy directives. The Next.js rewrite exposes Bun REST endpoints at the same origin. The affected flow included `/api/me`, document lists and data, authorized media, chat, collaborator details and similar successful GETs. Top-level navigations also cached the result without checking success or content type. The cross-origin proxy separation was therefore not a privacy boundary for same-origin deployments.

Source review establishes the admission and fallback defect. Cross-account disclosure on the old worker was **not demonstrated**. The browser upgrade test installs an inert fixture worker, seeds a synthetic obsolete cache entry and exercises removal and network-only behavior on the fixed worker. The second-account tests verify that no private response or pending edit from Account A is available to Account B in the fixed build.

## Worker and HTTP caching

| Area | Current behavior |
| --- | --- |
| HTML fallback | Exact public shell routes `/`, `/app`, `/login`, `/signup` and `/profile`. Normal navigation goes to the network. An independent credential-free fetch populates the fallback only for an exact same-origin URL, status 200, HTML content type and the explicit public-shell response marker. A query string is never made part of a cache key. |
| Static resources | Only the explicit manifest/icon/logo paths and allowlisted file types under Next.js `/_next/static/chunks/` and `/_next/static/media/`. Fetch destination and MIME must match. Unapproved RSC and other dynamic data stay on the network. |
| Private resources | Same-origin `/api` and `/api/*` are network-only with HTTP cache bypass, including redirected authorization routes. Ordinary client API and media fetches use `no-store`. Bun supplies `Cache-Control: private, no-store` for API responses, including media, authentication and errors. Private uploads can still be streamed with range requests. |
| Admission checks | Refuses cross-origin, redirected, opaque, wrong-type, non-200, private and no-store responses. Vary on cookies or authorization and wildcard Vary are refused. Non-GET requests never populate caches. An ordinary failed protected request stays failed offline. |
| Upgrade | `/sw.js` is revalidated and registrations use `updateViaCache: "none"`. Installation precaches the anonymous shells and requests immediate activation. The new worker removes only the old `coherence-pages-v1/v2` and `coherence-static-v1/v2` caches, claims clients, and reloads open Coherence shell pages when upgrading from those caches so they cannot keep using old storage bindings. IndexedDB survives. Unrelated origin caches are preserved. |

The shell cache and asset cache are `coherence-shell-v3` and `coherence-assets-v3`. Static assets are filled as the browser loads them. Opening and loading the workspace once is still necessary for offline use.

## Account boundaries

- Yjs uses `coherence-account-v2:<encoded account ID>:<encoded document ID>`. The same server document has distinct local stores for two authorized accounts. All editors share this provider lifecycle. Pending creation, saved document metadata and workspace metadata use account-local keys. Chat session history keys contain the account and the local cleanup generation.
- Sign-out immediately ends the local session and removes the active account workspace. Failure to reach the backend leaves a pending server sign-out. Browser Web Locks coordinate session changes when supported. A shared-origin storage notification invalidates other tabs, and stale API results are rejected across a session boundary. Profile and workspace React trees use account keys. The server's validated session chooses the account online.
- A last-known display identity can restore that same account's previously opened documents while offline. The app defers remote operations until the session is validated. Sign-out keeps the account's drafts and pending creates. A different account neither opens those document databases nor uses the previous account's offline metadata.
- The application refreshes authoritative metadata on reconnect and removes a document from the offline list when access is known to be lost. Prior downloaded material can remain on the former collaborator's device while it is offline. This policy cannot remotely erase local data. The server still controls access and persistence.

### Legacy databases and recovery

The document-keyed `coherence-doc-*` legacy store did not record who wrote the data. A document UUID, the server owner, the most recent login, a cached role, or a pending create record is insufficient provenance. Such stores remain on disk and outside normal account hydration. A profile notice describes the existence of older local copies without opening their contents.

A controlled recovery can attest a copy only after independently verifying its originating account and document, for example with an original single-account device profile and a verified backup. The app never creates this attestation from cached roles or a user's selection. The trusted recovery process supplies the `coherenceVerifiedDraftOwnerV2` record in the recovered database's `custom` store. Recovery has no self-service assignment button for ambiguous data. Leave ambiguous copies quarantined and retain the original browser profile for independent recovery. An account can recover a known safe ZIP or existing exported document through normal imports.

Recognized recovery copies transfer original Yjs updates. A single target transaction writes the imported update and its completion marker, so concurrent opens import once and an aborted transaction can retry. The source survives import. Scoped code workspaces retain format 2 file identities. Incompatible, account-attributed drafts still show **Code sync blocked** and can use the existing local ZIP recovery workflow.

This is application isolation in a shared profile. It does not encrypt local stores or protect against someone with unrestricted profile access.

### Local deletion

The Profile confirmation warns about losing unsynchronized work and identifies the selected account's drafts, pending creations and cached workspace data. The cleanup pauses that account's workspace tabs, closes active local persistence, removes named databases and known account-owned recovery copies, clears account metadata and tab chat, and purges obsolete Coherence caches if still present. Other accounts and unattributed recovery copies are retained. The shared public shell remains available.

Deletion waits for native IndexedDB success and Cache Storage cleanup. A persistent blocked connection produces an incomplete result and a close-tabs/retry instruction. Open workspace tabs stay paused until the user reopens the workspace after deletion. Pages that reopen can download server data again. No server document is removed.

## Evidence

- The service-worker-enabled production harness moved two open tabs from the inert fixture worker to the current worker. The synthetic obsolete API cache was removed and a deliberately unrelated cache remained.
- Chrome stored five shell HTML paths and 24 public asset keys in the measured run. API profile, document and private media reads returned 200 with `no-store`. Two unconfigured provider endpoints returned 503 with the same directive. No API paths or the private/no-store script probes appeared in Cache Storage.
- A shared document had two distinct scoped IndexedDB names in the same browser profile. Account B opened it without A's pending marker, including after a cold offline reload. A's private document/media and the obsolete fixture URL all failed offline. B's online private media request returned 404. Account A reauthenticated and merged its retained marker. PostgreSQL contained it in both the decoded Yjs XML fragment and searchable preview.
- A held IndexedDB handle caused the settings UI to say cleanup was incomplete. After closing the blocker and retrying, the UI confirmed completion, A's target database was absent, and B's shared-document database remained.
- Phase 02A's production-browser regression passed all nine checkpoints. Ten collaborators retained all markers under one stable file ID in PostgreSQL, and the blocked code draft remained locally recoverable. The browser downloaded its project ZIP and the extracted draft contained the expected local marker.

[Account A offline draft](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02b-screenshots/account-a-offline.png) · [Account B offline shared document](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02b-screenshots/account-b-shared-offline.png) · [Blocked cleanup](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02b-screenshots/blocked-clear.png) · [Completed cleanup](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02b-screenshots/completed-clear.png)

## Changed files

- `client/public/sw.js`, `next.config.ts`, and `PWARegister.tsx` implement the allowlist and upgrade lifecycle.
- `server/src/api.ts`, `client/src/lib/api.ts`, `media.ts`, and `AssetViewer.tsx` enforce private network retrieval and suppress account-stale API results.
- `client/src/lib/offlineDrafts.ts`, `offlineStore.ts`, and `sync/useCollabDoc.ts` implement account database names, guarded recovery, and cleanup. `ChatPanel.tsx` scopes tab chat.
- `AuthContext.tsx`, the workspace page and the Profile page coordinate session changes, local-data state and cleanup feedback.
- New storage and browser tests cover this phase. The stock browser, code-browser and chat test fixtures now use the new account keys. Documentation covers cache behavior and the offline policy.

## Operations and limits

Deploy the API cache headers and frontend worker together. Verify the new worker controls older shell tabs, and verify legacy cache counts and same-account offline recovery before any staged rollout. Do not roll back to the unsafe worker or unscoped database binding. A forward worker with the allowlist and new draft keys is the safer rollback target. A device that remains offline cannot get the new worker until it reconnects. An old tab outside activation scope or a device with stale app assets may need a user reload.

Hosted deployment and provider callbacks were outside this local verification. There is no pre-existing attestation for ordinary legacy databases. Environments without IndexedDB enumeration cannot confirm full deletion and report incomplete. Cached browser assets and media outside Coherence's control, direct browser-profile access and future shell personalization remain distinct platform concerns. No dependency versions were changed. Nothing was committed, pushed, tagged, deployed or changed in production Neon.

## Verification log

| Directory | Exact command | Result |
| --- | --- | --- |
| Client and server | `bun install --frozen-lockfile` | Both exit 0. Client installed 595 packages and Bun blocked one lifecycle script. Server installed 25 packages. |
| Server | `bun --no-env-file test --timeout 20000`, without `PG_TEST_URL` | First run 240 pass, 1 fail, 11 skip. The existing Render-style shutdown test exceeded its own fixed wait. Retry 241 pass, 0 fail, 11 PostgreSQL-only skips. |
| Server | `bun --no-env-file test --timeout 20000`, loopback `PG_TEST_URL` | 251 pass, 0 fail, 0 reported skips. |
| Client and server | `bun x --no-install tsc --noEmit --incremental false` | Both exit 0. An initial client check found a type mismatch in the test fixture ownership marker. The final marker is a serialized string. |
| Client | `bun run lint` | Exit 0. |
| Client | `bun run build` | Exit 0 with access to the public font endpoints. Production proxy and WebSocket used loopback ports 4651 and 4650 for backend and frontend respectively. |
| Client | `bun run test:logic` | 6 scripts passed, 0 fail, 0 skip. |
| Client | `bun run test:collab` | 7 scripts passed, 0 fail, 0 skip. |
| Client | `bun run test:sync` | 2 scripts passed, 0 fail, 0 skip, 14 printed checks. |
| Client | `bun run test:history` | 1 script passed, 0 fail, 0 skip, 6 printed checks. |
| Client | `bun run test:mentions` | 1 script passed, 0 fail, 0 skip. |
| Client | `bun run test:timeline` | 2 scripts passed, 0 fail, 0 skip, 15 printed checks. |
| Client | `bun run test:dom` | 13 scripts passed, 0 fail, 0 skip, 145 printed checks. The Phase 01 spreadsheet timing failure did not recur. |
| Client | `bun run test:browser` | Initial run stopped after 2 passing checkpoints when a rich editor locator timed out during convergence. Retry passed all 12 checkpoints and final CRDT equality, with 0 fail and 0 skipped. |
| Client | `bun run test:code-identity` | 9 pass, 0 fail, 0 skip. |
| Client | `bun run test:code-browser` | 9 pass, 0 fail, 0 skip against production frontend and separate local PostgreSQL database. |
| Client | `bun run test:offline-storage` | 3 pass, 0 fail, 0 skip. Initial fixture run lacked the Node IndexedDB key-range shim. The corrected tests assert quarantine, one-time concurrent transfer and retry after cancellation. |
| Client | `bun run test:offline-browser` | 7 pass, 0 fail, 0 skip on the final expanded run. Earlier iterations exposed harness timing and locator errors and a quick-offline-reload race. The final app persists the authorized document list as soon as a successful server refresh arrives. |

Production browser tests require a local build with `API_PROXY_TARGET=http://localhost:4651`, `NEXT_PUBLIC_WS_URL=ws://localhost:4651/ws` and a dedicated loopback test database. `test:offline-browser` accepts `OFFLINE_TEST_DATABASE_URL` for a database named `coherence_phase02b_*`, then starts its own production frontend and Bun backend. The code browser test uses `CODE_TEST_DATABASE_URL` for a separate `coherence_phase02_*` database and the pre-started production frontend. All database changes in those runs were in the isolated cluster. Browser runs included Node experimental-storage warnings and stock Next.js dev font fallback warnings. DOM runs included some existing React `act` warnings.

The expanded browser run verified that a former editor could retain an offline local edit while disconnected. On reconnect after revocation the document GET returned 404, the document did not reappear in the refreshed workspace, and the rejected marker did not enter PostgreSQL. Separate offline edits made in the document, note, code, slides and sheet editors appeared in their PostgreSQL previews after reconnect. The account-recovery case independently decoded the persisted binary CRDT state.

## Final status

AUD-001 is resolved for the verified same-origin application flow. Public offline navigation still works, and cached API replies no longer participate in it. Existing unattributed copies remain quarantined. This is a controlled compatibility limitation for pre-upgrade drafts and requires independent provenance before an operator can recover them.

The cumulative working tree includes 30 modified tracked files with 803 insertions and 384 deletions, plus eight new source and test files from both phases and the audit deliverables. The baseline output artifacts remain in place. The index and original commit were preserved.

