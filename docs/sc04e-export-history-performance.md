# SC-04E Export, History and Performance

## Compatibility

| Surface | Verified experimental behavior |
| --- | --- |
| Format detection | Legacy Yjs fragments, SC-04B/C rich bodies and anchored-slice checkpoints decode into canonical TipTap JSON. Mixed body formats, corrupt updates and incompatible rich-body categories reject. |
| Canonical content | Titles, nested lists and quotes, ordered-list attributes, task state, all six formatting marks, code blocks, typed breaks and all four media reference types survived binary decoding and restore. |
| Summaries | The reader emits the existing rich-text summary shape. Text blocks contribute one line each, typed breaks produce an internal newline and the count uses whitespace-delimited words. |
| Exports | TXT, standalone Markdown, Markdown with its media ZIP, DOCX package content and browser print HTML showed parity across legacy and anchored input. The ZIP includes images, video, audio and attachments. |
| History | Fixture writers can read saved versions. The operator alone can capture or restore. Legacy-fragment and anchored snapshots both restored into an anchored fixture. A Quick Note resumed editing after explicitly refreshing to the restored generation. |
| Read isolation | Projection and exports preserved byte-for-byte source updates. Warm and freshly reopened projections matched after remote updates, duplicate delivery, undo, redo, splits and masked replacement. |

Exports use the existing application serializers. TXT is plain text, and DOCX and printable PDF carry audio, video and attachments as labels. The canonical projection retains the full nested structure and media attributes separately from those presentation formats.

## Snapshot restore contract

The synthetic authority verifies the immutable snapshot digest and exact live fence, then requires all active writers to acknowledge the frontier and close their undo horizons or be explicitly revoked. Restoration writes a new layout with fresh IDs and retains the displaced placements for review. The prior full checkpoint is archived, and the restored checkpoint begins a new generation. Original receipts, retired IDs and operation history remain durable. Each restore shares the existing per-checkpoint and archive byte limits. Validation, quota failure and SQLite rollback leave the previous head available.

Existing fixtures that use the SC-04B/C rich-body format can be read and captured. Importing a legacy snapshot and restoring its content is exercised inside the anchored fixture. The oldest production rows that store only Markdown without a Yjs update need separate qualification.

## Performance

Run from the client workspace with the installed Node and dependencies.

    node --expose-gc --import tsx test/prototypes/sc04e/benchmark.ts
    node --expose-gc --import tsx test/prototypes/sc04e/benchmark.ts --masked

The fixtures contain 6, 32 and 96 text blocks at initialization, with three sources combined under one placement. Each history level adds recorded formatting over otherwise identical content. The masked profile adds an eight-code-unit deletion. Cold projection times cover reading an already decoded checkpoint. The median and p95 typing figures cover creating and validating a translated ProseMirror keystroke locally. Anchor figures cover 1,000 bidirectional lookups on a warm index. Retained heap is the post-GC process heap delta after projection and indexing. Samples exclude SQLite admission, network time, paint and IME.

| Size and source units | Retained entries | Cold projection ms | Typing p50 / p95 ms | 1,000 lookups ms | Retained heap MiB | Encoded bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Small, 960 | 2 | 1.65 → 0.52 | 2.20 / 3.49 → 1.07 / 3.00 | 2.82 → 1.98 | 0.19 → 0.04 | 2,119 → 2,119 |
| Small, 960 | 14 | 7.44 → 1.41 | 9.45 / 13.03 → 2.09 / 4.45 | 2.80 → 3.36 | 0.19 → 0.04 | 6,017 → 6,017 |
| Small, 960 | 34 | 17.26 → 5.57 | 20.05 / 22.63 → 5.76 / 9.19 | 2.05 → 2.64 | 0.30 → 0.04 | 12,544 → 12,544 |
| Medium, 8,960 | 2 | 7.88 → 1.24 | 11.76 / 14.12 → 1.67 / 3.04 | 2.16 → 3.19 | 1.32 → 0.09 | 14,153 → 14,153 |
| Medium, 8,960 | 14 | 27.04 → 3.49 | 37.58 / 63.38 → 4.32 / 5.79 | 2.00 → 3.62 | 1.83 → 0.08 | 17,919 → 17,919 |
| Medium, 8,960 | 34 | 61.78 → 6.28 | 94.71 / 100.41 → 8.31 / 11.53 | 2.10 → 1.75 | 1.43 → 0.11 | 24,241 → 24,241 |
| Large, 42,240 | 2 | 35.54 → 2.27 | 57.35 / 64.55 → 3.07 / 5.55 | 4.35 → 2.39 | 7.87 → 0.32 | 60,734 → 60,734 |
| Large, 42,240 | 14 | 120.18 → 7.17 | 189.04 / 213.76 → 7.83 / 9.07 | 2.51 → 1.76 | 6.56 → 0.33 | 64,680 → 64,536 |
| Large, 42,240 | 34 | 230.50 → 17.22 | 442.14 / 606.77 → 15.75 / 24.85 | 2.66 → 2.05 | 6.60 → 0.32 | 71,360 → 70,976 |

The two largest encoded-size differences reflect independently generated fixtures with varying Yjs identities and relative-anchor layouts. Encoding the same checkpoint before and after reading produced identical bytes. Growth from two to thirty-four entries remains visible in the final fixture.

The masked large fixture at 35 entries showed another measurable change after limiting token materialization to affected sources. Cold projection dropped from 35.85 ms to 15.46 ms and median typing from 29.70 ms to 23.00 ms. Retained heap went from 5.27 MiB to 0.37 MiB. The p95 estimate was 35.91 ms before and 36.49 ms after. The two runs encoded 70,852 and 71,226 bytes.

Projection now reads Yjs text runs directly for unmasked sources. It reuses inline projections during structural replay and still validates source overlap and schema after each candidate. Unmasked anchors use offsets without allocating a record for each character. Source-local run caches invalidate on edits and remote source changes, and layout and position indexes invalidate on structural updates, undo and redo. Retained deletion still uses exact Yjs item identities.

## Verification and remaining SC-05 requirements

The targeted SC-04B through SC-04E check ran 54 tests, including the earlier authority browser recovery check and the new Quick Note restore check. The full collaboration browser matrix was reused from SC-04D. TypeScript and targeted lint were checked independently.

- Replace manual checkpoint refresh and generation reattachment with authenticated real-time command delivery when that transport is in scope.
- Qualify a multi-command offline outbox and live awareness. The current fixture permits one pending command and uses explicit recovery for stale or sealed drafts.
- Expand cross-container clipboard and fitting coverage, exercise IME composition and test additional browser engines.
- Qualify pre-Yjs Markdown-only history and verify end-to-end hosted export, authorized media retrieval and production-shaped history growth.
