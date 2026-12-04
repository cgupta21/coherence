# Local verification and testing

Coherence's `v0.1.0` qualification covers `288` embedded PGlite / `298` PostgreSQL backend tests, static CSP hash verification (`71` hashes across `12` HTML files), client DOM/model/E2E suites, and hosted production smoke checks (`https://coherence-dev.vercel.app` + `https://coherence-wv26.onrender.com`). See [development-history.md](development-history.md) for the consolidated audit timeline and [v0.1.0](https://github.com/cgupta21/coherence/tree/v0.1.0/docs/audit) for archived phase reports.

Phase 04D stock collaboration diagnostics record the backend epoch and downtime
state at both request start and failure observation. A late response from the
restart window can therefore be distinguished from a request started after
readiness. The evidence does not infer a cause from timing alone. Run browser
campaigns sequentially and count failed first attempts in the run sequence.

`client/test/font-preload-browser.ts` compares both preloads with Inter alone in
five alternating Chromium pairs. It serves the same verified production build,
uses fresh browser contexts, applies a fixed mobile network profile and records
font bytes, font completion, paint and layout shift. The route fixture varies only
Sora preload hints. Existing font and worker scenarios cover cold offline loading.

Phase 03B.1 uses the package build command for two-pass static script-hash CSP.
The existing CSP lane now also checks malformed/missing build policy, stale HTML,
changed headers and failed verification. The full security browser requires an
unauthorized inline script to stay blocked and independently attempts evaluation
from an authorized same-origin fixture. Offline checks require shell v6 and marker 2.
These strengthen the earlier assertions; editor, persistence and account checks remain.

Additional local programs are `test/csp-residual-browser.ts` and
`test/csp-worker-upgrade-browser.ts`, run with the installed `tsx` from `client/`.
They require explicit `CSP_TEST_DATABASE_URL` (fresh loopback
`coherence_phase03b1_*`), `CSP_TEST_OUTPUT`, and `CSP_TEST_CLIENT_DIR`.
The inventory program accepts `CSP_TEST_MODE=baseline|candidate|hash-report|final`:
baseline/final capture actual development and production headers; candidate tests
the no-inline script/style diagnostic; hash-report verifies the actual hash
report-only header, zero legitimate violations and an intentional reported script.
The worker program additionally requires `CSP_BASELINE_CLIENT_DIR`, containing
the Phase 03A.1 v5 production build. It exercises a genuine two-tab v5-to-v6 update,
stopped backend, unsynchronized edits, cold offline reload with HTTP cache disabled,
same-account reconnect and independently decoded PostgreSQL markers. The caller
creates/drops the database; each program stops its own children. Keep all browser
programs and builds sequential. See [CSP deployment](csp-deployment.md) for artifacts.

Phase 04C adds `font-assets.test.ts` to the existing logic lane. It checks actual
font bytes/metadata, required characters, license hashes and executable socket
denial/loopback behavior. Run `bun x --no-install tsx --test test/font-assets.test.ts`
from `client/`. No new dependency package is needed.

`scripts/check-font-build.mjs` takes an isolated client directory, ignored evidence
directory and `deny` (or baseline `fonts` control) mode. Install its frozen Bun or
npm-ci graph first with scripts disabled and network available, then archive any
owned `.next` so output starts fresh. The helper refuses developer dotenv and
captures real denying-proxy requests and inherited Node guard failures. Read
[the enforcement scope](fonts.md) before interpreting it as an OS-wide boundary.
It never changes the firewall or installs dependencies during a build.

`client/test/font-browser.ts` starts owned production frontend/backend children
and requires explicit `FONT_DATABASE_URL` (fresh loopback `coherence_phase04c_*`),
`FONT_OUTPUT`, `FONT_MODE`, and `FONT_CLIENT_DIR`. Final mode also requires an
explicit `FONT_BASELINE_CLIENT_DIR` containing the prior production build for a
real v4-to-v5 worker upgrade. The caller creates/drops only its own database.
Baseline/final runs capture 13 views at four widths, computed and rendered fonts,
layout/shift diagnostics, font responses and CSP. Final mode verifies served
hashes, license delivery, current font caching and cold offline draft recovery
with the backend stopped and browser HTTP cache disabled. Prior-version shell
and font assets are exercised without deleting account drafts. Keep this program
sequential with builds and the full browser workflow. Generated snapshots/logs
belong in ignored directories, with compact audit evidence retained for review.

Phase 04B adds `client/test/auth-readiness.test.ts` to the existing logic lane.
It checks routing, coalescing, passive reuse, explicit recovery, offline state,
sanitized authentication feedback and native HTTP header/body timeouts. It needs
permission for its disposable loopback HTTP listener, as do other integration tests.

The additional production browser program is
`client/test/auth-accessibility-browser.ts`. From `client/`, run
`bun x --no-install tsx test/auth-accessibility-browser.ts` with explicit
`AUTH_UX_DATABASE_URL` (a fresh loopback database named `coherence_phase04b_*`),
`AUTH_UX_OUTPUT` (an ignored evidence directory), and `AUTH_UX_MODE=final`.
Build first with empty `NEXT_PUBLIC_API_URL`,
`API_PROXY_TARGET=http://localhost:4651`, and
`NEXT_PUBLIC_WS_URL=ws://localhost:4651/ws`. The caller owns database creation/drop;
the program owns and stops its frontend/backend children. Do not overlap it with
the full workflow, builds or other browser lanes. `baseline` mode preserves the
pre-change evidence capture; final mode makes behavioral assertions.

The controlled-failure browser context blocks service workers so page-route fixtures
can intercept requests; the separate real service-worker/offline/security lanes
remain enabled in the full workflow. Unconfigured OAuth endpoints retain their
existing explicit503 responses; configured external-provider login needs a separate
credentialed verification.

This program exercises frontend-before-backend recovery, real authentication,
controlled failures and deadlines, duplicate submission, labels/errors/keyboard,
seven viewport widths, mobile navigation, touch, reduced motion, profile dialogs,
and public links. DOM/live-region inspection is not real screen-reader testing.
The 200% Chromium CSS zoom check is reflow evidence, not a complete OS/browser
zoom or assistive-technology matrix. See [development-history.md](development-history.md) and the archived [Phase 04B report](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-04B-REPORT.md) for failed attempts
and the exact final evidence.

Phase 04A performance commands are separate from the 24-command full regression
workflow. See [performance](performance.md) for fresh-database micro repetitions,
real PostgreSQL deadline/stall probes, exploratory protocol clients and a 15-minute
ten-browser lifecycle soak. Do not run those resource-intensive measurements
alongside builds or other browser lanes. Performance fixtures and the metrics
preload are explicit standalone tools; `performance-regression.test.ts` runs in
the ordinary backend suite. Preserve failed/interrupted attempts with fresh labels.
The separate memory probe checks that retired collaboration objects stay bounded
and that any retained prior core is destroyed; it does not certify zero retention
or a leak-free whole browser UI. Its failed strict-zero diagnostics are retained
with Phase 04A evidence. The physical-disconnect probe terminates only the active
authorization connection found in its own fresh loopback database.

Use the installed, locked Bun/Node/npm versions recorded in the audit reports.
Install separately in client and server with `bun install --frozen-lockfile
--ignore-scripts`; client npm compatibility uses `npm ci --ignore-scripts` in a
separate clean directory. Do not run both installers over the same working tree
concurrently. Dependency security exceptions and remaining vendored code are
described in [dependencies](dependencies.md); AUD-004 remains partially resolved.

From the repository root:

```sh
node scripts/verify.mjs fast
node scripts/verify.mjs full
```

The fast lane runs embedded backend tests, types, the production build, lint and
all independent model/provider/DOM/security-boundary programs. Full also requires
an explicit **loopback** `PG_TEST_URL` whose audit-only account can create/drop
disposable databases, plus Chromium/Chrome/Edge. It runs real PostgreSQL backend
tests and all six real-browser commands sequentially. The stock collaboration
test keeps a real prewarmed Next development server; the other browser commands
use the freshly built production server. The full orchestrator creates fresh
phase-prefixed browser databases and drops only those it created, after subprocess
cleanup. It refuses remote production database URLs. No CI workflow currently exists;
this local strategy has not been run on hosted CI.

Builds use committed Inter/Sora assets; see [font/build inputs](fonts.md) for
licenses, clean denied-transport builds and their enforcement scope. Dependency
installation/advisory scans are separate networked steps. A Chromium binary can be selected with
`PLAYWRIGHT_EXECUTABLE_PATH`; otherwise the existing Windows Chrome/Edge discovery
is used, or Playwright's installed Chromium elsewhere. Provision Bun, Node, browser
system dependencies and a local PostgreSQL service explicitly in future CI. Do not
attach release/deployment triggers to this verification work.

Run one resource-intensive lane at a time. Backend integration files use fixed
ports (4555–4760 range); stock browser uses 4630/4631, production browser harnesses
4650/4651. Production builds and Next development servers share generated frontend
files, so do not overlap them. DOM/model programs have process-local globals but
are sequential by default to avoid CPU/memory contention. Purposeful concurrent
collaborator/quota operations inside a test remain concurrent.

The stock browser preflights both loopback address families and refuses occupied
ports without killing existing listeners. Its backend readiness requires output
from the owned child and a successful health response after DB initialization.
Frontend readiness requires its owned process banner and HTTP response; editor
entry waits for DOM content, hydration and durable transport state. The development
route is opened once before loading remaining editors in bounded batches. Native
same-line Unicode typing, ten contexts, formatting, offline reload, replay, multiple
tabs, switching, rapid edits, abrupt restart and final binary CRDT equality remain
mandatory. Compact Yjs-clock polling is followed by exact complete model assertions;
wire recording uses lossless base64 rather than large JavaScript number arrays.
The large rich-text fixture uses a schema hard break, rather than a literal LF
inside a text node. Native editing normalizes that invalid fixture and turns a
one-character input into a whole-suffix replacement. The browser lane additionally
requires exactly 2,048 copies of the original sentence after simultaneous native
typing, as well as all 120 Unicode keystrokes, preventing amplified content from
being mistaken for successful convergence.

Backend startup helpers drain pipes immediately, reject unexpected exits, and bound
each health request to 500 ms within a 15-second startup budget. Test HTTP calls in
the affected suites have a 10-second request/body deadline. Assertion/test budgets
remain separate, including the existing explicit slow handover/lock tests. Cleanup
awaits owned process exit before removing DB directories or dropping DBs. Failure
to stop is a failure, not a warning. No global timeout escalation is the fix.

`bun run test:dom`, logic, collaboration, sync and timeline use a sequential aggregate
runner. Every intended independent file executes once even if an earlier file fails.
It records elapsed time, exit status, printed check counts where available and
unexecuted files. A zero exit with fewer than the known named checks is incomplete
and fails. Programs that do not enumerate assertions are explicitly marked
unreported, not assigned an invented assertion count. The previously unlisted
continuous-typing DOM program is now included in the full DOM lane.
Manual presence/chat checkpoints are counted and have declared minimums too.
An explicitly failed named check fails its program even if that program exits zero.
The infrastructure suite deliberately injects failed children and verifies their
failure results; its four outer test cases must all pass.

`bun run test:sheet` waits for actual file-read/decode completion, Yjs state and
progress/toast transitions within React act boundaries. It retains populated sheets,
names, values and formulas, checks computed values and decoded Yjs state, proves one
import per selection and verifies empty-picker cancellation and corrupted-file
failure. The 30 ms generic interaction helper is not an import-completion contract.

There are no automatic test retries. To measure reliability, run independent full
commands repeatedly and retain every attempt. A failure followed by a retry is not
a consecutive clean streak. The archived [Phase 03C report](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-03C-REPORT.md) records the actual before/after
targets and intermediate failures.

Generated evidence belongs under ignored `.cache/test-output/` or the phase audit
working directory. The stock browser writes checkpoints/timing, console/page/request/
HTTP/WebSocket events, process output, failure screenshots and editor state before
cleanup. It records independent persisted PGlite evidence and verifies directory/
process cleanup. `BROWSER_TEST_OUTPUT` can choose an ignored output directory.
Passwords, JWTs and WebSocket tickets are removed from published diagnostics.
Raw Playwright trace archives are not enabled because they can retain cookies,
headers and form credentials; structured sanitized diagnostics are used instead.

On failure, keep the output and inspect `failure.json`, `editor-states.json`,
`processes.json`, `database.json` and `cleanup.json`. Report the checkpoint, child
exit, completed/unexecuted coverage and whether persistence was independently read.
Do not label every intermittent failure harmless. Transport failure, test fixture
errors and actual missing/mismatched data require different remedies. Earlier code
identity, account isolation, expiry, CSP/Awareness and Office assertions remain in
the full lane; do not disable them to obtain a green result.
