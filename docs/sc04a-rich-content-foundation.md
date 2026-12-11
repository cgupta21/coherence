# SC-04A rich-content foundation

SC-04A supplies an experimental body format, a read-only legacy converter and a
reference move planner. Documents and Quick Notes still use their existing editor
and storage format. The SC-03 synthetic editor and Code Workspace cursor fix
remain as they were.

## Entry points for SC-04B

| Module | Contract |
| --- | --- |
| [legacy-schema.ts](../client/test/prototypes/sc04/legacy-schema.ts) | Instantiates the shared production rich-text schema from its installed TipTap extensions. Rejects undeclared node and mark attributes before ProseMirror can ignore them. |
| [rich-body.ts](../client/test/prototypes/sc04/rich-body.ts) | `convertLegacyBody(fragment, category)` reads an integrated legacy body. `projectRichBody(body)` validates and returns a ProseMirror document. `encodeLegacyBodyFixture(body)` verifies the reverse mapping in an independent Y.Doc. `newBlockId()` allocates an ID for an experimental command. |
| [placements.ts](../client/test/prototypes/sc04/placements.ts) | `planPlacementMove(body, move)` checks the expected parent and neighbor gap, then returns a schema-checked candidate without mutating its input. |
| [rich-body.test.ts](../client/test/prototypes/sc04/rich-body.test.ts) | Synthetic Documents and Quick Notes fixtures, identity tests and rejection cases. Run from `client` with `node node_modules/tsx/dist/cli.mjs --test test/prototypes/sc04/rich-body.test.ts`. |

The conversion target is `coherence-rich-body/1`, with category `doc` or
`note`. Both production categories support headings, paragraphs, blockquotes,
code blocks, rules, nested ordered and bullet lists, nested tasks, and image,
video, audio and attachment blocks. Attributes such as alignment, heading level,
code language, ordered-list start and type, task state, font size and media
parameters round-trip with the body. The shared schema has six marks: bold,
italic, code, strike, underline and font size. It has no link mark or table
node. SC-03 links belong to its synthetic schema. Spreadsheet data is outside
this body format.

## Stored body and identity

- Root and container child arrays are ordered arrays of placement references.
  A block placement resolves to an atom or container. A flow placement resolves
  to inline blocks. Every registered block and flow must be reachable exactly
  once. Ordering comes from placements and flow units. Registry key order has
  no meaning.
- A flow has a first block and ordered units. Adjacent legacy sibling paragraphs
  share one flow and a typed paragraph boundary names each following block.
  Headings and code blocks have independent flows. A soft break projects to a
  `hardBreak` node. A newline in a code block stays literal text. A text run
  stores marks as schema names and JSON attributes. Text run boundaries are a
  serialization detail. The live binding must use anchored CRDT ranges.
- A legacy block ID uses the Yjs client and clock for its integrated
  `Y.XmlElement`, obtained through a public relative position. IDs are
  document-scoped. The same element keeps its ID across content changes, sibling
  edits and binary reloads. The legacy binding can replace an element with a
  different one. When that happens, the new element receives its own ID.
  Conversion never matches blocks by their text or index.
- Allocate a `new:` ID once per new canonical block and keep it for that block's
  lifetime. The import-time `flow:` ID uses the head block ID as a seed.
  Persist that flow ID even if its head later changes. Keep adjacent flows
  independent unless a future operation explicitly joins them while preserving
  text anchors. A moved subtree keeps all descendant block and flow IDs.

## Conversion guarantees

Convert the live or archived binary snapshot's integrated `default`
`Y.XmlFragment`. The converter verifies that projection is equal to the
schema-checked ProseMirror document decoded from that fragment. Empty legacy
storage stays empty. ProseMirror creates an empty paragraph for display until an
actual edit. An explicitly saved empty paragraph has a real block ID.

Conversion leaves the source bytes unchanged. The existing `meta` root
(including title and tags), snapshot history, draft storage and media records
stay with their current owners. Media attributes preserve references as stored.
The converter neither fetches nor rewrites those references. The inverse is a
test encoder that creates fresh Yjs identities and checks projected document
equality after re-decoding. No caller can point it at an existing Y.Doc.

The installed legacy writer does not encode marks attached directly to
`hardBreak` nodes. The canonical format can represent them and project them to
ProseMirror. The fixture inverse rejects such content if the round trip would
drop its mark. Unknown legacy nodes, unknown marks, undeclared attributes and
unexpected text embeds fail conversion. Keep the original snapshot and surface
the error if a future operator encounters unsupported data.

## Structural command contracts

**Admission.** The planner runs on a trusted snapshot. Before any future write,
check the document generation, structural revision, stable IDs and schema
constraints against one current state, then apply the whole validated operation
atomically. Bind retries to the original operation ID and payload. An identical
retry returns its previous result. A stale source or neighbor gap rejects the
operation so the caller can refresh and re-plan. A join, move or removal must
never fall back to a numeric offset or replace a subtree with client JSON. Track
retired IDs per generation. Delayed or offline writes can resolve through an
explicit survivor mapping or fail visibly. They cannot recreate retired blocks.

**Paragraphs.** For a split within a flow, keep the existing paragraph ID on the
left, allocate the right ID once, and insert a typed boundary at the anchored
split. For a same-flow join, keep the left ID and retire the right ID with an
explicit mapping to the survivor. Remove the boundary while leaving the content
items in that flow. Text and presence anchors resolve against those surviving
items. SC-04B must define how scoped undo reactivates a boundary without minting
duplicate IDs or dropping concurrent text. Cross-flow joins and insertions of
structural blocks inside a flow require a separate identity-preserving design.

**Nested lists.** Move an entire list item by its placement, expected parent,
and two destination neighbors after source removal. A missing neighbor means
the edge of the child list. Ordered and bullet lists accept regular list items.
Task lists accept task items. Children and task state travel with the item.
Evaluate expected source and destination together and reject cycles or invalid
parent content. Outdent, indent or removal of the final item may require a
compound command that explicitly changes the enclosing container. The planner
rejects an invalid empty list. It does not delete or refill it implicitly.

**Tables.** Reserve independently stable IDs for the table, rows, columns and
cells when the schema is defined. Keep row and column order separate from cell
content identity. A cell's identity remains the same when either axis moves.
Resolve insertions and moves by adjacent axis IDs. Validate rectangular coverage
and make axis changes and their affected cells atomic. Deletion explicitly
accounts for every affected cell, preserves any recovery record required by the
command policy, and retires its IDs. Subsequent edits to a retired cell fail.
Defer spans, merges and splits until there is a specified survivor and content
mapping for every affected cell. No table operations are executable in SC-04A.

**Media.** Same-document moves keep the atom ID, attributes and asset reference.
Insertion and copy allocate a fresh block ID and require permission to reference
the asset. Removal retires the atom without implicitly deleting the stored
binary. Asset cleanup needs its own ownership and reference checks. A media move
can target a gap between existing placements. To insert into an existing
multi-paragraph flow, first establish an anchored projection that can expose
that gap without copying or recreating the text items.

## SC-04B integration order

1. Keep the opt-in synthetic entry point and separate offline namespace. Choose
   a versioned Yjs storage namespace and make it the single body authority for
   those fixtures. Keep ProseMirror as a projection. Never dual-write the
   experimental and legacy bodies.
2. Map stable placements and typed boundaries to CRDT items. Keep SC-03's
   anchored selections, mark policies and local undo semantics. Start with
   whole-slot moves and splits or joins within the same flow. Reject unsupported
   transactions visibly before mutation.
3. Verify up-to-date and stale structural commands, both arrival orders,
   reconnects, and undo with peer edits against persisted synthetic state.
   Exercise cross-flow anchors and compound commands before enabling them.
   Profile projection costs before using the snapshot validator on a hot path.
4. Treat table schema, history, exports, summaries, offline recovery across
   format generations and any production rollout as separate compatibility
   work. The SC-03 browser evidence covers its paragraph transport and binding.
   SC-04A adds focused format and planner tests without rerunning that matrix.
