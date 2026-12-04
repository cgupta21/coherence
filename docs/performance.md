# Collaboration performance and operating envelope

Phase 04A measures the existing single-owner Bun/PostgreSQL architecture. It does
not establish production capacity or a service-level objective. Results and exact
sample data are in [the Phase 04A report](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-04A-REPORT.md) and its evidence
directory. Earlier security restrictions and unresolved findings remain in force.

Phase 04D repeats the memory, SQL and wire benchmarks on the hashed CSP build.
Its [report](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-04D-REPORT.md) separates fresh measurements from Phase 04A
history. The current saver still writes complete snapshots. The per-batch SQL
transaction remains the boundary for applying a server-side read deadline through
a transaction pooler. Single-client statement counts include that boundary.

## Work done for each edit

One server room owns a Y.Doc. Authorized incremental updates broadcast to its
recipients. The serial saver coalesces edits for 800 ms, encodes the complete state,
projects searchable text and writes one PostgreSQL row. A revision-specific fence
resolves after that write; the client requests an acknowledgement after 150 ms.
Neither delay was shortened for these benchmarks. Serial writes capture state when
the write starts, so an older snapshot cannot overwrite a newer snapshot. Snapshot
encoding/projection failures now reject fences, retain dirty state and follow the
same retry policy as failed writes. No successful acknowledgement is fabricated.

Sheet preview generation counts accumulated characters rather than repeatedly
joining all accumulated cells. Ordering, the 200,000-character final index cap,
the per-sheet collection threshold and the complete cell count are preserved.
Full-state persistence, initial transfer and fan-out still grow with document size.

Session resource creation lives in a separate binding factory whose function identity
is fixed at module initialization. Production heap tracing found that callbacks
created within the hook render scope retained a chain of previous, already destroyed
providers and Y.Docs. Merely calling destroy was insufficient. The production build
must preserve the factory boundary. Stable activity callbacks follow a current-session
ref instead of capturing each render's provider. The explicit memory probe checks
bounded retirement after same-page switches, rather than inferring collection from
RSS. It uses forced GC separately from latency measurements. The observed bound is
one already-destroyed prior core per context; complete zero retention is not claimed.
Overall browser heap indicators still drift during churn, so this does not certify
the entire UI as leak-free. See the report for the failed strict-zero probes and
the retained object, listener and heap measurements.

## Authorization work and failure policy

Phase 02C already supplied the single in-flight sweep guard, capped independent
JWT deadline timers and checks at each protected processing/send boundary. Phase
04A retains those protections. Concurrent sweep requests share one promise.
Admitted room sockets are grouped by unique account/document pair; duplicate tabs
share the read. At most 128 pairs enter each batch. There is no authorization cache
between sweeps. Owner/membership, deletion and token generation are read together.
After every await, closed/expired connections are ignored and role notification
revisions prevent a delayed result from overwriting an immediate downgrade.

Each PostgreSQL authorization read checks out one pool connection exclusively,
begins a short transaction, sets a 5-second server-side `SET LOCAL statement_timeout`,
runs the read with a 5-second client deadline, then commits before returning the
connection. The transaction restores the setting and keeps the commands on one
backend through a transaction pooler. Failure destroys that connection/transaction.
This costs four SQL statements per successful batch; metrics distinguish statements from
application database calls. Other persistence queries keep their existing policy.
Pool acquisition has its existing 15-second timeout. A separate 10-second total
sweep budget includes acquisition, all chunks and application delays.

Read failure closes the affected batch with 1011. Later fresh sessions can retry
once the database recovers. A total-budget overrun closes all document sockets,
refuses new admission and requests normal instance retirement. It never launches
a replacement sweep alongside an unresolved read. The normal drain retains database
ownership, waits for accepted work, persists and closes; its existing 25-second
hard deadline still applies if a driver/native operation cannot finish. A process
manager must restart the retired instance. Embedded PGlite cannot interrupt a
native read: it relies on that fail-closed retirement policy. No supervisor or
additional hosted service was configured by this work.

With the default 30-second interval and a responsive event loop, database-side
revocation missed by immediate notifications is expected to disable access within
40 seconds (interval plus total budget). Failed reads disable affected sockets
earlier. Already accepted edits remain eligible for persistence. JWT expiry does
not depend on database response, pool availability or the periodic sweep. Queued
network bytes and previously cached offline data cannot be recalled.

## Limits and recovery

| Resource | Current bound and meaning |
| --- | --- |
| Incoming/outgoing synchronization message | 16 MiB per message, including protocol framing; this is not a supported document-size guarantee |
| Bun transport backpressure and browser buffered sends | 16 MiB; an excessive/dropped send closes for reconciliation |
| Initial complete Yjs state | Must fit one synchronization message; no chunking exists |
| Explicit size retry preflight | Encoded state at most 16 MiB minus a 16-byte framing margin; passing does not guarantee all future frames fit |
| Deferred remote work during composition/input holds | 4,096 frames and 32 MiB; overflow reconnects using retained CRDT state |
| Awareness input | Existing 64 KiB packet, schema/identity validation and rate controls remain |
| Persistence | Complete bytea snapshot; no new per-document database quota or incremental log |
| Search projection | Existing final sheet/slides index cap 200,000 characters; rich-text behavior unchanged |
| Media | Defaults: 25 MiB per private file, 250 MiB per document, 200 MiB in-flight reservation budget; independently configurable validated limits |
| JSON HTTP body | Default 1 MiB, independent of binary collaboration frames |
| Idle room cleanup | 30 seconds after the last socket; failed persistence retries after 5 seconds and retains the room |

Many small accepted edits can grow a complete state beyond one-frame capacity.
The size check bounds messages, not total CRDT state. Tombstones, structure,
metadata and binary data also contribute to encoded size; visible character count
is not a size budget. No aggregate document cap or compaction migration was added.
Private media is stored separately; its upload allowance does not enlarge Yjs frames.

An oversized outgoing client update is stopped before transmission. Server sends
also check message size; close code 1009 stops automatic reconnects. The editor
shows **Sync size limit — export local changes**, keeps its Y.Doc/account-scoped
IndexedDB draft and does not report Synced. Export a local copy before changing it;
reduce the draft, then explicitly choose **Retry sync**. An oversized server state
may require an authorized operator to preserve/export it and move recovered content
into a smaller document; repeated client retries cannot shrink server state. Avoid
clearing IndexedDB as a recovery step. Authorization and format gates still apply.

## Reproducing measurements

Provision locked dependencies, an installed browser and an isolated loopback
PostgreSQL audit account permitted to create/drop disposable databases. Never load
production dotenv files. From the repository root, set `PG_TEST_URL` explicitly:

```powershell
$env:PG_TEST_URL='postgresql://audit@127.0.0.1:4649/postgres'
node scripts/performance.mjs micro my-micro-run
node scripts/performance.mjs deadline my-deadline-run
node scripts/performance.mjs disconnect my-disconnect-run
node scripts/performance.mjs stall my-stall-run
node scripts/performance.mjs protocol my-protocol-run
node scripts/performance.mjs retirement my-retirement-run
# First build client with API_PROXY_TARGET http://localhost:4651 and
# NEXT_PUBLIC_WS_URL ws://localhost:4651/ws, as scripts/verify.mjs does.
node scripts/performance.mjs browser my-browser-run
node scripts/performance.mjs memory my-memory-run
```

Choose a fresh label for every attempt. Each micro run has three repetitions,
each owning a fresh database and five samples per workload. The browser soak
requires 900–1,800 seconds (`PERF_SECONDS`, default 900), ten isolated contexts and
ports 4650/4651. The protocol lane uses port 4669. Logs and data stay under ignored
`.cache/phase04a/<label>`. The controller drops only databases it created, including
on child failure. Run one expensive lane at a time. The instrumentation preload
is explicitly benchmark-only; the application does not expose a metrics endpoint.

`PERF_DB_DELAY_MS=25` adds a deterministic wait before each authorization/read call
in the micro harness. It models application-visible response delay, not PostgreSQL
execution or an operating-system network emulator. A separate real `pg_sleep`
probe verifies SQL timeouts and recovery. The protocol lane includes a 25 ms
outbound-send shim. It uses real WebSockets but has no browser rendering. The
micro lane calls server functions with in-process recipients and real PostgreSQL;
its RSS includes all synthetic Yjs clients. Keep these measurements separate.

The browser soak samples aggregate server resources, pool state, save fences,
sweep counts, event-loop maximum delay and Chromium heap indicators. Snapshots
include instrumentation and startup costs. Restarts create separate server epochs;
a restart's memory drop is not evidence of a leak fix. RSS includes allocator and
runtime reservations; compare live room/socket/fence cleanup and browser heap
behavior rather than requiring RSS to return immediately to its initial value.

## Architecture choices

Retain full-state batching for the measured local envelope. Chunked initial sync
would address the one-frame ceiling but needs a versioned protocol, bounded
assembly, interruption handling and compatibility testing. An incremental update
log needs schema migration, ordered durable revisions, replay, retention,
compaction and recovery tooling; it reduces write amplification at operational
cost. Off-thread preview processing needs a revision fence so search data cannot
silently replace newer projections. Snapshot compaction must preserve all offline
client merge/recovery semantics. None is justified merely by a smaller micro score.

Distributed ownership/horizontal scaling would require room routing, fenced
ownership, shared invalidation/presence and handover/recovery semantics; Redis or
a queue alone would not supply them. Retain the single-instance PostgreSQL lock
and existing handover protection. Revisit architecture using production-safe
telemetry and representative document structures before expanding the envelope.
