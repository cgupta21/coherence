# CSP and ephemeral collaboration security

Production authorizes exact Next hydration/Flight inline script text with SHA-256
hashes and same-origin external scripts. It has no script `unsafe-inline` or
`unsafe-eval`, blocks inline event handlers and plugin objects, and permits only
same-origin workers. Development retains inline scripts, evaluation and blob workers
for framework debugging. Inline styles remain permitted through `style-src` for
editor geometry, CodeMirror/TipTap styles, spreadsheet formatting, slide positioning
and print frames. The style element and attribute directives inherit that policy.
AUD-005 remains partially resolved; CSP does not establish universal injection
protection or trust every same-origin script. No security exception is approved.
Inline CSS can still alter or conceal UI and use otherwise permitted resources;
this residual needs review by 16 December 2026.

Use `bun run build` or `npm run build` from `client/`. The package script runs
`scripts/build-csp.mjs`: a collection build and an enforcement build share one
fresh build identity. Exact parsed script text is hashed without trimming. The
second build supplies the sorted allowlist through supported Next `headers()`.
Final HTML coverage, static routes, build identity and serialized headers are
verified before success. A new dynamic HTML route requires an architecture review.
The CSP has a local 8 KiB budget. No generated Next HTML or route manifest is patched.
Missing, failed or mismatched artifacts, changed serialized headers and stale
canonical HTML prevent ordinary production startup. See [deployment integration](csp-deployment.md).

The explicit local diagnostic command is `node ../scripts/build-csp.mjs --report-only`
from an isolated client directory. It retains the hardened pre-hash enforcing policy
and reports the hash candidate. `CSP_EVALUATE_STYLES=1` evaluates separate style
element/attribute restrictions; `CSP_EVALUATE_INLINE=1` evaluates denying inline
scripts without hashes. These are test builds, with no public reporting endpoint.
The legacy `CSP_ROLLOUT_MODE=report-only` mode that allowed evaluation is retired.

The anonymous HTML cache is `coherence-shell-v6`. Installation requires all five
shell responses to carry `X-Coherence-CSP: 2`, script hashes, no script inline/eval
permissions, blocked handlers/objects and no report-only header. Responses retain
their own HTML and CSP headers together. Failed fetch/policy/quota checks keep the
previous worker active. Activation retires known v3/v4/v5 HTML and older unsafe
caches, claims open shell tabs and reloads them. IndexedDB and the approved
content-addressed `coherence-assets-v3` survive. An offline device keeps its old
document policy until it reconnects; an update cannot retroactively tighten it.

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
[dependency policy](dependencies.md) and the [Phase 03B report](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-03B-REPORT.md).
