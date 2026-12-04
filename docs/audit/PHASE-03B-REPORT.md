# Phase 03B â€” CSP and Awareness security hardening

2 December 2026. Scope: AUD-005 and AUD-006 only.

**AUD-005: partially resolved.** Production evaluation, inline event handlers,
plugin objects and blob workers are blocked, with actual Chromium enforcement.
Inline script elements and inline styles remain necessary in the selected static
shell implementation and are not represented as injection protection.

**AUD-006: resolved for the verified application protocol and single-instance
architecture.** Bounded server validation, authenticated display metadata, lifetime
ID ownership, relative cursor checks, editor references and per-socket Awareness
budgets are implemented. Durable updates and persistence fences remain independent.
Verification and remaining infrastructure limits are explicit below.

AUD-004 remains partially resolved: the managed graphs are clean, but ExcelJS's
vendored UUID and Next/Playwright's compiled ws residuals remain. No exception,
deployment or release approval is granted by this work.

## Baseline and safety

Branch `main`, HEAD `3c55640dd6480206bf866e9242df34bb58b13d87`; fetch and push remote
`https://github.com/cgupta21/coherence.git`. The starting tracked cumulative diff was
39 files, +1,429/âˆ’576. Including earlier untracked deliverables, 147 files differed
from HEAD. The index was empty. Bun 1.4.4, Node 26.13.1 and npm 11.20.0 were used.

Read the Phase 01â€“03A reports, collaboration and dependency policies, and installed
Next.js CSP/headers/static-rendering guides. `.cache/phase03b/baseline.patch`,
`baseline-status.txt`, `baseline-manifest.json` and `baseline/` preserve all 147
previous files and their SHA-256 hashes before editing. No reset, stash, clean,
commit, push, tag or deployment occurred. No production Neon connection was used.
Database fixtures use in-memory/temporary PGlite or the existing isolated loopback
PostgreSQL cluster at port 4639, synthetic users and dedicated audit databases.

The final preservation check verifies all 147 baseline files remain. Exactly eight earlier files are intentionally extended by this phase: the client configuration, manifest, worker, provider, offline and Office browser tests, collaboration documentation and server sync handler. All earlier reports/evidence, code identity, account storage and authentication implementation files otherwise retain their baseline SHA-256. Lockfiles and dependency settings are unchanged.

## Original defects and reproduction

The baseline `next start` and `next dev` response headers both allowed script
`unsafe-inline` and `unsafe-eval`. The controlled browser fixture executed inline
script, dynamic evaluation and an onclick attribute; a data-URL external script
was already blocked. This establishes policy behavior, not a demonstrated XSS
through an existing application input sink.

`server/test/phase03b-reproduce.ts` sends a small malformed Awareness packet through
the actual room/socket message handler. Before the fix, authenticated ID/name were
pinned, but malformed cursor, unknown nested field and invalid sheet range were
all forwarded. Afterward all three are absent/null and identity remains pinned:

```json
{"identityPinned":true,"malformedCursorForwarded":true,"unknownFieldForwarded":true,"invalidSheetRangeForwarded":true,"closes":[]}
{"identityPinned":true,"malformedCursorForwarded":false,"unknownFieldForwarded":false,"invalidSheetRangeForwarded":false,"closes":[]}
```

No recipient crash was claimed from the original malformed state. The new browser
checks verify recipient responsiveness after normalization and bounded bursts.

## CSP rollout evaluation and final policy

Before enforcement, a production build used `CSP_ROLLOUT_MODE=report-only` and
`CSP_EVALUATE_INLINE=1`: old enforcement remained while the candidate, including
removal of inline script elements, was monitored. Actual report-disposition
violations identified Next hydration/Flight inline scripts as well as deliberate
probe inputs. The final build has neither diagnostic option and no report-only
header. No remote reporting endpoint or payload collection was introduced.

| Directive | Before production | Final production | Development |
| --- | --- | --- | --- |
| script-src | self, unsafe-inline, unsafe-eval | self, unsafe-inline | self, unsafe-inline, unsafe-eval |
| script-src-attr | script-src fallback | none | none |
| object-src | default self fallback | none | none |
| worker-src | self, blob | self | self, blob |
| font-src / manifest-src | default self fallback | explicit self | explicit self |
| connect-src | self + configured API/WS | same bounded origins | same bounded origins |
| img-src | self, data, blob, API, HTTPS | retained for supported external/embedded images | same |
| media-src | self, blob, API, HTTPS | retained for supported media | same |
| frame-src | self, blob, API | retained for print/PDF; code preview stays sandboxed | same |
| style-src | self, unsafe-inline | retained for editor geometry and print | same |
| base-uri / form-action | self | self | self |
| frame-ancestors / X-Frame-Options | none / DENY | retained | retained |
| HSTS | production only | max-age=31536000; includeSubDomains | absent |

Actual response headers are retained in `phase-03b-evidence/`, not inferred solely
from configuration. Normal production operations generate no CSP violations in the
new browser test. Deliberate probes produce enforce-disposition violations for
`script-src` evaluation, `script-src-attr`, `script-src-elem` data URLs and `worker-src`
blob URLs. Inline script elements still execute, intentionally exposing the residual.

The expanded Office test initially caught one additional blocked eval attempt during
PPTX export, despite valid output. Source/column tracing identified Next 16.4.5's
compiled util shim: its generator-function feature probe calls a fixed Function
constructor inside try/catch. JSZip's Node stream entry pulled that shim into the
browser. The supported conditional Turbopack alias now selects JSZip 3.10.2's own
declared `dist/jszip.min.js` browser entry. No package version or vendored file was
edited. The same Office suite retains the zero-CSP-violation assertion and passes
all seven checkpoints, including actual PPTX/XLSX/CSV downloads, with zero violations.
There is no CSP allowance or ignored known violation for the probe.

### Static/offline compatibility and remaining unsafe directives

All application routes remain statically prerendered; no proxy nonce or application-
wide dynamic rendering was introduced. Build-time fonts remain locally served.
REST rewrite and configured direct WebSockets remain available; OAuth uses existing
API redirects rather than third-party scripts. Private media authorization and
account-specific draft databases are unchanged.

The installed Next implementation emits inline Flight/hydration instructions in
static HTML. Removing their authorization without a replacement blocks hydration.
Fresh per-request nonces require dynamic rendering and cannot be safely reused in
the anonymous cached offline shell. Experimental SRI adds integrity to external
chunks, but does not by itself replace authorization of inline Flight instructions.
A build-coupled per-route hash/header pipeline is possible in principle, but was
not introduced through unsupported output mutation: streaming/navigation, framework
upgrade, hosted header limits and offline-cache compatibility need separate review.
This is a selected compatibility limit, not a claim that hash-based CSP is impossible.

Inline styles support CodeMirror/TipTap decorations, slide positions, worksheet
dimensions, dynamic previews and print frames. Removing them without refactoring
those producers would break supported UI behavior. Arbitrary HTTPS image/media
origins remain an existing product feature; this policy does not make them trusted
or private. Sandbox and URL-validation boundaries remain necessary.

Anonymous HTML advances from coherence-shell-v3 to **coherence-shell-v4**. New shell responses carry X-Coherence-CSP: 1. The worker additionally checks the enforced CSP excludes unsafe-eval and blocks handlers/objects, alongside the existing MIME, exact-URL, anonymous/public and private/no-store rules. All five replacement shells must be successfully cached before installation can activate; failed fetch/policy/quota checks retain the previous worker. Activation retires known old HTML/security caches and refreshes shell tabs, retaining IndexedDB and the approved content-addressed coherence-assets-v3 cache. The upgraded offline browser test seeds a version-3 permissive shell, verifies its removal, checks cached/current policy headers, cold-reloads offline and proves an onclick probe is blocked. Existing old/offline devices retain their old response policy until an update/reload; no retroactive guarantee is claimed.

AUD-005 is therefore **partially resolved**. Script injection via an inline script
element remains possible if an application injection sink is found. No such new
sink or exploit is claimed. Review a maintained static-hash integration by
**16 December 2026**; no owner exception or full release approval is implied.

References: [Next.js CSP guide](https://nextjs.org/docs/app/guides/content-security-policy)
and [W3C CSP3](https://www.w3.org/TR/CSP3/), supplemented by the installed 16.4.5
guides and actual local browser results. The source and experiments, rather than
experimental SRI marketing alone, establish this application's limitation.

## Awareness protocol and validation

`server/src/awareness.ts` constructs fresh allowlisted objects, with no spread or
assignment from client-provided objects. Exact behavior is documented in the
[security contract](../security.md). Producers/consumers were traced as follows:

| Surface | Producer and consumer | Validated fields |
| --- | --- | --- |
| All document kinds | useCollabDoc identity/typing/editing; presence idle/visibility; peer chips | authenticated user metadata, boolean activity, Away |
| Rich document and Quick Note | TipTap yCursorPlugin / collaborationCaret | Yjs relative anchor/head pairs in default XML fragment |
| Code | CodeWorkspace file field; y-codemirror.next remote selections | live immutable format 2 text/asset IDs; text-only relative cursors |
| Slides | SlideEditor local state and peer overlays | existing slide ID, selected/editing element belonging to that slide |
| Sheets | SheetEditor local state and peer outlines/previews | existing sheet, bounded active cell/range/edit preview |
| Provider | SyncProvider Awareness encode/apply and connection lifecycle | coalesced bursts, full null/disconnect semantics |
| Workspace leases | useWorkspacePresence, API and workspacePresence | independent authenticated user, bounded tab ID, 32 tabs, 45-second TTL, member-scoped reads |

### Wire envelope and identity

- Exactly one safe-integer ID and clock, followed by one JSON object or null;
  trailing bytes, invalid JSON/root types and invalid IDs/clocks close with 1008.
- Maximum Awareness payload: **16 KiB**, checked before JSON parsing. Oversized
  payloads close with 1009. Existing whole-message limits also remain in place.
- The first valid ID stays reserved for that socket's lifetime, even after null
  or Awareness timeout. Another connected tab's ID and the room's server ID are
  refused. A fresh socket may reclaim its old ID after the former socket closes.
- User ID, name, avatar and deterministic color/colorLight are derived from the
  authenticated admission metadata. Client identity/CSS/avatar fields are ignored.
  Names are capped at 120 units, avatar references at 2,000 with validated schemes/
  supported paths. A new admission refreshes changed profile display metadata.
- Unknown keys, arrays and extension objects are never forwarded. Invalid optional
  fields become null or are omitted. No arbitrary collections survive normalization.

### Cursor and editor references

Relative positions preserve Yjs client-clock anchors, not absolute integer offsets.
Each ID pair uses nonnegative safe integers; type/item/optional root-name fields and
association -1/0/1 are checked. Root names are bounded to 1,024 units and cannot create
new document types. Resolved anchors must belong to the rich XML fragment or selected
code text. Structs not yet present because of concurrent delivery may remain unresolved
relative anchors; consumers already handle that Yjs condition.

Code file references are at most 512 units and resolve to live format 2 text/asset
or supported legacy IDs. Paths masquerading as IDs and deleted entries are omitted.
Asset viewing presence remains supported, without creating a text cursor for it.
Renaming does not change the ID. Slides accept only a current slide and its elements;
the slide editing-element string remains distinct from general boolean editing.

Sheet coordinates are integer and constrained to the existing sheet's supported
dimensions, at most 2,000 rows / 100 columns. Range endpoints are ordered. Ephemeral
edit-preview strings are capped at 2,000 units; this does not truncate durable cell
data. Unknown sheets, negative/fractional/out-of-range values and nested substitutes
normalize to null. Away clears cursors, selections, sheet highlights, typing and
editing; null disconnect removes the state and close cleans socket membership.

### Rate policy and authorization interaction

Each socket has a monotonic token bucket: burst **80**, refill **40 frames/second**.
Excess Awareness frames are dropped before JSON parsing. No whole-socket rate close,
document-update throttle or successful ACK substitution is introduced. Client cursor,
file, slide and sheet bursts coalesce over 50 ms. Identity/Away/boolean activity
transitions remain immediate. Later activity or the standard Awareness heartbeat
refreshes a dropped final ephemeral state after the bucket refills.

All existing session-expiry, token generation, permission and format-2 admission
checks remain before room processing; protected sends retain freshness checks.
Rejected durable writes still receive no successful persistence fence. Malformed
Awareness closes synchronously remove membership and presence. Authorization
revocation and natural expiry also remove the participant. No database schema or
new package is required. Per-socket validation is not a distributed DoS guarantee;
large document structures, room size and network capacity retain earlier limits.

## Verification and PostgreSQL evidence

| Verification | Final result |
| --- | --- |
| Full backend, no PG opt-in | 273 pass, 0 fail, 11 skip |
| Full backend, isolated PostgreSQL | 283 pass, 0 fail, 0 skip |
| New Awareness suite | 16 pass, 0 fail, 0 skip; 148 assertions |
| Backend / frontend TypeScript and lint | Exit 0 |
| CSP/worker boundary suite | 4 pass, 0 fail, 0 skip |
| Dependency suite | 10 pass, 0 fail, 0 skip |
| Logic / collaboration | 6 / 7 scripts pass, 0 fail/skip |
| Sync / history | 2 scripts / 14 checks; 1 script / 6 checks pass |
| Mentions / timeline | 1 script; 2 scripts / 15 checks pass |
| Full DOM | 13 scripts, 146 printed checks pass |
| Code identity / offline storage | 9 / 3 checks pass |
| Production builds | Report-only and enforced builds pass; routes remain static |
| New production security browser | 6 checkpoints pass, 0 fail/skip; repeated after shell rollout |
| Phase 03A Office browser | 7 checkpoints pass, 0 fail/skip; repeated after shell rollout |
| Code / offline / session production browser | 9 / 7 / 8 checkpoints pass, 0 fail/skip; repeated after shell rollout |
| Full stock ten-browser | 12 checkpoints and final binary CRDT equality pass, 0 fail/skip |
| Final registry scans | Three completed audits, exit 0, zero findings |

Exact command names, elapsed times, exit codes, and full sanitized output are in the
initial and final verification manifests. The first complete full run passed before
the shell rollout. The final pass repeats full backend suites for asset-presence
support and all affected production flows after the new cached-CSP boundary.

The production security browser suite creates ten synthetic authenticated users,
checks their IDs/names/colors at a real recipient, inserts ten distinct editor
markers and independently decodes PostgreSQL Yjs state and searchable preview.
It sends a small malformed packet through the real browser's socket and confirms
the recipient sees normalized fields. A 200-frame controlled burst leaves durable
edits, persistence and recipient native typing responsive. A second tab's attempt
to claim another ID is rejected without removing the victim. Native edits in all
five editors render at an authorized peer and persist under the enforced CSP.

Existing production suites separately verify worker/offline cold reload, account-
specific drafts and private-cache exclusion; natural auth expiry and no post-expiry
writes/broadcasts; immutable rename and blocked-draft ZIP recovery; presentation,
image and spreadsheet imports/exports, snapshots and concurrent/offline persistence.
The stock browser suite retains its original ten-editor convergence and binary
state assertions. Detailed results and initial failures remain in the evidence.

### Initial attempts and retries

- The baseline CSP helper initially expected the wrong login button label and timed
  out. The corrected selector waits for the actual email input. Initial probes that
  appended scripts inside Playwright evaluation inherited DevTools privileges for
  nested evaluation, giving an unreliable eval result. Final enforcement uses a
  parser-executed fixture in an intercepted local response with the real production
  headers preserved; production blocks eval and development permits it.
- The first Awareness reproduction used an incorrect temporary-directory environment
  key. It created a new root-local `data/pglite` synthetic fixture, verified by its
  creation time; it did not access the older `server/data/pglite` or Neon. The corrected
  helper uses `PGLITE_DATA_DIR` under a new OS temporary directory. That isolated run
  independently reproduces the same defect. The first local artifact was retained.
- One test command was invoked at repository root, where the client script does not
  exist; the client-directory repeat passes. A helper read used the wrong working
  directory and was corrected. These are recorded setup failures, not hidden passes.
- The first targeted Awareness suite passed 15 tests. Source review then identified
  that code asset-viewing presence also needs immutable asset IDs. Support and a
  regression were added; the final suite has 16 tests. Final full-server reruns cover
  this change, rather than relying only on the earlier 15-test full run.
- Adding cross-navigation CSP capture to the Office suite produced two failing
  diagnostic attempts on the blocked generator-function probe (the second added
  exact source/column tracing). Original functional assertions passed. Selecting
  JSZip's declared browser entry removed the trigger; the unchanged zero-violation
  assertion passes. Both failed logs and the final successful log are retained.
- Final envelope review added truncated length-prefix cases and moved length decoding
  inside the guarded, rate-budgeted Awareness path. These frames now close with
  1008 without escaping to the generic logger. The expanded suite retains 16 tests
  with 148 assertions; full backend and production security checks were repeated.
- The first complete regression run passed every command, including the stock ten-browser suite on its first attempt (228.7 seconds). The CSP cache rollout then required additional full backend, type/lint and affected browser verification. Final attempt details are retained separately. Existing experimental localStorage and React act warnings, expected authorization/private-resource failures, and proxy resets/refusals during deliberate backend restarts remain visible; they are not counted as failed assertions. No assertion was removed or weakened.

## Dependency integrity

Client Bun, client npm lockfile and server Bun audits all completed with exit 0 and zero findings. Client Bun/NPM locks, server Bun lock, the server manifest and all client manifest fields other than scripts are unchanged against the Phase 03A baseline; dependency-integrity.json records these comparisons.

No dependency version, override, integrity field or lockfile was changed. The only
manifest additions are the new test scripts. Existing lifecycle trust policy is
unchanged. AUD-004's compiled/vendored UUID/ws residuals are explicitly preserved;
clean registry scans do not certify those embedded implementations.

## Changes and operational considerations

| File / area | Purpose |
| --- | --- |
| client/security/csp.ts, next.config.ts | explicit production/development policy and local report-only evaluation switches |
| next.config.ts browser alias | select JSZip's maintainer-declared browser distribution instead of the Node stream/util path |
| client/public/sw.js | CSP-aware anonymous shell rollout; existing private-response/API exclusions retained |
| server/src/awareness.ts, sync.ts | bounded state normalization, trusted identity, editor references, lifetime ID ownership and ephemeral rate budget |
| client SyncProvider.ts | coalesce file/slide/sheet bursts alongside relative cursor movement |
| server Awareness tests/reproduction | before/after handler evidence, typed schemas, malformed envelopes, ID protection and durability under rate limits |
| client CSP/security-browser tests | actual enforcement, ten production collaborators, five editors, recipient and SQL checks |
| offline browser test | cache-version upgrade and cached-CSP assertions retain earlier account/privacy coverage |
| collaboration/security documentation and this report | protocol contract, retained unsafe directives, rollout limits and evidence |

Deploy reviewed backend validation before or with the frontend's burst coalescing;
no schema migration or environment secret change is required. Verify the new worker
has activated and cached shell headers enforce the current policy. Do not deploy a
diagnostic report-only build. A browser remaining offline cannot receive an update;
an old page keeps its old document policy until reloaded. Preserve account drafts,
format 2 identity, expiry checks and security overrides during rollback. Prefer a
forward fix rather than restoring permissive policy or arbitrary Awareness forwarding.

Hosted Vercel/Render settings, production OAuth callbacks and infrastructure exposure
were not changed or attested. Mock-provider backend tests cover the existing OAuth
flow locally. No broad CSP protection against every possible injection, distributed
rate defense, arbitrary Office-file capacity or new parser functionality is claimed.

## Evidence and final diff

- [Initial verification](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/verification-initial.json) and [final verification](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/verification-final.json), with per-command logs in the same directory. [Final browser-entry verification](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/verification-browser-entry.json) repeats type/lint and every affected production browser flow after selecting JSZip's declared browser distribution.
- [Final wire-boundary verification](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/verification-wire-boundary.json) repeats both full backend modes, TypeScript, the 148-assertion schema/envelope suite and production security checks after the truncated-prefix guard.
- [Before production headers](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/csp-before-production.json), [before development](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/csp-before-development.json), [report-only parser probe](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/csp-report-only-parser-production.json), [final production](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/csp-final-production.json) and [final development](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/csp-final-development.json).
- [Office eval investigation](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/eval-investigation.json), [first failing CSP capture](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/office-browser-csp.txt), [source-tracing failure](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/office-browser-csp-2.txt) and [strict final Office run](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/office-browser-csp-final.txt).
- [Static inline-script hash inventory](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/inline-script-inventory.json): 10 generated HTML files, 90 inline script elements in the measured build; hashes are inventory, not an installed allowlist.
- [Before Awareness reproduction](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/reproduction-before-isolated.txt), [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/reproduction-after.txt), [16-test boundary log](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/awareness-final.txt).
- [Security browser/SQL evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/security-browser.json), [Office/SQL evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/office-browser.json), [session/SQL evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/session-browser.json), [offline cache/cold-reload log](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/offline-browser-rollout.txt) and [code/ZIP recovery log](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/code-browser-rollout.txt).
- [Ten production collaborators](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-screenshots/security-ten-collaborators.png), [code](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-screenshots/security-code.png), [sheet](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-screenshots/security-sheet.png), [slides](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-screenshots/security-slides.png), with additional offline/session/Office screenshots in phase-03b-screenshots/.
- [Baseline preservation](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/baseline-preservation.json) and [dependency integrity](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03b-evidence/dependency-integrity.json). Individual raw completed audit JSON files are retained alongside them.

The ignored .cache/phase03b directory retains baseline copies, complete original
logs, failed helper attempts, isolated reproduction traces and the requested full
binary phase/cumulative patches. Delivered evidence excludes credentials, tickets
and production configuration.

Phase 03B changes **117 files, +7,440/âˆ’51**, including 109 new files and 22 binary screenshots. Cumulative changes from HEAD cover **256 files, +23,475/âˆ’611**, including 217 new files and 57 binary artifacts. The tracked-only cumulative diff is **39 files, +1,509/âˆ’611**. All 147 baseline files remain; only the eight documented files were intentionally extended, with every earlier report/evidence file unchanged. The index is empty and branch/HEAD unchanged. Full binary patches are `.cache/phase03b/phase03b.patch` and `.cache/phase03b/cumulative.patch`; per-file totals are in `.cache/phase03b/diff-summary.json`. Both patches pass reverse checks against the final working tree.

No Phase 03C work, commit, push, tag, deployment or production infrastructure change
was made. AUD-005 remains partially resolved; AUD-006 is resolved within the tested
protocol and documented limits. AUD-004 retains its earlier partial status.
