# Phase 04A â€” Performance, database and collaboration scalability

Dates: 2â€“3 December 2026 (Asia/Calcutta). Scope: AUD-012 and AUD-013 only. All workloads use synthetic
accounts and disposable local PostgreSQL databases. No production Neon connection,
Vercel/Render load test, remote Git write, tag, deployment or paid service is involved.

## Repository and evidence provenance

Starting branch: `fix/coherence-audit-remediation`. Starting HEAD:
`5faccd6b0eae87e2847c5e4c5ce7244020275bad`; implementation predecessor:
`5a6bdcd708398312d1c1b5cb349cfa6d2abd584a`. The working tree was clean. Local main
and origin/main were both `3c55640dd6480206bf866e9242df34bb58b13d87`.
The initial inventory hashes all 481 tracked files. Prior Phase 01â€“03D reports and
evidence are preserved, as are all dependency locks. Only phase-specific source,
tests and current collaboration/authentication/testing documentation are changed.

Raw logs, runtime database files, generated builds and detailed diagnostics remain
ignored under `.cache/phase04a` and `.cache/test-output`. Selected sanitized results
live in `phase-04a-evidence`. Synthetic document text, account identifiers, credentials,
tickets and SQL text are not part of the aggregate performance metrics. The local
phase patch is `.cache/phase04a/phase04a.patch`; integrity and final Git checks are
recorded separately below. The commit is a local checkpoint, not release approval.

## Architecture and original findings

AUD-012 originally identified potentially overlapping timer-driven authorization
reads, one document lookup per room and role/user lookups per socket. Phase 02C
already added a single shared promise, an independent connection expiry timer,
message/send freshness checks and a 10-second fail-closed sweep budget. Overlap
was therefore absent at this phase's starting HEAD. A deliberately blocked read
reproduced a remaining defect: the shared promise stayed occupied indefinitely,
and admission stayed unavailable without an explicit retirement/recovery action.

One Bun instance owns PostgreSQL collaboration through the existing independent
advisory-lock session. The main pool defaults to 10 connections, a 15-second
connection wait and 30-second idle timeout. The ownership pool has one connection
and its existing 15-second query timeout. Rooms coalesce loading, each own a Y.Doc,
and dispose after 30 seconds without document sockets. Failed disposal persistence
retains the room and retries after 5 seconds; post-await checks protect a rejoined
or newly dirty room. Failed writes keep dirty state. Native PGlite remains the
embedded development/test option; it has no interruptible per-query execution API.

Authorization before upgrade and after asynchronous room load checks identity,
verified JWT deadline/generation, role and deletion. Admission has fresh checks,
bounded buffered frames and synchronous invalidation. Global generation rotation
invalidates tickets and pending/live sockets; immediate role notifications carry
revision fences. Workspace presence is a separate authenticated in-memory lease
mechanism. The periodic sweep is a fallback for external changes, not the JWT clock.

AUD-013 concerns complete-state encoding/persistence and one-message initial sync.
Incremental Yjs updates broadcast to authorized room recipients; the saver waits
800 ms, snapshots the latest revision, extracts searchable text and writes one row.
The client requests revision-specific ACKs after 150 ms. Fences resolve only after
the appropriate serial write. An old ACK cannot clear a newer local revision;
failed/rejected writes cannot succeed through ACK. Heartbeats are 15 seconds and
server transport idle timeout is 60 seconds. Awareness keeps its existing identity,
schema and rate controls. Code format 2 uses immutable file identity and shared path
metadata. Snapshot restoration creates a new CRDT update; it does not rewind clocks.
Account-scoped IndexedDB hydration precedes connecting. Provider/editor disposal
removes subscriptions, Awareness, sockets, timers and bindings; CodeMirror destroys
its view and undo manager. Existing export/media code revokes owned object URLs.
Calling destruction did not establish collectibility: an additional same-page heap
probe subsequently found retained destroyed providers/Y.Docs through render-scope
callback chains. That demonstrated lifecycle defect and its production-build fix
are recorded with the memory results below.

## Baseline design and measurement method

The baseline harness was created and run three times before application changes.
Each run used a fresh database and five samples per workload. The representative
matrix is 1 collaborator/10 KiB, 2/100 KiB, 5/500 KiB, 10/1 MiB, 10/5 MiB and
20/100 KiB. Sizes are encoded Yjs targets with small recorded framing/metadata
differences. A separate sheet projection matrix has 1,000, 5,000 and 20,000 cells.
The original baseline took 36.309, 35.923 and 36.041 seconds, with all nine workload
cases passing in each repetition. It already proved independent expiry, single
flight and correct full-state persistence; those are not new performance claims.

The micro harness invokes real server functions with in-process socket recipients
and real PostgreSQL. It measures synchronous recipient observation, processing,
independent encoding/projection, sweep duration, database calls, writes/bytes and
revision fences. It excludes network and browser rendering. Its process RSS includes
all synthetic client Y.Docs. The fence measurement excludes client ACK scheduling.
All final clients' vectors match and independently decoded SQL XML equals the room.
This is a bounded burst/flush benchmark, not an unconstrained throughput test.

An isolated replay of starting-HEAD server source uses the same locked dependency
installation and final harness instrumentation. It provides raw samples for pooled
quantiles and the controlled-delay comparison; original pre-change runs are retained
alongside it. The deterministic 25 ms read wait is an application-visible response
shim, not a database server/network emulator. It matches authorization SQL with or
without the new comment marker. A separate `pg_sleep(2)` probe checks a real 50 ms
PostgreSQL execution deadline, pool recovery, restored session settings and absence
of a lingering active slow query. Unbounded read simulation bypasses the driver to
exercise the separate total-budget fallback.

Protocol tests use real WebSockets and the real SyncProvider, with 20 clients at
100 KiB, 10 at 5 MiB and 10 at 100 KiB with a 25 ms outbound send shim. They include
five bursts per case, independent SQL visibility/decode probes, ACKs, message/byte
counts and resource cleanup. Admin visibility probes are excluded from application
query counts and reported separately. They do not establish twenty-browser support.

The sustained lane uses ten isolated authenticated Chromium contexts and the real
production Next app, Bun server and local PostgreSQL. A roughly 100 KiB rich document
receives ten concurrent atomic marker inserts per nominal five-second cycle, plus
presence and lifecycle operations. Schema-valid text/hard-break nodes avoid the
earlier artificial LF/native-input fixture problem. It checks recipient observation,
durable status, independently decoded SQL each cycle and exact final browser model/
clock equality. It samples server memory/pool/fences/sweeps/event-loop maximum and
Chromium heap indicators. SQL visibility is an upper bound determined by probe
completion; browser timings also include Playwright polling/rendering. Small sample
tails are descriptive: p99 over 15 samples is essentially the largest observation.

## Changes and security failure policy

Authorization reads now group unique account/document pairs in chunks of 128,
including duplicate tabs. One SELECT joins owner/membership, deletion and generation.
There is no cross-sweep authorization cache. Iteration retains the established room
socket sets. Freshness and role-notification revisions are checked again after await.
The existing one-promise guard coalesces scheduled requests and reports aggregate
sweep/query/coalescing/failure/overrun counts, with no public endpoint or identifiers.

Each PostgreSQL batch checks out a connection and performs BEGIN, SET LOCAL
statement_timeout=5000ms, SELECT with a 5000ms client deadline, COMMIT. A transaction
keeps the same backend under transaction pooling and automatically restores settings.
Any failure destroys the connection/transaction. Four wire SQL statements are counted
per successful read; only one is an authorization SELECT. The 10-second total sweep
budget includes pool waiting and all chunks. Failed batches close with 1011. Overrun
closes all document sockets, refuses new admission and explicitly requests normal
instance retirement. No second query starts alongside an unresolved sweep. The
existing 25-second drain retains ownership and bounds an unresponsive operation;
a process manager/operator must restart the stopped instance. PGlite relies on this
retirement fallback. Natural JWT expiry remains independent and closes with 4401.

The expected external-revocation bound remains 30+10=40 seconds with a responsive
event loop at default scheduling; immediate notifications remain faster. A failed
query disables affected clients earlier. Previously accepted work may complete;
already queued bytes and offline cached data cannot be recalled. No serializable
authorization guarantee with every concurrent external mutation is claimed.

Sheet preview assembly now keeps a numeric accumulated length rather than joining
the growing array for every cell. Complete counts, ordering and old truncation
semantics are preserved. Saver snapshot exceptions now use the same fence rejection,
dirty retention and retry path as database write exceptions. No debounce, ACK delay,
batch durability, storage format or ownership rule was relaxed.

A shared constant defines 16 MiB synchronization messages. Server input rejects
over-limit messages before decoding or ACK handling; protected sends check size.
The provider stops an over-limit send before transmission and treats close 1009 as
an explicit size stop. It retains the local Y.Doc/draft, stops automatic reconnects,
shows an export/recovery message and permits only an explicit preflighted retry.
The existing export remains available. Save messaging no longer promises automatic
online recovery for size failures. Authentication/format gates remain independent.

## Failure-condition coverage

| Required condition | Evidence method |
| --- | --- |
| Normal sweep; multiple users/rooms/tabs | Real DB fixtures, unique-pair batch assertions and the measured matrix |
| Response slower than schedule; repeated schedules | Gated read, 20 coalesced calls, same promise and maximum one raw read |
| Query timeout | Real PostgreSQL sleep/deadline/recovery probe, plus failure-path assertions |
| Temporary disconnect and recovery | Injected rejection and physically terminated authorization connection fail closed; replacement connection/admission/sweep recover |
| Logout/rotation during sweep | Delayed stale rows, central invalidation and rejected protected mutation; existing real session-browser cases |
| Natural expiry during delay | Independent 150 ms expiry test and blocked 10.5-second probe; real browser expiry |
| Membership revocation/deletion | External SQL changes close on next sweep; immediate notification regressions preserved |
| Editor downgrade during sweep | Revision fence preserves viewer role and rejects protected mutation |
| Closed socket during checks | Post-await freshness skips it; protected update cannot change shared state |
| Shutdown during checks | Tracked gated sweep drains accepted edits after release; real backend handover/shutdown regressions remain |

The unit fixture injects a query error; the additional standalone probe physically
terminates one authorization connection in its isolated database. A whole PostgreSQL
service outage/failover is not newly attested. The full suite
also retains post-expiry rejection, accepted pre-expiry persistence, stale ACK,
failed/zero-row writes, offline merge, format 2/legacy recovery and handover coverage.

## Size envelope and architectural disposition

The enforced 16 MiB bound is a message limit, not a document capacity promise.
Initial full state must fit one frame. The client has a conservative 16-byte framing
margin for manual retry. Deferred input work remains bounded to 4,096 frames/32 MiB;
browser/Bun backpressure remains 16 MiB. Media defaults remain 25 MiB/file,
250 MiB/document and 200 MiB in-flight reservations, separately from Yjs state;
JSON HTTP bodies default to 1 MiB. No persistence bytea quota or new document-size
admission cap was introduced. Many small valid edits can grow the full CRDT beyond
one-frame capacity. Local text deletion may not immediately remove every CRDT byte.

The measured browser and protocol envelopes are reported separately below. They
are local observations, not production guarantees. Avoid operating near the frame
ceiling. Export recovery data before reducing/splitting an oversized workspace;
preserve IndexedDB and the server snapshot. A server state that cannot fit initial
sync needs an authorized recovery/export or future chunked protocol, not repeated
automatic retries. The earlier potential false oversized ACK is classified only
to the extent established by the actual boundary probes below; absence of a baseline
reproduction is not recast as a demonstrated historical bug.

No new persistence architecture is introduced. Chunking requires versioned bounded
assembly and compatibility/reconnect handling. An update log requires migration,
durable revision ordering, replay, retention and compaction/recovery tools. Separate
preview processing needs revision fencing; compaction must preserve offline merges.
Horizontal scaling needs routed/fenced room ownership, shared invalidation/presence
and handover; a new queue/Redis alone is insufficient. Full-state batching remains
appropriate for the measured local envelope while these limits stay explicit.

## Measurement and verification results

### Environment and reproducibility

Windows 11 Home Single Language 10.0.26300; AMD Ryzen 7 7445HS, 6 cores/12 logical processors; 15.3 GiB physical RAM, about 5.2 GiB free at initial inventory. Bun 1.4.4, Node 26.13.1, npm 11.20.0, PostgreSQL 18.6; browser Chrome 158.0.8127.89. PostgreSQL uses loopback 4649, ordinary durable fsync/synchronous_commit settings and default local shared buffers; complete settings are in [environment evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04a-evidence/environment.json). The added browser tests use the production frontend; the original stock browser regression keeps its existing development frontend. No CPU pinning, forced GC in latency workloads or network emulation was used.

### Comparable before/after measurements

All latency values below are milliseconds, pooled across three fresh repetitions Ã— five samples = 15 per workload. p95/p99 at this small sample size equal the largest sample under the declared rank method. Resources/counts are per repetition (five bursts); RSS is the median of three process observations and includes fake client fixtures. All 72 room workloads across the four comparable groups converged and matched independent SQL decoding (six cases Ã— three repetitions Ã— two variants Ã— two delay conditions = 72 room workloads). Raw samples, every run and all initial/intermediate data remain in [benchmark data](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04a-evidence/benchmarks.json); [aggregates](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04a-evidence/comparison.json) specify the calculations.

| Clients / target size | Sweep median before â†’ after | Sweep p95 before â†’ after | Fence median before â†’ after | Fence p95 before â†’ after |
| --- | --- | --- | --- | --- |
| 1 / 10 KiB | 1.52 â†’ 1.74 | 2.14 â†’ 5.69 | 803.46 â†’ 803.74 | 808.76 â†’ 804.85 |
| 2 / 100 KiB | 2.13 â†’ 1.88 | 5.25 â†’ 5.50 | 805.49 â†’ 805.59 | 836.02 â†’ 832.84 |
| 5 / 500 KiB | 4.20 â†’ 1.80 | 7.32 â†’ 5.29 | 810.89 â†’ 812.52 | 875.56 â†’ 845.30 |
| 10 / 1 MiB | 6.44 â†’ 1.69 | 9.13 â†’ 5.79 | 815.99 â†’ 819.15 | 834.17 â†’ 843.37 |
| 10 / 5 MiB | 5.86 â†’ 1.67 | 9.41 â†’ 6.00 | 876.08 â†’ 885.76 | 892.74 â†’ 919.35 |
| 20 / 100 KiB | 9.72 â†’ 1.51 | 14.11 â†’ 3.57 | 805.06 â†’ 805.25 | 807.09 â†’ 807.15 |

| Clients / size | DB calls before â†’ after | Wire SQL before â†’ after | Writes before â†’ after | RSS MiB before â†’ after | Burst/fence edits/s before â†’ after | Converged / SQL equal |
| --- | --- | --- | --- | --- | --- | --- |
| 1 / 10 KiB | 21 â†’ 11 | 21 â†’ 26 | 5 â†’ 5 | 46.5 â†’ 46.0 | 1.24 â†’ 1.24 | Yes / Yes |
| 2 / 100 KiB | 37 â†’ 12 | 37 â†’ 27 | 5 â†’ 5 | 54.0 â†’ 52.3 | 2.48 â†’ 2.47 | Yes / Yes |
| 5 / 500 KiB | 85 â†’ 15 | 85 â†’ 30 | 5 â†’ 5 | 71.0 â†’ 69.3 | 6.10 â†’ 6.11 | Yes / Yes |
| 10 / 1 MiB | 165 â†’ 20 | 165 â†’ 35 | 5 â†’ 5 | 96.3 â†’ 90.9 | 12.23 â†’ 12.15 | Yes / Yes |
| 10 / 5 MiB | 165 â†’ 20 | 165 â†’ 35 | 5 â†’ 5 | 215.6 â†’ 202.7 | 11.39 â†’ 11.28 | Yes / Yes |
| 20 / 100 KiB | 325 â†’ 30 | 325 â†’ 45 | 5 â†’ 5 | 148.3 â†’ 149.0 | 24.83 â†’ 24.83 | Yes / Yes |

For ten distinct users in one room, authorization SELECTs fall from **30 to 1 per sweep** (96.7%); including BEGIN/SET LOCAL/COMMIT, wire SQL falls from 30 to 4 (86.7%). Five measured bursts use **165 â†’ 20 application calls, 165 â†’ 35 wire statements**, with the same five full-state writes. For twenty users the corresponding totals are 325 â†’ 30 calls and 325 â†’ 45 statements. Duplicate account/document tabs share the read. These totals exclude fixture creation/admission and independent final SQL probes. Activity writes are included in the measured window.

Single-client overhead regresses: 21 â†’ 26 wire statements, sweep median 1.52 â†’ 1.74 ms and p95 2.14 â†’ 5.69 ms. The transaction/deadline cost is retained for bounded failure behavior. Ten-client/5 MiB fence median is 876.08 â†’ 885.76 ms (+1.1%) and p95 892.74 â†’ 919.35 ms (+3.0%); throughput falls slightly. Full-state rich-document saving was not made faster. Memory ranges vary widely with GC (especially after the 5 MiB fixture), so median RSS differences are not presented as leak fixes.

With the identical 25 ms read shim, sweep medians are:

| Clients / size | Before | After | p95 before â†’ after |
| --- | --- | --- | --- |
| 1 / 10 KiB | 81.27 | 28.57 | 82.26 â†’ 31.36 |
| 2 / 100 KiB | 161.26 | 27.79 | 164.93 â†’ 35.14 |
| 5 / 500 KiB | 401.08 | 28.14 | 405.24 â†’ 31.90 |
| 10 / 1 MiB | 797.78 | 28.01 | 808.79 â†’ 32.06 |
| 10 / 5 MiB | 799.17 | 27.91 | 808.88 â†’ 30.68 |
| 20 / 100 KiB | 1595.93 | 27.76 | 1604.44 â†’ 30.93 |

### Persistence and preview cost

| Sheet cells | Baseline median / p95 | Final median / p95 | Median reduction | Output hash equal |
| --- | --- | --- | --- | --- |
| 1000 | 25.82 / 29.06 | 0.64 / 3.34 | 97.51% | Yes |
| 5000 | 509.93 / 576.94 | 2.79 / 5.01 | 99.45% | Yes |
| 20000 | 3239.37 / 3336.48 | 7.99 / 16.17 | 99.75% | Yes |

The original pre-change first run measured 15.37/287.35/1,731.53 ms sheet medians; the later baseline replay was materially slower (25.82/509.93/3,239.37 ms). The cause of that run-to-run variation was not isolated. Both complete sets remain available; percentages above use only the paired identical instrumentation. The repeated-join bottleneck is large in both baselines and the exact preview hashes remain equal.

At approximately 5 MiB, final independent encoding median/p95 is 3.36/6.47 ms; rich preview is 0.85/2.72 ms. Each repetition still writes about 25.0 MiB across five full snapshots. The 800 ms batch plus database write dominates the fence measurement. No redundant per-client serialization was found to remove; the saver already coalesced those fences. General persistence calls retain their existing timeout/retry policy.

### Real-wire protocol and boundary checks

Five bursts per case; values are p50 / p95 / p99 milliseconds. Rates divide edits by summed measured ACK windows and exclude initial setup and off-window cleanup; they are not maximum sustained throughput. Wire counts include initial handshake and measured bursts. SQL windows start after initial admission settles; independent visibility probes are separately counted. No whole-case percentage speedup is calculated against the in-process micro harness.

| Clients / state / send shim | Observation | Durable ACK | SQL visibility upper bound | Edits/s | DB calls / writes | Received bytes | Reconnect attempts |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 20 / 0.1 MiB / 0 ms | 60.02 / 65.16 / 65.16 | 838.01 / 843.46 / 843.46 | 838.02 / 842.00 / 842.00 | 23.83 | 25 / 5 | 2591771 | 20 initial, 0 retries |
| 10 / 5.0 MiB / 0 ms | 42.90 / 45.60 / 45.60 | 963.19 / 979.73 / 979.73 | 978.19 / 1056.84 / 1056.84 | 10.54 | 15 / 5 | 52563976 | 10 initial, 0 retries |
| 10 / 0.1 MiB / 25 ms | 62.18 / 64.78 / 64.78 | 868.18 / 875.22 / 875.22 | 843.20 / 870.53 / 870.53 | 11.51 | 15 / 5 | 1159420 | 10 initial, 0 retries |

All protocol models converged and matched independent SQL decoding. The final counters show no unexpected closes during measured work; normal requested cleanup is excluded. Twenty clients are protocol clients, not twenty rendered browsers. Initial transfers dominate the 5 MiB received-byte count. Full-state SQL decoding/probing itself costs time: SQL visibility probe completion can occur after the ACK observation. It is not a direct PostgreSQL commit timestamp. The 35-second cleanup finished with zero rooms, document sockets and pending fences. No 1013/backpressure-close signal occurred in the measured protocol cases; a new exhaustive slow-recipient stress test was not added. Existing heartbeat/backpressure regressions remain.

The raw 16 MiB+1-byte message followed by an ACK request closed with **1009**, produced **no successful ACK** and left the persisted binary state unchanged. A stored state over the outgoing frame cap produced the explicit oversized state, retained the local recovery draft/pending flag and made exactly one connection attempt (no reconnect loop). Provider unit checks additionally stop an over-limit local send before transmission and allow explicit retry after reduction. Thus the current tested safeguards reject these cases without false Synced. A historical false-ACK failure at the starting HEAD was not reproduced over the wire; this work does not claim otherwise. No arbitrary 16 MiB document-capacity guarantee is inferred.

### Sustained ten-browser verification

The final source completed the 900-second active budget: **168 ten-author cycles**, **1719 expected markers**, **938.163 seconds** including the final 35-second disposal wait (startup excluded). The final encoded rich document is **146520 bytes**. All ten browser model strings and Yjs clock vectors agreed; independently decoded PostgreSQL content matched exactly and contained every expected marker. No uncaught application errors were reported.

| Browser-cycle measurement | Samples | p50 | p95 | p99 | Maximum |
| --- | --- | --- | --- | --- | --- |
| recipient | 168 | 1146.00 | 1570.00 | 1760.00 | 1848.00 |
| ack | 168 | 1318.00 | 1731.00 | 1868.00 | 2034.00 |
| sql | 168 | 1327.00 | 1748.00 | 1887.00 | 2060.00 |

These end-to-end figures include ten real editor operations, browser scheduling and automation polling. They are not pure network/server latency. Lifecycle assertions included account logout/login, short-JWT expiry with rejected remote edits and retained local draft, explicit reauthentication/IndexedDB recovery, forced-offline edits, presence changes, repeated creation/opening/switching/closing, code-file renames, snapshots, abrupt backend restart after acknowledged writes and ten downtime drafts. The full checkpoint list is in [soak evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04a-evidence/browser-soak.json). Awareness identity/schema/rate enforcement is separately exercised by the full production security-browser command.

The earlier completed 15-minute run before the additional lifecycle fix also retained all 1,679 markers across 164 cycles; it is preserved as [pre-lifecycle soak evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04a-evidence/browser-soak-before-lifecycle.json), not substituted for the final source run. The first preliminary soak was intentionally stopped at 33 cycles before the database deadline implementation was finalized.

### Memory, pools and cleanup

Server epochs are separated at the intentional restart. Values below are measured ranges, not hard bounds. Browser heap totals are unforced Chromium indicators across ten pages; Bun heap numbers are runtime indicators, not retained-object proofs.

| Epoch | Snapshots | Server RSS MiB | Server heap MiB | Ten-page JS heap MiB | Largest event-loop delay ms | Largest sampled pool wait |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 10 | 61.5â€“69.8 | 6.8â€“11.1 | 142.5â€“218.0 | 694.04 | 0 |
| 2 | 19 | 36.2â€“68.6 | 5.3â€“12.9 | 155.3â€“296.7 | 1046.89 | 0 |

The maximum observed event-loop delays include startup, instrumentation and lifecycle operations. Their precise cause was not isolated; they remain latency limitations rather than evidence of a memory leak. Pool snapshots can miss transient waits. `maxActiveQueries` counts application operations, including pool waiters, and must not be read as simultaneous PostgreSQL executions beyond the configured pool. Counter totals before the restart are lower bounds because the last snapshot precedes it; do not sum them into an exact whole-soak query total. Periodic authorization queries remain one per nonempty batch, with no failed sweep/overrun in the sustained run.

Final cleanup reports **0 rooms, 0 document sockets, 0 fences, 0 dirty rooms**, with 0 pool waiters. Server RSS after disposal is 40.0 MiB. A restart/allocator RSS drop is not classified as a leak fix. IndexedDB destruction and code/rich editor cleanup paths were inspected; this phase did not perform a complete heap-dominator audit of every Blob URL or editor type.

A separate forced-GC diagnostic used ten contexts, a fixed 100,000-character main document and ten rounds of same-page switch-away/switch-back. The first valid diagnostic retained **all 200 destroyed providers and all 200 destroyed Y.Docs** while the editor objects were collectible. Heap retaining paths traversed provider options and activity callbacks into previous render scopes. Production optimization inlined early factory refactors back into the render scope, so those attempts still failed. A preserved module-initialized factory identity plus stable current-provider activity callbacks breaks the growing chain.

The final bounded-retirement probe remembers 200 instances of each type. **10 destroyed providers and 10 destroyed Y.Docs remain reachable** (one prior core per context), with zero retired editors. Thus 190/200 prior provider/doc instances are collectible after twenty switches per context; no growing prior-core chain remains in this ten-round run. Every retained prior core is confirmed destroyed. This is deliberately **not** a zero-retention claim. The original strict-zero probes remain failed diagnostic evidence, not hidden passes. The permanent regression asserts the measured bounded/destroyed policy and would still fail against the original growing chain. Earlier-phase assertions are unchanged.

| Forced-GC round | Ten-page heap MiB | DOM-node indicator | Event listeners | Retained destroyed docs |
| --- | --- | --- | --- | --- |
| 0 | 98.3 | 15943 | 5531 | 0 |
| 1 | 104.4 | 15953 | 5540 | 10 |
| 5 | 113.2 | 15993 | 5540 | 10 |
| 10 | 122.4 | 16083 | 5540 | 10 |

Overall browser heap still drifts across this churn fixture, even after forced GC. The remaining UI/native/cache growth has not been fully attributed or eliminated. Stable listener counts and bounded retired collaboration objects do not establish a leak-free whole application. This limitation remains explicit under AUD-013; production memory limits and long-term behavior require further investigation. Raw heap snapshots remain ignored; [sanitized memory evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04a-evidence/browser-memory.json) and [failed diagnostics/retainer paths](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04a-evidence/memory-diagnostics.json) retain the measured facts.

### Database failure probes

The real 2-second SQL sleep was interrupted by a 50 ms deadline in 56.37 ms; the healthy next read succeeded, no matching slow SQL remained active after the deadline, and the session setting returned to the isolated default of 0. A deliberately non-cooperative read (bypassing the driver) remained single-flight after 10.5 seconds. The baseline requested no retirement; the final source requests authorization-timeout retirement. The real backend probe separately confirmed 4401 expiry 6 ms after its deadline, 1011 fail-closed closure, HTTP 503, one raw authorization query despite repeated 100 ms schedule ticks, bounded exit with code 1 after the 25-second drain limit, and healthy restart on the same disposable database. The expected fail-closed exit is a passed probe, not a successful save claim.

The additional physical-disconnect probe terminated exactly one active authorization backend in its own disposable database. Both affected sockets closed 1011 in 10.38 ms; fresh admission and a subsequent sweep recovered using a replacement connection. No other database/service was stopped. Whole PostgreSQL service failover and production pooler behavior are not attested.

### Complete verification and dependency scans

| Full attempt | Passed commands | Failed commands | Unexecuted | Disposition |
| --- | --- | --- | --- | --- |
| 1 | 22 | 2 | 0 | Room traversal regression corrected |
| 2 | 23 | 1 | 0 | Driver type declaration mismatch corrected |
| 3 | 24 | 0 | 0 | 24/24 before extra lifecycle fix |
| 4 | 24 | 0 | 0 | Final lifecycle source: 24/24 |

The final 24-command workflow passed on the lifecycle-fixed source. Embedded backend: **288 passed, 11 intentionally skipped PostgreSQL-only entries, 0 failed**. Real PostgreSQL backend: **298 passed, 0 skipped, 0 failed**. All types, production build, lint, twelve client suite commands and six real-browser commands passed; the JSON preserves exact counts where programs enumerate them and does not invent assertion totals for other programs. Fresh databases were dropped by the controller. The infrastructure suite deliberately launches failed child fixtures; all four outer tests passed, and those expected nested failure markers are not hidden phase regressions.

Exact workflow: `node scripts/verify.mjs full` at the repository root with explicit loopback `PG_TEST_URL`. Its 24 planned commands and every exit/timing/skip are in [verification evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04a-evidence/verification.json). Additional focused checks included `bun --no-env-file test test/performance-regression.test.ts test/session-expiry.test.ts test/saver.test.ts --timeout 20000` (38 passed, 148 expects), `ws-auth.test.ts` (18 passed, 73 expects), standalone native deadline/disconnect/retirement/stall probes, 12 comparable micro repetitions, final real-wire cases, a fresh 15-minute soak and the bounded-retirement probe.

Dependency checks were rerun after the final soak: `bun --no-env-file audit --json` in client/server, and `npm audit --json` in client (using the installed npm CLI through Node on Windows). **All three completed successfully with zero managed-graph findings.** Manifests/locks are unchanged. Vendored UUID/ws and existing CSP limitations remain; these scans do not approve security exceptions.

### Failed, interrupted and unexecuted work

The report retains every full attempt. Initial new tests had 13 passes/one failure because the fixture assumed a 50,000-character cap instead of the existing 200,000 cap; the test was corrected without changing application limits. An initial fake-socket cast type error was corrected. Full attempt 1 had three failed assertions in each backend lane after the first batching change used a different socket inventory; the established room traversal was restored without weakening assertions. Full attempt 2 had a pg query_timeout typing mismatch; it was fixed and independently type-checked, then complete workflows were rerun.

A standalone socket test attempted under restricted local access failed backend readiness and passed when rerun with local socket access. The baseline dependency junction initially lacked filesystem permission and succeeded on retry; one source-copy helper was invoked from the wrong working directory before correction. Several read-only inspections used stale names/paths; no successful test result is inferred from those calls. Intermediate final micro timings overlapped the first full workflow and are excluded from final timing claims. The final comparison lanes were sequential.

The preliminary browser soak was intentionally stopped at 192.87 seconds/33 cycles to finish the database deadline implementation; its owned process tree was stopped and its database dropped. The first completed 15-minute soak preceded discovery of the lifecycle retention; the final source was retested separately. The additional retirement probe first found the owned local PostgreSQL cluster unavailable after the chat/session interruption; only that cluster was restarted, then the probe passed.

Memory diagnostics had two title-fixture timeouts before they correctly resolved the sharedText schema. Subsequent strict-zero probes exposed the growing retained-session chain. Early factory refactors, including a version moved across a module boundary, were inlined by production optimization; a frozen module factory still left an activity-callback chain. Stable current-session activity callbacks removed the growing chain. Strict-zero collection still failed with one destroyed prior core per context, including after ordinary presence pulses. Those failed diagnostics remain recorded; the final bounded-retirement criterion and remaining heap drift are explicitly documented above. No old test was relaxed.

The first staged diff check flagged one extra blank line at the end of the new session-binding module. It was removed and the phase-specific check rerun. Earlier inherited whitespace findings remain preserved in the prior reports; no broad formatting rewrite was performed.

Unexecuted scope: production/hosted CI or load, other OS/hardware, 20 real-browser sustained load, long-duration 5 MiB browser editing, exact production network emulation, unlimited/million-cell workbooks, aggregate document-cap enforcement, chunked initial sync, update-log persistence, distributed ownership, physical PostgreSQL service failover and a complete whole-UI leak attribution. These are not silently counted as passing. There are no unexecuted commands in the final 24-command workflow.

### Supported local envelope and disposition

Use the sustained rich-document observation (roughly 100â€“150 KiB encoded through growth, ten real browsers, ten-author bursts per nominal five seconds for 15 minutes) as the conservative measured browser envelope. It is not a hard product quota or production capacity guarantee. Server-function and real-wire tests additionally cover ten collaborators near 5 MiB for five bursts, and exploratory twenty protocol clients near 100 KiB. They do not establish ten 5 MiB rendered browsers or twenty-user browser support. Keep headroom below the one-frame ceiling and retain exports/drafts through recovery.

**AUD-012: resolved locally within the measured failure policy.** Single-flight was already present; batching reduces redundant reads, native SQL/client deadlines bound normal queries, explicit retirement handles a non-cooperative read, expiry remains independent and recovery is verified. Production deployment/supervision remains unverified.

**AUD-013: partially resolved; documented design and lifecycle limitations remain.** Sheet preview cost, snapshot-failure fence cleanup, size-stop accuracy and bounded prior-core retention improve with evidence. Full-state write/initial-transfer cost and fan-out remain, aggregate state can exceed frame capacity, one destroyed prior core remains per browser context, and whole-browser heap drift is not fully attributed. A universal leak-free or unbounded-size acceptance is not met. This is a tested local remediation checkpoint, not a release-ready capacity certification.

### Local checkpoint integrity

Previous reports/evidence and dependency locks retain their baseline hashes. The complete phase diff is reviewed for generated database files and credentials before staging explicit paths. The binary phase patch is saved under `.cache/phase04a/phase04a.patch`; forward/reverse checks and an isolated-index tree round trip verify it. The final local commit, patch hash and clean Git status are recorded in ignored `.cache/phase04a/checkpoint.json` and the completion response. Local main/origin-main remain at the original SHA. No push, tag or deployment is performed.


## Deployment implications and preserved limitations

Deploy the backend protections before the matching client size-recovery UI. No schema
migration or new service is needed. Retain the single-instance lock/session connection,
existing shutdown and server-first code-format deployment rules. A total-budget
retirement requires restart by existing hosting supervision or an operator. Keep
database state and account-scoped drafts through recovery; do not clear local stores
or revert the code identity/storage/authentication protections as a workaround.

AUD-001/002/006/007 retain their earlier locally resolved scopes. AUD-003 remains
provisional, AUD-004 partial (vendored UUID/ws limitations), AUD-005 partial (inline
CSP permissions), and AUD-008 partial (unexplained proxy/automation transport causes).
AUD-009/010/011/014 are not remediated here. No security exception or production
release approval is granted. Managed-graph audit results do not certify vendored
bundles. Hosted CI, other hardware/OSs, production settings and production tail
latency are not attested. Phase 04B is not begun.
