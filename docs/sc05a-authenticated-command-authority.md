# SC-05A Authenticated Command Authority

## Scope and storage

The command format is anchored-slices/1. The REST authority requires COHERENCE_EXPERIMENTAL_AUTHORITY=1 and an explicit test or development environment. A document also needs the corresponding format marker and command head. The ordinary document creation path writes the legacy format. Provisioning for this phase is limited to the synthetic database fixture.

The document's current Yjs bytes live in documents.document_state. The command head records the generation, revision and digests. A sealed generation retains both its base and final checkpoints as historical replay inputs. A PostgreSQL transaction locks the document and the authorizing account and membership, validates the command, then commits the new document bytes, summary, journal entry, head and receipt together. Restart rebuilds writer-local undo and redo from the journal and compares the replayed digest with the saved head before admitting another command.

Writer registrations belong to a document, generation, signed session and client instance. Only owners and editors can register, acknowledge and submit. Viewers can read the checkpoint. The owner alone can seal a generation. Registration identity comes from the authenticated request. The client supplies a stable client ID for registration retries and does not choose the server's Yjs writer identity.

## HTTP contract

All routes below are relative to /api/docs/{documentId}/authority. Mutating requests inherit Coherence's cookie Origin checks. Credentials stay in the same authenticated cookie or Bearer header as ordinary REST requests.

| Request | Body and result |
| --- | --- |
| GET on the authority root | Returns the format, generation, revision, SHA-256 digest, role and encoded Yjs checkpoint. |
| POST /writers | Accepts the exact base fence and clientId. Returns a writerId bound to the signed session. Retry the same clientId with the current base to retrieve that registration within the generation. |
| POST /commands | Accepts writerId, request id, base fence and either up to 32 serialized ProseMirror steps or the writer's undo or redo command. Returns an accepted receipt with the request id and committed fence. A matching duplicate returns the original receipt even after restart or sealing, subject to current session and permission checks. |
| POST /acknowledge | Accepts writerId, base, pending=0 and undoThrough equal to the base revision. The writer closes command admission and undo for its generation. It can acknowledge a later head before sealing. |
| POST /seal | Accepts base and an optional explicit revokeOutstanding=true from the owner. Otherwise, each current registration must acknowledge the final head. Sealing archives the checkpoint, preserves the journal and starts a new generation at revision zero. |

The base fence comprises format, generation, revision and digest. A changed payload with an existing request id returns request-collision. An unrecognized request against an older revision or generation returns stale-revision or generation-mismatch. These rejections leave the recovery draft with its author. The existing bounds are 64 KiB per request, 32 steps per batch, 128 accepted commands per generation, 1 MiB of materialized checkpoint state and an 8 MiB retained archive budget. The authority also bounds active registrations and applies per-user and per-IP request limits.

## Write fences and access

- A command-format document cannot obtain a legacy WebSocket ticket or upgrade a raw sync socket. Room admission and the legacy saver independently check the stored format. These protections apply with the command gate disabled.
- The legacy snapshot capture and restore APIs reject command-format documents. A Trash restore archives the previous fence and opens a new generation before making the document writable. Permanent deletion retires the ID and cascades through command registrations, receipts, history and checkpoints.
- Role changes and session revocation are checked at command admission, including duplicate retries. Account deletion removes credential-bound registrations and receipts while preserving already-admitted edits in shared documents. Journal actors are numeric CRDT identities, independent of the account record.
- Media is stored through the existing authorized upload path. Upload authorization is rechecked under the document lock for a command document. A command may add a media reference only to an asset that already belongs to that document. File reads retain the usual membership and deletion checks.

## Verification

The targeted run passed 71 tests across seven files with isolated PGlite. The SC-05A end-to-end scenario used the real server and an on-disk database, with restarts on the same fixture. It covered concurrent submissions, exact duplicate receipts, a retained cross-source join, undo and redo after restart, session and role changes, Trash and permanent deletion, and media ownership. A synthetic database trigger rejected a receipt insert after the content-write statement and verified transaction rollback. The run also exercised the existing account-deletion, WebSocket, media upload, collaboration and saver paths. Both workspace TypeScript checks and targeted compiler lint passed.

## SC-05B transport requirements

Treat a receipt as proof of a committed write, with the associated generation, revision and digest. A reconnect should confirm its current permissions, reload the latest checkpoint when necessary and retry the original request with the original ID and payload if delivery is uncertain. Subscribe to ordered committed revisions, detect gaps and fetch a fresh checkpoint after a generation change. Live awareness requires an authenticated channel whose lifetimes follow the session and membership.

Numeric ProseMirror offsets are valid at the exact submitted checkpoint. For intent-preserving concurrent editing, represent an insertion with its anchored source cut and boundary affinity. Identify deletions and overlapping formatting by the observed Yjs items or anchored ranges, with an explicit policy for text the author did not observe. Structural edits also need stable placement IDs, expected parents or neighbors and a checked layout revision. Revalidate the resulting edits against the current layout, retired IDs, role and generation before admission. When the original intent cannot be resolved safely, retain the authored draft for review. Any reviewed change in payload uses a new request ID. A sealed generation cannot be reopened by replaying old commands or raw Yjs updates.

The optional compiler currently runs from the workspace while an admission transaction is open. Native PostgreSQL locking and fault behavior, bounded replay latency under load, transport packaging, multi-command offline recovery, IME and the earlier complex clipboard cases remain separate qualifications. The isolated REST contract is ready for SC-05B transport work.
