# Documents and Quick Notes structural collaboration

## Current representation

The local checkout uses TipTap core, PM, Collaboration and Collaboration Caret
3.32.3 with the TipTap Yjs binding 3.1.0. The resolved ProseMirror packages are
model 1.25.12, state 1.4.4, view 1.42.9, transform 1.12.5 and commands 1.7.2.
Yjs is 13.6.27, y-protocols is 1.0.7 and y-indexeddb is 9.0.12.

Both editors store their body in the `default` Y.XmlFragment. The installed
binding reconciles the post-edit ProseMirror tree against nested Yjs nodes.
An Enter split shortens the old text and creates another node containing a
copy of the tail. Joining paragraphs deletes a source node and copies its
text into the destination. An independently generated Yjs edit or relative
position still refers to the old item's identity. It can resolve to the old
paragraph, disappear with the deleted source, or leave an orphan when an
undo operates on the copied node. Receiving all updates therefore establishes
convergence without guaranteeing the intended location or survival of edits.

The installed binding implements text changes through
`updateYText.ts` and child replacement through `updateYFragment.ts`.
[Upstream y-prosemirror caveats](https://github.com/yjs/y-prosemirror/blob/master/CAVEATS.md#node-splitting-merging-and-lifting)
describe the same limitation for tree-backed structural edits.
[Yjs relative positions](https://docs.yjs.dev/api/relative-positions) recover
positions in surviving types. They cannot give copied characters the IDs
of the deleted items. The upstream compatibility notes also require
separating old and new writers when using their newer representation.

## Isolated prototype

The prototype uses one Y.Text for a run of compatible paragraphs. Enter
inserts a separator, and Backspace or Delete removes only the shared
separator at the join boundary. The same text items now remain in place
across a split or join. Carets and directional selections use Yjs relative
positions in this stream. An explicit local transaction origin scopes
selective undo and redo to the issuing editor, including separator edits.
Resolvers use the same tombstone behavior on every replica and avoid the
originating client's private undo-redirection chains.

Bold, italic and link spans use anchors in the same stream. Starts attach
to the first selected character. Bold and italic expand on the right,
while a link ends immediately after its last selected character. Independent
marks compose. A mark operation replaces observed same-kind additions only
where its anchored range covers them. A concurrent unobserved addition
survives a removal. Overlapping concurrent link values choose a stable
operation-ID order. The prototype renders no links and does not change the
application's existing link policy. [Peritext formatting semantics](https://www.inkandswitch.com/peritext/)

An adapter that adjusts integer positions or only replaces the caret plugin
would keep the destructive data-level move. A step-rebasing editor could
use different paragraph semantics, but would need its own compatibility
with the existing Yjs binary history and offline transport. Notion's
text-instance and slice approach also preserves the source identity across
blocks. A shared flow of adjacent paragraphs is the smaller case to
validate first with the installed Yjs stack.
[Notion's text-slice design](https://www.notion.com/blog/how-notion-handles-concurrent-editing-with-crdts)

The prototype lives under `client/test/prototypes` and has no application
entry point. A plain-paragraph adapter translates the installed ProseMirror
split, join and inline replacement steps without diffing displayed text.
It rejects compound steps and incompatible schemas before writing.
Its newline separator is a test representation. The production
candidate needs typed delimiters so soft breaks, paragraphs and block
attributes remain distinguishable. It must define affinity for edits at
the exact split gap, deletion and undo of formatted characters, paragraph
attributes, nested list boundaries, whole-block moves, paste, IME and
multi-step ProseMirror transactions. The prototype is not a converter
for those structures.

## Compatibility and migration gates

1. Keep the existing binary document and snapshot readers. Build a lossless,
   canonical projection and converter before enabling any writer for the new
   format. Maintain stable block identities and a typed boundary between
   text flows and structured nodes. Check all supported nodes, marks and
   attributes through editing and export. Include nested lists, hard breaks,
   tables where present, media references, custom nodes, legacy documents
   and representative history. Any document that fails a round trip stays
   in its existing format.
2. Negotiate an explicit rich-text format and generation for Documents and
   Quick Notes. Follow the existing Code Workspace compatibility gate at
   the ticket and WebSocket boundary without changing Code Workspace.
   A matching application version must also be able to decode the document
   through server summarization, exports and snapshots. An app with an
   unsupported format must fail closed before applying or sending updates.
   Keep session validation, access rules, awareness sanitization, media
   authorization, deletion fences, update budgets and durable receipts in
   the normal entry points.
3. Convert one eligible document at a time under a server-owned write fence.
   Drain admitted edits and flush the existing room, record the old format
   and binary state for recovery, and compare the new canonical document
   against the old one. Commit the new state, format and generation together
   with a precondition on the captured generation and revision. Close old
   sockets and open a fresh room. Preserve the old generation in recovery
   storage under the applicable account and document deletion policy.
4. Include format and generation in the account-scoped offline draft key.
   A device can have queued edits the server has never seen. A clean online
   drain cannot establish their absence. Retain the old draft, detect it
   when the device returns, and let the account owner recover or reconcile
   it explicitly. Do not replay old-format binary updates into the new
   generation or reinterpret the bytes as offsets. Until that recovery path
   and its privacy rules are verified, leave existing editable documents on
   the old format. The first controlled pilot can use synthetic new rooms.
5. Keep old snapshots in their original format and decode them on demand.
   Restoring one into a new-format document must be a separately validated
   and authorized history operation against the live generation. After new
   writes, reverting by starting an old binary or reopening an old room
   would omit those writes. Recovery requires a compatible reader or a
   fenced, verified conversion retaining the new-generation edits.

No schema migration or runtime switch is needed for the prototype. The
release gate is a real browser adapter passing the existing structural
assertions against the new representation at both arrival orders and on
offline reconnect, with legacy-draft recovery, snapshot restore, export
parity, selection projection and permission checks. Annotation projection
and cleanup also need bounded cost and tests for late or compacted anchors.

## Local verification

From `client/`, run `node node_modules/tsx/dist/cli.mjs --test test/prototypes/paragraph-stream.test.ts`
with the installed dependencies. The browser harness reuses the local
guarded frontend build. Run its structural mode twice with
`MULTI_EDITOR_ARRIVAL=actor-first` and `MULTI_EDITOR_ARRIVAL=peer-first`.
Each writer waits for the prior writer's durable acknowledgement before its
held frames are forwarded. In the offline case, reconnect serves as the
peer's write and can be placed before or after the structural writer.

## SC-03 experimental binding

Set `MULTI_EDITOR_MODE=sc03` for the browser harness. It builds the browser
entry point under `client/test/prototypes/sc03` with the installed Bun,
serves it on a capability-gated loopback origin and uses a fresh PGlite
database with synthetic accounts. Only Documents and Quick Notes whose
titles start with that run's randomized fixture prefix appear in the
editor. The browser uses the regular authenticated ticket and WebSocket
protocol. The normal application has no entry point for this binding.

The fixture body is one Y.XmlText with embedded paragraph and soft-break
tokens. Its location under the usual rich root lets the existing awareness
validator recognize positions without widening the production validator.
The format marker and reserved seed IDs make initialization idempotent.
A previously populated legacy body is refused. Offline drafts have a
separate account-and-fixture namespace. The TipTap document is a projection
of the Yjs body and anchored marks.

The binding preflights every ProseMirror step, including appended and
compound edits, before committing one local Yjs transaction. It derives
offsets from the step and validates the unchanged prefix and suffix.
Replacements at ambiguous block edges are rejected. Inline replacements,
splits, joins, typed breaks, and bold, italic and HTTP(S) link marks are
supported. Styled HTML outside its allowlist, files, drag/drop, unknown
nodes, unknown marks, and unsupported step types display a rejection.
Projections bypass the local dispatch path. Directional awareness and local
selection bookmarks use Yjs relative positions. The existing native input
flush and composition guard keep a remote render out of the composition
buffer. Undo scopes changes to the local editor. Redo publishes repaired
anchors for its reactivated mark IDs when Yjs has recreated their text.

Run the browser suite with both arrival orders and with `MULTI_EDITOR_COUNTS=2,5`.
For independent experimental runs, `MULTI_EDITOR_SC03_PORT` selects the frontend
port and the next port is reserved for the backend. The suite independently
compares logical tokens and marks from each client's IndexedDB and the
disposable SQL database. Node-side translator tests run with
`node node_modules/tsx/dist/cli.mjs --test test/prototypes/sc03/transactions.test.ts`.

This work establishes the plain-paragraph binding and transport. Rich
content still requires lossless representation of structured nodes,
format-aware server summaries, snapshot and export parity, and migration
and offline recovery gates. The current prototype scans the whole body
and resolves mark ranges on each projection. It needs bounded incremental
projection and more composition and clipboard coverage before a large-doc
or cross-browser readiness claim.

## SC-04A rich-content foundation

The original prototype defined the canonical body, stable IDs, verified legacy
conversion and admission contracts for structural edits. The current production
implementation builds on that work. [Anchored implementation map](collaboration.md#anchored-documents-and-quick-notes)

## SC-04B conflict and history contract

SC-04B keeps one Yjs body. A ProseMirror plan carries the exact local Yjs
snapshot, including its delete set. Applying a plan to another document or
after any intervening update fails before mutation. This is a local revision
check. Moves and wraps also carry the source placement revision so concurrent
replay ignores an already superseded move. The existing sync protocol still
accepts Yjs updates from a peer without server-side admission of individual
structural commands.

Heading conversion changes block metadata in place. A typed boundary in a
shared flow can separate paragraphs and headings, so a concurrent split keeps
the text items and both block identities. The legacy converter still starts
headings in independent flows.

List conflicts replay in deterministic edge order. Speculative wrappers with
no children are omitted. Container ancestry survives undo, so a live peer
child keeps a valid hierarchy after another author undoes a wrap. Explicit
container retirement persists independently of undo. When surviving children
still need that container's shape, projection gives the replacement a distinct
ID and retains the child IDs. A conflicting heading conversion can invalidate
the required first paragraph of a list item. In that case the child flows
surface at the enclosing root placement.

Undo of a newly inserted item cancels the placement and retains the flow's
initial Yjs records. If a peer edited the flow, its original text and block
identities stay reachable at the recorded placement. This also covers a peer
update delivered after undo has already hidden the empty item.

A same-flow selection from a block's start to its successor's start records
an anchored, delete-wins interval. Peer inserts and splits inside that interval
remain recoverable and do not leak into a surviving paragraph. Undo removes
the author's claim, and redo reinstates it. Delayed claims from other authors
remain in force. Other cross-flow edits still use the existing rejection path.

Projection reuses the result for each resolved formatting interval and scans
for the structural Lamport clock once per writing batch. Durable edges,
ancestry, retired IDs, deletion claims and mark references are retained.
The existing IndexedDB and database checkpoints coalesce transport packets
into a binary Yjs state that retains item identities. The qualification tests
show that an offline insert still applies to this checkpoint while a rewrite
from the same visible document loses its anchor.
The original WebSocket fixture acknowledges a persisted write from one
connection. Its browser transport has no durable writer frontier or
persisted undo horizon.

## SC-04B isolated command authority

[The authority](../client/test/prototypes/sc04/authority.ts) owns a single
synthetic document in a separate local SQLite file. Its
[loopback fixture](../client/test/prototypes/sc04/authority-fixture.ts) uses
separate writer and operator capabilities. Its
[opt-in editor](../client/test/prototypes/sc04/authority-browser.ts) uses the
same editor binding with an explicit command callback. It sends no raw Yjs
updates and opens no WebSocket. The original SC-04B browser fixture retains the
WebSocket path for existing structural coverage.

- Attach records a generation-scoped writer before returning its binary
  checkpoint. Commands include that generation, exact revision and checkpoint
  digest. The authority parses ProseMirror steps or stable-ID moves and applies
  them against the current document using the existing SC-04B planner. An
  SQL transaction commits the new revision, checkpoint, replay record and
  request receipt together. A duplicate gets its original receipt. A reused
  request ID with different content or a competing command from a stale
  revision is rejected.
- The synchronization frontier is a persisted record of each attached
  writer's acknowledgment of the exact head, attestation of an empty pending
  queue and explicitly declared undo floor. Sealing requires every writer
  to acknowledge the same head and advance its undo floor through that head.
  The operator can explicitly revoke named writers instead, and the seal
  records those revocations. A digest identifies the checkpoint. The
  per-writer records supply the frontier.
- Sealing archives the old head and starts a new generation with the same
  Yjs bytes. Old write envelopes fail closed. Matching retries of already
  accepted requests return receipt details only. A writer must attach anew to
  edit the new generation. Same-generation restart reconstructs per-writer
  undo/redo from the admitted journal and verifies the resulting digest.
  The author cannot undo before its acknowledged horizon or across a seal.
- Recovery preserves the caller's complete offline Yjs snapshot, original
  base and pending command envelopes and includes the sealed and active
  checkpoints for comparison. The caller owns the recovery bundle and can
  reopen the offline work independently. Reconciliation requires an explicit
  new command against the active document. The opt-in editor persists the
  original envelope and binary draft before sending, then retries the same
  envelope. A per-writer browser lock protects the draft from a second tab.
  Download copies the original draft. Archiving stores a local copy before
  clearing the outbox and resuming against a fresh checkpoint. The editor
  permits one pending command and uses explicit checkpoint refresh. Writers
  acknowledge the installed checkpoint and close their undo history through
  its revision using a separate action.
- The fixture caps the active replay journal at 128 commands, an individual
  command at 64 KiB, the encoded Yjs state at 1 MiB and the logical journal
  and archive at 8 MiB by default. A quota failure leaves the last accepted
  state and existing recovery checkpoints readable. Sealing releases the
  active command replay journal while retaining receipt metadata and all
  original Yjs identities and retired-ID records.

This bounds admission and replay in the authority fixture. Pruning Yjs items,
old mark references or retired IDs remains separate work. It requires a
recovery or migration protocol that can interpret old drafts and preserve
their intent without submitting their raw CRDT updates as current. Deploying
that protocol would also require all writer entry points to enforce the same
epoch fence.
Keeping a sealed binary checkpoint preserves old anchors and supports
independent recovery. A rebuild from the visible document cannot supply those
identities. The bounded authority lane qualifies only its own fixture. The
original WebSocket fixture and the production editor are outside this
transport.

### SC-05 handoff

- Integrate command admission and generation fencing across every document
  write path, including reconnect, offline replay, and restore. Verify that
  legacy raw WebSocket clients cannot bypass admission for an
  authority-managed document. Tie writer registration and operator actions
  to authenticated accounts and document permissions. Carry durable receipts,
  acknowledgments, undo horizons, and the recovery outbox through restart and
  transport failures.
- Gate destructive compaction on a durable frontier and undo horizon that
  cover every writer, including explicit revocations. Preserve or translate
  text identities, formatting anchors, and retired IDs for recoverable
  drafts. Qualify offline recovery, checkpoint equivalence, duplicate replay
  and rollback before removing the older records. Until those gates pass,
  retain the binary checkpoints and enforce the non-destructive quotas.

From `client`, run the Node, loopback and Chromium checks with
`node node_modules/tsx/dist/cli.mjs --test test/prototypes/sc04/authority.test.ts`.
The test creates disposable SQLite files, uses the installed Bun to bundle
the synthetic editor, and starts its own loopback server.

## SC-04C block compatibility

Images, videos, audio, attachments and rules occupy individual placements.
Insertion accepts an existing application media path. Asset references stay
immutable after insertion. Resize and metadata patches update the selected
block ID without rewriting unrelated attributes. Existing upload, fetch
authorization and media cleanup retain their server-side behavior.

Removal records one undoable claim per command. A late move or metadata edit
cannot expose an atom while any removal claim remains active. Undo clears
the author's claim and retains peer metadata. Reordering changes placement
only. The existing keyboard media handle translates its exact cut and insert
pair into a move of the original ID.

Blockquote wrapping and lifting use whole placements. Lifting retires the
wrapper and retains its children and text anchors. The move planner can move
an entire quote without copying those children. Insertion between paragraphs
of a shared flow, partial quote lifts, full container deletion and ambiguous
drag or paste operations remain outside this fixture's supported operations.

## SC-04D cross-flow proof

The SC-04C editor now resolves each end of a directional selection
independently. One formatting transaction maps its affected text ranges to
their source flows and validates the full ProseMirror result before writing.
The existing media drag handle admits a local move of the selected atom. A
drop still has to translate to the exact identity-preserving cut and insert
pair supported by SC-04C. Clipboard operations use the existing paste
allowlist.

The current binding gives a logical flow exactly one backing `Y.XmlText`.
It cannot join existing flows or place part of a flow under a different
container while continuing to route edits by a single physical offset.
Deleting and reinserting text would change the items addressed by delayed
updates. The isolated
[anchored slice model](../client/test/prototypes/sc04d/anchored-slices.ts)
keeps the original streams and gives each logical block ordered source
intervals. Split neighbors share a relative cut. A join concatenates
references. Range deletion masks observed item IDs and keeps concurrent
insertions. Replacement adds a separate source for new text. Recovery from
explicit container deletion projects its retained subtree with late edits
and keeps the subtree out of the live document. Undo changes the author's
layout record and preserves source edits from peers.

The proof validates each batch as a unit in a detached Y.Doc and rechecks
whole batches during deterministic replay. It rejects stale layouts, schema
violations and duplicate live source items. Its stable block allocations
survive undo. Reopening the retained Yjs update restores source anchors and
conflict outcomes. This proof uses synthetic source text and its own layout
namespace.

Binding the structural proof requires a multi-source projection index that
maps every editor offset and each selection endpoint to the correct raw
source. The adapter also needs typed breaks, existing anchored formatting,
SC-04C atom claims and asset policies, and recovery for commands made stale by
remote layout changes. The command authority must serialize the same
validated batches and recover undo and outbox state without changing its
existing limits or generation gates. Complete those checks before pairing
the isolated storage namespace with the editor. Fixture replay and
per-character anchor lookup are intentionally simple and still need bounds
for longer content.
