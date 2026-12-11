# SC-05B Real-Time Command Synchronization

## Transport

The existing experimental command gate remains the entry condition. After a successful authenticated call to POST /api/docs/{documentId}/authority/ticket, a client opens /ws/authority with the single-use ticket. This ticket is bound to the document, signed session, command channel and issuing generation. The normal cookie Origin rules and Bearer authentication also apply. The legacy /ws route continues to deny command-format documents.

| Frame | Contract |
| --- | --- |
| Checkpoint | Full Yjs bytes, role, format, generation, revision and SHA-256 digest. Sent on connect, after a generation change, and when synchronization is requested. |
| Revision | A committed Yjs delta with the previous digest and new fence. Receivers merge the delta into a disposable copy and verify the resulting digest before updating the editor. |
| Receipt | The committed fence and request ID, delivered to the submitting connection. A retried identical command receives the original durable receipt. |
| Roster and presence | Server-derived identities, connection-scoped participants and their validated anchored selections. The caret is rendered at the selection head. Disconnect, session invalidation and collaborator removal remove that connection's state. |
| Sync and probe | A client can request the full checkpoint. The lightweight watermark probe detects missing final revisions even if no later edit arrives. |

Server frames carry a monotonically increasing sequence per socket. The client ignores duplicates and older sequence numbers, and automatically requests a checkpoint when it detects a gap or a digest mismatch. Renderer state stays separate from speculative edits. The client sends an identical pending request again after acknowledgement loss or reconnect. The REST command and checkpoint routes remain available with the same request ID, fence and durable receipt. REST and WebSocket submissions both use the SC-05A admission transaction. Revisions are published after commit.

## Supported editing intent

- Native text insertion uses a stable Yjs source cut with forward affinity, including at paragraph boundaries. A retained historical authoring digest is checked before resolving a concurrent request. A moved live slice continues to receive its original anchored insertions.
- A stale deletion masks only the Yjs items present in the authored selection. Peer insertions into that range remain visible. Formatting uses source-level relative ranges, so marks can follow text through a split or join. Local undo and redo are scoped to the registered writer.
- Splits, joins and supported structural or media edits reuse the SC-04D translator to obtain stable placement IDs and source anchors. The server checks parent, type, attributes or neighbors where applicable. It rejects genuinely competing layouts, such as a second split at a boundary already moved into a new block, and preserves the original draft.
- Stale numeric steps are interpreted only at their original checkpoint. The authoritative document receives the resulting anchored operations or one exact-checkpoint command. Journal replay restores the same JSON ordering and Yjs identities as the committed transaction.

## Limits and SC-05C requirements

The browser adapter is synthetic and keeps one durable pending command per tab. It can buffer ordinary online keystrokes while that command is being acknowledged. Buffer contents and drafts are scoped to the fixture, document, account and tab. Full offline multi-command replay, nested clipboard conflicts and IME composition remain separate qualifications. Real-time controls and awareness are exercised in the experimental editor rather than exposed through the production editor.

Commit notification is local to the existing single-owner server. Multi-instance notification, fuller load and reconnect testing, and hosted packaging need separate work. Replay currently runs while the admission transaction holds the document lock and retains the SC-05A history budgets.

## Verification and measurements

Six real Chromium cohorts exercised the two editors with 2, 5 and 10 users. They covered real same-line and different-line typing, directional awareness, an intentionally dropped receipt, duplicate delivery and a reordered revision. The socket suites also exercised typing during splits and joins, observed deletion, formatting, media movement, selective undo and redo, competing structural edits, a generation transition and a REST write observed live over WebSocket.

The server run passed 40 targeted tests, including the same six concurrency configurations on both PGlite and a disposable native PostgreSQL 18 instance. The PostgreSQL test ran concurrent transactions against the same document and verified that an injected receipt-write failure did not advance the head. Another 28 model, cache and compatibility regressions passed.

| Same-cursor burst | Writers | Slowest socket observes final revision | Median admission | Median replay |
| --- | ---: | ---: | ---: | ---: |
| Documents, PGlite | 2 | 32.64 ms | 19.66 ms | 1.36 ms |
| Documents, PGlite | 5 | 42.74 ms | 7.55 ms | 0.81 ms |
| Documents, PGlite | 10 | 55.32 ms | 4.69 ms | 0.55 ms |
| Quick Notes, PGlite | 2 | 8.02 ms | 4.09 ms | 0.51 ms |
| Quick Notes, PGlite | 5 | 19.77 ms | 3.78 ms | 0.25 ms |
| Quick Notes, PGlite | 10 | 41.48 ms | 3.84 ms | 0.41 ms |
| Documents, native PostgreSQL | 2 | 42.52 ms | 41.57 ms | 1.43 ms |
| Documents, native PostgreSQL | 5 | 55.19 ms | 26.85 ms | 0.52 ms |
| Documents, native PostgreSQL | 10 | 103.76 ms | 37.04 ms | 0.58 ms |
| Quick Notes, native PostgreSQL | 2 | 8.31 ms | 8.04 ms | 0.42 ms |
| Quick Notes, native PostgreSQL | 5 | 23.31 ms | 14.91 ms | 0.35 ms |
| Quick Notes, native PostgreSQL | 10 | 42.19 ms | 24.39 ms | 0.40 ms |

The comparable 10-user Chromium bursts reached the final rendered revision in about 507 ms for Documents and 467 ms for Quick Notes, including browser input dispatch. The table reports loopback socket timing from the burst start to the last observing peer. The benchmark uses small synthetic documents and includes transaction queuing in admission time.

The Bun server's sampled working set rose from 284.3 to 370.1 MiB and cumulative CPU from 0.92 to 7.19 seconds in the PGlite run. With native PostgreSQL the Bun working set rose from 54.2 to 101.6 MiB and CPU from 0.09 to 3.33 seconds. The later sample was taken during the final 10-user cohort. Native PostgreSQL's separate process and Chromium are outside those process samples.
