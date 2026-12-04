# Phase 04D reliability, memory and performance

The phase started on 3 December 2026 with a clean worktree on
`fix/coherence-audit-remediation` at `f4c56d0d527b61dc1b98c84cd55ef5c5cc6d4b4e`.
Local `main` and `origin/main` both pointed to
`3c55640dd6480206bf866e9242df34bb58b13d87`. Tests use Windows, Node 26.13.1,
Bun 1.4.4, npm 11.20.0, PostgreSQL 18.6 and synthetic accounts. Browser tests use
the installed Chromium family browser and its local control pipe. Test databases
belong to a dedicated PostgreSQL cluster bound to `127.0.0.1:4719`.

## Changes

Ticket and access-probe requests defer generic 401 handling to the owning
collaboration session. The ticket generation check already rejects stale socket
attachments. It now also guards the expiry side effect instead of letting the HTTP
helper fire it before the generation check. The access probe checks retirement
before reporting expiry or changed access. Ordinary REST calls retain their
existing authentication behavior. Active ticket expiry and explicit reauthentication
retain their existing provider paths.

The session observes IndexedDB hydration through a removable `synced` listener.
Retirement detaches it even when hydration cannot finish and no completion promise
will settle. The provider retires idempotently and drops its cached presence
references. Edit and typing timer handles are cleared on provider replacement.
The existing migration abort signal, transport generation, event unsubscription,
WebSocket closure, Awareness destruction and draft isolation remain in use.
Drafts are kept in IndexedDB. The provider tests cover late ticket denial after
retirement and duplicate cleanup. The five unused imports had no unique module
initialization role. The session factory still imports the actual dependencies.

The browser harness now records request start, response or failure observation,
backend epoch and restart-window flags. This distinguishes late observations from
requests starting after readiness. It leaves the original convergence and
independent persistence assertions in place.

## Memory investigation

Phase 04A historically found one destroyed prior core per tab and a rising aggregate
browser heap. The fresh baseline runs five same-realm round trips across each of ten
contexts for 100 transitions. Designated profiling runs use controlled garbage
collection and weak references. Normal browser and soak runs do not request GC.
The baseline ended with ten retained destroyed providers and ten retained destroyed
Y.Docs, zero retained retired editors and zero live server rooms, connections or save
fences after cleanup. The final repeat showed the same bounded object counts.

| Metric | Baseline | Final | Sample and interpretation |
| --- | --- | --- | --- |
| Retired providers and retired Y.Docs still reachable | 10 each | 10 each | 100 transitions per run. All retained instances were destroyed. No growing retired core chain was observed. |
| Retired editors still reachable | 0 | 0 | 100 tracked retiring editor instances per run. |
| Aggregate post-GC heap, warm-up to fifth checkpoint | 105.13 to 117.14 MB | 101.60 to 117.26 MB | Ten pages, six checkpoints per run. The final increase is larger from a lower warm-up measurement. Heap drift remains. |
| DOM objects at final checkpoint | 13,468 | 13,468 | Aggregate Chromium DOM counter across ten pages. |
| DOM listeners at final checkpoint | 5,380 | 5,380 | Flat following the first measured transition round. |
| Live server rooms, sockets and fences after disposal | 0 / 0 / 0 | 0 / 0 / 0 | Counts after all ten contexts closed and the idle room grace elapsed. |

The repeat covers rich-document churn with presence updates in one browser realm
per context. The full browser lanes exercise the other editors, offline recovery,
snapshot restoration and session lifecycle separately. The heap samples cannot
isolate general UI, browser-native and cached allocations from collaboration state.

A fresh heap snapshot traces the latest retired provider from a Chromium persistent
root through the workspace DOM, React fiber `return`, `updateQueue.memoCache`,
a cached callback closure and its context. The weak probe does not itself provide
the strong retaining edge. A repeat snapshot after the corrections still reaches
the most recently retired provider through `memoCache`. The baseline snapshot
contains one WebSocket and three IDBDatabase
nodes under the labeled native/object count for the sampled renderer. These are
renderer-wide counts and do not establish an open retired resource. Source review
showed existing socket handler detachment and timer cancellation. Phase 04D makes
the removable hydration-listener and stale authorization corrections separately
from this bounded React retention. The repeat has the same one WebSocket and
three IDBDatabase nodes in the sampled renderer. Neither snapshot labels a native
node detached in this query. That classification is narrower than a complete DOM
leak investigation. The focused probe does not inventory all timers or blob URLs.
Raw snapshots remain ignored.

## SQL and persistence investigation

Fresh baseline and final server micro cases use three databases and five bursts per
workload, with independently recorded encode and preview samples. The existing real
wire fixture uses actual local WebSockets and five bursts, with separate recipient,
durable ACK and independently decoded PostgreSQL observations. The renderer soak
separately measures browser and server resources. These workloads measure different
paths and sample durations should only be compared within each fixture.

Phase 04A historically recorded the one-client increase from 21 to 26 wire statements.
The current fresh baseline repeats 26 statements in each of three one-client runs
and 35 in each ten-client run. The single batch read uses `BEGIN`, a transaction-local
`statement_timeout`, the authorization query and `COMMIT`. That cost preserves
deadline enforcement through transaction pooling without relaxing token generation,
role or membership validation. No redundant query was identified for removal.

At about 5 MiB the fresh baseline median fence was 940.15 ms with p95 982.99 ms.
Median independent serialization was 4.87 ms. The 800 ms save window and complete
snapshot write dominate this case. The benchmark issues five writes of approximately
5 MiB each. The save fence already coalesces matching writes. There is no demonstrated
duplicate serialization to remove in the supported architecture. Full-state transfer,
write size and the existing finite frame limit remain part of the operating envelope.

| In-process workload | SQL per five bursts, baseline â†’ final | Durable fence p50 / p95, baseline â†’ final | Serialization p50, baseline â†’ final |
| --- | --- | --- | --- |
| 1 collaborator, ~10 KiB | 26 â†’ 26 | 806.11 / 812.98 â†’ 805.10 / 809.86 ms | 0.22 â†’ 0.22 ms |
| 2, ~100 KiB | 27 â†’ 27 | 807.55 / 811.94 â†’ 810.41 / 853.90 ms | 0.42 â†’ 0.44 ms |
| 5, ~500 KiB | 30 â†’ 30 | 825.79 / 839.73 â†’ 825.01 / 868.27 ms | 2.06 â†’ 3.35 ms |
| 10, ~1 MiB | 35 â†’ 35 | 831.24 / 866.90 â†’ 834.99 / 870.25 ms | 2.75 â†’ 2.04 ms |
| 10, ~5 MiB | 35 â†’ 35 | 940.15 / 982.99 â†’ 950.42 / 986.14 ms | 4.87 â†’ 4.78 ms |
| 20, ~100 KiB | 45 â†’ 45 | 811.22 / 833.89 â†’ 808.91 / 838.14 ms | 0.28 â†’ 0.29 ms |

Each row pools 15 measured bursts per checkpoint across three fresh databases.
With this sample size, p95 is the maximum observed value. All cases converged.
The 5 MiB median was about 1.1% slower in the final sample, with less than 0.1 ms
change in median encoding. The client-only corrections provide no basis for a
server performance improvement claim. Query duration, write bytes, observation
latency and raw timing samples are in [durability evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04d-evidence/durability.json).

The real WebSocket fixture passed independent PostgreSQL decoding in all matched
cases. For ten 5 MiB clients, median recipient observation was 85.79 â†’ 51.84 ms and
durable ACK p50/p95 was 1,116.95/1,165.43 â†’ 945.02/975.68 ms. For 20 clients at
about 100 KiB, ACK p50/p95 was 855.22/867.26 â†’ 827.90/843.22 ms. The ten-client
100 KiB case with a 25 ms send shim recorded 867.07/874.47 â†’ 862.68/876.68 ms.
Each wire case has five bursts per checkpoint. The measurement includes polling,
network framing and observed client ACK. The change in the large wire case does
not reproduce as an improvement in the in-process measurement. Run-to-run system
variation and the small sample prevent attribution to a specific optimization.

## Proxy and browser transport

Historical proxy `ECONNRESET` events lack request-start timestamps for exact epoch
attribution. The old Playwright `PipeTransport` JSON parsing failure also lacks a
correlated browser exit and resource trace. Local development HMR remains bound to
loopback and uses bounded compilation/readiness. The existing process harness checks
its owned children and local ports. Browser control remains on the local pipe.
The new trace distinguishes request start from observation but cannot assign an old
failure to a keep-alive socket, HMR work, contention or browser exit without evidence.

Five sequential stock executions each completed all 12 checkpoints, with exact
browser binary equality, independently decoded persisted PGlite equality and
fixture process/database cleanup. The full-workflow stock lane is run 1. A previous
interrupted invocation is outside this sequence and is recorded below. The wire
and sustained fixtures independently verify real PostgreSQL.

| Stock run | Harness elapsed | Proxy reset/refused stderr lines | HTTP 5xx during / outside marked restart |
| --- | --- | --- | --- |
| 1 | 97.44 s | 4 / 110 | 11 / 1 |
| 2 | 107.88 s | 24 / 190 | 25 / 0 |
| 3 | 144.77 s | 4 / 90 | 10 / 0 |
| 4 | 122.23 s | 12 / 120 | 12 / 3 |
| 5 | 118.08 s | 0 / 90 | 9 / 0 |

The retained Next stderr line counts can include repeated stack causes and are
not counts of distinct failed requests. The browser event stream contains no
literal `ECONNRESET` entry. Four browser HTTP 500s began and ended in backend epoch
1 outside the restart flags. Their route categories are activity, documents,
workspaces and collaborators. The trace cannot join a specific proxy stderr line
to those requests. All five browser assertion sequences passed, with these
transport observations still present. No Playwright pipe parsing failure
recurred. AUD-008 remains partially resolved because the residual causes are
unexplained.

## Sustained collaboration

The 15-minute runs use ten isolated Chromium 158.0.8127.89 contexts and an
independent loopback PostgreSQL database for each run. The 100 KiB rich-text seed
grows as each account contributes a marker per burst. Each burst requires recipient
observation, durable acknowledgement and independently decoded persisted markers.
The runs also exercise presence, offline merges, additional tabs, snapshot creation,
stable code identity during renames, logout, session expiry, reauthentication and
a backend restart with edits entered during downtime. Final browser models and
their state vectors must agree, and the independently decoded PostgreSQL model
must match. Browser heap is sampled without requesting GC. Server memory samples
carry the restart epoch.

The first soak completed 163 cycles and persisted all 1,669 expected markers into
145,217 encoded bytes. Recipient p50/p95 was 1,155/1,734 ms, durable ACK was
1,291/2,008 ms and independent PostgreSQL observation was 1,302/2,041 ms. The
reported 938.169 s includes final checks and the 35 s disposal grace. Browser heap
summed across ten contexts was 160.93 MB at the first sample and 301.04 MB at the
last. Server RSS was 65.44 MB at the first sample and 44.37 MB at the last across
a restart. These are different process lifetimes. Rooms, sockets, dirty rooms and
pending fences all reached zero. Background heap variation remains visible.

The independent second soak completed 166 cycles and persisted all 1,699 expected
markers into 143,215 encoded bytes. Recipient p50/p95 was 973/1,735 ms, ACK was
1,080/1,850 ms and PostgreSQL observation was 1,093/1,904 ms. The elapsed
937.22 s includes final checks and disposal grace. Aggregate browser heap was
155.74 â†’ 291.38 MB. Server RSS was 65.67 â†’ 51.13 MB across the restart. Both runs
verified exact browser and independently decoded PostgreSQL convergence and zero
remaining rooms, sockets, dirty rooms and pending fences. Neither run observed
an uncaught page error. Total browser heap grew in both unforced runs. Documents
and activity also grew during the test, so resource growth does not establish the
cause or rule out additional retention. [Soak samples](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04d-evidence/soaks.json).

Phase 04A's 168 cycles and 1,719 markers are historical. These fresh runs validate
the same rough 100â€“150 KiB, ten-browser envelope on the current checkpoint. The
5 MiB wire scenario remains a short protocol-client test, so it does not extend
the rendered-browser envelope to 5 MiB. AUD-013 remains partially resolved because
of heap drift, bounded prior-core retention and full-state persistence constraints.

## Verification results

The restarted `node scripts/verify.mjs full` passed all 24 commands in 627.5 s.
The embedded server reported 288 passes and 11 expected skips. PostgreSQL reported
298 passes. The client passed lint with zero errors and zero warnings. The production
build regenerated 71 hashes for 12 canonical HTML files and verified a 4,284-byte
policy. The full production CSP and Office browser lanes passed. Client Bun,
client npm and server Bun audits each completed with exit 0 and zero managed findings.

From the repository root, the measured workloads used `scripts/performance.mjs`
with the `memory`, `micro`, `protocol` and `browser` modes and distinct phase
labels. Both memory lanes set `PERF_MEMORY_ROUNDS=5` and `PERF_HEAP_SNAPSHOT=1`.
Both soak invocations used the harness's 900-second default with ten contexts.
The extra stock runs used `bun run test:browser` from `client/` with distinct
`BROWSER_TEST_OUTPUT` directories. The dependency checks were `bun --no-env-file
audit --json` in client and server, and `npm audit --json` in client.

Three independent production and development startup/navigation/shutdown smoke
runs passed, including production negative execution checks. The separate suite
passed all five startup-refusal cases. Native auth/accessibility passed 15
scenario groups. The font browser passed 52 cases and all 52 prior typography
comparisons passed. The v5-to-v6 worker test preserved both tabs and the cold
offline drafts, verified matching CSP and continued account isolation, and
independently decoded recovered edits in PostgreSQL after sign-in. Office passed
eight checkpoints under each locked graph. The vendored distribution check
observed the expected browser chunk and a local pipe, with no remote debugging
port. Final TypeScript and lint checks passed after the targeted test additions.

## Font preload decision

Phase 04C historically moved initial preload payload from 73,672 to 285,684 bytes.
Phase 04D compared the current two hints with removing only the Sora hint in a
local response fixture. Each variant ran five cold pages at 390 Ã— 844 with 150 ms
latency, 200,000 bytes/s download and 93,750 bytes/s upload. The same build and
font bytes were served in both variants. The page route was intercepted in both
arms to control the response hints. It does not model remote server timing.

| Cold median | Both preloads | Inter hint only |
| --- | --- | --- |
| Font resource transfer bytes, including headers | 286,284 | 286,284 |
| Font completion sample | 5,776 ms | 5,768 ms |
| FCP / observed LCP | 964 / 964 ms | 940 / 940 ms |
| CLS | 0 | 0 |

Both variants still load both fonts. The small timing differences in five
pairs do not support changing the preload behavior. An un-intercepted warm
reload recorded two font entries with zero transfer bytes and 72.8 ms font
completion. The separate worker suite verifies offline font availability. Keep
the current font inputs and preload behavior. This phase did not compare a
licensed subset or repeat the earlier external-font baseline under throttling.
[Raw font measurements](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04d-evidence/font-preload.json).

## Failed attempts and retries

The first test cluster startup hit an occupied port at 4709. The existing listener
was left alone and the task cluster started on 4719. The first full verification
was interrupted during its development stock browser lane. Its completed command
output and partial browser artifacts remain under the ignored evidence directory.
The restart is a new full run. The first evidence aggregation stopped on a
non-latency micro case with no raw ACK samples. The corrected reader filters those
cases before summarizing latency.
The focused ticket ownership test initially installed IndexedDB on the simulated
window only. It failed when the Node global was used. Explicitly installing the
fixture's `IDBFactory` on the global resolved the setup failure. The actual
HTTP-and-session test then passed, including exactly one expiry event for the
active request and none for the retired request.
The initial font preload fixture counted only HTML tags. The current Next build
delivers both font hints in the HTTP `Link` header. The corrected fixture measured
the removed header hint and passed all ten cold captures and the warm reload.
The first fresh restricted Bun build compiled both passes and emitted both fonts,
then failed the existing coverage guard. Both inventories had 71 unique hashes,
with 20 unexpected final Flight script entries over ten canonical HTML files.
The npm restricted build passed. The isolated diagnostic preserved the failed
metadata and classified the mismatching entries. The precise cause of the
inter-pass variation was not established. The startup guard and script policy
were left in force. The first diagnostic scan reached npm while it was still
compiling and failed on a missing generated directory. It completed afterward.

The fresh-output Bun retry passed in 55.961 s without any relaxation of the
coverage guard. Both successful restricted builds emitted the same two fonts
with their expected hashes and zero external proxy requests. The existing denial
harness blocks HTTP(S) proxy and inherited Node transports. OS-wide isolation
remains outside its proof. The first-pass divergence remains evidence of an
intermittent build consistency problem and a release verification condition.

## Cleanup and local checkpoint

The task cluster contained only `postgres`, `template0` and `template1` before
shutdown. The verified Phase 04D data directory was stopped with `pg_ctl -m fast -w`.
Final process and listener checks show no matching test processes and no listeners
on ports 4630, 4631, 4650, 4651, 4669, 4691 and 4719. See
[cleanup evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04d-evidence/cleanup.json).

The [verification manifest](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04d-evidence/verification.json) records command
statuses, first-attempt outcomes and stock timing. The [supplemental record](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04d-evidence/supplemental.json)
keeps the restricted-build failure alongside its successful retry. The patch is
saved at `.cache/phase04d/phase04d.patch`. The checkpoint uses staged whitespace
and credential-pattern checks, protected font/license and manifest/lock comparisons,
forward and reverse patch checks and an isolated-index tree reconstruction. The
ignored checkpoint record contains the local commit and patch digest.

## Release conditions

See [the consolidated register](RELEASE-BLOCKERS.md) for ownership, practical impact,
verification and triggers. AUD-003 stays provisional. AUD-004, AUD-005, AUD-011 and
AUD-014 retain their partial dispositions. Hosted CSP artifact capture and response
delivery, hosted authentication/WebSocket behavior, vendored runtime exposure and
operator-side identity, contact and legal actions remain release conditions.
