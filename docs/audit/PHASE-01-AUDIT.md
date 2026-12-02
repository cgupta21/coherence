# Phase 01 technical audit

**Date** 1 December 2026 · **Repository** [cgupta21/coherence](https://github.com/cgupta21/coherence) · **Branch** `main` · **Commit** `3c55640dd6480206bf866e9242df34bb58b13d87`

## Summary

**14 findings** · 3 P1 · 8 P2 · 3 P3. No P0 finding was established.

The first remediation priority is preserving code edits across a concurrent rename and keeping authenticated responses out of the service-worker cache. Session deadlines are enforced on REST authentication but are missing from the lifetime of an open collaboration socket. The client dependency graphs contain six distinct advisory IDs. The public site and documentation overstate a few guarantees about offline data and synchronization.

The production client built with public font access. Chrome opened and saved all five editors against an isolated PostgreSQL 18.6 database. Independent runs with 2, 5 and 10 browser contexts converged and preserved the labeled edits in the decoded PostgreSQL Yjs state. The stock ten-browser suite failed on both runs at different checkpoints. The stock DOM suite failed consistently on one spreadsheet import assertion. Equivalent CSV and XLSX imports succeeded in Chrome and preserved the original worksheet in PostgreSQL.

## Scope and baseline

- Existing checkout `C:/CG_PROJECT/coherence`. Both fetch and push remotes were `https://github.com/cgupta21/coherence.git`. Local `HEAD`, `origin/main`, public `HEAD` and public `refs/heads/main` all resolved to the audited commit. Baseline `git status --short --branch` showed `## main...origin/main` and pre-existing untracked `output/`. The staged and unstaged tracked diffs were empty.
- Static review covered client routes, layout/CSS, workspace and landing components, auth and theme context, five editor implementations, Yjs/IndexedDB, imports, exports, utilities, Bun routes and socket handling, SQL, config, env examples, PWA files, tests and deployment documentation. The tracked inventory contained 91 client source entries (including the favicon), 19 server source files, 36 client test/helper files and 26 server test/helper files. This was a risk-focused file review, with deeper tracing of authentication, authorization, durability and deployment paths. A line-by-line review of every low-risk rendering and test-helper file is unverified.
- Test work used a tracked-file copy under `.cache/phase01` with no developer dotenv files. Bun 1.4.4, Node 26.13.1, npm 11.20.0 and installed Chrome were used. No dependency version was changed. Frozen installs used the Bun lockfiles. The npm lockfile was separately audited as a second dependency graph.
- The server suite used in-memory PGlite by default, with opt-in tests against a disposable PostgreSQL 18.6 cluster on loopback with audit-only databases. Browser smoke and SQL assertions used a separate database in that cluster. Public network requests were limited to repository metadata, dependency/advisory endpoints and build fonts. Production services and secrets were outside the evidence set. Security work used source review, the existing defensive suite and ordinary application authorization checks.

## Architecture and deployment

- The Next.js client serves static entry pages and an authenticated workspace shell. REST can use a same-origin Vercel rewrite. The browser opens WebSockets directly against Bun. A short-lived, document-bound one-use ticket bridges cookie auth and cross-origin socket setup. Bun holds rooms, awareness, leases, tickets, OAuth state, rate limits and upload reservations in process memory.
- One browser-side Y.Doc, IndexedDB binding and provider own an open document. TipTap and CodeMirror consume Yjs XML/text. Sheets, slides and code workspaces define their own shared structures. Server persistence serializes and coalesces full snapshots plus searchable preview text. A revision fence, rather than connection state, drives the durable acknowledgement. SQL rows also hold sharing, snapshots, chat, upload data and activity.
- PostgreSQL ownership uses a dedicated direct/session connection, advisory lock and LISTEN/NOTIFY. A matching Render replacement waits for the previous process to refuse new work, close sockets, drain, flush and release. The retired instance continues to answer the liveness probe. Local real-PostgreSQL tests exercised handover, old-owner retirement, concurrent upload quota reservation and migration backfill. Live Render routing, service configuration and Neon failover were outside the audit.
- Normal pool errors are handled separately from loss of the dedicated lock session. The pool can replace an idle disconnected connection. Lock-session loss stops the process without flushing stale in-memory writes. Recovery then depends on supervisor restart and client reconnect. Hosted TLS, trusted proxy hops and independently pooled/direct endpoint identity need deployment verification. The supplied configuration derives a direct Neon hostname from a recognized pooling hostname. The code trusts an explicit `PG_SESSION_URL` to point at the data database.
- Revalidation currently queries rooms and sockets serially. The current single-process design is coherent with the deployment constraint and makes state ownership easy to reason about. It also makes the active process, database connection and per-room memory primary capacity limits. See [collaboration notes](../collaboration.md).

## Commands and test results

Client script totals below are completed subprocesses in package-script order. Checkmarks are shown where scripts emit them. Many scripts print one aggregate result and no assertion count.

| Directory | Exact command | Result |
| --- | --- | --- |
| Client | `bun install --frozen-lockfile` | Exit 0, 595 packages. One lifecycle script was blocked. `bun pm untrusted` identified `esbuild@0.28.2`. Installed tooling still ran. |
| Server | `bun install --frozen-lockfile` | Exit 0, 25 packages. |
| Server | `bun test` | 237 pass, 11 skip, 0 fail, 25 files. PostgreSQL opt-in group was skipped on this run. |
| Server | `bun --no-env-file test` with loopback `PG_TEST_URL` | 207 pass, 0 reported skip, 2 fail, 25 files. Shutdown test exceeded its wait. The sync suite aborted after a setup/teardown hook timed out at roughly 5 seconds. Real PostgreSQL lock, handover and quota cases passed in this run. |
| Server | `bun test --timeout 20000` with loopback `PG_TEST_URL` | Full retry, 247 pass, 0 fail, 0 skip reported, 25 files. |
| Server | `bun test test/sync.test.ts --timeout 20000` | 39 pass, 0 fail, 0 skip. |
| Server | `bun test test/postgres.test.ts test/shutdown.test.ts --timeout 20000` with loopback `PG_TEST_URL` | 11 pass, 0 fail, 0 skip. |
| Server | `bun x --no-install tsc --noEmit` | Exit 0, no diagnostics. |
| Client | `bun run lint` | Exit 0, no diagnostics. |
| Client | `bun x --no-install tsc --noEmit` | Exit 0, no diagnostics, after generated Next types were available. |
| Client | `bun run build` | First attempt exit 1, two font-fetch errors for Inter and Sora. Network-enabled retry exit 0, 11 static-generation jobs completed. |
| Client | `bun run test:history` | 1 pass, 0 fail, 0 skip, six checkmarks. |
| Client | `bun run test:mentions` | 1 pass, 0 fail, 0 skip. |
| Client | `bun run test:timeline` | 2 pass, 0 fail, 0 skip, 15 checkmarks. |
| Client | `bun run test:sync` | 2 pass, 0 fail, 0 skip, 14 checkmarks. |
| Client | `bun run test:collab` | 7 pass, 0 fail, 0 skip. |
| Client | `bun run test:logic` | 6 pass, 0 fail, 0 skip. |
| Client | `bun run test:dom` | 3 subprocesses passed, 1 failed, 9 were short-circuited. The run printed 28 pass checkmarks and one XLSX assertion failure `populated sheet preserved: 1 !== 2`. |
| Client | `bun x --no-install tsx test/<file>` | Individual repeats covered `sheet-ui.dom.tsx`, `slides-ui.dom.tsx`, `code-ui.dom.tsx`, `rich-ui.dom.tsx`, `shell-ui.dom.tsx`, `page-ui.dom.tsx`, `chat-ui.dom.tsx`, `offline-session.dom.tsx`, `avatar-ui.dom.tsx`, `profile-ui.dom.tsx` and `typing-focus.dom.tsx`. 10 pass, 1 fail, 0 skip. The same spreadsheet import assertion failed. |
| Client | `bun run test:browser` | Run 1 exited 1 after 2 passing checkpoints, timing out at rich-doc convergence at `test/browser-collaboration.ts:152`. Next logged repeated `ECONNRESET` from its API proxy. Run 2 exited 1 after 7 passing checkpoints, including same-line typing, formatting, offline reload and replay idempotence. Second-tab navigation timed out waiting for the page load event at lines 83 and 234. Later checkpoints were not reached on either run. Both used a temporary PGlite directory and loopback ports 4630/4631. |
| Client and server | `bun audit` | Initial requests refused the registry connection. Network-enabled retry reported 6 advisories for the client and 0 for the server (25 packages checked). Client exit 1, server exit 0. |
| Client | `npm audit --package-lock-only --json` | Initial registry/cache failure. Network-enabled retry exit 1, with 13 affected package-tree entries (1 critical, 3 high, 9 moderate). Includes the same six direct advisory IDs and transitive effects. |

The normal test runs produced Node's experimental `localStorage` warning and React `act()` warnings. Expected simulated database-write failure, missing-row and aborted-upload test output was preserved. Production-mode browser runs used `bun run start --hostname 127.0.0.1 --port 4640` with `API_PROXY_TARGET=http://localhost:4641`, `NEXT_PUBLIC_WS_URL=ws://localhost:4641/ws` and telemetry disabled. Backend runs used `bun --no-env-file src/index.ts` from the isolated server copy. The temporary harnesses ran with `node phase-browser.mjs` and `node phase-supplement.mjs`. Test passwords, session values and ticket query values are excluded from published evidence.

## Browser and database evidence

| Scenario | Evidence |
| --- | --- |
| Five editors | Saved a distinct marker from each UI in PostgreSQL. Rich document and Quick Note used TipTap, code used CodeMirror, slides used a text box and sheet used a grid cell. |
| Five exports | Plain text for both rich kinds, ZIP, PPTX and XLSX downloaded (33 B, 35 B, 232 B, 46,793 B and 7,041 B in the measured run). PDF uses browser printing by design and the output was not verified. |
| Imports | Chrome appended CSV and XLSX to populated sheets, including a formula, and wrote the results to PostgreSQL. A code file imported through the picker and persisted. PPTX interchange passed model checks. Browser import fidelity for arbitrary PPTX and large office files was not established. |
| Code rename during another editor’s offline typing | Reproduced data loss. The browser returned to Synced, the renamed Y.Text existed and the old path was gone. The marker was absent from the renamed Y.Text and PostgreSQL preview. |
| Authentication and roles | Password signup/login used isolated browser cookies. The loopback cookie was `HttpOnly` and `SameSite=Lax`. Owner could share, editor could type, viewer rendered read-only and revoked account lost document access. Logout invalidated a second device session. Google/GitHub returned 503 with no local provider keys. Mock-provider OAuth tests passed. |
| Chat, snapshots and trash | Chat sent in one Chrome context was visible in another and had exactly one SQL row. Snapshot creation yielded a binary state row and the restore request succeeded. Trash and restore changed the SQL deletion marker. |
| 2, 5 and 10 collaborators | Separate Chromium contexts made simultaneous edits. Browser editor model text converged and all per-round markers existed in the decoded SQL binary state. One observed edit-to-SQL sample for each size was 919, 929 and 1,004 ms. These are single observations with polling and the normal save window. |
| Offline and restart | A real network-offline browser draft merged on reconnect. Separate PostgreSQL check verified one marker before process stop, its retention, and a second offline marker written after launch of a new backend using the same local database. |
| Mobile and console | Landing document scroll widths matched viewports at 320, 390 and 1536 px. The workspace document width matched at 390 px and its people/chat drawer opened. Main harness collected expected offline network failures, 401 after logout, 404 after document revocation, and 404 at `/health` on the client origin. Playwright recorded transient socket-offline warnings. |
| Rejected writes and expired sessions | Existing provider and server tests cover rejected unsent viewer edits, persistence fences, missing DB rows, expired credentials at handshake/REST and failed writes. The custom browser harness did not independently observe every denial acknowledgement or natural JWT expiry while already connected. See AUD-003 and the coverage gaps. |

The first smoke attempt stopped on a harness status-code expectation. A subsequent attempt also exposed harness mistakes in editor readiness, PDF download expectations, chat modal handling and rendered caret labels contaminating text comparison. The corrected run passed those feature checks except for its chat query, which used the wrong column name. A separate two-browser check corrected the query and verified chat delivery and persistence.

## Findings

**Status** Reproduced = observed in local runtime or suite. Confirmed = behavior follows directly from reviewed code or external advisory evidence. Potential = supported by source with material runtime uncertainty. Known limitation = documented design boundary. Priorities refer to project impact.

### AUD-001 · P1 · Confirmed · Authenticated GETs are eligible for origin-wide PWA caching

- **Location** [client/public/sw.js:34](../../client/public/sw.js#L34), [client/public/sw.js:73](../../client/public/sw.js#L73), [client/src/lib/offlineStore.ts:111](../../client/src/lib/offlineStore.ts#L111)
- **Root cause** The fetch handler checks same-origin but has no `/api/` exclusion. With Vercel's default same-origin rewrite, authenticated JSON/media GETs can enter shared Cache Storage, with network-error fallback. The settings wipe does not clear worker caches.
- **Reproduction / verification** Static trace of the same-origin rewrite and fetch handler using the benign authenticated GET path. An account-boundary exposure was not exercised.
- **Expected** Shell resources support offline navigation. Authenticated API responses retain server authorization and private data uses explicitly scoped storage.
- **Actual** The worker treats successful same-origin API responses as generic cacheable resources and does not key its page cache by user. Cross-session exposure remains unverified in a browser.
- **Proposed fix** Bypass the worker for API and private media, use a cache allowlist, publish a versioned cleanup of legacy entries, and make the settings wipe await completion.
- **Regression test** Browser assertion with two synthetic accounts and the worker enabled that private API responses never enter Cache Storage and anonymous/offline requests cannot receive them.
- **Confidence** High for the caching defect. Medium for user-visible cross-session impact.

### AUD-002 · P1 · Reproduced · Code rename replaces the CRDT identity of an open file

- **Location** [client/src/lib/code/files.ts:193](../../client/src/lib/code/files.ts#L193), [client/src/lib/code/files.ts:213](../../client/src/lib/code/files.ts#L213), [client/src/components/workspace/CodeWorkspace.tsx:167](../../client/src/components/workspace/CodeWorkspace.tsx#L167)
- **Root cause** `renamePath` clones current text into a new Y.Text under a new path key and deletes the old type. Remote tabs find their prior path gone and may activate another file.
- **Reproduction / verification** Open the same code file in two sessions. Keep an edit in one browser offline, rename the file in the other, reconnect and compare the renamed file's decoded SQL state to both editors' changes.
- **Expected** Rename changes metadata while both editors retain the same collaborative text identity and current file selection.
- **Actual** The second browser displayed the marker locally, then returned to Synced after reconnecting. The persisted Y.Doc had removed the old path and contained the renamed file without the marker. PostgreSQL `content_text` also omitted the marker.
- **Proposed fix** Keep text under immutable file IDs, store paths as separately shared metadata and migrate existing path-keyed workspaces with an explicit version. Resolve open tabs by immutable file ID.
- **Regression test** Test concurrent rename and typing online and across disconnect, including nested folder rename. Assert the marker in the renamed file's persisted Y.Text.
- **Confidence** High. Browser observation, decoded PostgreSQL state and source agree.

### AUD-003 · P1 · Confirmed · Open socket authorization omits session expiry

- **Location** [server/src/auth.ts:29](../../server/src/auth.ts#L29), [server/src/index.ts:40](../../server/src/index.ts#L40), [server/src/index.ts:68](../../server/src/index.ts#L68), [server/src/sync.ts:330](../../server/src/sync.ts#L330), [server/src/ticket.ts:3](../../server/src/ticket.ts#L3)
- **Root cause** REST/credential handshake checks JWT expiry. Connection state retains token version alone. The ticket record carries a user/document and its own short expiry, without the issuing session deadline or version. Periodic checks compare the current user generation only.
- **Reproduction / verification** Trace the authorization fields from JWT validation through ticket issuance and socket revalidation. Natural expiry on an open socket was not tested.
- **Expected** An already-open socket and an outstanding ticket expire with the issuing session and reflect logout.
- **Actual** The lifetime checks on existing connections have no session expiry to enforce, and ticket use evaluates the current account version instead of the issuing version.
- **Proposed fix** Carry verified expiry and token generation through the ticket and connection state, check at upgrade/revalidation, and invalidate outstanding tickets on logout.
- **Regression test** Use a controllable clock and verify deadline/generation handling in REST and both socket auth paths.
- **Confidence** High for the omitted fields and checks.

### AUD-004 · P2 · Reproduced · Client lockfiles contain six advisory IDs

- **Location** [client/bun.lock:697](../../client/bun.lock#L697), [client/bun.lock:905](../../client/bun.lock#L905), [client/bun.lock:1169](../../client/bun.lock#L1169), [client/bun.lock:1373](../../client/bun.lock#L1373), [client/bun.lock:1421](../../client/bun.lock#L1421), [client/package-lock.json](../../client/package-lock.json)
- **Root cause** Transitive versions resolve to ranges flagged by the public registry. Critical `cross-spawn@7.0.6` is in Windows dev tooling via ESLint. The three high reports are two for `image-size@1.2.1` via PPTXGenJS and one for `zod@4.6.5` via lint tooling. Moderate reports apply to `minimatch@10.2.6` in the lint tree and `uuid@8.3.2` via ExcelJS.
- **Reproduction / verification** Run the two network-enabled advisory commands in the results table.
- **Expected** A clean locked graph, or a reviewed and time-bound exception tied to reachable inputs and build environments.
- **Actual** Both graphs report the same six advisory IDs. The audit established package presence. Application or CI exploitability remains unverified, including runtime browser bundling of affected parser entry points.
- **Proposed fix** Review production reachability first for PPTX/image parsing and ExcelJS. Patch developer dependencies, reconcile lockfiles, and assert a documented advisory exception only where justified.
- **Regression test** Re-run both advisory tools, then locked installs, lint, import/export fixtures and the production build.
- **Confidence** High for the reported versions, medium for exposure. [cross-spawn](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) · [image-size JXL/HEIF](https://github.com/advisories/GHSA-5p2g-fcmc-qvqq) · [image-size ICNS](https://github.com/advisories/GHSA-w3rx-r6r6-pgpr) · [zod](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) · [minimatch](https://github.com/advisories/GHSA-g3hv-75wg-m249) · [uuid](https://github.com/advisories/GHSA-w5hq-g745-h8pq)

### AUD-005 · P2 · Confirmed · Client CSP permits inline and evaluated scripts

- **Location** [client/next.config.ts:54](../../client/next.config.ts#L54)
- **Root cause** One policy applies across dev and production. The production configuration retains both `unsafe-inline` and `unsafe-eval` for scripts and permits externally hosted HTTPS images/media.
- **Reproduction / verification** Inspect a normal local production page's Content-Security-Policy header and match it to the configured policy.
- **Expected** Production blocks untrusted inline and dynamic script execution and documents necessary media origins.
- **Actual** The shipped policy explicitly allows both script options. Existing output encoding and sandboxing still apply at their individual sinks.
- **Proposed fix** Validate a report-only strict policy first, drop `unsafe-eval` in production, and use supported hashes/nonces or an appropriate static-rendering policy. Review remote media privacy separately.
- **Regression test** Assert production and dev headers independently and exercise all editor/media flows with CSP violation reporting.
- **Confidence** High for the configured policy. No XSS exploit demonstrated.

### AUD-006 · P2 · Potential · Awareness validation leaves presentation fields client-controlled

- **Location** [server/src/sync.ts:480](../../server/src/sync.ts#L480), [client/src/lib/sync/useCollabDoc.ts:235](../../client/src/lib/sync/useCollabDoc.ts#L235)
- **Root cause** The handler caps packet size, enforces one owned ID and replaces identity/name. Other keys, nesting and values remain broadly trusted by editor/presence code.
- **Reproduction / verification** Compare the accepted shape with the fields consumed by the rich, code, slide and sheet surfaces. No custom malformed traffic was sent.
- **Expected** Presence accepts a bounded schema, with typed and length-checked fields and server-owned identity metadata.
- **Actual** Ownership is robustly checked by existing regressions. Shape and display-field enforcement are incomplete in the reviewed path. A resulting client failure is unverified.
- **Proposed fix** Normalize documented awareness fields before broadcast and set reasonable per-socket update budgets.
- **Regression test** Unit-test representative supported states and validation of irrelevant or ill-typed fields, then check cross-editor presence still works.
- **Confidence** High for incomplete validation, medium for impact.

### AUD-007 · P2 · Reproduced · DOM suite stops on spreadsheet import assertion

- **Location** [client/test/sheet-ui.dom.tsx:65](../../client/test/sheet-ui.dom.tsx#L65), [client/test/sheet-ui.dom.tsx:92](../../client/test/sheet-ui.dom.tsx#L92), [client/src/components/workspace/SheetEditor.tsx:597](../../client/src/components/workspace/SheetEditor.tsx#L597)
- **Root cause** The assertion checks Yjs sheet count immediately after the simulated picker returns, while the handler explicitly yields and asynchronously decodes an XLSX. Timing is the leading explanation.
- **Reproduction / verification** Run `bun run test:dom` or the sheet file individually in the locked environment.
- **Expected** Wait for import completion and assert the original and imported sheet, with subsequent DOM suites still reported individually.
- **Actual** One sheet was visible to the assertion on both runs. Chrome completed the equivalent two-stage import and persisted both sheets, including the imported formula.
- **Proposed fix** Wait on a user-visible completion signal or a bounded sheet-count condition, and make the suite runner aggregate failures without short-circuiting.
- **Regression test** Run the locked suite repeatedly and assert the original cell plus the XLSX value and formula after completion.
- **Confidence** High for reproducible harness failure, medium for timing diagnosis.

### AUD-008 · P2 · Reproduced · Browser regression suite is unreliable on this checkout

- **Location** [client/test/browser-collaboration.ts:23](../../client/test/browser-collaboration.ts#L23), [client/test/browser-collaboration.ts:83](../../client/test/browser-collaboration.ts#L83), [client/test/browser-collaboration.ts:152](../../client/test/browser-collaboration.ts#L152), [client/test/browser-collaboration.ts:234](../../client/test/browser-collaboration.ts#L234)
- **Root cause** Unresolved. The observed failures differ and coincide with Next dev proxy resets and/or page load delays. The suite combines a cold dev server, fixed-port child processes and ten Chromium sessions.
- **Reproduction / verification** Run the stock browser command twice with clean PGlite temporary storage. See the two failure points in the command table.
- **Expected** All checkpoints complete repeatably with actionable browser/server diagnostics on any failure.
- **Actual** One run timed out during convergence and the other during same-user tab navigation. The isolated production-build run passed basic 2/5/10-client convergence with direct SQL verification.
- **Proposed fix** Add application-readiness probes, record browser/process/request events on failure, and run a stable production-build or prewarmed test lane with per-scenario cleanup.
- **Regression test** Repeat the full browser suite multiple times and retain per-checkpoint results including restart and fresh persisted state.
- **Confidence** High for the suite failures. Low for one underlying product root cause.

### AUD-009 · P3 · Reproduced · Same-origin login warm-up requests the wrong host path

- **Location** [client/src/lib/api.ts:65](../../client/src/lib/api.ts#L65), [client/src/app/login/page.tsx:43](../../client/src/app/login/page.tsx#L43), [client/next.config.ts:27](../../client/next.config.ts#L27), [server/src/index.ts:86](../../server/src/index.ts#L86)
- **Root cause** `warmServer()` calls `/health` when the API URL is empty. The proxy forwards only `/api/*`, while Bun exposes `/health` on the backend.
- **Reproduction / verification** Open login with the local production build and the same-origin rewrite enabled. Inspect the ordinary network requests.
- **Expected** A backend warm-up request reaches Bun, or the client uses a visible retry state without sending a dead request.
- **Actual** Client-origin `GET /health` returned 404 in the Playwright capture.
- **Proposed fix** Route an explicit unauthenticated health endpoint through the API rewrite or use a deliberate backend health URL.
- **Regression test** Browser test for proxied login that observes the intended backend readiness endpoint and no client 404.
- **Confidence** High.

### AUD-010 · P2 · Confirmed · Visible sign-in and signup labels lack programmatic associations

- **Location** [client/src/app/login/page.tsx:255](../../client/src/app/login/page.tsx#L255), [client/src/app/login/page.tsx:273](../../client/src/app/login/page.tsx#L273), [client/src/app/signup/page.tsx:226](../../client/src/app/signup/page.tsx#L226)
- **Root cause** Form labels are siblings in the JSX without corresponding `htmlFor` and input IDs. Placeholder text is the fallback for several controls. Password visibility buttons also need an explicit name/state review.
- **Reproduction / verification** Inspect relationships between rendered form labels and text inputs, or query the accessibility tree by visible label.
- **Expected** Each control is identifiable by its persistent visible label with keyboard and assistive technology.
- **Actual** Several visible labels have no corresponding field association.
- **Proposed fix** Connect labels to unique input IDs, add appropriate autocomplete and names for visibility toggles, then verify tab order and errors at narrow widths.
- **Regression test** Assert accessible role/name and error associations in signup and login and complete the forms with keyboard alone.
- **Confidence** High for the source finding.

### AUD-011 · P3 · Confirmed · Website claims exceed the implemented guarantees

- **Location** [client/src/components/hero/HeroSection.tsx:25](../../client/src/components/hero/HeroSection.tsx#L25), [client/src/components/how-it-works/HowItWorksSection.tsx:10](../../client/src/components/how-it-works/HowItWorksSection.tsx#L10), [client/src/constants/landing-data.tsx:72](../../client/src/constants/landing-data.tsx#L72), [client/src/app/privacy-policy/page.tsx:120](../../client/src/app/privacy-policy/page.tsx#L120)
- **Root cause** Marketing promises every change is saved instantly, cites SQLite/IndexedDB, and promises no lost update. The web client uses IndexedDB, acknowledgement waits on the server save, uncached documents can be unavailable offline and revoked edits may be rejected. The privacy contact uses the reserved `.example` suffix.
- **Reproduction / verification** Read the landing and privacy pages, then compare the language with offline startup, persistence and rejection behavior.
- **Expected** Public copy reflects when offline work is available, what Synced means and how to contact the operator.
- **Actual** Absolute assurances exceed the code and tested guarantees. The listed privacy address is a placeholder.
- **Proposed fix** State that previously opened documents are usable offline, distinguish local drafts and server saves, and publish a functioning contact.
- **Regression test** Tie copy review to offline/revocation scenarios and validate that operational contact links point to real intended destinations.
- **Confidence** High.

### AUD-012 · P2 · Potential · Revalidation can overlap under database latency

- **Location** [server/src/index.ts:125](../../server/src/index.ts#L125), [server/src/sync.ts:330](../../server/src/sync.ts#L330)
- **Root cause** The timer starts an asynchronous sweep without an in-flight guard. It reads once per room and checks each connection serially with role and user queries.
- **Reproduction / verification** Inspect timer scheduling and per-socket query work. Measure overlapping sweeps under an isolated slow database in a future load run.
- **Expected** One bounded sweep at a time with predictable database cost and observable failure/timeout.
- **Actual** Every interval can start another sweep even if the prior one remains pending. The 10-client checks did not establish production tail latency or database pool behavior during an outage.
- **Proposed fix** Serialize sweeps, batch authorization reads by room/user, and add duration/backlog metrics and bounded query deadlines.
- **Regression test** Simulate slow DB replies and verify one active sweep, timely expiry/revocation and stable query counts under a defined load.
- **Confidence** High for scheduling structure, medium for production impact.

### AUD-013 · P2 · Known limitation · Full-state persistence and transfer bound document scale

- **Location** [server/src/sync.ts:149](../../server/src/sync.ts#L149), [server/src/index.ts:106](../../server/src/index.ts#L106), [client/src/lib/sync/SyncProvider.ts:251](../../client/src/lib/sync/SyncProvider.ts#L251)
- **Root cause** Each persistence write snapshots the full Y.Doc and updates searchable state. Initial sync and buffered traffic use bounded WebSocket frames. Broadcast work grows with recipients.
- **Reproduction / verification** The stock suite reached 40,000-character synchronization and the production harness reached 10 collaborators. No boundary-scale document was created.
- **Expected** A published size/collaborator envelope with clear failure states and no false durable indicators.
- **Actual** The design and earlier docs acknowledge full-state writes and frame limits. An operational limit and sustained performance profile were not established here.
- **Proposed fix** Define and enforce a document envelope. Instrument serialization, write size, queue depth and backpressure. Evaluate chunked initial sync and change-log persistence only if needed.
- **Regression test** Benchmark increasing document sizes and collaborator counts and verify large-state behavior under reconnect and slow-client churn.
- **Confidence** High for the design constraint.

### AUD-014 · P3 · Reproduced · Production build needs live Google Fonts access

- **Location** [client/src/app/layout.tsx:2](../../client/src/app/layout.tsx#L2), [client/src/app/layout.tsx:9](../../client/src/app/layout.tsx#L9)
- **Root cause** `next/font/google` fetches Inter and Sora at build time.
- **Reproduction / verification** Run the production build with restricted outbound access, then with the public font endpoints available.
- **Expected** Documented network input or a reproducible build with vetted local font assets.
- **Actual** The same locked source failed on both font fetches when offline, then built cleanly with network access.
- **Proposed fix** Use licensed self-hosted font files with `next/font/local` or explicitly document/cache the network requirement.
- **Regression test** Run the production build in a clean environment with outbound network disabled.
- **Confidence** High.

## Security and performance coverage

| Area | Evidence and remaining question |
| --- | --- |
| CSRF, cookies and REST IDOR | Exact-origin policy for cookie-based writes, production Secure flags in source, SameSite, HttpOnly, document membership checks on REST and tested refusal for a separate account. Third-party/cross-site cookie behavior and production proxy headers were not observed. |
| XSS and preview | No direct `dangerouslySetInnerHTML` use was identified in reviewed React paths. Chat stores and renders text, static code HTML preview uses a sandboxed iframe, media and export URL handling have dedicated validation/escaping, and existing tests cover suspicious-looking chat/media inputs. CSP policy weakness remains separate. |
| Upload, rate limiting and OAuth | Existing tests cover bounded streams, magic bytes, quota/release paths, trusted reverse proxies, rate limits, signed state, replay defense and verified provider email. OAuth callback flows were mocked. No hosted identity provider or credentials were used. |
| WebSocket authorization and awareness | Origin checks, one-use grants, role gating, revalidation, awareness ownership and bounded message size were reviewed. The existing suite covers foreign Origin refusal, viewer writes, ticket scope and awareness ownership. Session expiry and awareness schema findings remain open. |
| Local cache isolation | Metadata, workspaces and pending creates are keyed by account. Yjs database names are document-keyed, so the same document can reuse browser-stored state across login changes. Offline data is unencrypted and explicit clearing is asynchronous and browser-dependent. Account-scoped draft migration and a truthful clear-completion state are needed with AUD-001. [useCollabDoc.ts:110](../../client/src/lib/sync/useCollabDoc.ts#L110) |
| Memory and rendering | Verified destruction/removal paths for Yjs/provider, CodeMirror, tab events, pointer handlers, transient resize and blob URLs in representative components. Positive patterns include sheet viewport virtualization, debounced summaries and frame-batched rich preview. Full-row metadata lists, full-state serialization, broad awareness payloads and revalidation sweeps warrant profiling under workloads. No long-running memory leak was established. |
| Accessibility and responsive UI | Checked primary controls, keyboard/focus tested by existing UI suites, and measured root overflow at the widths reported above. A screen-reader pass, browser matrix, touch editing workflows, WCAG contrast sweep and large-content overflow tests remain open. |

## Prioritized fix backlog and phases

1. **Phase 02, data and auth integrity.** Fix stable file identity and concurrent-rename recovery (AUD-002), remove authenticated API responses from service-worker caching and clean old caches (AUD-001), and bind socket lifetimes/tickets to the issuing session (AUD-003). Land database-backed regression coverage with each change.
2. **Phase 03, security and repeatability.** Resolve client advisories (AUD-004), strengthen CSP and Awareness validation (AUD-005/006), fix the DOM wait and make the stock browser suite repeatable (AUD-007/008). Add true offline cold-reload coverage with a service worker and separate profiles.
3. **Phase 04, capacity and product fit.** Batch revalidation, define supported document/load bounds and profile retained memory (AUD-012/013). Fix accessibility and wake-up behavior, narrow the public claims, and remove the build network dependency or document it (AUD-009/010/011/014).

## Remaining coverage

Natural JWT expiry during an open browser socket, both rejection and acknowledgement at the browser/DB boundary under live role change, independent multi-browser rejection fault injection, a sustained latency/heap soak, touch and screen-reader workflows, alternate browsers, and real Vercel/Render/Neon/OAuth routing remain unverified. Production log data, live cloud configuration and secrets were outside scope. The stock browser failures leave its post-failure checkpoints unverified by that script even where independent checks passed.

## Screenshots and evidence

- Desktop and mobile [landing](screenshots/landing-1536.png) · [mobile landing](screenshots/landing-390.png) · [mobile workspace](screenshots/workspace-390.png) · [mobile drawer](screenshots/workspace-drawer-390.png)
- [Document](screenshots/editor-doc.png) · [Quick Note](screenshots/editor-note.png) · [code](screenshots/editor-code.png) · [slides](screenshots/editor-slides.png) · [spreadsheet](screenshots/editor-sheet.png) · [import](screenshots/sheet-import.png)
- [Sharing](screenshots/sharing-roles.png) · [chat](screenshots/chat.png) · [offline draft](screenshots/offline-draft.png) · [code workspace after rename/reconnect](screenshots/rename-reconnect.png)
- [Sanitized browser observations](browser-evidence.md)

## Change attestation

The report, evidence summary and screenshot files are audit deliverables. Temporary harness, build, dependency-install and test database files are isolated under the ignored audit working directory. No application sources, tracked lockfiles or existing reports were changed. No commits, pushes, deployments or production database modifications were made.
