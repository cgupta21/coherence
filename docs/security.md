# CSP and ephemeral collaboration security

The production Next.js policy removes `unsafe-eval`, blocks inline JavaScript event
attributes and plugin objects, and permits only same-origin workers. Development
retains evaluation and blob workers for framework debugging. The normal production
build enforces its policy; `CSP_ROLLOUT_MODE=report-only` is an explicit build-time
diagnostic option that retains legacy enforcement while monitoring the candidate.
Do not carry that diagnostic option into a release. `CSP_EVALUATE_INLINE=1` separately
monitors removal of inline script elements. Neither option creates a reporting
endpoint or transmits document contents; local tests collect violation events.

Script elements still allow `unsafe-inline` for Next.js's statically generated
hydration/Flight instructions. Inline styles remain necessary for editor positioning,
selections, slide layouts, spreadsheet sizing and print frames. CSP therefore does
not fully prevent script injection. Request nonces require dynamic rendering and
cannot safely be reused in the cached anonymous offline shell. Experimental SRI for
external chunks does not itself authorize inline Flight instructions. A maintained
per-route inline-hash/header pipeline remains a possible separate follow-up, with
deployment, streaming/navigation and service-worker compatibility verification.
AUD-005 remains partially resolved; no release exception is approved. Review this
residual by 16 December 2026.

The anonymous HTML cache is now `coherence-shell-v4`. Installation requires all
five current shell responses to carry `X-Coherence-CSP: 1`, an enforced policy
without `unsafe-eval`, blocked inline handlers and blocked objects, and to be
successfully cached before activation. Failed fetch/policy/quota checks keep the
previous worker active. Activation removes version-3 HTML and the older known
unsafe caches and refreshes open shell tabs. It retains IndexedDB and the approved
content-addressed `coherence-assets-v3` cache. An already offline device keeps its
old document policy until it can fetch the update; cache invalidation cannot
retroactively change an open HTML response's CSP.

Connections are limited to the same origin and configured API/WebSocket origins.
Forms, base URLs, fonts and manifests are same-origin; framing ancestors are denied.
Frames permit same-origin, blob and configured API resources for print/PDF viewing;
code HTML preview retains its empty sandbox. Images permit data/blob, API and HTTPS
sources, and media permit blob, API and HTTPS sources because external media is an
existing feature. CSP does not make remote media private or trusted. OAuth redirects
are navigations through the existing API routes and need no third-party script or
connection wildcard. Inter/Sora use committed local build inputs and same-origin
optimized font assets; no Google Fonts build retrieval is required. See
[font provenance and verification](fonts.md). Font CSP permissions are unchanged.

The browser resolver explicitly selects JSZip 3.10.2's declared browser distribution.
Its Node stream path otherwise imports Next's util shim, whose generator-function
feature probe attempts evaluation even though a caught failure preserves output.
The supported browser alias removes that trigger without permitting evaluation,
mutating vendored source or changing dependency versions. Office tests retain all
functional assertions and require zero CSP violations across page navigations.

The Bun server validates Awareness independently of durable document updates. One
socket owns one ID for its lifetime, including after a null state, and cannot claim
another connected tab's ID. Packets contain exactly one ID, one safe-integer clock
and an object or null, without trailing bytes; their payload limit is 16 KiB.
Invalid envelopes close with 1008, oversized payloads with 1009. Closed sockets are
removed synchronously. Unknown fields are dropped; malformed optional fields become
null or are omitted. No client object is spread into the broadcast state.

Identity, display name, avatar and deterministic colors come from authenticated
admission metadata, not the Awareness sender. Display names are capped at 120 UTF-16
units and avatar references at 2,000; references accept supported local avatar paths
or HTTP(S). Profile display changes become authoritative on a new admission.

Allowed common fields are `user`, boolean `away`, `editing` and `typing`, relative
`cursor`/`selection` pairs, and editor-specific references. Each relative anchor has
bounded `type`/`item` client-clock pairs, optional root name (1,024 units) and
association -1/0/1. Absolute integer offsets, arrays, unsafe types and resolved
anchors outside the editor's Yjs type are discarded. Missing concurrent structs can
remain unresolved relative anchors; unrecognized root names never create types.

Code `file` uses a live format 2 text/asset ID or a supported legacy ID, capped at
512 units. Renaming retains this ID. Deleted IDs and paths masquerading as IDs are
omitted. Only text entries have cursors. Slides allow an existing slide and its
existing selected/editing element; `editing` may be an element ID in this editor.
Sheets allow an existing sheet and integer cell/range coordinates within its
supported dimensions (maximum 2,000 rows and 100 columns). Ranges are ordered;
ephemeral cell-edit previews are capped at 2,000 units. Longer actual cell contents
still synchronize durably. No arbitrary collections or nested extension objects
are forwarded. Away states clear active cursors, selections, typing and editing.

A per-socket monotonic token bucket allows a burst of 80 and refills 40 Awareness
frames per second. Excess ephemeral frames are dropped before JSON parsing and
never close an otherwise valid connection, slow durable updates or alter ACK
semantics. Cursor, file, slide and sheet selection bursts coalesce over 50 ms on the
client; identity, Away and boolean activity transitions remain immediate. New frames
resume normally when the bucket refills; the next activity/heartbeat refreshes
presence. This is bounded single-socket protection, not a distributed DoS guarantee.

Session expiry, generation checks, permission revocation, format negotiation and
persistence fences remain in front of Awareness and document processing. Workspace
HTTP leases remain separate: authenticated user ID, bounded tab IDs, 32 tabs/user,
45-second TTL and member-scoped reads. Presence is ephemeral and is never persisted
as document content. AUD-004's vendored UUID/ws residuals remain unchanged; see
[dependency policy](dependencies.md) and the [Phase 03B report](audit/PHASE-03B-REPORT.md).
