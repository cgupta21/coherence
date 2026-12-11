# SC-05E history lifecycle and recovery

## Generation and undo boundaries

The 128th admitted command commits its revision, receipt, retained checkpoints and next generation together. The next generation starts at revision zero with the same checkpoint digest. A head that was already full before this change rolls over on its next valid write attempt. The application returns a generation change for that attempt so the writer can synchronize and submit from a fresh state.

A writer can close its undo horizon after draining its queue. The authority records the generation’s exact revision and digest and the acknowledgement time. An owner can close a generation after all its writers reach that frontier or by explicitly revoking outstanding writers. A capacity seal records which writers actually acknowledged and ends the other leases for that generation. Capacity is a storage and replay boundary. It gives no evidence that disconnected devices synchronized.

Accepted request IDs and fingerprints remain durable for eligible writers. A lost receipt can be recovered after rollover or restart. New commands from a sealed generation are rejected. The experimental editor can archive a rejected branch with its authored document and dependencies, then edit in the new generation while that recovery remains downloadable. A second unresolved recovery branch or an exhausted storage envelope requires review before further editing. Undo and redo start a new horizon after each seal.

## Retention and rollback

- Per-document checkpoint blobs use SHA-256 identity and lossless DEFLATE compression. Adjacent seals can reference one copy of identical bytes. Older raw archives remain readable. The archive reader verifies both the base and terminal checkpoints before use.
- Every retained checkpoint preserves its original Yjs text identities, formatting anchors, and retired-ID allocations. The compaction probe showed that rebuilding from identical visible content loses an existing anchor and makes a retired block ID reusable. The authority retains the original layout operations, tombstones and journal.
- `GET /api/docs/:id/authority/history` exposes sealed generations and their frontier counts, paged in groups of 100, alongside current limits and usage. An authorized collaborator can preview a generation at `GET /api/docs/:id/authority/history/:generation`.
- Only the owner can recover a generation through `POST /api/docs/:id/authority/history/:generation/restore`. The request supplies the exact live fence and either has a complete writer frontier or explicitly revokes outstanding writers. Restoration applies archived content as a new generation on the current CRDT and stores an independently readable backup of the displaced state. A stale request, corrupt checkpoint, missing media asset, or failed transaction leaves the active state intact.
- Account erasure removes private writer leases, receipts and offline authorship belonging to the erased account under the existing rules. Accepted shared contributions remain in other users’ documents. Permanent document deletion cascades compressed checkpoints, archives and journals. Archived content that references cleaned-up media cannot expose or restore that asset.

## Verified budgets

| Limit | Value |
| --- | --- |
| Active journal | 128 admitted commands per generation, then automatic rollover |
| Command envelope | 64 KiB at admission |
| Live and base checkpoint | 1 MiB each, verified by digest |
| Retained history | 8 MiB per document, including the live and base states, retained checkpoints, journals, experimental snapshots, migration originals, private authorship and estimated receipt and writer rows |
| Browser outbox | 32 commands, 96 KiB of branch edits, 60 KiB per edit and a 1.5 MiB account-scoped envelope |

The budgets leave room for multiple transitions in the qualified workloads. They are hard safety limits. If a retained-history or checkpoint limit blocks admission, the visible and durable document stay at the last accepted state and the client retains the affected draft for recovery.

## Qualification

The 264-command run included native text insertions, offline-authored inserts and anchored marks. Both databases crossed two capacity seals. The tests exercised a disconnected writer across both transitions, a duplicate at the capacity boundary, a pre-existing full generation, raw archive compatibility, account and document deletion, corrupted compressed payloads, and an injected seal failure after the final edit had been staged. Recovery after a backend restart preserved the current digest, receipts, and the newer accepted content. Both five-user Chromium cohorts resumed editing after a seal and downloaded the same older recovery draft afterward.

| Workload | Admission p50 / p95 | Journal replay p50 / p95 | Peak process RSS |
| --- | --- | --- | --- |
| PGlite before replay caching | 115 / 575 ms | 100 / 554 ms | 835 MiB |
| PGlite with replay caching | 27 / 57 ms | 4.2 / 10.8 ms | 814 MiB |
| Native PostgreSQL with replay caching | 13 / 33 ms | 2.3 / 7.3 ms | 118 MiB |

At 264 commands, the current checkpoint occupied about 26–27 KiB and the journal held about 41 KiB of actions. Three unique archived checkpoints compressed from about 38–40 KiB to 4.3 KiB. The final runs used 251–252 KiB of the logical retention budget and measured replay p95 at 14.1 ms on PGlite and 8.1 ms on PostgreSQL. The 32-command client outbox used about 8.2 KiB in the synthetic test. PGlite’s RSS includes its embedded database in the application process. PostgreSQL figures measure the application process rather than the separate database process.

The replay cache is process-local and bounded to four small documents. Reuse requires an exact generation, base digest, head digest and journal fingerprint. A candidate from a failed transaction cannot be reused against the previous durable head. Document and account erasure evict the relevant application cache state.

The duplicate-Yjs warning came from loading the backend’s installed Yjs 13.6.33 and the client workspace’s Yjs 13.6.27 in the same Bun process. The gated compiler now uses the backend module instance and checks constructor identity. A separate process produced a journal containing offline edits, undo and formatting with the client version. The backend replayed that journal to the same digest, and both browser cohorts synchronized through the backend version. The API still exchanges checkpoint bytes and plain command data with the compiler.

## Remaining SC-06 requirements

- Destructive compaction still needs a durable translation or identity-retaining representation covering source anchors, retired IDs, deleted text, offline dependencies and receipt proofs. Byte compression reduces archive storage but cannot stop the live CRDT from growing.
- Documents can reach the checkpoint and retained-history limits. The measured workload does not qualify large, heavily structural or long-lived histories. PGlite’s high process RSS also needs separate qualification for constrained hosts.
- Legacy draft reconciliation and review of conflicting anchored drafts remain explicit recovery workflows. Owner history controls are gated APIs and the regular workspace handoff remains unqualified.
- Multi-instance coordination, hosted compiler packaging and production-shaped retention policy remain outside the isolated qualification.
