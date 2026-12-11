# SC-05C multi-command offline recovery

## Browser behavior

The experimental Documents and Quick Notes browser fixture can continue editing on a private copy of its last authenticated checkpoint while disconnected. Each command and its original predecessor are saved in one account-scoped storage envelope before the editor publishes the optimistic view. The outbox restores that checkpoint and command chain on reload. It keeps receiving authoritative revisions independently of the local draft. After replay, the editor switches back to the verified live projection.

The account, backend and document determine the storage scope. A Web Lock permits one active outbox owner per scope. A second tab shows that the outbox is already open. The browser verifies the signed-in account before network replay. An already verified tab can restore its own draft while offline. The account cleanup flow removes only that account’s outbox envelopes and closes active experimental editors that observe the cleanup marker.

The browser stops accepting new edits at 32 commands per active branch, 60 KiB per command, 96 KiB for the branch journal, or 1.5 MiB for its complete storage envelope. Browser quota errors and failed compound edits preserve the previous authored state. The editor shows a warning and offers a draft download. A recovery download includes the original checkpoint, command chain, acknowledgement status, reason for rejection and authored document. The editor can continue after a recoverable conflict if a new branch and the retained recovery copy fit the storage envelope. Two consecutive conflicted branches require review before more edits.

## Admission and identity

WebSocket and REST commands use the same authenticated authority. The offline envelope includes the original format, generation, revision, digest, registered writer, request ID, ordinal and predecessor. The authority reconstructs the private author branch using the exact digest-checked checkpoint and the writer’s own durable predecessors. It interprets editor offsets only on that original branch. Admission to the live head uses source anchors, observed text item IDs, anchored marks and structural placement checks.

Each offline insertion allocates a stable source and a distinct Yjs client namespace for that writer and ordinal. Sequential commands can target those identities before they are admitted. An inserted source keeps an anchor to its parent source so a peer insertion can remain live when a selective undo removes the parent placement. A paragraph join on each side of a split follows the original text edges when they still meet in adjacent sibling paragraphs. The authority refuses a history operation if it would hide a later contribution.

The private authorship table stores commands and deterministic conflict outcomes. Successful admission commits the authoritative update, journal entry, authorship record, receipt and head together. A semantic conflict saves the original private command and its outcome without advancing the live head. Later commands reconstruct their original context, so a command whose provisional source never reached the live document can be recovered while an independent command still commits. Retries reuse the same request ID, ordinal and fingerprint. Each writer’s lease belongs to a specific account, credential and generation.

A sealed generation can acknowledge previously committed receipts. It rejects new admissions. Viewer downgrades and collaborator removal retire the old write lease, including after a later invitation. Account erasure and permanent document deletion cascade private authorship through the existing writer foreign keys. Previously committed shared text follows the existing shared-content retention rules. Access loss blocks replay immediately at the authority. A previously verified browser can still recover its own local draft, subject to account cleanup. Offline copies on another device cannot be erased by the server.

## Remaining integration work

- Conflicting structural moves, incompatible joins and selective history operations that would hide later changes require an explicit draft download. Recovery files are reviewable and do not have an automatic import or merge workflow.
- Offline undo and redo cover the current authored branch. After acknowledgement the live authority handles online undo and redo. A new disconnected branch cannot undo commands from an earlier branch while it lacks the authority’s live history.
- Scope locking requires Web Locks. An offline reload uses the verified tab’s browser session storage and an available editor shell. Cold start without that shell, cross-engine behavior, and full IME and clipboard coverage remain unqualified.
- The retained server journal and archive budgets still apply. Reconstructing a bounded queue and its authority history adds replay cost. Destructive compaction, migration and multi-instance deployment require later phases.

The application’s experimental format gate stays off by default. The SQL change only adds private outbox authorship storage. Legacy documents and their editor paths keep their existing format.

## Qualification evidence

| Scenario | Verified result |
| --- | --- |
| Documents, five Chromium users | Two disconnected authors edited from the same checkpoint while a third edited online. The first author reloaded with 21 pending commands. Replay resumed after a lost receipt and an interrupted socket. All clients and the reopened checkpoint contained the intended 25 committed changes. |
| Quick Notes, five Chromium users | The same edit families passed with the other offline author reconnecting first. Formatting, a split, a join, observed deletion, selective undo and redo, and the concurrent online insertion survived. |
| Sealed generation | Both browser cohorts retained a downloadable authored draft. A new command from the previous generation left the live checkpoint unchanged. |
| Model and storage | The active outbox rejected the 33rd command without changing durable or visible state. Partial editor failures and browser quota failures rolled back locally. Selective undo kept an insertion anchored to previously authored text. |
| Command authority | Isolated PGlite and native PostgreSQL fixtures exercised a conflicting predecessor, dependent recovery, independent replay, durable receipts, duplicate delivery, restart, and injected transaction rollback. Direct SQL checks confirmed account and document erasure removed the corresponding private authorship rows. The deleted collaborator’s previously committed shared content remained until the owner deleted the document. |

The 21-command browser outbox held 5,754–5,755 bytes. Reconnect and convergence took about 3.9 seconds in the final fault-injected runs, including browser rendering and receipt recovery. Median server journal and authorship replay took 46 ms for Documents and 28 ms for Quick Notes. Chromium’s page heap grew from 5.2–5.4 MiB to 7.1–7.8 MiB while the queued draft was open. The 32-command model test used 8,412 bytes and staged the queue in 492 ms. These figures describe the synthetic fixtures.
