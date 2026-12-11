# SC-06C load, performance and storage qualification

## Verdict

**CONDITIONAL PASS for local integrity, recovery, and storage limits.** All six room profiles converged on native PostgreSQL, with 1,025 committed commands and six automatic rollovers across the qualified runs. The ten-writer rooms passed the correctness checks and took about 38 seconds at p95 for a wave to reach all editor replicas. Sustained interactive performance on the existing free tier remains unqualified.

## Scope and reproduction

The qualification uses the regular anchored Documents and Quick Notes workspace, Chromium, the authenticated command WebSocket, and a disposable native PostgreSQL 18.6 cluster. The local host ran Windows with 12 visible logical processors, Bun 1.4.4 and Node 26.13.1. The frontend ran in Next.js Webpack development mode. The fixture used a ten-connection application pool, a separate advisory-lock connection, a separate SQL observer, PostgreSQL defaults for write durability, and a 32 MiB local database buffer pool.

The preceding phases cover the format and export baselines, isolated authority, concurrent and offline intent, lifecycle and security, and the three-engine input matrix. SC-06C reuses those results. [SC-04E](sc04e-export-history-performance.md) · [SC-05B](sc05b-realtime-command-synchronization.md) · [SC-05C](sc05c-multi-command-offline-recovery.md) · [SC-05E](sc05e-history-lifecycle.md) · [SC-06B](sc06b-browser-input-compatibility.md)

Run from the repository root with the installed dependencies and Chromium. Choose a fresh evidence name for each run. The script starts and stops a dedicated PostgreSQL cluster bound to loopback. Its database, log, per-cohort summary JSON and 500 ms backend samples are under the ignored `.cache` directory. The launcher restores the caller's environment on exit.

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = "$env:LOCALAPPDATA\ms-playwright"
./scripts/sc06c-local.ps1 -Evidence sustained -Rounds 22 -PaceMs 750
./scripts/sc06c-local.ps1 -Evidence limits -Storage
```

`-Counts '5,10'` selects cohorts. The latency table uses `-Rounds 22 -PaceMs 750` in the two-writer acknowledgement regression and the final 5- and 10-writer run. The earlier baseline and failure investigation used 26 rounds and 650 ms. `-IdleMs`, `-PgBin` and `-Port` select the retirement interval and the local PostgreSQL installation. The script provisions fresh synthetic data and temporarily enables the experimental authority. The application's default-off and production gates are intact. [Launcher](../scripts/sc06c-local.ps1) · [Browser harness](../client/test/anchored-load-browser.ts) · [Native limit harness](../server/test/sc06c-storage.ts)

## Workloads and measurements

- Each cohort used two concurrent rooms, one Document and one Quick Note, with 2, 5 or 10 independent writers per room. Each writer had an authenticated context and a tab per room. The model starts each writer on an identifiable text lane and fills the rest of the document with prose.
- The browser dispatched ProseMirror typing chunks and bold toggles through the regular editor binding. It exercised paragraph split and join, with the writing author issuing toolbar undo and redo while peers wrote independently. The sustained segments used 22–26 waves after setup and fault handling, with 11 ms staggering within each room and 650–750 ms minimum start-to-start wave intervals. The next wave waited for the previous edits to drain, so slow runs offered a lower effective edit rate.
- Two contexts edited both rooms while offline and reconnected together. A live peer continued writing in the 5- and 10-writer rooms. One Quick Note used 32 pending commands and compared the raw durable browser envelope before and after the attempted 33rd. The 2-writer rooms independently dropped one receipt and interrupted one connection after commit, then required a duplicate durable receipt.
- The expected lane ledger was independent of the editor. It compared exact text, paragraph structure and bold ranges in every live replica. A separate PostgreSQL query checked stored text, journal and receipt counts, the generation and revision, original block identity, and the SHA-256 digest of the Yjs bytes served by the authenticated API.
- Propagation percentiles are nearest-rank values. Command wire timing runs from the first observed command send to the last matching peer frame, for revisions observed on every tab. Browser wave timing runs from dispatch to all live ProseMirror views matching the expected result. It includes the Playwright driver and the configured stagger. Admission includes SQL transaction queuing. The server's replay timer covers reconstruction of the generation and, where applicable, the offline predecessor chain. Payload sizes are UTF-8 JSON observed on the browser WebSockets. TCP, TLS and compression overhead are outside this count.
- Browser memory is sampled summed Windows working sets and post-GC JS heap across the cohort's live tabs. The totals can include shared native pages. Browser CPU uses the CDP process counters, which reset for retired renderers. Backend CPU and RSS are from the Bun process alone. The separate PostgreSQL process is represented in the connection counts and storage measurements.

## Latency and traffic

Times are p50 / p95 / p99 in milliseconds. Each row covers one room while the other room in the cohort was active. The 2-writer rows include deliberate acknowledgement and connection faults.

| Room and writers | Commits | Command to last wire frame | Dispatch wave to all browser replicas | Admission | Authority replay | Reconnect and convergence | WebSocket payload |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Document, 2 | 66 | 215 / 382 / 544 | 447 / 779 / 1,633 | 150 / 298 / 451 | 12 / 41 / 46 | 1.41 s | 0.39 MiB |
| Quick Note, 2 | 66 | 174 / 320 / 385 | 413 / 633 / 897 | 129 / 265 / 282 | 11 / 25 / 29 | 1.43 s | 0.39 MiB |
| Document, 5 | 148 | 897 / 3,870 / 5,127 | 2,306 / 5,499 / 7,046 | 725 / 3,465 / 4,415 | 38 / 146 / 207 | 10.12 s | 2.65 MiB |
| Quick Note, 5 | 173 | 797 / 4,454 / 6,624 | 2,421 / 6,059 / 7,924 | 608 / 3,979 / 5,873 | 63 / 327 / 473 | 10.11 s | 2.50 MiB |
| Document, 10 | 286 | 5,886 / 25,528 / 32,730 | 13,679 / 38,476 / 40,013 | 5,411 / 24,187 / 31,441 | 156 / 496 / 737 | 6.00 s | 14.74 MiB |
| Quick Note, 10 | 286 | 5,645 / 25,742 / 31,932 | 13,019 / 38,065 / 38,362 | 4,982 / 23,882 / 30,660 | 110 / 527 / 930 | 6.03 s | 12.65 MiB |

The 2-writer rooms each contributed 29 browser waves and the larger rooms each contributed 28. At that sample size, the browser-wave p99 is the maximum observed wave. Wire sample counts ranged from 64 after the injected interruption to 286. The 5-writer Note's reconnect includes a 32-command queue. The 10-writer reconnect used four offline edits per paused writer per room.

## Resource consumption

Backend samples cover the paired workloads from the first edit through convergence. Browser working sets are sampled at the start, at the end, and after all tabs in that cohort close.

| Writers per room | Duration | Bun CPU | Bun RSS start / peak / end | Pool connections / waiters, peaks | Browser CPU | Browser JS heap start / end | Browser working set start / end / after close |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 24.8 s | 10.8 CPU-s | 81 / 119 / 116 MiB | 10 / 0 | 46.5 CPU-s | 69 / 80 MiB | 1,236 / 1,347 / 142 MiB |
| 5 | 99.8 s | 84.7 CPU-s | 71 / 129 / 126 MiB | 10 / 12 | 326.1 CPU-s | 171 / 210 MiB | 2,918 / 3,067 / 149 MiB |
| 10 | 520.8 s | 403.3 CPU-s | 111 / 152 / 135 MiB | 10 / 82 | 1,925.4 CPU-s | 357 / 439 MiB | 5,662 / 3,685 / 90 MiB |

After all 20 tabs disconnected, Chromium had zero renderers. The server cleared both rooms, all peers, room checkpoint bytes and presence views. After 33 seconds Bun RSS was about 93 MiB and the application pool had zero open connections and waiters. PostgreSQL showed the advisory-lock connection and the observer. The longer successful run still produced a peak of 82 checkout waiters under combined editing and control traffic. Across the final 5- and 10-writer run, the server absorbed 2,809 overlapping retries and 3,208 unchanged awareness updates. The two-writer fault regression also verified two deliberately overlapping retries followed by recovery of both committed receipts.

## Long-lived document growth

All sizes below are bytes, except visible text, which is counted in UTF-16 code units. Each seal advanced the generation and reset revision and writer registration. The 5-writer Document and Note finished with 429,165 and 459,430 logical retained bytes. The 10-writer rooms reached two seals each. Independent SQL reads inflated and verified the base and terminal checkpoint SHA-256 values through every recorded seal and matched them to the previously observed live fences.

| Room and commits | Visible units | Live checkpoint | Unique archive raw / compressed | Journal actions | Receipt tuples | Private authorship | Logical retention |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Document, start | 50,289 | 58,633 | 0 / 0 | 0 | 0 | 0 | 122,386 |
| Document, 128 | 51,482 | 128,474 | 187,107 / 11,170 | 60,066 | 34,432 | 22,585 | 475,697 |
| Document, 256 | 52,755 | 201,280 | 388,387 / 26,214 | 121,803 | 70,912 | 45,485 | 841,438 |
| Document, 286 | 53,030 | 217,661 | 388,387 / 26,214 | 136,055 | 79,462 | 50,749 | 904,215 |
| Quick Note, start | 4,166 | 5,894 | 0 / 0 | 0 | 0 | 0 | 16,908 |
| Quick Note, 128 | 5,359 | 76,065 | 81,959 / 8,180 | 60,152 | 34,432 | 22,585 | 367,975 |
| Quick Note, 256 | 6,632 | 148,991 | 230,950 / 21,558 | 121,929 | 70,912 | 45,485 | 732,330 |
| Quick Note, 286 | 6,907 | 165,432 | 230,950 / 21,558 | 136,201 | 79,462 | 50,749 | 795,187 |

Each final 10-writer room had 286 journal and receipt rows and 284 private authorship rows. The workspace uses the authored envelope for normal online steps as well as disconnected steps. Four pending edits used 120,955–120,957 bytes in the 10-writer Document and 50,996–50,998 bytes in the 10-writer Note. The draft sizes include their starting checkpoints.

## Storage limits

| Boundary | Native PostgreSQL result |
| --- | --- |
| 1 MiB live checkpoint | Admitted an edit from a 1,045,389-byte seed and saved a 1,045,463-byte checkpoint in 102 ms. A 7,392-code-unit offline-authored insertion returned `413 history-limit` in 155 ms. The original checkpoint bytes, digest, visible text, journal, receipt and private authorship counts were unchanged after the rejection. |
| 8 MiB logical retention | Four owner snapshots brought a document with an 892,168-byte live checkpoint to 8,361,632 retained bytes. A 41,664-code-unit offline insertion would fit the checkpoint limit and exceeded the retention budget. The command was rejected in 143 ms and a fifth snapshot was also rejected. The previous snapshot remained readable and the failed writes left zero journal, receipt or authorship rows. |
| 32-command browser outbox | A five-writer Quick Note staged 32 edits in a 34,902-byte envelope. The 33rd edit displayed the command-limit alert and left the envelope byte-for-byte intact. Its 32 commands subsequently contributed to the converged SQL checkpoint. |

Logical retention includes the live and base states, compressed archived checkpoints, journal and private authorship payloads, snapshots and estimated row charges. PostgreSQL physical storage also depends on TOAST, indexes, table churn and vacuum. The limit tests used actual admitted commands and owner snapshots. The appendix figures for payload bytes therefore differ from the logical quota charge. [Quota implementation](../server/src/commandAuthority.ts)

## Confirmed bottlenecks and fixes

- The first ten-writer run filled all ten pool slots and reached 46 sampled PostgreSQL checkout waiters after its first rollover. The authority admitted same-document writes into separate transactions, and those transactions consumed connections while waiting for the same document lock. The client subsequently timed out waiting for convergence. A process-local per-document queue now orders command transactions and event publication before checkout. The SQL row lock, writer and generation checks, transactional budget checks, and durable receipt still govern each write. Separate documents retain independent admission queues. [Command admission](../server/src/commandAuthority.ts)
- With the receipt watchdog firing under load, byte-identical retransmissions queued behind their original command on the same socket and repeated the durable-receipt transaction. The socket now absorbs those overlapping retries while the original request is queued or running. Later retries and new connections still use durable receipts. The targeted fault path repeats a command before commit and retries it again after suppressing its receipt. [Command transport](../server/src/commandSocket.ts)
- Typing and away updates could build a presence view without evaluating any text anchors, and identical sanitized values triggered another fan-out. The transport opens a view for selections that need resolution and emits changes to the sanitized value. An older asynchronous selection cannot replace newer awareness. The socket retains per-message admission and awareness rate checks, server-derived identity and selection validation. [Command transport](../server/src/commandSocket.ts)
- The former 128 KiB per-document cache cutoff made larger live states cold on every command. The replay cache shares the same 2.5 MiB aggregate encoded allowance across at most four active documents and retains at most four author checkpoints per cached document. The 256 KiB journal eligibility limit and exact generation, base, head and journal fingerprint checks still apply. The allowance estimates encoded checkpoint size. Actual process RSS includes Yjs models, indexes and runtime allocation. [Command replay](../client/test/prototypes/sc04d/command-journal.ts)
- Under sustained load some tabs received the closing revision while waiting for the successor checkpoint. They could still stage a fresh edit against the closing writer. The last revision now carries the committed successor fence. The workspace pauses fresh edits on the closing generation and resumes with the successor's writer and outbox base. A draft already authored in the old generation still follows the explicit recovery path. [Command client](../client/test/prototypes/sc05b/command-client.ts) · [Workspace session](../client/src/lib/anchored/session.ts)

The isolated compiler comparison used the same 173,437-byte checkpoint and 32 authored insertions in both modes. It forced cold replay as in the former above-128 KiB path, then ran with the shared cache. Both modes produced identical 190,631-byte states and the same SHA-256 digest. These compiler timings exclude PostgreSQL and browser work.

| Compiler mode | Total command p50 / p95 / p99 | Replay p50 / p95 / p99 | CPU time |
| --- | ---: | ---: | ---: |
| Cold on every command | 251 / 829 / 855 ms | 190 / 704 / 714 ms | 13.56 CPU-s |
| Shared replay cache | 87 / 133 / 142 ms | 15 / 24 / 27 ms | 2.98 CPU-s |

The targeted SQL authority test passed rollback, receipt deduplication, fencing and restart. All 18 targeted slice, outbox and format tests passed. Client and server TypeScript and scoped client ESLint passed.

## Remaining storage and scalability risks

- Each successful edit can grow the live representation. Rollover retains the current Yjs state and the archive preserves text identities and retired block IDs. Archive compression bounds part of the disk cost. Destructive compaction remains a release limitation until stable identity, fence, receipt and recovery preservation can be demonstrated.
- A 1 MiB binary checkpoint needs about 1.33 MiB of base64 before the envelope adds commands and metadata. A retained recovery copy can consume the rest of the 1.5 MiB per-document envelope. Browser-wide storage can fill earlier with several documents or account scopes.
- The application queue protects checkout capacity. It still serializes commands within each room, and two busy rooms share one Bun event loop. The fixtures qualify minutes of sustained activity. Large variation in edit payloads, many warm documents, memory churn over hours, concurrent uploads and reconnect storms outside the measured pattern remain open.
- The frontend proxy and direct WebSocket paths cross public network boundaries in the hosted architecture. Cold starts, Neon round trips and lock recovery, Render CPU throttling, Vercel proxy overhead, and WAN p99 propagation require separate measurement. The single-instance ownership model still applies. [Deployment runbook](audit/PHASE-06-DEPLOYMENT-RUNBOOK.md)

## Practical capacity and the hosted architecture

- **Local collaboration.** The paired rooms averaged 5.33, 3.22 and 1.10 durably accepted commands per second for 2, 5 and 10 writers per room. These are driven rates for the measured payload and pacing. The 2-writer room waves generally completed within a second. The 5- and 10-writer results establish correctness under pressure and expose multi-second queue tails. Treat the largest cohort as a stress case for this architecture.
- **Document headroom.** The 10-writer runs grew the live checkpoint by about 556–558 bytes per committed command and logical retention by about 2.7 KB per command. A linear projection from the observed endpoints leaves roughly 1,500–1,600 more similar commands before the 1 MiB live ceiling. A snapshot, long paste or more structural churn can consume the budget faster. The application already reaches uncomfortable interactive latencies well below either byte limit.
- **Render.** Using 0.1 CPU and 512 MB as the free-instance planning comparison, measured Bun demand across the paired rooms was approximately 0.44, 0.85 and 0.77 logical cores on the local Windows host. The simple compute-only ratio `0.1 × commits / CPU-seconds` gives about 1.2, 0.38 and 0.14 commands per second for the entire application at the measured costs. The measured RSS is below the nominal memory size. Linux memory accounting, cold starts, transfers and shared CPU scheduling affect hosted headroom. These figures give no hosted writer count or latency guarantee. [Render free instance information](https://render.com/docs/free) · [Render instance types](https://render.com/pricing)
- **Neon.** The ten-slot application pool and separate direct lock connection are the relevant application-side limits. The local database occupied 13,768,383 bytes including schema and fixture data. At a hypothetical 0.5 GB storage allowance, a simple logical-budget division gives about 59 documents that each use the full 8 MiB. PostgreSQL physical usage, other application tables, backup retention, and branch or compute allowances change that estimate. Hosted TLS, lock latency, compute activation and cross-service latency were outside this test. [Neon plans](https://neon.com/docs/introduction/plans)
- **Vercel.** The existing same-origin HTTP rewrite carries authentication, registration and snapshot requests. The browser opens the command WebSocket against Render directly, so the socket payload totals describe Render traffic. The frontend ran in local Webpack development mode. The measurements give no hosted Vercel asset, proxy, invocation or bandwidth capacity guarantee. [Deployment runbook](audit/PHASE-06-DEPLOYMENT-RUNBOOK.md) · [Vercel Hobby](https://vercel.com/docs/plans/hobby)

## SC-06D readiness

**Ready for SC-06D as an opt-in local performance and storage follow-up.** Hold any rollout or hosted capacity sign-off. The measured ten-writer queue tails, free-tier CPU gap, and unqualified long-term compaction make this a local integrity qualification.
