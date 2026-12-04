# Phase 02C â€” WebSocket session expiry and authentication integrity

Verified locally on 2 December 2026. Scope: AUD-003 and its authentication, draft
recovery and authorization lifecycle requirements. No Phase 03 remediation.

## Baseline and preservation

Branch `main`; HEAD `3c55640dd6480206bf866e9242df34bb58b13d87`; fetch/push remote
`https://github.com/cgupta21/coherence.git`. The index was empty. Earlier phases
already changed 30 tracked files, with 803 insertions and 384 deletions, and added
eight source/test files plus the untracked audit reports/screenshots. Those changes
were preserved. No reset, clean, stash, commit, push, tag, deployment, dependency
upgrade or production infrastructure change was performed.

The independent Phase 02C baseline binary diff, porcelain status, source copies and
SHA-256 manifest are in `.cache/phase02c/baseline.patch`, `baseline-status.txt`,
`baseline/` and `baseline-manifest.json`. Final phase-only and cumulative review
patches are `.cache/phase02c/phase02c.patch` and `cumulative.patch`. The latter includes
untracked implementation and audit files, unlike ordinary `git diff`. The reproduction
script was created during this phase and is excluded from the baseline comparison.
No baseline file was removed. Prior reports and untracked earlier-phase implementation
files were retained. Existing ignored output artifacts remain in place.

Read the Phase 01, 02A and 02B reports, collaboration/offline guidance, client
`AGENTS.md` and installed Next.js client-directive guidance before client changes.
Testing used synthetic accounts, isolated memory PGlite for unit/server fixtures and
the standalone PostgreSQL 18 audit cluster bound to `127.0.0.1:4639`. Production-browser
databases were `coherence_phase02c_browser`, `coherence_phase02_session_regression` and
`coherence_phase02b_session_regression`. No production Neon connection was used.

## Original defect and runtime evidence

Before application changes, `server/test/phase02c-reproduce.ts` issued a locally
signed two-second session, opened a real Bun socket and sent a Yjs title update
after expiry. A second, still-valid credential independently read the saved title.
It then obtained a document ticket, logged out and consumed that unused ticket.
The sanitized baseline output was:

```json
{"sessionExpired":true,"socketStillOpen":true,"postExpiryTitle":"POST_EXPIRY_REPRODUCTION"}
{"unusedTicketAfterLogout":"admitted"}
```

This is runtime reproduction, not only a source inference. Original source also
confirmed the absence of expiry checks on outgoing broadcasts, awareness and
revalidation. Those individual pre-fix paths were not separately runtime-reproduced.
REST and direct JWT handshakes already verified expiry; live sockets retained only
generation, and ticket consumption adopted the account's current generation.

The same reproduction against the fixed implementation produced:

```json
{"sessionExpired":true,"socketStillOpen":false,"postExpiryTitle":"Expiry reproduction"}
{"unusedTicketAfterLogout":"rejected"}
```

Commands: root `bun --no-env-file run server/test/phase02c-reproduce.ts`, logged to
`.cache/phase02c/reproduction.log` and `fixed-reproduction.log`. Initial sandboxed
attempts could not access loopback sockets; the approved local-socket rerun reproduced
the defect before implementation. Production session durations were never shortened.

## Authentication lifecycle after the fix

- JWT verification returns the signed expiry and generation with the subject. The
  exclusive boundary is `now < expiresAt`; non-finite/invalid deadlines fail closed.
  Cookies, REST and direct Bearer/cookie WebSockets retain their existing transport,
  CSRF/origin checks and message-size restrictions. Raw JWT URL auth stays refused.
- Ticket entries contain user ID, document ID, issuing generation, session deadline
  and independent ticket deadline. Effective validity ends at
  `min(issueTime + min(internalTTL, 60000), sessionDeadline)`. Consumption is one-use,
  including failed document matches. A supplied accompanying credential must match
  user and generation. Database generation checks reject stale tickets even when a
  rotation notification was missed; no ticket inherits a newer generation.
- Admission rechecks generation, expiry, membership and deletion after room loading
  and before joining. Pending sockets are registered before async setup, so logout
  can disable them immediately. Bounded initial-frame buffering fixes a discovered
  race where browser sync frames arrived during DB checks and were previously lost.
  Admission buffers hold at most 64 frames/32 MiB, with 16 MiB per-frame protection;
  failed setup discards them. Rejected upgrades retire idle loaded rooms normally.
- A capped per-connection deadline timer closes idle/pending sockets promptly. Every
  processing and protected-send boundary independently checks expiry without a DB
  call. Closing invalidated connections immediately removes room membership,
  awareness, queued setup frames and timers before the transport close event.
- Rotation notifies unused tickets and pending/active sockets through one central
  helper. Membership kicks remain immediate. Role notifications update pending and
  active sockets; a revision check prevents a delayed sweep from restoring an older
  editor grant over a viewer downgrade. Sweeps do not overlap. DB errors fail closed;
  a 10-second sweep watchdog closes all sockets and blocks new admission until the
  outstanding operation settles. Default external-revocation detection is at most
  the expected 30-second interval plus the 10-second budget, subject to event-loop
  scheduling. Natural JWT expiry is independent of that sweep.

Full contract: [authentication lifecycle](../authentication.md).

## Accepted edits, rejected edits and recovery

The acceptance boundary is the synchronous freshness check before admitted Yjs
processing. Frames still waiting for admission have not been accepted. Once accepted,
an edit remains in shared state and the serial saver even when its author expires
before SQL finishes. A post-expiry frame never enters shared state. A rejected update
gets no successful durability ACK. ACK delivery checks freshness again after the
asynchronous persistence fence. A viewer's rejected-write flag remains unsuccessful
even if that socket's role later upgrades. Conservatively retaining an accepted but
unacknowledged local edit is safe: Yjs reconciles it idempotently after sign-in.

The client distinguishes authentication expiry from transport failure. Socket 4401
and ticket 401 stop reconnect attempts, block remote operations and show **Session
expired** / **Sign in to sync**. The open workspace keeps its account's Y.Doc and
IndexedDB binding, so local edits and ZIP recovery remain available. Drafts are not
cleared. Ticket permission denials stop attempts and use the access-denied path.
Ordinary connection failures retain bounded retry. The code-format blocked state
keeps its existing priority and ZIP workflow.

Same-account sign-in uses fresh tickets and recovers permitted edits. A verified
same-profile sign-in can resume another expired tab after a server session check;
network toggles alone cannot clear the auth stop. Another account opens its own
`coherence-account-v2:<account>:<document>` store and cannot hydrate/transmit the
previous account's draft. Offline expiry cannot claim server durability; reconnect
requires sign-in and preserves the local draft. Startup with an invalid session may
still redirect to login while retaining the account's database for later recovery.

Server-confirmed logout retains the global token-version policy: all that account's
devices lose REST, ticket and socket access. Profile/avatar changes do not rotate
sessions. No password-change/account-deletion routes currently exist; future paths
must use the central helper. Offline local logout queues server logout and cannot
claim server-confirmed invalidation until it succeeds. Per-device redesign is deferred.
Rotation requires a valid current-generation cookie. An expired/missing/stale cookie
is cleared without another rotation; a logout HTTP 200 alone does not prove global
session invalidation. This preserves the existing authorization policy.

## Changed files and reasons

- Server `auth.ts`, new `session.ts`, `ticket.ts`, `api.ts`, `index.ts`, `sync.ts`:
  verified metadata, generation invalidation, ticket bounds, REST/chat freshness,
  admission, buffered setup, deadline enforcement, revalidation and cleanup.
- Client `AuthContext.tsx`, workspace page, `api.ts`, `SyncProvider.ts`,
  `useCollabDoc.ts`, `DocumentEditor.tsx`: expiry state, retained local editor,
  blocked credentials, fresh-ticket recovery and account-preserving tab behavior.
- New `session-expiry.test.ts`, `session-expiry-browser.ts` and reproduction script;
  expanded ticket/auth, provider and offline-session tests. Hardening fixtures now
  create real authorized users/documents for the stronger admission checks.
- The stock browser harness now waits for durable transport sync before injecting
  duplicate frames; rendered convergence alone did not guarantee an open socket.
  Assertions were retained. `client/package.json` adds `test:session-browser` only.
- New authentication documentation, this report/evidence and collaboration guidance.
  Locked dependencies, earlier code identity implementation and worker policy are unchanged.

## Mandatory regression coverage

| Requirement | Automated evidence |
| --- | --- |
| 1â€“3 Valid socket; expired REST/direct JWT | `ws-auth.test.ts`, `session-expiry.test.ts`; actual timed JWT/socket test |
| 4â€“8 Ticket expiry, bounded lifetime, generation, replay, document/user mismatch | `ws-ticket.test.ts`, deterministic boundary checks in `session-expiry.test.ts` |
| 9â€“10 Expiry/invalidation during room loading | Gated database load; no room admission, data, remaining timer or buffered frames |
| 11 Natural open-socket expiry | Actual JWT/socket lifecycle plus real idle deadline timer and production browser |
| 12â€“15 Post-expiry Yjs/chat/awareness and protected broadcasts | Shared-state/SQL/awareness assertions, empty output including chat and document broadcasts, browser receipt timestamps |
| 16â€“18 Accepted persistence; rejected persistence/ACK | Pre-expiry update and in-flight fence followed by expiry; decoded SQL retains only accepted title; no later successful ACK |
| 19â€“20 Logout sockets/tickets | Real two-device ticket test; production three-client logout and stale-ticket rejection |
| 21 Membership revocation | `ws-auth.test.ts` and production offline-browser refusal/SQL assertions |
| 22 Viewer downgrade | Delayed sweep cannot overwrite downgrade; write absent and durability result is 0, including later upgrade |
| 23â€“24 Same-account recovery / account switch | Production session-browser and offline-browser; distinct IndexedDB names and independently decoded SQL |
| 25 Restart/fresh tickets | Production session/code-browser restart and stock restart regression |
| 26 Multiple tabs/devices | Three affected clients, separate unaffected account; provider reauthentication and tab lifecycle tests |
| 27 Ten legitimate collaborators | Stock 12-checkpoint browser suite and ten-editor production code/SQL scenario |
| 28 Format 2 and blocked ZIP recovery | Nine code-browser checkpoints; session-browser preserves `text:readme` through expiry |
| 29 Worker/offline account isolation | Seven production offline-browser checkpoints and three offline-storage tests |

## Verification results

| Directory | Exact command | Final result |
| --- | --- | --- |
| Server, no PG opt-in | `bun --no-env-file test --timeout 20000` | 257 pass, 11 expected PG-only skips, 0 fail |
| Server, loopback `PG_TEST_URL` | `bun --no-env-file test --timeout 20000` | 267 pass, 0 fail, 0 reported skips |
| Server | `bun x --no-install tsc --noEmit --incremental false` | Exit 0 |
| Client | `bun x --no-install tsc --noEmit --incremental false` | Exit 0 |
| Client | `bun run lint` | Exit 0 |
| Root build wrapper | `node .cache/phase02c/build-local.cjs` â†’ client `bun run build` | Exit 0; explicit local production API/WS configuration |
| Client | `bun run test:logic` | 6 scripts pass, 0 fail/skip |
| Client | `bun run test:collab` | 7 scripts pass, 0 fail/skip |
| Client | `bun run test:sync` | 2 scripts pass; 14 printed checks, 0 fail/skip |
| Client | `bun run test:history` | 1 script, 6 checks pass, 0 fail/skip |
| Client | `bun run test:mentions` | 1 script pass, 0 fail/skip |
| Client | `bun run test:timeline` | 2 scripts, 15 printed checks pass, 0 fail/skip |
| Client | `bun run test:dom` | 13 scripts, 146 printed checks pass, 0 fail/skip |
| Client | `bun run test:browser` | 12 checkpoints and final binary CRDT equality pass, 0 fail/skip |
| Client | `bun run test:code-identity` | 9 pass, 0 fail/skip |
| Client, loopback `CODE_TEST_DATABASE_URL` | `bun run test:code-browser` | 9 checkpoints pass, 0 fail/skip |
| Client | `bun run test:offline-storage` | 3 pass, 0 fail/skip |
| Client, loopback `OFFLINE_TEST_DATABASE_URL` | `bun run test:offline-browser` | 7 checkpoints pass, 0 fail/skip |
| Client, loopback `SESSION_TEST_DATABASE_URL` | `bun run test:session-browser` | 8 checkpoints pass, 0 fail/skip on the final corrected harness |
| New server session regressions | Included in full server command above | 13 session-expiry tests pass; expanded real-socket/ticket regressions also pass |

All commands used existing locked dependencies. Full logs and exact sequential command
manifests are in `.cache/phase02c/verification*.json`, `verify*.ps1` and the named logs.
The build wrapper sets `NEXT_PUBLIC_API_URL` to the empty string, proxy target to
`http://localhost:4651` and socket URL to `ws://localhost:4651/ws`; it prevents the
developer's `.env.local` port-4000 API setting from entering this local production build.
The browser script enforces a loopback URL and a phase-specific database name.

## Initial attempts and significant warnings

- Initial targeted server run: 43 pass, 1 fail. The test's independent Y.Doc had not
  loaded server state, so concurrent title conflict resolution invalidated its
  assertion. Hydrating the fixture before editing fixed the test without weakening it.
- Initial backend type check rejected a URL object in the test Request constructor;
  the final fixture passes `url.toString()`. This was a test typing issue.
- Initial DOM suite stopped at the production-compiler assertion. Inline async
  ticket exception handling caused a React Compiler bailout. Moving the helper
  outside the hook restored compilation; the compiled-hook test and full DOM suite pass.
- Initial stock browser run passed six checkpoints then its frame-replay helper
  dereferenced a disconnected transport. The harness now waits for durable sync;
  the full rerun passed all 12 checkpoints and final binary CRDT equality.
- The first production code-browser attempt inherited the local port-4000 API
  setting, timed out at dependent checkpoints and was stopped before completion.
  Rebuilding with explicit empty public API configuration produced nine passing checks.
- Early session-browser runs exposed lost first frames during asynchronous admission;
  the bounded server buffer is the implementation fix, with a regression. One later
  run passed expiry/account isolation then tried to fill a login form while another
  account was still validated; the harness now ends that session for account switching.
  Playwright failure output is sanitized before delivery; no credentials/tickets are
  included in retained report evidence. Intermediate failures are not presented as passes.
- Node emits experimental localStorage warnings; some DOM runs emit existing React
  `act` warnings. The stock dev-browser test prints font fallback/compile warnings and
  expected proxy resets/refusals during deliberate backend downtime. PostgreSQL
  opt-in tests deliberately exercise lock/quota failures. Those diagnostics are retained.
- The expanded cross-tab run passed seven checkpoints but its final exact-marker SQL
  assertion failed: clicking a long paragraph inserted the new marker inside an older
  marker. Both were present in the decoded state as interleaved text. The harness now
  explicitly moves the caret to document end before each synthetic insertion, retaining
  the original exact-marker assertions. The rerun is recorded separately.

## Real browser and independent PostgreSQL evidence

The final production build used Chrome, the real UI, three affected browser clients
across two profiles, a separate collaborator and independent PostgreSQL reads. The
natural-expiry close arrived 2 ms after the signed deadline. No protected message
was received after that deadline; a local rejected marker remained absent from SQL
while the unaffected collaborator's marker persisted. The UI retained the draft and
offered sign-in without displaying Synced.

Account B could not hydrate A's retained marker, and both scoped IndexedDB names
remained present. Reauthentication as A recovered the permitted marker into decoded
SQL state. Logout closed three affected clients and rejected an unused ticket.
Explicit sign-in resumed the expired tab in the same profile; the separate device
remained invalidated. Restart recovered an offline edit with new tickets. Format 2
kept file ID `text:readme` and persisted the recovered code marker. A further real
offline-expiry case retained its local marker, refused durability on reconnect and
persisted it after same-account sign-in.

The nine code-browser checks independently retained all ten collaborator markers
under one file ID, verified compatible legacy recovery, rejected blocked structural
drafts without a Synced claim and downloaded their recovery ZIP. Seven offline-browser
checks retained the worker allowlist/private-response policy and account boundaries.

[Sanitized browser lifecycle and SQL assertions](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02c-evidence/browser.json) Â·
[Browser verification log](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02c-evidence/browser.txt) Â·
[Before reproduction](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02c-evidence/reproduction-before.txt) Â·
[After reproduction](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02c-evidence/reproduction-after.txt)

[Expired local draft](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02c-screenshots/expired-local-draft.png) Â·
[Other account isolated](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02c-screenshots/other-account-isolated.png) Â·
[Same-account recovery](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02c-screenshots/same-account-recovered.png) Â·
[Expired code draft](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02c-screenshots/code-expired-local.png) Â·
[Recovered code](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02c-screenshots/code-recovered.png) Â·
[Offline expiry](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-02c-screenshots/offline-expired-draft.png)

## Security/lifecycle review and limits

The reviewed path carries only verified deadline/generation metadata; URL parameters
cannot extend a session. Tickets cannot inherit generation after logout. Expired
connections cannot submit shared-state operations, receive protected room broadcasts,
join after delayed setup or obtain a successful durability fence. Initial frames are
bounded and retained only until admission. Close/expiry clears timers, buffers and
room membership. Failed authorization closes access; stale role reads cannot undo
notifications. No private API response caching or unscoped draft hydration was added.

Supported infrastructure remains one active Bun sync instance per database with the
existing ownership lock. Tickets/notifications are process-local. Restart requires
fresh tickets. Natural deadlines depend on a correctly maintained server clock and
responsive event loop; already-sent OS network buffers cannot be recalled. External
SQL revocation has the documented expected 40-second default detection bound.
Authorization is not a serializable transaction with unrelated external SQL changes;
previously accepted operations can finish. The sweep watchdog deliberately sacrifices
availability under a long authorization outage. This is not a new capacity benchmark.

Earlier downloaded data can remain on an offline/revoked device, and account scoping
does not encrypt browser-profile storage. Legacy drafts without provenance remain
quarantined. Hosted Vercel/Render/Neon/OAuth routing and clock-failure simulation were
outside local verification. These limits do not grant continued server collaboration.

## Deployment, rollback and final status

Deploy backend enforcement before the client recovery UI; restart the supported
single instance to retire old live sockets and in-memory tickets. No schema migration,
session-duration change or dependency upgrade is needed. Verify same-account recovery,
worker control and format 2 compatibility after rollout. Roll back through a forward
fix retaining enforcement and account scoping: reverting them reopens audited issues.
Production deployment was not performed.

AUD-003 is resolved for the verified local application and supported single-instance
architecture. All requested regression commands pass in their final runs. The report
retains initial failures, intermediate results, limits and the conditional PG skips.
The original index and HEAD are unchanged; all implementation work remains uncommitted.

Phase-specific diff, including new source and audit evidence: **35 files, +1502/âˆ’106**, including 16 new files and 6 screenshots. Cumulative diff from audited HEAD, including all earlier untracked deliverables: **87 files, +4153/âˆ’479**, including 51 new files and 29 binary files. The ordinary tracked cumulative Git diff is **36 files, +1201/âˆ’479**. The staged diff remains empty. Full file lists and machine-readable totals are in `.cache/phase02c/diff-summary.json`; review patches are `phase02c.patch` and `cumulative.patch` in that directory.
