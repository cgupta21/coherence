# Phase 03C â€” Automated test reliability and regression infrastructure

Work performed locally on 2 December 2026. AUD-007 and AUD-008 are assessed
independently below. No commit, push, tag, deployment, production Neon connection
or Phase 04A work was performed. Earlier reports and evidence remain unchanged.

## Baseline and scope

The starting branch was `main`, HEAD
`3c55640dd6480206bf866e9242df34bb58b13d87`, with an empty index. The actual
tracked diff matched the supplied baseline: 39 files, +1,509/âˆ’611. Including
untracked deliverables, 256 files differed from HEAD. Bun 1.4.4, Node 26.13.1,
npm 11.20.0 and the installed Windows Chromium-compatible browser were used.
The baseline patch, 256-file SHA-256 inventory and exact copies are retained in
`.cache/phase03c/baseline.patch`, `baseline-manifest.json` and `baseline/`.

Read and preserved Phase 01, 02A, 02B, 02C, 03A and 03B reports, collaboration
and dependency documentation. This phase changes test infrastructure and fixtures;
no production application behavior or managed dependency resolution changes were
needed. A temporary development distDir experiment did not fix amplification and
was removed. Its generated TypeScript include entries were also removed.

All database work used disposable PGlite or the isolated local PostgreSQL 18
audit cluster on loopback port 4639. Real-PostgreSQL backend tests create/drop
their own databases. Browser verification creates fresh guarded phase-prefixed
databases and checks decoded persisted state. Production credentials were unused.

## Test inventory and execution strategy

[Inventory](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03c-evidence/test-inventory.json) records package commands,
runtime, browser/database prerequisites, ports, process ownership, temporary state,
timeouts, cleanup, retries and known failure history. The original inventory
covered 20 test/build/lint commands and 76 TypeScript test/helper files. There was
no tracked CI workflow; `server/bunfig.toml` preloads `test/setup.ts`.
The continuous-typing DOM file was present but absent from the original DOM command;
it is now included. The added infrastructure and spreadsheet entry points do not
replace any previous suite.

| Lane | Runtime and state | Readiness, timeout and cleanup |
| --- | --- | --- |
| Backend embedded | Bun, fresh PGlite, fixed per-file integration ports | Owned startup banner plus health body; 500 ms probes within 15 s; separate existing test deadlines; drain pipes immediately; await exit before removing DB files |
| Backend PostgreSQL | Bun plus explicit loopback audit URL | Fresh databases, ownership/advisory-lock and failure-injection assertions retained; wait for child exit before DROP; cleanup errors fail |
| DOM/model/provider | Node via installed tsx, process-local DOM/Yjs/IndexedDB | Independent programs sequentially, bounded UI completion waits; aggregate runner records failures, counts where supported and unexecuted files |
| Stock browser | Node/Playwright, ten isolated authenticated contexts, Next dev 4630, Bun/PGlite 4631 | Both-address-family port preflight, owned HTTP readiness, prewarm route, hydrate editors in batches; durable sync and exact CRDT/model equality; always stop owned process trees and remove owned DB directory |
| Other browser lanes | Production Next 4650, Bun 4651, disposable real PostgreSQL | Existing guarded code/offline/session/Office/security assertions retained; full orchestrator checks shared ports and awaits managed frontend exit |
| Types/lint/build/install/audit | Installed TypeScript/ESLint/Next, locked Bun and npm graphs | Explicit per-program results; no test retries; font-fetch/network prerequisites documented |

Resource-intensive backend/browser/build lanes run sequentially. Browser tests
share fixed ports and generated frontend output; do not overlap them. DOM/model
programs can be process-isolated but default to sequential execution to avoid
contention. Intentional concurrent users, quota tests and ownership races remain
concurrent inside their respective tests. No blanket parallel framework or new
dependency was introduced.

`node scripts/verify.mjs fast` runs embedded backend, types, build, lint and every
independent client model/provider/DOM/security-boundary command. `full` adds real
PostgreSQL backend and every real-browser command. It requires explicit loopback
`PG_TEST_URL`, refuses a remote database, creates only new disposable browser DBs,
and records results plus database cleanup and unexecuted suites. It continues
independent checks after a failure and returns nonzero overall. There are no hidden
automatic retries. Hosted CI behavior has not been verified; no release trigger
or deployed CI was added. See [local verification guide](../testing.md).

## Repeatability measurements

Every attempt is separate; a successful retry never erases a failure. The raw
baseline and post-change campaign logs live under `.cache/phase03c/`; compact
results are delivered in [repeatability evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03c-evidence/repeatability.json).
Times include subprocess startup and cleanup. Printed UI checks are named checks,
not a fabricated count of all internal assertions. Browser build checkmarks are
excluded: stock acceptance requires all 12 `PASS:` checkpoints, binary equality,
independently decoded persisted equality, zero exit and successful cleanup.

| Attempt | Exit | Seconds | Completed coverage |
| --- | --- | --- | --- |
| baseline-server-embedded-1 | 0 | 48.591 | 273 pass, 0 fail, 11 skip |
| baseline-server-postgres-1 | 0 | 52.05 | 283 pass, 0 fail, 0 skip |
| baseline-dom-1 | 0 | 53.244 | 146 named checks |
| baseline-sheet-1 | 0 | 4.55 | 22 named checks |
| baseline-browser-1 | 0 | 231.642 | 12 browser checkpoints |
| baseline-server-embedded-2 | 0 | 48.826 | 273 pass, 0 fail, 11 skip |
| baseline-server-postgres-2 | 0 | 54.006 | 283 pass, 0 fail, 0 skip |
| baseline-dom-2 | 0 | 52.885 | 146 named checks |
| baseline-sheet-2 | 0 | 4.42 | 22 named checks |
| baseline-browser-2 | 1 | 58.641 | 2 browser checkpoints |
| baseline-server-embedded-3 | 1 | 480.634 | 255 pass, 1 fail, 11 skip |
| baseline-server-postgres-3 | 0 | 68.589 | 283 pass, 0 fail, 0 skip |
| baseline-dom-3 | 0 | 68.903 | 146 named checks |
| baseline-sheet-3 | 0 | 5.463 | 22 named checks |
| baseline-browser-3 | 0 | 237.85 | 12 browser checkpoints |
| post-server-embedded-1 | 0 | 61.498 | 273 pass, 0 fail, 11 skip |
| post-server-postgres-1 | 0 | 58.76 | 283 pass, 0 fail, 0 skip |
| post-dom-1 | 0 | 73.759 | 147 named checks; 14/14 programs |
| post-sheet-1 | 0 | 7.061 | 23 named checks |
| post-server-embedded-2 | 0 | 63.506 | 273 pass, 0 fail, 11 skip |
| post-server-postgres-2 | 0 | 60.115 | 283 pass, 0 fail, 0 skip |
| post-dom-2 | 0 | 69.175 | 147 named checks; 14/14 programs |
| post-sheet-2 | 0 | 6.643 | 23 named checks |
| post-server-embedded-3 | 0 | 63.21 | 273 pass, 0 fail, 11 skip |
| post-server-postgres-3 | 0 | 61.948 | 283 pass, 0 fail, 0 skip |
| post-dom-3 | 0 | 68.508 | 147 named checks; 14/14 programs |
| post-sheet-3 | 0 | 6.114 | 23 named checks |
| post-sheet-4 | 0 | 9.722 | 23 named checks |
| post-sheet-5 | 0 | 6.308 | 23 named checks |
| schema-browser-1 | 0 | 102.028 | 12 checkpoints; binary and SQL equality; cleanup passed |
| schema-browser-2 | 0 | 98.736 | 12 checkpoints; binary and SQL equality; cleanup passed |
| schema-browser-3 | 0 | 100.112 | 12 checkpoints; binary and SQL equality; cleanup passed |

All required targets were achieved: embedded backend **3/3** (273 pass, 11 PostgreSQL-only skips each), real PostgreSQL backend **3/3** (283 pass each), full DOM **3/3** (14/14 programs, 147 named checks, with further aggregate assertions not enumerated), spreadsheet **5/5** (23 named checks each), and comprehensive stock browser **3/3** (12 checkpoints and complete durable/binary proof each). Earlier failing browser attempts remain outside this consecutive series.

## AUD-007 â€” Spreadsheet import

ExcelJS file decoding outlives the previous generic 30 ms UI settling delay.
The original test sometimes asserted before import completion. The controlled
fixture defers `arrayBuffer()` resolution and proves the old workbook and busy
indicator remain intact until release. After release, bounded React `act` polling
waits for the import progress to disappear and the expected success notification.
It retains the two-sheet assertion, original Inventory contents, imported Costs
values and formula, worksheet names, exactly one imported sheet and independently
decoded final Yjs state. It selects Costs before asserting the computed formula
value. New cancellation/corrupt-file coverage verifies exact unchanged encoded Yjs,
contents, formulas, names and settled progress.

A controlled 150 ms ExcelJS load delay reproduced the original
`populated sheet preserved: 1 !== 2` failure. The initial `node --require` invocation
did not propagate to the tsx child and therefore did not reproduce it; `NODE_OPTIONS`
did. One intermediate new assertion read the formula while Inventory was still
selected; selecting Costs corrected that test mistake without removing the check.
The old and new attempt logs, including failures, are retained as
`sheet-controlled-before.txt`, `sheet-controlled-before-2.txt`,
`sheet-controlled-after.txt`, `sheet-first-final.txt` and
`sheet-controlled-final.txt`. No spreadsheet application change was warranted.

**AUD-007: resolved within the tested import/cancellation/error paths.** Five consecutive independent final spreadsheet runs and three full DOM runs passed; delayed decoding was reproduced and final completion uses observed state rather than a longer fixed sleep.

## AUD-008 â€” Native editing, readiness and diagnostics

The original harness could accept process creation/stale health responses, issue
ten cold navigations together, wait on complete page load, repeatedly transfer ten
large JSON models over CDP and leave process or database cleanup unverified.
The harness now checks both loopback families for port conflicts, watches the
owned process's output and early exit, bounds health requests, prewarms the real
development route, navigates with `domcontentloaded`, opens remaining editors in
batches and waits for authentication, hydration, presence and durable sync.
Compact sorted Yjs clocks gate the retained exact full-model comparison. Wire
capture records lossless base64 doc frames, avoiding large JavaScript number arrays.
Ten contexts retain isolated cookies and blocked service workers as before.

The first stronger snapshots found approximately 471,000 characters after native
typing into a 47,000-character document. All 120 Unicode keystrokes survived, but
the seed sentence appeared 20,480 times instead of 2,048. Independently decoded
failed baseline SQL also showed the amplification. This was treated as a
correctness failure until investigated, not dismissed as harmless flakiness.

The decisive transaction trace showed the first native input replacing the suffix
from position 6 through 47,122, while subsequent input was a one-character insert.
The initial text ended with character 10 (literal LF); after native input its tail
ended with character 32. The editor already had `white-space: break-spaces`, and
the same problem reproduced with a fresh development build. A ten-editor
model-level control preserved exactly 2,048 sentences. The fixture had injected a
literal newline into a rich-text text node. Browser parsing normalized it during
the first native edit, making each concurrent editor replace almost the entire
suffix; CRDT merging retained those concurrent replacement copies.

The fixture now expresses the same final line break as a schema `hardBreak`.
It preserves the original large document, native concurrent Unicode input and all
original proof points. The strengthened test additionally requires exactly 2,048
seed sentences after typing. This is a fixture correction, not an application
text-normalization workaround. No Unicode input was replaced with ASCII, document
size reduced, concurrency removed or final equality assertion weakened.

Diagnostics record sanitized console/page errors, failed requests, HTTP errors,
WebSocket lifecycle, owned frontend/backend output, checkpoint times, readiness,
editor models/vectors, input transactions, screenshots, process exit and cleanup.
Unexpected fatal Playwright transport errors record evidence and cause a nonzero
exit with bounded cleanup. Failure evidence is saved before contexts close.
Snapshots contain synthetic test content; tickets, JWTs, passwords and database
URLs are redacted. Raw Playwright traces were not retained because they can embed
authentication material; targeted diagnostics supplied the actionable evidence.
Ignored per-run output avoids accumulating generated logs in source control.

On success, actual incoming/outgoing frames reconstruct ten independent Y.Docs;
state vectors and complete encoded updates must match byte-for-byte. After owned
backend shutdown, a separate PGlite instance decodes SQL state, compares the shared
fragment with final browser state and verifies all ten restart markers before
the disposable directory is removed. Synced badges alone are insufficient.

**AUD-008: partially resolved.** Startup, cleanup, complete execution and convergence protections are implemented, and every required consecutive-run target passed. Three comprehensive development-browser runs used fresh state, identical harness source, full binary/SQL equality and verified cleanup. Some development proxy errors outside the response-time downtime flag and an earlier Playwright transport failure still lack a proven precise cause. Those residual observations prevent claiming complete closure of every original failure mode; they are not relabeled harmless merely because state assertions passed.

Residual proxy observations remain explicit: forced offline/restart phases produced recorded failures, and three response-time flags were false for HTTP 500 responses across the canonical campaign (a late ticket response in run 1, and docs/workspaces reads in run 3). The flag does not capture request-start phase. Their exact attribution is not proven; durable state and all required assertions passed, but that alone does not establish harmlessness. [Observed events](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03c-evidence/remaining-proxy-observations.json) and the ignored frontend stderr are retained. AUD-008 therefore remains partially resolved despite achieving every repetition target. No unexpected browser application exceptions occurred in the final stock runs.

## Backend process reliability

The invalid-limit fixture could time out, clear its kill timer, then wait forever
for an open stderr pipe before killing the process. Output is now drained from
spawn, bounded startup/exit helpers distinguish early exit from a deadline, and
`finally` awaits termination. Sync, security, upload, presence and authentication
suites use the same owned-banner/health readiness instead of fixed sleep loops.
HTTP requests in these suites have separate 10 s signal deadlines covering body
reads. Shutdown and instance tests await child exit before file cleanup; PostgreSQL
tests await every owned process before dropping databases. Duplicate-owner,
advisory-lock handover, quota and failure-injection assertions remain intact.
Existing explicit long handover/shutdown assertion budgets remain justified by
the operations being measured. The general command still uses `--timeout 20000`;
an excessive global timeout increase was not used as the fix.

## Complete execution and infrastructure tests

The previous `tsx ... && tsx ...` chains stopped after the first failure. The small
sequential runner executes every intended independent program once, saves per-file
status/timing, distinguishes skips/failures and reports unexecuted programs. Named
check suites with fewer than their known checks fail even after zero subprocess
exit. Programs without assertion enumeration report that fact explicitly. Four
infrastructure tests verify fail-then-continue behavior, incomplete zero-exit
rejection, sanitization, unexpected process exit and occupied-port refusal.
An intentional child failure/incomplete fixture is expected inside these passing
tests; it is never counted as a real suite success on its own.

Final runner reporting reconciliation found 17 manually printed checks (four presence and thirteen chat) omitted by the initial counter. Raw saved logs verified all 147 checks in earlier complete DOM runs. The runner now reports these checks, enforces their static minima, and rejects explicit failed named checks even with zero subprocess exit. Its deliberate negative fixtures remain expected inside four passing infrastructure cases. After this refinement, three fresh full DOM runs passed **147 named checks and 14/14 programs each**, in 60.936, 60.982, 58.789 seconds, with zero unexecuted files. Final infrastructure/type/lint checks also passed. [Runner verification](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03c-evidence/verification-runner-final.json) records these separately; earlier metadata was not rewritten to imply it originally counted the manual checks.

## Failed attempts and classification

| Attempt | Result / elapsed | Classification and evidence |
| --- | --- | --- |
| baseline-server-embedded-3 | exit 1; 480.634 s; unreported checks | backend hook/startup timeout; exact blocked operation unobserved. ws-auth unnamed hook 427092ms; Bun killed one dangling process; 255 pass, 1 fail, 11 skip; 17 intended tests not executed. Replaced unbounded health/request waits and pipe/shutdown ordering. |
| baseline-browser-2 | exit 1; 58.641 s; 2 checks | fixture-induced native normalization plus convergence/network symptoms. Same-line convergence at original line 155; proxy ticket ECONNRESET. Independent SQL shows amplified document with all Unicode keystrokes; no original per-page timeline to attribute every proxy reset. |
| sheet-controlled-before | exit 0; elapsed not separately captured; 22 checks | reproduction setup did not propagate delay. node --require only affected launcher; nominal original test passed, so not counted as delayed reproduction. |
| sheet-controlled-before-2 | exit 1; elapsed not separately captured; unreported checks | timing-dependent assertion reproduced. NODE_OPTIONS propagated a 150ms ExcelJS delay: populated sheet preserved 1 !== 2. |
| sheet-controlled-after | exit 1; elapsed not separately captured; unreported checks | intermediate test assertion mistake. Computed value checked on Inventory instead of Costs; corrected explicit tab selection and retained formula/value assertions. |
| infrastructure-initial | exit 1; elapsed not separately captured; unreported checks | fixture/module loader incompatibility. tsx CommonJS import rejected top-level await in run-suite.mjs; moved CLI execution to async main. Final infrastructure tests pass. |
| browser-first | exit 1; 32.631 s; 0 checks | new logging fixture error. Recursive checkpoint logger caused stack overflow; no complete browser coverage counted. Fixed logger; owned process and DB cleanup succeeded. |
| browser-second | exit 0; 217.014 s; 12 checks | successful intermediate pilot; not acceptance. All original 12 checks passed, before no-amplification strengthening and independent final SQL comparison. |
| post-browser-1 | exit 1; 87.919 s; 2 checks | same-line convergence timeout with invalid newline fixture. Two checkpoints completed. Captured readiness/screenshots/process logs; later snapshots identified amplification; no claim of harmless flakiness. |
| post-browser-2 | exit 0; 300.216 s; 12 checks | successful intermediate pilot; not acceptance. All original checks passed during investigation; not part of final same-source consecutive campaign. |
| post-browser-3 | exit 1; 86.239 s; 2 checks | Playwright CDP transport failure; precise cause unresolved. PipeTransport JSON.parse Unexpected end of JSON input after two checkpoints. Added fatal evidence and bounded cleanup; resource pressure was considered but not proven. |
| final-browser-1 | exit 1; 93.098 s; 2 checks | native fixture amplification and automation timeout. Locator evaluation timed out after two checkpoints; snapshots and independent SQL retained all 120 Unicode keystrokes but about 471k characters. |
| isolated-browser-1 | exit 1; 120.09 s; 0 checks | restricted process-boundary environment failure. Backend listened but loopback health readiness failed at 120s and taskkill was restricted. Stopped only campaign PID 23764 and its owned tree outside the boundary; unique sandbox directory no longer existed when checked. |
| isolated-unrestricted-1 | exit 1; 87.581 s; 2 checks | invalid newline fixture reproduced in fresh build; instrumentation error. 20480 seed sentences versus 2048. Fresh distDir did not fix it. Newly introduced serialized arrow helper also raised __name is not defined; switched instrumentation to raw init-script JavaScript. |
| native-trace-1 | exit 1; 72.028 s; 2 checks | invalid newline fixture reproduced. No-amplification assertion 20480 !== 2048; first native transaction replaced the long suffix. |
| native-style-1 | exit 1; 99.161 s; 2 checks | durable-sync deadline during invalid fixture investigation. Two checkpoints then durable sync timeout. No successful coverage inferred; concurrent clean npm install was present, but not proven causal. |
| native-whitespace-1 | exit 1; 74.356 s; 2 checks | invalid newline fixture root cause reproduced. Initial literal LF became space on native DOM input; first step replaced 47116 characters. Schema hardBreak control later inserts exactly one character. |
| full-verification-initial/offline-browser | exit 1; 5.531 s; 0 checks | worker takeover navigation/readiness race. At offline-isolation-browser.ts:171 page.evaluate lost its execution context during the worker activation client.navigate. All 24 commands executed; 23 passed. Bounded navigation-aware read preserves exact CSP/cache assertions. |
| diagnostic CLI setup commands | exit 1; elapsed not separately captured; 0 checks | non-test setup errors. Wrong working directory prevented temporary fixture creation; root bun x --no-install could not locate client tsx; PowerShell parsed an inline node regex incorrectly. Corrected paths/script files; no assertions executed in these invocations. |
| evidence-finalizer-initial | exit 1; elapsed not separately captured; 0 checks | reporting setup error. PowerShell empty listener pipeline did not create the expected file; explicitly serialized the observed empty array. No test result changed. |

[Structured classifications](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03c-evidence/attempt-classification.json) retain failed and intermediate successful attempts. Reproduction/setup failures are not counted as completed application coverage.

All original attempt files remain under `.cache/phase03c/`; diagnostic directories
are named after their attempt, including browser-first, browser-second,
post-browser-1/2/3, final-browser-1, isolated-browser-1,
isolated-unrestricted-1, native-trace-1, native-style-1,
native-whitespace-1 and schema-browser-1/2/3. No failed attempt is silently
folded into the consecutive acceptance series. Disposable directories left by the
old baseline harness were preserved rather than deleting unknown prior artifacts.

## Complete regression verification

The first complete orchestrated run executed **24/24 commands**, with 23 passing and the worker-upgrade read failing before its first checkpoint. The orchestrator correctly returned nonzero, continued all later independent suites, and dropped all five databases it created. After the test-readiness fix, types/lint and **three consecutive fresh offline browser runs** passed all seven checkpoints each (49.878, 50.497 and 51.651 seconds); all three databases were dropped. The final 150 ms delayed spreadsheet run passed 23 checks in 6.274 seconds. A second complete workflow then passed **24/24**, zero failures/unexecuted suites, with all five database drops verified.

Exact full command from the repository root (local audit role only):

```powershell
$env:PG_TEST_URL = 'postgresql://audit@127.0.0.1:4639/postgres'
node scripts/verify.mjs full
```

| Suite | Exact command (in client unless server stated) | Initial exit | Final seconds / exit | Final completed coverage |
| --- | --- | --- | --- | --- |
| server-embedded | `bun --no-env-file test --timeout 20000` (server) | 0 | 49.588 / 0 | 273 pass, 0 fail, 11 skip |
| server-postgres | `bun --no-env-file test --timeout 20000` (server) | 0 | 52.866 / 0 | 283 pass, 0 fail, 0 skip |
| server-types | `bun x --no-install tsc --noEmit --incremental false` (server) | 0 | 1.876 / 0 | aggregate success; assertions not enumerated |
| client-build | `bun run build` | 0 | 8.806 / 0 | 3 named checkpoints |
| client-types | `bun x --no-install tsc --noEmit --incremental false` | 0 | 6.03 / 0 | aggregate success; assertions not enumerated |
| client-lint | `bun run lint` | 0 | 10.406 / 0 | aggregate success; assertions not enumerated |
| infrastructure | `bun run test:infrastructure` | 0 | 0.666 / 0 | 4 pass, 0 fail, 0 skip |
| logic | `bun run test:logic` | 0 | 2.776 / 0 | internal assertions not enumerated; 6/6 programs; 0 unexecuted |
| collab | `bun run test:collab` | 0 | 11.198 / 0 | internal assertions not enumerated; 7/7 programs; 0 unexecuted |
| sync | `bun run test:sync` | 0 | 6.889 / 0 | 14 named checks; 2/2 programs; 0 unexecuted |
| history | `bun run test:history` | 0 | 1.701 / 0 | 6 named checkpoints |
| mentions | `bun run test:mentions` | 0 | 1.481 / 0 | aggregate success; assertions not enumerated |
| timeline | `bun run test:timeline` | 0 | 6.303 / 0 | 15 named checks; 2/2 programs; 0 unexecuted |
| dom | `bun run test:dom` | 0 | 60.457 / 0 | 147 named checks; 14/14 programs; 0 unexecuted |
| code-identity | `bun run test:code-identity` | 0 | 0.448 / 0 | 9 named checkpoints |
| offline-storage | `bun run test:offline-storage` | 0 | 0.509 / 0 | 3 pass, 0 fail, 0 skip |
| dependencies | `bun run test:dependencies` | 0 | 1.825 / 0 | 10 pass, 0 fail, 0 skip |
| csp | `bun run test:csp` | 0 | 0.399 / 0 | 4 pass, 0 fail, 0 skip |
| stock-browser | `bun run test:browser` | 0 | 95.955 / 0 | 12 named checkpoints |
| code-browser | `bun run test:code-browser` | 0 | 21.377 / 0 | 9 named checkpoints |
| offline-browser | `bun run test:offline-browser` | 1 | 35.579 / 0 | 7 named checkpoints |
| session-browser | `bun run test:session-browser` | 0 | 40.628 / 0 | 8 named checkpoints |
| dependency-browser | `bun run test:dependency-browser` | 0 | 25.528 / 0 | 7 named checkpoints |
| security-browser | `bun run test:security-browser` | 0 | 38.212 / 0 | 6 named checkpoints |

[Initial workflow](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03c-evidence/verification-initial.json), [worker fix](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03c-evidence/verification-worker-fix.json) and [clean final workflow](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03c-evidence/verification-final.json) preserve separate attempts. Full per-command logs remain in the ignored directories recorded by those runs (`verify-full-1796218990804-55280` for final). Logic/collaboration/sync/timeline counts describe programs and printed checks, not an invented count of unenumerated internal assertions. Timeline and full DOM deliberately overlap page UI coverage; repetitions are not summed as unique coverage.

The worker activation intentionally calls `client.navigate` after retiring legacy caches. The cached-policy read now uses the existing 25-second wait that catches only destroyed-navigation-context errors; every exact cache/CSP assertion remains outside that observation loop. No worker/application/security policy changed.

[Final security/SQL evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03c-evidence/final-security-browser.json) contains ten distinct collaborator markers decoded from PostgreSQL and the Awareness flood proof. [Office/SQL evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03c-evidence/final-dependency-browser.json) and [session/SQL evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03c-evidence/final-session-browser.json) retain their full original acceptance checks. The [invalid native fixture screenshot](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03c-evidence/invalid-newline-fixture.png) and [ten PostgreSQL collaborators](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03c-evidence/postgres-ten-collaborators.png) are reviewable examples; additional failure screenshots and sanitized lifecycle logs remain under their ignored attempt directories.

Existing code identity, online/offline/nested rename, blocked-draft recovery,
account-scoped IndexedDB, legacy cleanup, private API network-only behavior,
session expiry, ticket generation, rejected acknowledgement, reauthentication,
CSP/worker enforcement, Awareness schema/rate limits, private media and Office
compatibility assertions were retained. The production security browser includes
the separate real-PostgreSQL ten-collaborator scenario and decoded persisted markers.

## Dependency graphs and security audits

Clean installs passed with no lifecycle scripts: client Bun frozen lockfile,
client npm `ci`, and server Bun frozen lockfile. They ran in three new disposable
`.cache/phase03c/*-clean` directories rather than overwriting the active install.
Only client package scripts changed; manifests' dependency/override sections and
all three lockfiles match the Phase 03C baseline. Registry audits returned zero
findings for client Bun, client npm and server Bun. See
[dependency evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03c-evidence/dependency-integrity.json).
AUD-004 remains partially resolved because its documented vendored UUID/compiled
ws limitations are unchanged. AUD-005's inline-CSP limitation is also unchanged;
this phase does not claim broader security remediation.

## Deliverables, preservation and limits

Phase 03C changes **50 files, +8,850/âˆ’164**, including 36 new files and 2 binary screenshots. Cumulative changes from HEAD cover **301 files, +32,322/âˆ’772**, including 253 new files and 59 binary artifacts. Tracked-only cumulative Git output: 48 files changed, 1795 insertions(+), 772 deletions(-). Full per-file totals are retained in .cache/phase03c/diff-summary.json. Zero-content line-ending differences from the discarded config experiment are excluded after restoring semantically identical original bytes.

The requested binary patches are `.cache/phase03c/phase03c.patch` (this phase
relative to its saved baseline) and `.cache/phase03c/cumulative.patch` (all changes
relative to HEAD, including untracked deliverables). Both are checked in reverse
against the final working tree; integrity and SHA-256 results are recorded in
`patch-integrity.json`. The index remains empty and branch/HEAD unchanged.
Earlier reports/evidence and all 256 baseline implementation files remain present.
The baseline-preservation evidence identifies intentional extensions separately.

Local Windows results do not attest hosted CI, other browsers/OSes or production
capacity. The restricted process boundary prevented loopback health probes and
process-tree cleanup in one diagnostic attempt; the campaign was rerun outside
that boundary after preserving the failure. No security control was disabled.
Repeated campaigns establish the measured local result, not absence of every
possible intermittent failure. Generated diagnostics remain ignored; compact
reviewable evidence is delivered with this report. No Phase 04A work was started.
