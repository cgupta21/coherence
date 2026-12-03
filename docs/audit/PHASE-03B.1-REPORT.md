# Phase 03B.1 — Residual Content Security Policy hardening

Date: 3 December 2026. Scope: remaining AUD-005 limitations only. Starting branch
`fix/coherence-audit-remediation`, HEAD `2c9a61453dc44605ccf5fa81d935ad8991e2c7a6`,
clean worktree. Both main references were
`3c55640dd6480206bf866e9242df34bb58b13d87`. Earlier audit reports and security,
dependency, testing, collaboration, font and performance guidance informed this work.
Tests use synthetic accounts and a new loopback PostgreSQL cluster on port 4689.
No production database, public service or hosting dashboard was accessed.

## Architecture decision

| Candidate | Evidence and trade-off | Decision |
| --- | --- | --- |
| A: build-generated script hashes | Anonymous route responses and canonical generated HTML can be covered by exact hashes. A second supported Next build with the first build's identity retained all 71 hashes, and real browser hydration, navigation, five editors and print flows passed. The final route manifest actually delivers the header. Cost: two compilations, generated policy artifacts, a larger header and maintenance when framework HTML changes. | Selected, with coverage, static-route, header-budget and startup guards. |
| B: per-request nonces | Installed Next documentation requires request-time rendering and nonce propagation through request CSP. Static/PPR shell scripts lack a request nonce. Caching a reusable nonce in anonymous HTML would defeat its intended lifetime. A fixture confirms correct nonce execution and incorrect nonce blocking, not an application migration. | Rejected for this static/offline architecture; no production nonce added. |
| C: externalization | Source review found no separate application-owned theme/bootstrap inline script. Theme initialization uses client React effects. Required inline instructions originate in Next/React hydration, Flight and recovery. Externalizing those would require framework/generated-output manipulation. | No supported application-owned script to externalize; no vendor patch. |
| D: retain earlier hardened policy | Full no-inline script/style report-only testing produced legitimate violations. It remains the comparison baseline and explicit local diagnostic enforcement. | Retained for styles, superseded by exact hashes for production scripts. No exception approved. |

The [installed-framework CSP guide](https://nextjs.org/docs/app/guides/content-security-policy)
describes nonce/dynamic-rendering requirements and experimental SRI. External-file
integrity alone does not authorize the observed inline bootstrap text. The
[supported build identity API](https://nextjs.org/docs/pages/api-reference/config/next-config-js/generateBuildId)
and installed `headers()` guide supply the two mechanisms used here. Inspection of
Next 16.4.5's build code confirmed custom headers are loaded before compilation;
an after-build inventory alone cannot change them. The selected solution therefore
performs a second normal build rather than modifying compiled HTML or manifests.

## Exact scripts, styles and policy delivery

The inventory covers landing, login, signup, profile, app, privacy, terms, cookie,
not-found, global-error and generated legacy error documents, plus an unknown-route
404 and discovered manifest routes. HTTP requests are anonymous. Two requests per
route check observed within-build stability. Script inventories retain hashes,
byte counts, types, purpose classifications and external script paths; no script
contents, credentials or private document data are tracked. Runtime route-cache
copies are distinguished from canonical generated HTML.

The 12 canonical HTML files contain Next/React bootstrap and Flight/state scripts;
the selected build authorizes 71 unique executable inline script hashes. Text varies
by route and build identity. There is no personalized server-rendered document data
in these shells. The observed responses, error paths and client navigation are
covered; this does not attest every future framework streaming/recovery variant.
New dynamic page routes are refused by the build guard pending architecture review.
New HTML-producing handlers, server actions or SSR personalization require review.

Hashing follows the browser's parsed script text: HTML newline normalization, UTF-8
bytes, no trimming or JavaScript unescaping, and no tag bytes. Executable script
types are distinguished from inert data. Parser fixtures verify matching hashes
execute and incorrect/stale hashes block; see the [CSP specification](https://www.w3.org/TR/CSP3/).

Legitimate styles include TipTap-injected rules, CodeMirror style modules and
font-size themes, rich-text formatting, spreadsheet grids/cells/selections,
presentation geometry, cursor colors, media dimensions, accessibility layout and
print-frame style blocks. Both style element and attribute restrictions were
evaluated separately. CodeMirror can generate rules dynamically as extensions and
settings change; print and imported formatting also vary. A fixed style allowlist
or removing these permissions without replacing those mechanisms is not justified.
Injected CSS could alter or conceal interface elements and refer to resources
otherwise allowed by the policy; this remains a security limitation, not just a
formatting preference. Review the residual by 16 December 2026.
Next local-font rules are emitted as same-origin CSS assets. Inter/Sora and notices
remain unchanged. Script injection and style injection risks are assessed separately.

`scripts/build-csp.mjs` creates one fresh build ID, collects hashes in the first
normal Next build, then supplies a sorted allowlist through `headers()` in the
second build using the same ID. It verifies final HTML coverage, static routes,
build identity, exactly one serialized enforcing policy and an 8 KiB CSP budget.
Own policy/verification artifacts live under ignored `client/security/.generated/`.
Normal startup checks those artifacts, final headers and canonical HTML fingerprints.
Failed or bypassed builds cannot silently start with inline-script permission.
No middleware, dynamic rendering, framework patch or new dependency was introduced.
The package build script changed; dependency versions, overrides and locks did not.

## Effective HTTP policies

Actual development and production headers are captured by the browser program.
Local backend origins below are test values, not production connection details.

| Directive | Previous production | Enforced production | Development |
| --- | --- | --- | --- |
| default-src | self | self | self |
| script-src | self, unsafe-inline | self, 71 build-specific SHA-256 hashes | self, unsafe-inline, unsafe-eval |
| script-src-elem | inherits script-src | inherits script-src | inherits script-src |
| script-src-attr | none | none | none |
| style-src | self, unsafe-inline | retained | retained |
| style-src-elem / style-src-attr | inherit style-src | retained inheritance | retained inheritance |
| connect-src | self, configured API/WS | retained; local HTTP/WS 4651 | retained |
| font-src / manifest-src | self | self | self |
| img-src | self, data, blob, API, HTTPS | retained for supported media | retained |
| media-src | self, blob, API, HTTPS | retained | retained |
| worker-src | self | self | self, blob |
| frame-src | self, blob, API | retained for print/preview | retained |
| frame-ancestors | none | none | none |
| object-src | none | none | none |
| base-uri / form-action | self | self | self |

No script inline/evaluation permission remains in ordinary production headers.
Inline style permission remains effective through style fallback directives.
No worker, origin, external-font or evaluation allowance was broadened. Existing
X-Frame-Options, nosniff, referrer policy, HSTS and API rewrites remain. Same-origin
external scripts are still authorized; this is not SRI or universal XSS prevention.

## Report-only and enforcement evidence

The initial real no-inline candidate generated 174 legitimate script-element,
39 style-attribute and 10 style-element report-disposition violations across
routes, five editors, themes and print frames. Enforcing it as-is was rejected.
The final hash candidate was then delivered through a real two-pass report-only
build: all tested legitimate flows produced zero CSP violations. An injected
harmless script executed under the retained baseline enforcement and produced the
expected report-disposition violation against the hash candidate. No public
reporting endpoint was created. The browser was Chromium 158.0.8127.89.

Parser-executed fixtures observe execution flags and intercepted resource attempts,
not console warnings alone. They cover unauthorized inline scripts, handlers,
attempted dynamic evaluation, external scripts, data workers, objects, external
frames, form destinations, fonts, incorrect hashes/nonces and incompatible
HTML/hash pairs. Framing protection is tested jointly with CSP and X-Frame-Options;
the child becomes a browser error document and its marker never executes. Plugin
resource blocking is observed; no claim is made about obsolete plugin support.
Proposed nonce/hash controls are distinguished from actual enforcing policy.

The final actual-policy fixture confirms unauthorized inline script execution is
false while its authorized same-origin driver executes. Evaluation is attempted
and blocked; handler/script/worker/font execution flags stay false, forbidden
resource request counts are zero, and enforce-disposition violations identify
each control. Matching hash and nonce model controls execute; wrong/stale script
text and the wrong nonce do not. Five separate real `next start` probes refuse
missing policy, a different build ID, failed verification, changed HTML and changed
serialized headers. Each exits nonzero with no observed HTTP 200 application
response. Original fixture bytes are restored and the probe port is released.

## Worker upgrade and offline policy pairing

The prior worker accepted anonymous diagnostic report-only responses when the
enforcing marker remained present; the bounded reproduction records that behavior.
The v6 worker rejects such responses, requires marker 2 and script hashes, and
refuses script inline/eval permissions. Installation still requires all five
anonymous replacement shells to be cached before activation. Known v3/v4/v5 HTML
is retired; approved content-addressed assets and all account IndexedDB survive.

Each cached entry is an entire Response clone: HTML and its policy stay together.
The worker never replaces a cached HTML entry's headers with a separately fetched
policy. Across subsequent builds within one worker generation an older offline
shell can retain its own matching policy/assets; it does not inherit a newer
allowlist. Future security-policy generations must retire the prior shell cache.
An offline device or open document retains its old policy until update/reload.

The real Phase 03A.1 production build and its v5 worker establish two authenticated
tabs and two edits while offline. With the owned backend stopped, the candidate
v6 worker installs, activates, retires v5 HTML and claims/reloads both tabs. Both
unsynchronized markers survive. The cached shell's enforcing header exactly
matches its online response, with policy marker 2 and no report-only header.

A new page with HTTP cache disabled reloads offline, renders both markers and
loads both local fonts, with zero CSP violations and no private API cache entries.
After modeled credential loss, native same-account sign-in obtains a new session
and reconnects. Independent PostgreSQL Yjs decoding and searchable preview contain
both markers. UI logout and another account's signup reuse the same browser
storage/public cache; the original document is absent from its UI and denied by
the API. Existing full offline tests separately retain legacy-draft quarantine,
account switching and explicit selected-account local-data clearing assertions.

## Measurements and deployment conditions

The baseline local CSP is 466 bytes; the hash CSP is 4,284 bytes, below the local
8 KiB budget. Headers grow because the global allowlist covers observed routes
and error documents. Hashes and policy are not secrets. There are 11 static
prerender manifest entries (including the icon), ten application HTML entries and
two legacy error HTML files; no page route was converted to request-time rendering.
The build-specific sorted inventory is reproducible for its exact script texts;
fresh build identities differ and whole-build byte reproducibility is not claimed.

| Measurement | Baseline | Final |
| --- | --- | --- |
| Fresh restricted Bun build | 50.772 s, one pass | 54.948 s, two passes |
| Fresh restricted npm build | Not repeated as a pre-change timing control | 56.493 s, two passes |
| Emitted static JavaScript | 4,762,827 bytes | Same in both graphs |
| Emitted CSS | 138,223 bytes | Same in both graphs |
| Emitted local fonts | 285,684 bytes | Same two files/hashes in both graphs |
| Canonical inline elements / unique hashes | 120 / 71 | 120 / 71 |
| Login textual response-header fields | 1,392 bytes | 5,210 bytes |
| Frontend readiness, one local capture | 1,596 ms | 846 ms |
| Chromium launch, one local capture | 223 ms | 227 ms |
| Home / login / signup load-event end | 176.5 / 62.5 / 35.6 ms | 210.6 / 59.0 / 37.8 ms |
| Legitimate enforced-policy violations | 0 | 0 |

The fresh builds use the same host and denial harness, fresh `.next` output and
sequential execution without another browser/build campaign. Filesystem/compiler
cache history and single observations prevent causal performance claims. The
full-workflow build was warm (39.667 s), and the initial strict diagnostic build
overlapped baseline browser work; neither is used as a performance comparison.
The added second compilation and policy inventory are real maintenance/build costs.
Header byte counts are textual fields, not compressed HTTP/2 wire measurements.
Observed hydration/native controls work; these timings are not a TTI benchmark.

The final header is generated by Next, not applied by an unverified postprocessor.
The existing Vercel architecture still needs owner verification: package build
command, final-pass output capture, traced policy artifacts, static/error response
headers, CDN preservation and header limits, no script-text rewriting, cache
invalidation, OAuth configuration and direct Bun sockets. Public Vercel adapter
source and response-header documentation inform the analysis; no actual hosted
compatibility test or dashboard attestation occurred. An adapter snapshot taken
inside the final Next subprocess could capture still-pending verification metadata;
post-verification artifact capture must be confirmed or integrated before release.
This is an explicit hosted-release blocker, not an asserted adapter failure.
Do not infer response limits
from unrelated request-header quotas. See [deployment contract](../csp-deployment.md).

Rollback requires a complete matching reviewed build, policy, HTML and assets.
Prefer a forward fix retaining hashed scripts, worker/account/session/code-format
protections. Do not restore a permissive worker or erase drafts to make a shell
work. Phase 03A.1 vendored-code release conditions remain in force.

## Complete verification and failed attempts

All 24 full-workflow commands passed with zero failures. Server tests were
288 passed / 11 expected skips / zero failures embedded, and 298 passed / zero
failures PostgreSQL. Types, lint, infrastructure, logic, collaboration, sync,
history, mentions, timeline, DOM, code identity, offline storage, dependency/CSP
boundaries and all six real browser suites passed. The CSP boundary suite now
contains six passing tests, including artifact refusal and diagnostic-cache checks.
The existing five unused-import lint warnings remain; there are no lint errors.

All nine additional steps passed: five real startup refusals; final route/editor/
print/theme CSP and negative fixtures; real worker upgrade/recovery/SQL proof;
15 authentication/accessibility scenario groups; 52 font browser cases; 52 baseline
typography comparisons; the Phase 03A.1 distribution/pipe check; both final frozen
graph installs and restricted-transport builds; and eight npm Office checkpoints.
The full workflow independently passed the eight Bun Office checkpoints. Final
client types and lint were repeated after completing the new test programs.

This coverage includes production hydration and public/client navigation, native
login/signup/profile/readiness/retry, unconfigured-provider behavior, ticketed
collaboration, all five editors and presence, sandboxed code preview, private
images, XLSX/CSV/PPTX imports/exports, code ZIP recovery, print frames, snapshots,
themes, fonts, mobile/reduced-motion layouts, offline account isolation and
session-expiry recovery. Assertions include independently decoded persisted
content, not just connection labels. Real credentialed external OAuth callbacks,
screen-reader/other-engine coverage and hosted routing remain unverified.

Client Bun, client npm and server Bun audits completed successfully, each with
zero findings in the managed graphs. Locks, overrides and dependency versions
remain unchanged. Current-manifest frozen Bun and npm-ci installs with scripts
disabled passed in the final isolated graphs. Font/license bytes match the
starting checkpoint. The existing HTTP(S) proxy/Node transport denial checks
passed both compilations in both graphs without external requests; native
non-proxy/OS-wide egress denial remains outside that proof (AUD-014 stays partial).

Sanitized inventories, policies, violations, negative outcomes, measurements,
Office/SQL records, audits and preservation evidence are in `phase-03b1-evidence/`.
Full logs, failed attempts, generated builds, screenshots and disposable fixtures
remain ignored under `.cache/phase03b1` and `.cache/test-output`.

Initial setup failures remain recorded: a PowerShell inline-code quoting error
was replaced by a file-based cache reproduction; an authenticated login-page
signup-link probe was moved before authentication; a blocked-frame assertion was
corrected to recognize Chromium's error document rather than expect an empty body.
All failed browser attempts retain their output and evidence. Exploratory reads
also encountered nonexistent guessed filenames and a Windows wildcard-path error;
corrected reads supplied the actual sources. No failing application assertion was
removed or relabeled as a pass. Existing lint and experimental runtime warnings
remain visible. Further failures/retries are recorded below if encountered.

The first startup-refusal helper incorrectly asserted that no Ready banner could
appear. Next 16.4.5 printed one before its configuration error and exit 1. Actual
HTTP monitoring replaced that assertion: all five cases exit nonzero with no
successful application response, and all original files are restored. The first
worker-upgrade run passed update and cold recovery but timed out on a guessed
`Email` label. The retry uses `Work Email (required)` and `Password (required)` and
passes sign-in, PostgreSQL persistence and same-profile account isolation.
No application code was weakened to accommodate these setup failures.

## Disposition and local checkpoint

**AUD-005 remains partially resolved.** Broad inline-script execution is removed
in the verified production build; required inline styles remain. Hosted delivery,
other engines/assistive technology and untested future framework paths remain
outside local proof. No security exception or production release approval is granted.

Preserved statuses: AUD-003 provisionally resolved; AUD-004, AUD-008, AUD-011,
AUD-013 and AUD-014 partially resolved. Verified operator identity, support/privacy
contacts and legal review remain owner actions. Phase 04A browser memory, retained
prior core, single-client SQL overhead, large-document latency and capacity limits
remain. No Phase 04D, final release verification or deployment was begun.

All disposable database wrappers reported successful removal; the final cluster
inventory contained only `postgres`, `template0` and `template1`. The verified
Phase 03B.1 cluster was stopped with `pg_ctl -m fast -w`. Unrestricted process and
TCP checks found no remaining matching test/automation processes or listeners on
4630, 4631, 4650, 4651, 4689 or 4691. No unrelated cluster was modified.

The checkpoint uses an explicit reviewed file inventory, protected font/notice/
manifest/lock checks, previous-report preservation, staged credential-pattern and
whitespace checks, and a binary-capable patch at
`.cache/phase03b1/phase03b1.patch`. Forward/reverse checks and an isolated-index
tree reconstruction verify it against the starting checkpoint. Exact patch hash,
tree IDs and resulting local commit are retained in ignored checkpoint evidence.
Final HEAD, clean status, unchanged main references and unchanged tags are checked
after committing. No push, tag or deployment is performed.
