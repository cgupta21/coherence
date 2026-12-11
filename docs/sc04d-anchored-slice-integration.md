# SC-04D Anchored-Slice Integration

## Experimental format

The loopback command fixture explicitly opts in by supplying an anchored-slice seed. The authority stores the format with its synthetic SQLite journal and requires the same format when reopening. The browser detects the anchored-slice root and uses the experimental TipTap binder. The established SC-04B/C fixtures continue to use their own format. Production documents and editor entry points have no dependency on this binding.

Yjs source items and relative cuts are authoritative. Blocks reference one or more slices. A paragraph or heading split changes slice placement. A join keeps the leading block ID and places existing source ranges under it. Deletion masks only the text-item IDs visible to the writer. New text goes into a retained Yjs source or a strictly interior position in an existing source. A typed soft break is a source embed, whereas Enter splits block placements.

The projection indexes text spans by ProseMirror position, block IDs by map and source windows by original Yjs source. Selection endpoints retain their own affinity and direction. If an endpoint is no longer live, the browser chooses a valid nearby selection. Removed placements remain available for review. Their IDs are reserved and competing move or attribute commands cannot recreate them. A cross-container splice that consumes a wrapper's last text placement retires that wrapper. Its text follows the retained placement.

## Command admission and recovery

- The browser submits serialized ProseMirror step batches against the exact generation, revision and checkpoint digest. It validates the entire edit in a disposable copy before it queues the request. The authority repeats translation, schema validation and exact projection comparison in its rollback boundary. The final ProseMirror document comparison includes structure, text, marks and attributes.
- Journal replay uses IDs derived from the generation, accepted revision and allocation order. The authority restores the writer's undo and redo history by replaying accepted entries. A repeated request with the same identity and canonical payload returns its receipt. A payload collision, stale revision or incompatible generation is rejected.
- The browser stores the original command and its exact authored draft in the existing writer-scoped outbox. If command admission rejects a stale or sealed request, the user can download or archive the original and review it against the latest checkpoint. The fixture admits one unresolved local command at a time. It never rebases numeric ProseMirror offsets automatically.
- Yjs retains tombstones in the anchored format so the checkpoint digest and relative anchors survive sealing and restart. Sealing honors the existing synchronization frontier and undo horizon. The command and checkpoint limits reject writes before persisting an invalid or over-budget state. Sealing does not prune retained history.
- Full container deletion exposes a separate review download for removed placements and detached replacement sources. It exports references and document content from the authenticated fixture checkpoint. It does not upload, fetch or delete media bytes.

## Compatibility

| Operation | Verified coverage |
| --- | --- |
| Adjacent paragraph and heading joins | Real Backspace, offline stale-draft recovery, peer contribution, local undo and redo, and reopening in Documents and Quick Notes |
| Cross-source text deletion, replacement and paste | Observed-item masks, typed multiline paste, exact projected JSON and a quote-to-root splice with a delayed peer insertion in both orders |
| Formatting and selections | All six marks, ProseMirror mark exclusion, typed breaks, backward text selection across two original sources and anchor mapping after peer edits |
| Media | Insertion at a shared-source paragraph boundary, image resize, immutable reference and ID, and real attachment drag with stable identity |
| Quotes and lists | Partial sibling wrapping and lifting, ordered and bullet list conversion, list item Enter, and preserved placement IDs on both sides of a middle lift |
| Container removal | Retained peer content after SQLite and browser reopening, including removal of the only container and recovery from the browser |

## Limits

The command fixture uses explicit refresh and has no live awareness transport. Offline or stale commands whose exact base has moved require explicit review. The targeted browser tests use Chromium. They do not qualify IME composition or every nested ProseMirror fitting pattern. Mixed nested rich clipboard payloads and cross-container replacements whose fitted ProseMirror structure cannot be reproduced from the original leaf ranges are rejected before admission. The representation is experimental and has no migration or destructive compaction.

Cold projection still replays the retained structural and formatting entries to verify layout. The targeted measurement separates that work from cached bidirectional anchor lookup. The fixture limits remain in force as history grows.

## Verification

- 56 targeted model, authority and prior-phase regression tests passed. These covered duplicate delivery and receipts, stale and sealed requests, selective undo and redo, atomic rejection, history limits, and replay after SQLite restart.
- Eight Chromium scenarios passed across Documents and Quick Notes with two and five browser contexts in both arrival orders. Assertions checked peer text, backward selections, paste, media drag, list changes, expired revisions, recovery download and exact equality with the reopened authority checkpoint.
- A single local sample projected 9,000 UTF-16 units across three original sources in about 15 ms with two retained entries and 38 ms with fourteen. A batch of 1,001 bidirectional anchor lookups, including index construction, took 3–6 ms. These are fixture measurements and do not establish a production performance budget.
