# SC-06D.1 performance and storage remediation

## Final capacity qualification

**Final verdict — PASS for the bounded local operating envelope. SC-06D.1 is closed.** With a prebuilt compiler, a 0.0996-core authority and a 512 MiB process commit limit, five writers in each of two active rooms sustained approximately **one combined edit per second** on grown documents. They added 218 edits in 220 seconds to 537 previously verified edits. Both windows drained before cutoff. On younger histories the same writer count sustained 1.97/s for 160 seconds. Two edits/s repeatedly left a backlog on the larger post-burst workload.

**SC-06D.2 readiness — proceed with local experimental work.** Hosted capacity and production activation have a separate release gate. The constrained envelope describes throughput for the measured typing and formatting mix. In the grown-document run, send-to-last-peer-frame p95 reached **9.55 s for Documents and 8.46 s for Quick Notes**. The unrestricted ten-writer run met the separate three-second browser convergence target. [Grown-document run](../.cache/sc06c-closure-grown-confirmed.json) · [Unrestricted browser run](../.cache/sc06c-closure-wave-final.json)

### Admission, fairness and recovery

| Resource | Enforced bound per authority process |
| --- | --- |
| Commands waiting or executing | 64 requests and 2 MiB of canonical request payload in total |
| Commands per document, account and writer | 16 per document, 8 per authenticated account across rooms, 2 per writer within a document |
| Write transactions scheduled by admission and registration | Four concurrent document turns, one per document. Eligible documents take FIFO turns. Each batch takes one command per writer in rotation before taking a second. Each writer retains its original order. |
| Writer registration | 32 outstanding globally, 16 per document, sharing the document's write turns |
| Authority ticket, upgrade, probe and checkpoint SQL reads | Four active and 32 waiting |
| Socket submission | One distinct command in flight per connection. An overlapping identical frame shares the existing admission. |

The limits include work in flight. On overflow, HTTP returns 429 with `Retry-After` and a millisecond delay in JSON. WebSocket clients receive a sequenced `retry` for the same request ID. An overload reply creates neither a receipt nor a rejection record. The browser honors the delay, adds jitter, increases its submission interval on further pressure and reduces it after a durable receipt. The missing-receipt timer learns from time to verified receipt and backs off to 12.8 seconds plus jitter. Reconnects use a separate jittered exponential delay. The ten-slot PostgreSQL pool and transactional access, generation and fingerprint checks continue to govern every commit. Authentication queries and ordinary workspace HTTP traffic also use the pool. [Admission](../server/src/commandAuthority.ts) · [Socket protocol](../server/src/commandSocket.ts) · [Client pacing](../client/test/prototypes/sc05b/command-client.ts)

The workspace already persisted typing and formatting before projecting a private edit. Online undo and redo had used the transport's in-memory slot. They now use the same Web-Locked, atomically written envelope with their original writer, generation, base and request ID. An online history request keeps its place ahead of locally staged edits, including across reload. A version marker prevents older readers from replacing an active or archived history request. Existing version-one drafts remain readable. While connected, the editor shows the pending count and “Saving” until receipt processing. A terminal conflict or closed generation preserves the branch for download and explicit recovery. A full outbox refuses the attempted edit before it appears. [Workspace session](../client/src/lib/anchored/session.ts) · [Durable outbox](../client/test/prototypes/sc05c/outbox.ts)

### Resource-constrained operating envelope

The local fixture applied a Windows x64 Job Object to the serving Bun process before accepting requests. The kernel reported a hard CPU rate of 83/10,000 across 12 logical processors, equivalent to 0.0996 cores, and a 512 MiB private commit limit. A busy-loop calibration consumed 0.562 CPU-seconds over 5.64 wall-seconds. Chromium, the Next development server, the SQL observer and native PostgreSQL 18.6 ran outside the job. This models the authority's compute allowance. Windows committed memory, Linux container accounting, WAN latency and hosted cold starts differ. [Resource limit](../server/test/sc06d1-resource-limit.ts) · [Sampler](../server/test/sc06c-resource-probe.ts)

The first constrained cold start failed before its first edit. While Bun was bundling the experimental compiler on demand, the job recorded 511.99 MiB peak commit with only 89 MiB RSS. The constrained launcher now builds the same compiler from the checkout ahead of startup and loads it from a fixed artifact with `COHERENCE_PREBUILT_AUTHORITY=1`. Loading verifies that both sides use the same Yjs `Doc`. The build process is outside the serving allowance. A constrained installation needs the matching build artifact. [Cold-start evidence](../.cache/sc06c-closure-steady-5-server.jsonl) · [Build](../server/scripts/build-authority.ts) · [Loader](../server/src/authorityCompiler.ts)

Each account had one active editor in each of two rooms. Five accounts therefore represent ten simultaneously writing editor sessions. The harness scheduled edits independently of previous receipts. A wave of authors used its original 11 ms stagger. At a planned generation seal the harness verified the archived checkpoint and registered its successor. “Pending at cutoff” counts scheduled offers without a receipt at the originating browser. It includes the durable device outboxes. The server's queue counts appear separately below.

| Constrained workload | Combined offers / scheduled time | Pending at cutoff | Time to last receipt |
| --- | ---: | ---: | --- |
| Ten sessions, steady typing and formatting | 315 / 160 s, 1.97/s | 0 / 0 / 0 in the 65 / 25 / 70 s windows | Before each cutoff |
| Four sessions, two-second burst following 1.33/s | 32 / 2 s, 16/s | 22 | All burst requests committed 8.96 s later while 1.33/s continued. The first zero-backlog sample came 21 s after the burst. |
| Ten sessions, steady input preceding the larger burst | 173 / 90 s, 1.92/s | 0 / 0 | Before both cutoffs |
| Ten sessions, two-second burst | 80 / 2 s, 40/s | 78 | All 80 reached their originating editors by cutoff. The last burst receipt arrived 34.32 s later while editing continued. |
| Same ten sessions, immediately after the burst | 128 / 65 s, 1.97/s | 71 including earlier offers | 43.01 s after offers stopped |
| Same ten sessions, next window after drain and seal | 48 / 25 s, 1.92/s | 18 | 18.95 s after offers stopped |
| Ten fresh sessions on the grown histories, restarted authority | 218 / 220 s, 0.99/s | 0 / 0 in the 210 / 10 s windows | 4.93 / 3.22 s before cutoff |

The ten-session burst reached 88 outstanding offers in a one-second sample. The authority itself peaked at ten commands. The fixture verified all 537 edits and four seals against PostgreSQL. Through the burst and recovery, the process used about its full CPU allowance. The 25 ms timer drift reached 551 ms p95 and 2.35 s maximum over the complete workload. The receipt-based timer reduced browser retransmissions from 193 in the earlier 421-edit steady run to 30 in the 537-edit stress run. These counts describe different offer schedules. [Steady run](../.cache/sc06c-closure-steady-prebuilt.json) · [Four-session burst](../.cache/sc06c-closure-burst-2.json) · [Ten-session stress](../.cache/sc06c-closure-constrained-final.json)

The one-edit/s continuation copied the cleanly stopped stress database. It checked both live checkpoint hashes, fences, receipt and journal counts against the preceding report before opening the measured workload. The Document grew from 159,313 to 221,221 bytes and the Note from 162,507 to 223,203 bytes. Peak outstanding offers reached 17 at one-second sampling. The observer verified exact text, marks, 755 cumulative receipts, 755 journal entries, all prior archive digests and one additional automatic seal. The smaller 1.92/s post-seal window in the preceding run had a client-source edit during the final four seconds of its development-server drain. Its 18.95 s is an observed drain time. The 43.01 s drain and the separate one-edit/s continuation preceded or followed that change. [Continuation](../.cache/sc06c-closure-grown-confirmed.json) · [Continuation samples](../.cache/sc06c-closure-grown-confirmed-server.jsonl)

| Constrained run, including opening edits and offline replay | Durable edits | Mean Bun cores | Bun CPU ms/edit | Peak RSS / private commit (MiB) | RSS after disconnect (MiB) | Peak sampled command queue / pool waiters |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Ten sessions, steady | 421 | 0.077 | 37.1 | 127.4 / 349.7 | 80.1 | 10 / 0 |
| Four sessions, burst and recovery | 174 | 0.060 | 38.1 | 113.4 / 340.3 | 82.1 | 4 / 0 |
| Ten sessions, burst and recovery | 537 | 0.095 | 54.0 | 141.2 / 362.7 | 83.1 | 10 / 7 |
| Ten sessions, grown-document continuation | 218 new | 0.089 | 89.6 | 149.1 / 367.4 | 88.3 | 10 / 11 |

CPU and SQL totals use the latest half-second sample at or before each workload boundary. CPU ms/edit divides the CPU delta by newly verified durable edits. Private commit is the Windows job's lifetime high-water mark. The continuation used 32.64 MiB of PostgreSQL traffic for 218 edits, about 153 KiB/edit. It recorded 550 ms p95 timer drift and 3.38 s maximum. After the 33-second idle interval, each run reported zero rooms, peers, presence views, queued commands, cached heads and application pool connections. [Steady samples](../.cache/sc06c-closure-steady-prebuilt-server.jsonl) · [Burst samples](../.cache/sc06c-closure-constrained-final-server.jsonl) · [Continuation samples](../.cache/sc06c-closure-grown-confirmed-server.jsonl)

### Unconstrained latency check

Admission scheduling and transport retries changed the hot path, so the existing paired ten-writer benchmark was rerun. Each run used 20 Chromium editor sessions and 572 durable edits. As in the previous report, the browser p95 includes six opening waves and 22 sustained waves at the original 750 ms minimum interval. Each run verified exact text and marks in both editors, PostgreSQL content and checkpoint bytes, receipts, journals and two automatic seals per room.

| Paired ten-writer run | Document browser p95 | Quick Note browser p95 | Bun CPU ms/edit | PostgreSQL wire MiB |
| --- | ---: | ---: | ---: | ---: |
| Previous final 1 | 2.60 s | 2.65 s | 34.97 | 41.93 |
| Previous final 2 | 2.52 s | 2.53 s | 36.22 | 43.26 |
| Bounded admission, original receipt timer | 4.43 s | 4.33 s | 41.19 | 44.35 |
| Bounded admission, adaptive receipt timer | 2.44 s | 2.31 s | 38.92 | 41.74 |

The intermediate run missed the three-second target and recorded 121 browser retransmissions. The final run recorded three retransmissions, no duplicate receipts and zero sampled checkout waiters. Its 25 ms event-loop timer drift was 170 ms p95 and 455 ms maximum. Other local work overlapped the intermediate measurement, so the fraction of the latency difference attributable to the timer is uncertain. [Intermediate run](../.cache/sc06c-closure-wave-1.json) · [Final run](../.cache/sc06c-closure-wave-final.json) · [Server samples](../.cache/sc06c-closure-wave-final-server.jsonl)

### Storage decision

**Keep live checkpoints in their current representation.** Lossless DEFLATE level 3 had a modest CPU cost on the measured edits and a material wire benefit. Eight native PostgreSQL checkpoint rows used 311,296 bytes with ordinary TOAST and indexes, or 188,416 bytes with application compression, a saving of 120 KiB (39.5%). Their read/write wire totals fell from 9.22/4.61 MB to 0.32/0.16 MB (decimal). The 568 private authorship rows saved 24 KiB of relation space and took 19% more full-read wire bytes. These are measurements of the sampled relations. [Native storage evidence](../.cache/sc06c-closure-wave-final-storage.json)

| Live sample | Original → DEFLATE bytes | Encode CPU ms | Original SHA-256 CPU ms | Inflate and SHA-256 CPU ms |
| --- | ---: | ---: | ---: | ---: |
| Document after 286 edits | 217,661 → 16,527 | 0.24 | 0.13 | 0.61 |
| Quick Note after 286 edits | 164,922 → 14,851 | 0.23 | 0.13 | 0.37 |
| Near the 1 MiB ceiling | 1,045,463 → 26,980 | 0.49 | 0.61 | 1.47 |

The test timed 128 repetitions per operation outside the CPU-capped service, checked byte-for-byte equality after bounded inflation, and reopened the checkpoints with Yjs. All eight rows took 79.5 ms plain or 80.4 ms packed to recover in this run. Part of the corpus contains repetitive prose. A live format change would have to preserve the database's independent proof of the original bytes, restart and restore from mixed representations, and qualify WAL and write churn. The current local workload drains within its budget using ordinary TOAST. Compression would leave its logical editing horizon unchanged. SC-05E archive compression continues to preserve the original byte strings. [Codec and boundary probes](../server/test/sc06c-storage.ts) · [History lifecycle](sc05e-history-lifecycle.md)

The editor warns at 90% of the 1 MiB live limit. Version History warns at 90% of the 8 MiB logical retention limit when loaded. The rejection message identifies the limit and directs writers with pending work to download their draft. A 1,045,463-byte checkpoint admitted the last fitting edit. At 8,361,632 retained bytes the next oversized edit and snapshot both rolled back. The storage fixture initially missed its near-boundary seed tolerance because random Yjs client IDs can encode to different lengths. The sizing search now samples a consistent ID width, with the same tolerance and rollback assertions. At the observed growth of about 558 bytes per edit, the measured ten-writer histories had room for roughly another 1,500–1,600 comparable edits. A large paste, snapshot, or structural edit can reach a limit sooner. [Limit evidence](../.cache/sc06c-closure-wave-final-storage.json)

The device envelope allows 32 staged commands, 96 KiB of edit items, 60 KiB per edit and 1.5 MiB including checkpoint and recovery data. Confirmed prefixes can still occupy space while later dependent commands await admission. The 33rd command leaves the saved envelope intact. History remains cumulative across generation rollover. Destructive pruning has no qualified mapping for old anchors, retired IDs, private dependencies and receipt proofs. [Outbox tests](../client/test/prototypes/sc05c/outbox.test.ts) · [SC-05E](sc05e-history-lifecycle.md)

### Targeted correctness and recovery

- The native contention fixture held document rows locked, filled all 64 slots across six rooms, and observed zero receipts and zero revision events before release. The writer, document, account and global limits each produced the one-second retry hint. With three write slots still blocked, the small rooms produced global events 9 and 13, ahead of the hot room's second batch at event 17. All eight writers in each full room received one turn before any received a second. Four refused commands subsequently committed once each. Resending them returned the identical receipts. The observer checked all 68 request IDs, materialized text, insertion positions and checkpoint digests. [Native fixture](../server/test/sc06d1-pressure.ts) · [Results](../.cache/sc06c-closure-pressure-final-run.log)
- A second pressure case offered 48 large, stale positional edits. The byte bound admitted 33 requests totaling 2,039,185 bytes to validation and deferred 15. The original SQL fence rejected every stale edit. The observer still counted 68 receipts. The control test filled four read slots plus 32 waiters. The registration test filled 16 outstanding requests on one document. All reservations and byte counters returned to zero. Admission fairness applies to work that has acquired a slot. A client outside that bound retries with jitter and retains its local copy.
- In Chromium, two duplicate HTTP replays behind a PostgreSQL row lock filled one writer's slots. A third received HTTP 429 and `Retry-After: 1`. On the final outbox format, the browser received two WebSocket retry replies for the same undo ID 1.10 seconds apart. The UI showed “Saving”, SQL still had zero receipts for that undo, and the outbox survived reload byte for byte. After release, SQL recorded exactly one receipt for the original ID. Both Document replicas showed the intended undo and redo restored the text. The independent observer verified 24 Document and 22 Quick Note edits. After disconnect, the command, registration and control queues were empty. [Final reload regression](../.cache/sc06c-closure-history-format.json) · [Browser assertions](../client/test/anchored-load-browser.ts)
- The preceding two burst runs observed undo retries 1.04–1.05 seconds apart. The browser cohorts also exercised lost acknowledgements, interrupted connections, simultaneous offline rejoin and the full 32-command Quick Note outbox. [Four-session burst](../.cache/sc06c-closure-burst-2.json) · [Ten-session stress](../.cache/sc06c-closure-constrained-final.json) · [Full outbox](../.cache/sc06c-closure-steady-prebuilt.json)
- The native lifecycle regression passed its 264-edit history, two seals, restart, receipt lookup, stale-writer and corruption checks. A fault on the second grouped receipt rolled back both edits, left private authorship and the checkpoint intact, and published zero revisions. The retry produced two ordered commits. All six focused outbox tests passed, covering failed storage writes on enqueue and acknowledgement, reopening versioned history, retaining the first recovery reason and returning to version one after resolution. Client and server TypeScript and scoped workspace-source ESLint passed. The repository ESLint configuration excludes the client test directory. [Atomic verification](../.cache/sc06c-closure-atomic-run.log) · [Outbox tests](../client/test/prototypes/sc05c/outbox.test.ts) · [Lifecycle assertions](../server/test/history-lifecycle-fixture.ts) · [Browser compatibility](sc06b-browser-input-compatibility.md)

### Supported local use and hosted release gate

Use one authority, a prebuilt compiler, native PostgreSQL and up to two measured rooms with five active sessions per room. Plan around one logical editor command per second **combined** for checkpoints through approximately 220 KiB and histories through the tested 389 edits per room. This corresponds to one command per session every ten seconds when all ten are active. Bursts can be authored locally within the outbox bounds. Recovery time depends on how much new work continues to arrive. The 160-second younger-history result supports approximately two combined edits/s for that workload. Neither the larger post-burst measurements nor the earlier 26.30/s experiment establish that rate as a long-lived service target. [Measured continuation](../.cache/sc06c-closure-grown-confirmed.json) · [Earlier high-rate workload](../.cache/sc06c-d1f-final-offered-750.json)

Render still needs a hosted cold start with the packaged compiler, realistic concurrent workspace traffic, and measurement against its actual CPU and memory accounting. Neon adds network round trips, connection and storage limits, WAL and checkpoint-write churn. Vercel adds the workspace and HTTP proxy path. Bounded admission leaves other HTTP operations sharing the database pool, and every browser verifies the full reconstructed checkpoint. Near-ceiling documents, more simultaneous rooms, sustained per-keystroke loads, and multi-instance authority failover extend beyond this qualification. The experimental authority remains default-off. [Architecture and deployment runbook](audit/PHASE-06-DEPLOYMENT-RUNBOOK.md)

### Reproducing closure

Run from the repository root with the installed Windows x64 Bun, Chromium, Node and PostgreSQL 18. Each command takes a fresh local evidence label and writes evidence under the checkout's ignored `.cache` directory. The continuation takes the preceding stress label as its source. The unconstrained wave uses the original workload and the normal compiler path. The history-format regression uses the opening undo, redo and offline steps with zero sustained rounds.

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $env:LOCALAPPDATA 'ms-playwright'
./scripts/sc06c-local.ps1 -Evidence verify-pressure -Pressure
./scripts/sc06c-local.ps1 -Evidence verify-atomic -Regressions -RegressionSuite lifecycle
./scripts/sc06c-local.ps1 -Evidence verify-history-format -Counts 2 -Rounds 0 -PaceMs 750 -Constrained
./scripts/sc06c-local.ps1 -Evidence verify-wave -Counts 10 -Rounds 22 -PaceMs 750 -Compression
./scripts/sc06c-local.ps1 -Evidence verify-steady -Counts 5 -Rounds 32 -PaceMs 5000 -OpenLoop -Constrained
./scripts/sc06c-local.ps1 -Evidence verify-burst-small -Counts 2 -Rounds 32 -PaceMs 3000 -OpenLoop -Burst -Constrained
./scripts/sc06c-local.ps1 -Evidence verify-stress -Counts 5 -Rounds 44 -PaceMs 5000 -OpenLoop -Burst -Constrained
./scripts/sc06c-local.ps1 -Evidence verify-grown -FromEvidence verify-stress -Counts 5 -Rounds 22 -PaceMs 10000 -OpenLoop -Constrained
```

## Previous paired performance qualification

**Previous verdict — CONDITIONAL PASS.** The paired ten-writer workload met the local three-second browser p95 target for both editors in two final runs. It cut PostgreSQL traffic by 83–84% and Bun CPU per edit by 27–30%. Fixed-rate input above the demonstrated sustainable range still accumulates a queue.

**At that review, SC-06D.2 was on hold.** The local wave target was met. Higher offered edit rates still saturated the paired workload, the existing free-tier architecture had limited estimated CPU headroom, and long-lived history still grew toward its hard limits.

The final qualification focuses on two simultaneously active rooms with ten writers per room. Documents and Quick Notes use the regular workspace in Chromium, the Bun authority and native PostgreSQL 18.6. The existing 22-round, 750 ms wave workload and 11 ms actor stagger are unchanged. Every run checks the exact ProseMirror text and marks in all 20 tabs, the independently read PostgreSQL content and checkpoint bytes, individual journals and receipts, and two automatic seals per room.

### Findings and changes

- **Workspace reads dominated PostgreSQL traffic.** In the standalone pre-change profile, the workspace list and detail query family received 106.81 MiB during the measured workload and 134.45 MiB over the complete fixture. Those queries requested entire document rows, including CRDT bytes unused by their responses. They now retrieve the columns needed by the existing response. The loaded workspace, metadata and offline content shape stay the same. [Workspace SQL](../server/src/api.ts)
- **Control reads and writer registrations competed with active batches.** Earlier paired runs sampled peaks of 37 and 7 checkout waiters. The earlier one-command control also sampled 7, so the evidence does not isolate batch size as the cause. Writer registrations and command batches now take turns per document before pool checkout. Ticket, upgrade, probe and snapshot reads share four concurrent control slots. Each read checks the current account, role, document format and fence in one PostgreSQL statement, using a single committed snapshot. Writes retain transactional account, document and membership locks. A WebSocket probe already in flight covers duplicates from that connection. Superseded checkpoint reads and probe replies are suppressed, and metadata changes still trigger a refresh. [Authority](../server/src/commandAuthority.ts) · [Command socket](../server/src/commandSocket.ts) · [Upgrade](../server/src/index.ts)
- **Periodic workspace refreshes could still align across all tabs.** The experimental workspace spreads the initial phase of its 30-second list and 20-second side-panel polling across each interval. The intervals and immediate open, focus and reconnect reads continue to serve the workspace. This addresses synchronized bursts even when no authority control reads are in flight. [Workspace polling](../client/src/app/app/page.tsx)
- **Checkpoint and journal reads repeatedly transferred bytes already in memory.** PostgreSQL rehashes both durable checkpoint byte strings before returning a cache hit. Admission requires an exact generation, revision, live digest and base digest before attempting journal reuse. PostgreSQL verifies the ordered, length-delimited raw journal independently. A different proof sends the rows for cold replay. A committed batch installs the new cache entry after SQL commit. The cache has a four-document and approximately 6 MiB budget. The room path releases it when the last peer leaves. Registration does not inherit any cached permission or writer lease. [Verified head and journal](../server/src/commandAuthority.ts)
- **Shorter batches trade earlier commits for more checkpoint writes.** The final policy keeps the limit of eight commands and 256 KiB, with the existing 12 ms idle collection window. After at least three staged requests, cumulative compiler time of 150 ms closes the current batch between commands. Rollovers still split batches. An earlier trial combined a 90 ms threshold with a projection shortcut and fell to 3.39 edits/s, despite SQL traffic of 72.46 MiB. That trial does not isolate the effects of those two changes. Final batching uses per-document FIFO with registrations and publishes receipts and revisions after commit. [Admission scheduler](../server/src/commandAuthority.ts)
- **Projection rebuilt the same layouts on temporary replicas.** Typing updates copy only the affected layout branch. Inline render fragments and schema-checked text blocks can reuse a validated prefix while their source ranges, marks, attributes and placement order still match. Every projection checks the current block sequence against the document schema. Temporary compiler and private-author replicas validate within the edit transaction and reuse that exact post-edit projection. Failed temporary replicas are discarded or rebuilt from the last saved outbox. The shared editor still receives verified revisions in order. The browser uses native base64 when available and reuses the checkpoint bytes it already hashed when opening its durable outbox. [Layout and projection](../client/test/prototypes/sc04d/anchored-slices.ts) · [Journal compiler](../client/test/prototypes/sc04d/command-journal.ts) · [Outbox](../client/test/prototypes/sc05c/outbox.ts)
- **Private predecessor and quota checks had little wire cost.** The profiled wave series read 12 predecessor chains and transferred about 7 KiB of responses. The bounded private-replay cache stays in place. Retention totals still come from PostgreSQL inside the admission or registration transaction. A snapshot, writer registration or erasure can change that total without advancing the edit fence. [Offline recovery](sc05c-multi-command-offline-recovery.md) · [Retention checks](../server/src/commandAuthority.ts)

### Before and after

The original SC-06D.1 paired run and a dedicated ten-writer pre-change profile are both shown. The standalone profile ran the same ten-writer cohort as the follow-up, using fresh databases. Samples over the workload window use the last 500 ms probe sample at or before each boundary. SQL bytes include the PostgreSQL wire representation and exclude the independent observer. Browser convergence is wave dispatch through the last exact live editor view. Both editors must be below 3 seconds at p95.

| Paired ten-writer workload | Earlier SC-06D.1 | Profile before | Final run 1 | Final run 2 |
| --- | ---: | ---: | ---: | ---: |
| Document browser p95 (s) | 3.94 | 4.23 | 2.60 | 2.52 |
| Quick Note browser p95 (s) | 3.82 | 3.82 | 2.65 | 2.53 |
| Document / Note admission queue p95 (s) | 1.08 / 0.98 | 0.90 / 0.80 | 0.81 / 0.81 | 0.92 / 0.71 |
| Document / Note receipt admission p95 (s) | 2.06 / 2.09 | 2.05 / 2.00 | 1.55 / 1.61 | 1.58 / 1.47 |
| Document / Note compiler p95 (ms) | 195 / 235 | 227 / 220 | 140 / 150 | 155 / 163 |
| Durable edits | 572 | 572 | 572 | 572 |
| Edits/s over workload | 6.33 | 6.45 | 8.71 | 8.93 |
| Bun CPU ms per durable edit | 49.85 | 54.80 | 34.97 | 36.22 |
| Bun peak RSS (MiB) | 168.55 | 183.54 | 165.09 | 169.43 |
| Browser CPU (CPU-s) | 685.10 | 674.01 | 536.94 | 537.81 |
| SQL traffic received / sent (MiB) | 236.58 / 23.47 | 217.93 / 22.29 | 13.62 / 28.31 | 12.92 / 30.34 |
| PostgreSQL statements / transactions | 6,880 / 339 | 6,601 / 310 | 5,967 / 242 | 6,028 / 254 |
| Authority admission transactions | 171 | 167 | 196 | 208 |
| Sampled PostgreSQL checkout waiters | 37 | 7 | 0 | 0 |
| Peak authority queue / per-room queue | 20 / 10 | 20 / 10 | 20 / 10 | 20 / 10 |
| Bun timer drift p95 / max (ms) | 223 / 940 | 237 / 955 | 178 / 618 | 152 / 406 |
| Overlapping retries coalesced | 200 | 193 | 33 | 28 |

The final paired runs cut SQL traffic by 83–84% and application CPU per edit by 27–30% against the earlier SC-06D.1 run. In the first final run, PostgreSQL returned 9.83 MiB for workspace document reads, compared with 106.81 MiB in the standalone profile. Fetching live state and base heads previously returned 81.25 MiB combined, compared with 1.28 MiB in the new head path plus 0.06 MiB in control views. Journal responses dropped from 4.16 MiB to 0.02 MiB with 182 matching proofs out of 188 reads. Checkpoint writes rose from 19.11 MiB to 24.84 MiB as more transactions wrote one materialized checkpoint each. [Profile before](../.cache/sc06c-d1f-profile-before-server.jsonl) · [Final run 1](../.cache/sc06c-d1f-paired-d.json) · [Final run 2](../.cache/sc06c-d1f-paired-e.json)

The first follow-up before the polling and block-validation changes reached 2.91 / 2.82 seconds at p95. Its repeat rose to 3.38 / 3.10 seconds and peaked at 26 pool waiters while the authority control slots were idle. The adjacent probe samples recorded 48 workspace document statements and 202 other statements sharing the pool with the editing rooms. The final runs sampled no checkout waiters with the same ten-slot pool. Sampling can miss brief waits. [First follow-up](../.cache/sc06c-d1f-paired-b.json) · [First follow-up repeat](../.cache/sc06c-d1f-paired-c-server.jsonl)

In the final wave runs the browser heaps grew from 350–352 MiB to 438–444 MiB across 20 tabs. Closing them released every renderer and reduced the reported Chromium working sets from 4.5–4.9 GiB to 106–117 MiB at the first post-close sample. The authority released the rooms, sockets, presence views, verified heads and queued transactions. The application pool returned to zero connections after the idle timeout. The separate advisory-lock and observation sessions stayed connected until fixture shutdown. [Final run 1](../.cache/sc06c-d1f-paired-d.json) · [Final run 2](../.cache/sc06c-d1f-paired-e.json)

### Fixed-rate typing and backlog

The same typing and formatting plans run on schedule without waiting for the previous round to converge. The fixture pauses only at planned generation boundaries to verify the seal and register the new writers. It records when each browser authored its edit, when the sender received the durable receipt, and when all exact editor views and outboxes drained. Offers minus observed receipts include browser outboxes and transport delays in addition to server work. Each scenario still verifies 572 edits against independent PostgreSQL reads, including the opening structural, undo/redo and offline sequences.

| Combined offered rate | Round windows | Edits offered per window | Offers without observed receipts at each cutoff | Time from cutoff to last receipt |
| --- | --- | --- | --- | --- |
| 8.22 edits/s | 14.4 / 31.2 / 7.2 s | 118 / 256 / 60 | 0 / 0 / 14 | Drained before cutoff / drained before cutoff / 1.34 s |
| 26.30 edits/s | 4.5 / 9.75 / 2.25 s | 118 / 256 / 60 | 77 / 113 / 32 | 4.71 / 8.17 / 2.09 s |

At 8.22 offered edits/s, the two longer windows cleared all receipts before the cutoff. In the final short window a burst left 14 outstanding at the cutoff and then drained. In the longest 26.30/s window, the gap grew from 37 at one second to 105 at nine seconds and 113 at cutoff. All 256 edits in that window had reached their originating editors by cutoff. The last receipt came at 17.92 seconds and the final editor views and writer registration converged by 19.21 seconds. The senders received 12.81–14.28 confirmations per second from the start of each overloaded window through its last receipt. The maximum sustainable rate and indefinite operation remain unqualified. [Moderate-rate evidence](../.cache/sc06c-d1f-final-offered-2400.json) · [High-rate evidence](../.cache/sc06c-d1f-final-offered-750.json)

### Native storage probe

The PostgreSQL fixture copied the live and base checkpoints from the measured rooms and from the two limit documents into temporary tables. It also copied 568 real private authorship rows, including their individual writer IDs, ordinals, receipt fingerprints and base digests. The comparison used the default PostgreSQL storage behavior on each table, equivalent indexes, and DEFLATE level 3 per row. It ran against an earlier follow-up and the second final run, whose results are below. [Storage harness](../server/test/sc06c-storage.ts) · [Final probe](../.cache/sc06c-d1f-paired-e-storage.json)

| Native PostgreSQL probe | Plain | Compressed candidate |
| --- | ---: | ---: |
| Eight checkpoint payloads, raw bytes | 4,609,512 | 159,870 |
| Checkpoint relation with TOAST and indexes, bytes | 311,296 | 204,800 |
| Checkpoint read / write wire bytes | 9,220,022 / 4,611,136 | 320,847 / 161,624 |
| Checkpoint recovery wall time / Bun CPU for all rows (ms) | 94.74 / 126 | 91.74 / 157 |
| 568 authorship payloads, raw bytes | 101,498 | 71,530 |
| Authorship relation with indexes, bytes | 442,368 | 417,792 |
| Authorship full read / write wire bytes | 248,798 / 314,970 | 295,499 / 292,954 |
| Single predecessor read wire bytes | 257 | 333 |
| Authorship decode and equality check for all rows (ms) | 2.11 | 13.10 |

Encoding the two sets together used 15–16 ms of Bun CPU across the two probes. The checkpoint recovery test inflated where needed, rehashed the original byte strings, reopened them with Yjs and matched the original canonical digests. The authorship test compared every decoded row with its original, including its private metadata, and parsed each original command. Checkpoint recovery CPU varied across the two probes, with the earlier run sampling 79 ms plain and 63 ms compressed. The authorship decode measured about 15 ms of additional Bun CPU on the final probe. The fixture's near-limit texts contain repetitive prose. The measurements cover native relations and wire traffic. WAL, vacuum behavior, hosted storage and a complete compressed restart implementation remain unqualified.

Per-row DEFLATE reduced checkpoint relation size by 34–39% and checkpoint wire traffic by about 97%. PostgreSQL already compressed much of the plain representation in TOAST. The private row relation shrank by 6%, with a larger read over the text PostgreSQL protocol because the compressed binary is hex-encoded. The application keeps its current representations, including SC-05E archive compression. Live byte compression leaves inflation, projection, and logical quota costs in place. Destructive history reduction remains unqualified. [Earlier probe](../.cache/sc06c-d1f-paired-a-storage.json) · [SC-05E](sc05e-history-lifecycle.md)

The final wave rooms each added 286 edits across two seals. Live state grew from 58,633 to 218,171 bytes for Documents and from 5,894 to 165,432 bytes for Quick Notes, about 558 bytes per edit. At that rate the remaining space below 1 MiB represents roughly 1,490 further Document edits and 1,580 further Quick Note edits. This estimate describes the measured edits and can fall with larger inserts and structural changes. The near-limit native probe admitted a 1,045,463-byte checkpoint, then verified atomic rejection of the oversized edit. Four snapshots reached 8,361,632 retained bytes. The next edit and snapshot were each rejected with the existing state intact. The 1 MiB checkpoint, 8 MiB history and 32-command offline limits are still enforced. A safe history reduction still needs to preserve or translate old source anchors, retired identities, undo horizons, receipts and every pending private dependency. [Final probe](../.cache/sc06c-d1f-paired-e-storage.json) · [SC-05E lifecycle](sc05e-history-lifecycle.md)

### Free-tier capacity and remaining limits

- **Render.** The final paired waves used about 0.30–0.32 average Bun CPU cores on the local Windows host. At the existing planning assumption of 0.1 CPU and 512 MiB, a CPU-only calculation gives about 2.8 combined durable edits/s. The local 165–169 MiB peak RSS leaves headroom against that memory allowance for this workload. A real service also handles TLS, unrelated users, reconnects, cold starts and scheduling. Writer capacity on the free service remains unmeasured. [Render free plan](https://render.com/docs/free)
- **Neon.** The local SQL traffic is now roughly 75–77 KiB per admitted edit for the measured workload, including workspace reads. Command transactions still write full materialized checkpoints and verify the head at the database. Hosted round trips, compute limits, pooler behavior, cross-provider traffic, WAL and storage churn can change cost and latency. The 0.5 GB planning allowance supports a theoretical 59 histories at 8 MiB before all other data and storage overhead. No physical compression savings are included in the hosted estimate. [Neon plans](https://neon.com/docs/introduction/plans)
- **Vercel.** Ticket, registration and snapshot traffic uses the HTTP proxy. Browser command WebSockets connect to the Bun authority. The tests used local Webpack development mode. Hosted proxy limits and cold starts remain unmeasured. The authority continues to depend on a single active owner, process-local notification, and process-local caches. Browser revisions still hash the reconstructed full checkpoint before rendering, so CPU and memory grow with document size and active replicas. [Deployment runbook](audit/PHASE-06-DEPLOYMENT-RUNBOOK.md) · [Vercel Hobby](https://vercel.com/docs/plans/hobby)

### Recovery observations

The four offline editor sessions across two accounts rejoined with exact editor views and empty pending outboxes in 2.30–2.55 seconds in the final wave runs. The fixture recorded browser navigation, socket closes and failed ticket or workspace requests during the reconnection. In-flight requests occasionally reported `ERR_INTERNET_DISCONNECTED` as connectivity returned. The retry path recovered before the deadline and each branch converged against independent PostgreSQL content. The earlier timeout remains unisolated after the final waves and fixed-rate runs completed without a recurrence.

### Targeted verification

- The two final wave runs and two final fixed-rate runs verified 2,288 durable revisions and 16 automatic seals. Every run checked the authored text and marks, reconnected offline branches, selective undo and redo, the final checkpoint digest, the archive chain, and the materialized content read directly from PostgreSQL.
- Native PostgreSQL passed the realtime concurrency, offline authorship and history lifecycle suites. The tests exercised durable duplicate receipts, restart recovery, stale writer fencing, account erasure and document deletion. Faults injected into the grouped receipt and rollover writes rolled back all staged state. New integrity checks corrupted the stored live bytes, base bytes and one journal entry while the corresponding caches were warm. The authority rejected each and resumed from the restored durable state. The embedded PostgreSQL authority test also passed all 33 expectations. [Native regression log](../.cache/sc06c-d1f-native-run.log) · [Lifecycle fixture](../server/test/history-lifecycle-fixture.ts)
- All 20 focused client tests passed, including retired anchor allocations, warm versus cold projection, selective undo and redo, and the byte-preserving rejection of the 33rd offline command. Client and server TypeScript and scoped workspace ESLint passed. [Client test log](../.cache/sc06d1f-client-unit.log)
- Installed Firefox 159.0 failed to launch inside the Windows sandbox. The same engine launched outside it and passed all six targeted input and recovery scenarios with Chromium and WebKit peers. Coverage included Unicode and persisted synchronization, simulated Firefox composition, formatted paste, directional selection, selective undo/redo, native cross-container copy and replacement, offline reload, cold tab startup, Web Lock isolation and a single frontend Yjs runtime. [Firefox regression log](../.cache/sc06d1f-firefox-regression.log)

### Reproduction

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = 'C:/Users/gupta/AppData/Local/ms-playwright'
./scripts/sc06c-local.ps1 -Evidence paired-final-a -Counts 10 -Rounds 22 -PaceMs 750
./scripts/sc06c-local.ps1 -Evidence paired-final-b -Counts 10 -Rounds 22 -PaceMs 750 -Compression
./scripts/sc06c-local.ps1 -Evidence paired-offered-fast -Counts 10 -Rounds 22 -PaceMs 750 -IdleMs 2000 -OpenLoop
./scripts/sc06c-local.ps1 -Evidence paired-offered-moderate -Counts 10 -Rounds 22 -PaceMs 2400 -IdleMs 2000 -OpenLoop
./scripts/sc06c-local.ps1 -Evidence native-postgres -Regressions
```

Choose fresh labels for the disposable loopback clusters. The launcher writes browser, SQL and resource data under `.cache`. The compression switch runs the existing storage probes against the measured rows after the browser workload has ended. [Launcher](../scripts/sc06c-local.ps1)

## Earlier SC-06D.1 baseline

**Baseline verdict — CONDITIONAL PASS for local remediation and integrity.** The paired run verified 1,025 durable revisions and six automatic rollovers. All single-room cohorts and the two- and five-writer paired cohorts met their provisional browser p95 targets. Ten writers in each of two active rooms improved from 38.06–38.48 seconds to 3.82–3.94 seconds and still missed the 3-second target. SC-06D.2 was on hold at this stage.

## Workload and reproduction

The regular anchored Documents and Quick Notes workspace ran in Chromium against a local Bun backend and native PostgreSQL 18.6. Both the SC-06C paired baseline and the SC-06D.1 runs used Webpack development mode, a ten-slot application pool, a separate advisory-lock connection, and a separate SQL observer. The Windows host exposed 12 logical processors. The single-room baselines used the pre-remediation source. The paired baselines are the saved SC-06C runs. [SC-06C](sc06c-load-performance-storage.md)

Each cohort ran 22 sustained waves at a 750 ms minimum start-to-start interval, with the existing 11 ms actor stagger. The previous wave had to drain before the next. Opening operations were continuous typing, bold toggles, concurrent split and join, and selective undo and redo. Two authors queued edits offline while peers continued writing where available, then reconnected together. The two-writer Document dropped a receipt, the two-writer Quick Note interrupted its socket after commit, and both replayed an overlapping copy of the same request. Five-writer Quick Notes exercised the full 32-command outbox. Ten-writer rooms staged 286 commands apiece across two automatic rollovers. The workload, expected edit ledger and independent persistence assertions are the same for single and paired runs. [Browser harness](../client/test/anchored-load-browser.ts)

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = 'C:/Users/gupta/AppData/Local/ms-playwright'
./scripts/sc06c-local.ps1 -Evidence d1-paired -Rooms paired -Rounds 22 -PaceMs 750
./scripts/sc06c-local.ps1 -Evidence d1-doc -Rooms doc -Rounds 22 -PaceMs 750
./scripts/sc06c-local.ps1 -Evidence d1-note -Rooms note -Rounds 22 -PaceMs 750
./scripts/sc06c-local.ps1 -Evidence d1-size-one -Rooms paired -Counts 10 -SingleAdmission -Rounds 22 -PaceMs 750
./scripts/sc06c-local.ps1 -Evidence d1-native-replay -Regressions
./scripts/sc06c-local.ps1 -Evidence d1-limits -Storage
```

Use fresh evidence labels. Each invocation starts a disposable loopback cluster and restores the caller's environment. The experimental flags are scoped to the fixtures. `-Counts` selects a subset of the existing cohorts, and `-SingleAdmission` runs the optimized authority with batch size one for comparison. Evidence lives under the ignored `.cache` directory. This report uses paired baseline labels `optimized` and `final-load`, single baseline labels `d1-before-doc2` and `d1-before-note`, and final labels `d1-final-paired`, `d1-final-doc` and `d1-final-note`. [Launcher](../scripts/sc06c-local.ps1)

The reported convergence times are elapsed milliseconds from wave dispatch through agreement of all live ProseMirror views, including the Playwright stagger. The latency target applies to the full wave series. Percentiles use nearest rank. With 28–29 waves, p99 is the observed maximum. The receipt's admission timer starts at authority submission. Queue time ends as the batch starts, ahead of pool checkout. Compiler time includes resolving the command and producing its checkpoint and delta. The SQL probe counts statements, transactions and actual loopback PostgreSQL connection bytes across the backend, and samples 25 ms timer drift. CPU and SQL counters are differenced at the closest 500 ms sampling boundaries. Browser CPU is a CDP estimate that can lose counts from retired processes. [Resource probe](../server/test/sc06c-resource-probe.ts)

## Root causes and changes

- **Every command materialized a full checkpoint and opened its own SQL transaction.** The authority already parked same-document commands before checkout. It still reloaded and hashed the head and base, fetched the full generation journal, checked the history budget, and wrote the full head separately for each edit. The new queue collects up to eight commands and 256 KiB per document. It waits up to 12 ms when starting an idle queue and drains existing backlog immediately. Each transaction locks the accounts, document and memberships, verifies the stored fence, and loads one journal and one retention total. Individual commands still check their writer, request fingerprint, generation, media permissions and quota. Journal, receipt and private-authorship rows retain individual identities. Only the final checkpoint and materialized content are written, and every commit event and receipt follows successful `COMMIT`. An expected edit rejection can leave later valid commands eligible. An unexpected SQL failure rolls back the entire batch. [Authority](../server/src/commandAuthority.ts)
- **Typing exposed repeated projection and replay of the layout ledger.** A new source placement formerly drove full projection in the detached validator and again in the live compiler. A replica can now reuse a validated operation prefix on append. Changes to existing sources, allocations or placement order fall back to full validation. The compiler shares projections between writer models attached to the same Yjs document. A successor can borrow a verified exact checkpoint projection and starts separate writer undo histories. Format validation of an exact, hashed stored checkpoint is reused across connections and registration. The isolated 32-command compiler profile measured replay p95 of 128.29 ms cold and 4.44 ms warm, with identical final checkpoint bytes. [Layout model](../client/test/prototypes/sc04d/anchored-slices.ts) · [Compiler](../client/test/prototypes/sc04d/command-journal.ts)
- **Recovery could rebuild the same private author history for consecutive commands.** The compiler can reopen projected checkpoints from their exact bytes. It also reuses private author work for a bounded number of writers when generation, author digest and durable predecessor contents match. The server still checks the original chain in PostgreSQL. A rejected predecessor keeps its existing recovery semantics. The cache is bounded to four private branches and 512 KiB of estimated encoded state, in addition to the separate 2.5 MiB replay cache allowance. [Private authorship](../client/test/prototypes/sc04d/command-journal.ts) · [SC-05C](sc05c-multi-command-offline-recovery.md)
- **Fixed-interval receipt retransmits and unconditional probes competed with writes.** Each request stays in the outbox until its durable receipt or an explicit rejection. The first receipt watchdog stays at 1.6 seconds, followed by jittered exponential backoff capped at 12.8 seconds plus jitter. A new socket can retry the same request immediately. Validated revision traffic suppresses redundant watermark probes during active editing. Server-side access revalidation and overlapping request coalescing still apply. [Command client](../client/test/prototypes/sc05b/command-client.ts) · [SC-05B](sc05b-realtime-command-synchronization.md)
- **Peer frames repeated serialization and projection work.** A broadcast serializes its shared revision or presence payload once and keeps the per-socket sequence. The presence view follows contiguous, committed deltas and reopens from a full checkpoint after a fence change. The browser reuses a verification replica across ordered frames and still hashes the full staged state before displaying each revision. It avoids redundant editor projections, refreshes presence at most once per animation frame, and opens a fresh private branch when the writer first needs it. The outbox still stores each authored transaction before submission. [Command socket](../server/src/commandSocket.ts) · [Workspace session](../client/src/lib/anchored/session.ts)

Typing transactions keep their own command IDs, anchored source allocations and undo boundaries. The coalescing here is the materialized checkpoint write and frame serialization. Combining separate typing edits into a new command would change the receipt and undo behavior, especially across composition, formatting or a dependent offline edit.

## Browser propagation

Each latency cell is p50 / p95 / p99 in seconds. Paired means two rooms active at the same time, with the stated number of writers in each room.

| Topology and editor | Writers | Before | After | p95 target |
| --- | ---: | ---: | ---: | --- |
| Single Document | 2 | 0.267 / 0.488 / 1.466 | 0.239 / 0.293 / 1.691 | <1 s · met |
| Single Quick Note | 2 | 0.204 / 0.398 / 0.680 | 0.173 / 0.251 / 0.713 | <1 s · met |
| Single Document | 5 | 1.163 / 2.484 / 2.637 | 0.455 / 0.578 / 0.794 | <2 s · met |
| Single Quick Note | 5 | 1.764 / 2.652 / 2.738 | 0.374 / 0.544 / 0.558 | <2 s · met |
| Single Document | 10 | 8.170 / 29.261 / 39.967 | 1.068 / 1.781 / 2.150 | <3 s · met |
| Single Quick Note | 10 | 5.699 / 16.325 / 17.118 | 0.918 / 1.531 / 1.634 | <3 s · met |
| Paired Document | 2 | 0.447 / 0.779 / 1.633 | 0.199 / 0.300 / 1.738 | <1 s · met |
| Paired Quick Note | 2 | 0.413 / 0.633 / 0.897 | 0.183 / 0.283 / 0.867 | <1 s · met |
| Paired Document | 5 | 2.306 / 5.499 / 7.046 | 0.589 / 0.827 / 0.922 | <2 s · met |
| Paired Quick Note | 5 | 2.421 / 6.059 / 7.924 | 0.643 / 0.773 / 0.917 | <2 s · met |
| Paired Document | 10 | 13.679 / 38.476 / 40.013 | 2.648 / 3.940 / 4.087 | <3 s · missed |
| Paired Quick Note | 10 | 13.019 / 38.065 / 38.362 | 2.379 / 3.815 / 3.889 | <3 s · missed |

### Admission and wire propagation

All values are p95 in milliseconds. The pair of values in each cell is Document / Quick Note. Queue and compiler timings were added in this phase. These percentiles describe separate distributions and should be read independently.

| Paired writers per room | Admission before → after | Queue after | Compiler after | Replay before → after | Command to last peer wire frame before → after |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2 | 298 / 265 → 76 / 80 | 37 / 37 | 18 / 14 | 41 / 25 → 6 / 3 | 382 / 320 → 123 / 110 |
| 5 | 3,465 / 3,979 → 316 / 380 | 137 / 202 | 79 / 67 | 146 / 327 → 12 / 14 | 3,870 / 4,454 → 437 / 504 |
| 10 | 24,187 / 23,882 → 2,064 / 2,094 | 1,076 / 978 | 195 / 235 | 496 / 527 → 34 / 38 | 25,528 / 25,742 → 2,722 / 2,688 |

Paired reconnect and exact browser convergence took 1.07–1.08 s for two writers, 2.82–2.91 s for five writers, and 3.02–3.07 s for ten writers. The two-writer Document's largest wave includes the deliberately lost receipt. The initial ten-writer paired attempt timed out during offline rejoin while the Next development logs showed RSC fallback and proxy resets. A repeat of that build and the final full paired run both converged. The cause of the first reconnect failure remains unisolated.

Ten writers in a single room reached command-to-last-wire p95 of 1.07 s for Documents and 0.88 s for Quick Notes. Admission p95 was 948 ms and 664 ms, queue p95 was 211 ms and 220 ms, and compiler p95 was 136 ms and 107 ms, respectively. Their offline edits converged in 1.36 s and 0.91 s after reconnect.

### Backend and browser resources

CPU covers the Bun process, exclusive of the separate PostgreSQL process. Rates count durably accepted commands during the workload window. The maximum sampled application queue includes work already in an admission transaction.

| Paired writers per room | Commits | Duration before → after (s) | Commands/s before → after | Bun CPU ms/command before → after | Bun peak RSS before → after (MiB) | Pool checkout waiters before → after | App queue after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 132 | 24.78 → 24.37 | 5.33 → 5.42 | 83 → 28 | 119 → 113 | 0 → 0 | 4 |
| 5 | 321 | 99.82 → 26.78 | 3.22 → 11.99 | 264 → 33 | 129 → 148 | 12 → 0 | 10 |
| 10 | 572 | 520.78 → 90.30 | 1.10 → 6.33 | 705 → 50 | 152 → 169 | 82 → 37 | 20 |

| Paired writers per room | PostgreSQL statements | PostgreSQL transactions | SQL received / sent (MiB) | Event-loop timer drift p95 / max (ms) | Browser CPU before → after (CPU-s) | Browser JS heap before → after workload (MiB) | Browser working set after workload / after close (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 1,857 | 145 | 13.06 / 4.79 | 3 / 29 | 46.5 → 30.9 | 69 → 78 | 1,340 / 144 |
| 5 | 3,380 | 228 | 44.13 / 11.58 | 39 / 177 | 326.1 → 158.4 | 169 → 203 | 3,213 / 152 |
| 10 | 6,880 | 339 | 236.58 / 23.47 | 223 / 940 | 1,925.4 → 685.1 | 349 → 433 | 4,196 / 82 |

The final paired run used 474 authority transactions for its 1,025 commits, including duplicate receipt lookups and per-generation boundaries. Batches of at least two carried 771 committed commands, and the largest batch held eight. The ten-writer pair accounted for roughly 260 MiB of PostgreSQL connection traffic, with active read paths and rollover snapshots sharing the pool. Application queueing, PostgreSQL traffic and browser projection remain material to the paired ten-writer cohort. The shared observation host ran all 20 tabs.

The ten-writer paired WebSocket JSON totals were 11.78 MiB for the Document and 9.12 MiB for the Quick Note, down from 14.74 and 12.65 MiB. During the ten-writer cohort the server coalesced 200 overlapping retransmits, down from 2,665. The whole paired run opened seven presence views. In the final post-disconnect sample, Bun used 64 MiB RSS and held zero rooms, peers, presence views, queued commands and application pool connections. Chromium had zero renderers. PostgreSQL retained the independent advisory-lock session and the observer.

| Single room | Writers | Commands/s before → after | Bun CPU ms/command before → after | Peak Bun RSS after (MiB) | SQL statements after | SQL received / sent after (MiB) | App queue / pool waiters after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Document | 2 | 2.81 → 2.74 | 89 → 55 | 106 | 952 | 8.63 / 3.27 | 2 / 0 |
| Quick Note | 2 | 2.88 → 2.87 | 77 → 34 | 105 | 882 | 4.46 / 1.58 | 2 / 0 |
| Document | 5 | 3.52 → 6.51 | 229 → 47 | 131 | 1,503 | 22.00 / 6.06 | 5 / 0 |
| Quick Note | 5 | 2.87 → 6.86 | 292 → 36 | 130 | 1,921 | 24.42 / 6.66 | 5 / 0 |
| Document | 10 | 0.92 → 7.63 | 924 → 72 | 177 | 2,863 | 101.24 / 19.40 | 10 / 1 |
| Quick Note | 10 | 1.36 → 8.72 | 612 → 55 | 157 | 2,808 | 58.36 / 8.99 | 10 / 1 |

The ten-writer single Note used 10,664 SQL statements and 835 SQL transactions before remediation. It now takes 2,808 statements and 175 transactions. Its measured SQL traffic fell from 218.83 MiB received and 27.32 MiB sent to 58.36 MiB received and 8.99 MiB sent. Its event-loop timer drift fell from 886 ms to 69 ms at p95. Ten-writer single rooms ended at 212–214 MiB of aggregate JS heap and approximately 3.3 GiB of browser working sets. After tab close, each dropped to zero renderers and about 151–153 MiB of browser working sets.

### Batch size control

The paired ten-writer control used the same optimized compiler, client and transport with one command per admission transaction and no deliberate collection window. Both runs verified 572 committed edits and four seals against PostgreSQL. The measurements are one run per setting.

| Ten writers in each room | One command per admission | Up to eight commands |
| --- | ---: | ---: |
| Document / Note browser p95 (s) | 4.61 / 4.24 | 3.94 / 3.82 |
| Document / Note admission queue p95 (s) | 2.55 / 2.40 | 1.08 / 0.98 |
| Combined durably accepted commands/s | 5.19 | 6.33 |
| Authority transactions during workload | 584 | 171 |
| PostgreSQL statements | 11,507 | 6,880 |
| PostgreSQL traffic (MiB) | 491.40 | 260.05 |
| Bun CPU ms/command | 68.35 | 49.85 |
| Peak sampled checkout waiters | 7 | 37 |

Batching cut authority transaction count by about 71% and PostgreSQL traffic by 47% in this comparison. The higher sampled checkout peak warrants further investigation of burst timing. Writer registration, snapshots and other workspace requests still share the pool. [Control evidence](../.cache/sc06c-d1-single-admit.json)

## Native correctness and boundaries

- The PostgreSQL realtime regression passed all 210 expectations across both editor types and the three writer counts. The offline authority regression passed conflicting predecessors, independent replay, idempotence, restart and erasure. The lifecycle regression passed 264 edits, two automatic seals, stale writer rejection, restart, archive validation and recovery. A multi-command fault at the second receipt insert left the saved checkpoint, journal, receipt and private authorship unchanged and published zero revisions. Retrying verified two distinct durable receipts and ordered revision events. The existing injected seal failure also rolled back. [Realtime](../server/test/command-realtime.test.ts) · [Offline](../server/test/command-offline.test.ts) · [Lifecycle fixtures](../server/test/history-lifecycle-fixture.ts)
- Native boundary tests admitted a 1,045,463-byte checkpoint and atomically rejected the edit that exceeded 1 MiB. Four snapshots reached 8,361,632 logical retained bytes. The next edit and snapshot both exceeded the 8 MiB budget and rolled back. The separate browser outbox checks require the 33rd command to leave the saved envelope byte-for-byte identical. [Storage harness](../server/test/sc06c-storage.ts)
- All 19 focused anchored-slice, outbox and workspace-format tests passed. The additional warm-projection test restored the identical checkpoint, preserved a retired block ID and compared a delayed peer edit and its source anchor against independent replay. The isolated SQL authority test passed 33 assertions. Client and server TypeScript passed, and scoped workspace ESLint passed with the repository's configured coverage.
- Chromium and WebKit passed all nine selected SC-06B input scenarios, including Unicode, remote editing during composition, formatted paste, directional selection, cross-container replacement, offline reload, Web Lock isolation and the frontend Yjs singleton check. WebKit composition was simulated. The fixture exited nonzero on its all-engine assertion because Firefox could not launch on this pass. The earlier SC-06B report provides the Firefox compatibility evidence. [SC-06B](sc06b-browser-input-compatibility.md)

## Storage sustainability

Both rollovers preserve the exact Yjs bytes and advance the generation. They close the writer undo horizon and keep archived checkpoint digests, receipts, retired allocations and private dependencies available. Shared cache reuse reduces reconstruction cost while retaining the durable history. The history study in SC-05E found that rebuilding from visible text lost an existing source anchor and made a retired block ID reusable. [SC-05E](sc05e-history-lifecycle.md) · [SC-05D](sc05d-legacy-migration.md)

| Paired room after 286 commits | Live checkpoint start → end | Raw → compressed archived checkpoints | Journal actions | Receipt tuples | Private authorship | Logical retention |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Document | 58,633 → 217,661 | 388,387 → 26,338 | 136,055 | 79,462 | 50,749 | 904,339 |
| Quick Note | 5,894 → 165,432 | 230,950 → 21,502 | 136,201 | 79,462 | 50,749 | 795,131 |

The live checkpoints grew about 556–558 bytes per admitted command, within the variation of the SC-06C baseline. The five-writer Note's 32-command browser envelope was 34,702 bytes. Four pending edits per author in the large rooms used approximately 121 KB for the Document and 51 KB for the Quick Note, with the base checkpoint included. At the observed growth rate the current 1 MiB ceiling leaves about 1,500–1,600 further edits of comparable size after the largest run. Structural churn and long inserts can reach limits faster. The base64 encoding of one 1 MiB checkpoint already consumes about 1.33 MiB of the 1.5 MiB browser envelope, leaving limited space for commands and recovery copies.

The storage probe tested lossless representations without changing persistence or the wire format.

| Sample | Raw bytes | DEFLATE level 3 bytes | Yjs V2 bytes |
| --- | ---: | ---: | ---: |
| Near-limit live checkpoint | 1,045,463 | 26,979 | 1,039,079 |
| Checkpoint after 32 authored edits | 191,234 | 6,599 | 189,928 |
| 32 synthetic authored envelopes, payload only | 5,647 | 316 | — |

Inflation reproduced every original byte. Yjs V2 reopened to the same canonical V1 SHA-256 for both tested checkpoints. The fixture repeats prose, and the authorship sample excludes row metadata, indexes, receipts and deletion bookkeeping. Lossless compression can reduce physical payload costs. It leaves live projection work, the raw checkpoint ceiling and the logical retention budget in place. Separate measurements would be needed for TOAST savings, random access to predecessors, and per-writer deletion if private storage changes.

A safe reduction of durable history still needs a proof that old relative positions resolve, allocated IDs remain retired, pending branches and old retries recover, receipt fingerprints stay verifiable, and document and account deletion remove the corresponding private data. The 1 MiB checkpoint, 8 MiB retention and 32-command outbox limits stay in force.

## Free-tier capacity

- **Render.** Using the SC-06C planning assumption of 0.1 CPU and 512 MB, the measured paired workloads consumed an average of approximately 0.15, 0.40 and 0.32 CPU cores. A CPU-only extrapolation yields approximately 3.5, 3.0 and 2.0 combined admitted commands per second at the measured command costs. Those ceilings are below the local offered rates, even before CPU scheduling, cold starts, TLS, WAN and other application work. Peak local backend RSS was 177 MiB across all final cohorts. Hosted writer capacity still requires measurement. [Render free service limits](https://render.com/docs/free) · [Instance types](https://render.com/pricing)
- **Neon.** The final local paired database occupied 13,973,183 bytes, including the schema and fixture data. At the planning allowance of 0.5 GB, a straight division by the 8 MiB logical quota gives about 59 fully utilized documents before capacity for anything else. Indexes, TOAST, churn, WAL, account rows and plan limits affect actual usage. The ten-slot pool and separate instance-lock connection still apply. Cross-service round trips and connection wait could make the observed local traffic materially slower. [Neon plans](https://neon.com/docs/introduction/plans)
- **Vercel.** The workspace proxies HTTP authorization, registration and checkpoints. The browser opens the authority WebSocket against Render. The measured socket traffic belongs to the Bun service path. Hosted edge, invocation, asset and proxy capacity remain unmeasured. [Deployment runbook](audit/PHASE-06-DEPLOYMENT-RUNBOOK.md) · [Vercel Hobby](https://vercel.com/docs/plans/hobby)

## Earlier SC-06D.2 readiness

**Baseline decision — HOLD.** At that stage the paired ten-writer cohort missed the browser p95 target and the free-tier resource estimates left little headroom. The subsequent constrained runs established the supported rate, burst recovery and local readiness decision. [Final capacity qualification](#final-capacity-qualification)
