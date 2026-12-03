# Phase 03A.1 — Vendored dependency security review

Started on 3 December 2026 at `d989950f21c8f990cada9b911bddefd2ecd5d174` on
`fix/coherence-audit-remediation` with a clean worktree. Both main references
pointed to `3c55640dd6480206bf866e9242df34bb58b13d87`. This phase covers the
remaining AUD-004 vendored UUID and ws copies. Earlier findings, font inputs,
application security policies and performance limits stay in force.

Managed dependencies and embedded copies have different update mechanisms.
Bun and npm overrides affect the resolved package graph. They cannot change
code already incorporated into the ExcelJS, Next.js or Playwright distributions.

## Verified distributions

| Parent and path under client/node_modules | Embedded version and provenance | SHA-256 |
| --- | --- | --- |
| ExcelJS 4.4.0, `exceljs/dist/exceljs.min.js` | UUID 8.3.2. All 15 UUID modules in the shipped unminified source map matched the corresponding modules in the integrity-verified npm tarball after normalizing line endings and outer whitespace. UUID release source is `ed3240154759b748f6a3b7d545f3b10759ee4ba7` and ExcelJS is `ac96f9a61e9799c7776bd940f05c4a51d7200209`. | `7e49da68588e250dbb8bba190d2caa8ab3787cc0284bda1d8b2f805c4df742c9` |
| Next.js 16.4.5, `next/dist/compiled/ws/index.js` | ws 8.2.3. The official release manifest and lock pin 8.2.3, and the release's NCC build task resolves that dependency into this compiled path. The compiled manifest omits a version. Pin, recipe, fingerprint and observed implementation agree. | `af354cb13a11abe910cdbcb70943cb450b01b24f322026ae3f88d428d148395d` |
| Playwright Core 1.65.1, `playwright-core/lib/utilsBundle.js` | ws 8.21.0. The installed `utilsBundle.js.LICENSE` identifies it, and the official release lock independently pins the same version. | `897440163be29ea4c73c6203ce2fc244aebb2916839d37b8591a94b72d929a0a` |

The managed ExcelJS UUID edge resolves to 11.1.1. The jsdom 26.1.0 ws edge
resolves to 8.23.0. The installed Playwright test package, Playwright and
Playwright Core are all 1.65.1. ExcelJS and PPTXGenJS 4.0.1 use JSZip 3.10.2.
The browser JSZip alias, overrides, script policy, manifests and lockfiles were
left intact. The report's evidence directory contains the resolved inventory,
source-map comparison and current advisory records. Sources include the
[ExcelJS build](https://github.com/exceljs/exceljs/blob/ac96f9a61e9799c7776bd940f05c4a51d7200209/gruntfile.js),
[Next.js build](https://github.com/vercel/next.js/blob/v16.4.5/packages/next/taskfile.js)
and [Playwright lockfile](https://github.com/microsoft/playwright/blob/v1.65.1/package-lock.json).

## Advisory reconciliation and disposition

The GitHub Advisory Database npm queries returned eight ws entries and two UUID
entries. The UUID duplicate refers to the same defect and was withdrawn on
5 May 2026. The table covers the
original outstanding items and additional results relevant to the identified
versions. Affected ranges below abbreviate the ws 8.x branch where indicated.
The complete ranges, CVE references, maintainer commits and patched release
fields are preserved in the advisory records.

| Advisory and severity | Affected implementation and upstream remedy | Before → after in Coherence |
| --- | --- | --- |
| [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq), CVE-2026-41907, moderate. [Duplicate GHSA-qmq6-f8pr-cx5x](https://github.com/advisories/GHSA-qmq6-f8pr-cx5x). | UUID v3/v5/v6 output-buffer bounds. Affected versions below 11.1.1, 12.0.0 and 13.0.0. Patched releases 11.1.1, 12.0.1 and 13.0.1. The bundled 8.3.2 includes v3/v5 and lacks the bounds guard. The bundle predates v6. | Older implementation shipped but no identified workbook path → confirmed version and built browser presence. No relevant call or caller-supplied UUID destination under the verified workbook scope. High confidence for the reviewed call graph. |
| [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr), CVE-2026-140009, high | ws 8.x below 8.23.0. Upstream [patch](https://github.com/websockets/ws/commit/ace7248f685b10a87eff882e66c5b37fbee03d63) adds a pending reply bound in the automatic pong handler for a backpressured peer. Both compiled handlers lack that bound. | Both unresolved → still unpatched, with independently verified versions and restricted observed use. Next HMR is the direct exposure to control. Playwright's optional remote transports remain affected. High confidence in the missing guard for both artifacts. |
| [GHSA-96hv-2xvq-fx4p](https://github.com/advisories/GHSA-96hv-2xvq-fx4p), CVE-2026-48779, high | ws 8.x below 8.21.0. Receiver storage can exceed its intended budget when connected to untrusted peers. The installed Next copy lacks structural fragment and chunk bounds. The Playwright copy contains both upstream receiver limits. | Next affected in the same framework scope. Playwright is on the fixed release. |
| [GHSA-58qx-3vcg-4xpx](https://github.com/advisories/GHSA-58qx-3vcg-4xpx), CVE-2026-45736, moderate | ws 8.x below 8.20.1. Requires the application to pass a typed array as the close reason. Next is in range. Playwright is above the fixed release. | No Coherence path passing such a close reason to Next's compiled API was identified. Hosted or future integration remains outside that conclusion. |
| [GHSA-3h5v-q93c-6h6q](https://github.com/advisories/GHSA-3h5v-q93c-6h6q), CVE-2024-37890, high | ws 8.x below 8.17.1. WebSocket server upgrade header handling. Next's underlying release is affected, so untrusted HMR upgrade traffic remains in scope. Playwright's 8.21.0 is above the fixed release. | Documented this additional Next development risk. Production Next does not start the HMR server. |

The four older ws advisories (GHSA-6fc8-4gx4-v693, GHSA-5v72-xg48-5rpm,
GHSA-6663-c963-2gqg and GHSA-2mhh-w6q8-5hxw) have affected ranges ending before
both embedded versions. No later ws or distinct UUID advisory was found in the
queried records. This review does not certify unrelated packages or vendor code.

## Reachability and remediation

**ExcelJS.** The package's documented browser entry is the Browserify workbook
bundle. Production chunks contain its UUID and conditional formatting code.
The ordinary spreadsheet model and CSV path do not call UUID. The XLSX path
creates Workbook/Worksheet instances for cells, formulas, and styles, then calls
load or writeBuffer. Its imported cells and rich text become document data.
Workbook metadata, relationships and media descriptions are interpreted by the
workbook parser. They do not supply a UUID destination. Coherence does not add
spreadsheet images on export. ExcelJS's conditional formatting identifier consumer
calls v4 with no arguments. The shipped v3/v5 implementation remains dormant in
the reviewed workbook path. The maintained registry latest remains ExcelJS 4.4.0.
Preserve the supported browser entry and revisit upstream when the artifact
changes. No custom Browserify build or independent spreadsheet library was justified.

**Next.js.** The compiled file is present with the server/framework package.
Development HMR imports it in both reloader implementations. The verified test
listener binds to 127.0.0.1. The runtime baseline loads it as a fallback only
when native global WebSocket is absent. Node 26.13.1 has a native implementation.
Production builds generate static routes, and the production startup path has
no development HMR listener. Ordinary same-origin REST through /api goes
through Next's HTTP proxy. Next also has a general proxy upgrade path for a
matching rewrite. That routing capability does not imply that it parses those
frames with its vendored ws server. The tested document socket goes directly
to Bun on port 4651. Listener inspection showed Next and PostgreSQL on loopback.
The separate Bun application listener used the default wildcard bind. The tests
accessed it through loopback with synthetic accounts. This is not a Playwright
control listener or a Next compiled ws socket, and its bind is outside this change. A hosted service using a different Node runtime, route,
upgrade handler or public dev listener would require a separate reachability
review. Next 16.5.0's npm-integrity-verified artifact has the **same compiled ws
hash** as 16.4.5, so upgrading would not fix this exposure.

**Playwright.** The compiled implementation is test tooling. Local Chromium
launch uses a browser-control pipe, as verified against the real browser command
line and a successful page operation. The harness does not call launchServer,
connect, connectOverCDP, or run-server. Playwright does use ws for optional remote
browser connection and server functionality, which can matter on developer or
CI machines. Playwright Core 1.65.2's verified tarball does not contain the
bounded automatic pong fix. No Playwright worker or control endpoint belongs in
the deployed application. Hosted CI and external peer trust were not attested.

**Decision.** Keep the existing locked graphs. None of the inspected parent
releases corrects the relevant shipped residual. Avoid ad hoc compiled-bundle
edits or a package replacement for a path whose exposure is currently bounded.
Document loopback-only HMR, native WebSocket production runtime, direct Bun
collaboration and local pipe-only test control. Added browser assertions verify
the pipe and validate the observed Office collaboration socket route without
recording ticket query parameters. No malformed WebSocket traffic or
denial-of-service reproduction was used.

**Release conditions.** Do not expose Next development HMR or Playwright control
interfaces to untrusted peers. Any production use of the affected Next fallback
with untrusted peers, or an untrusted Playwright remote peer, requires a fixed
vendor copy or evidence of an effective boundary before release. Verified
ordinary local production usage did not exhibit such a path. Review deployment
configuration before relying on that result. Review by 16 December 2026, or
sooner if any parent release, browser control mode, hosted Node runtime,
rewrite or workbook entry changes. No security exception was approved.

## Verification and checkpoint

All 24 steps of `node scripts/verify.mjs full` passed with zero failures.
Embedded server tests: 288 passed, 11 skipped, zero failed; PostgreSQL tests:
298 passed, zero failed. The PostgreSQL lane covers the database-specific tests.
Server/client types, production build, infrastructure, logic, collaboration,
sync, history, mentions, timeline, DOM, code identity, offline storage,
dependencies, CSP and all six browser suites passed. Lint passed with the five
existing unused-import warnings in `useCollabDoc.ts`.

Additional verification:

- Authentication/accessibility: all 15 scenario groups passed, including
  controlled 503, network and timeout failures.
- Local font regression: 52 real browser capture cases passed, including
  same-origin font hashes, license notices, offline caching, prior-worker
  upgrade with unsynchronized data, and PDF print-frame flows. All 52 baseline
  typography comparisons passed for wrapping, heights, styles and overflow.
- Real Office workflows passed all eight checkpoints under both Bun and npm
  installed graphs: XLSX/CSV and PPTX import/export, formulas and styles, image
  relationships, concurrent edits, offline reconnect, persisted database state,
  snapshot restore and bounded malformed-input handling. Neither run reported
  uncaught errors, external requests or CSP violations. The socket-route
  assertion passed in both runs.
- The added distribution/transport test passed against the current production
  build: the ExcelJS code is present in the chunk and the actual Chromium
  158.0.8127.89 launch uses pipe control with no remote-debugging port.
- Fresh frozen Bun and `npm ci --ignore-scripts` installs and separate production
  builds passed. Both builds passed the inherited HTTP(S) proxy/Node network
  denial harness; no external requests were observed. Build durations were
  113.275 seconds (Bun graph) and 102.846 seconds (npm graph). These ran alongside
  verification and are not performance comparisons. Machine-wide external
  transport denial and whole-build byte reproducibility remain unverified.
- Client Bun, client npm and server Bun audits each exited zero with no reported
  vulnerabilities. This does not cover the embedded copies described above.
  Manifests, locks, local font binaries and license notices match the starting
  checkpoint; text comparisons account for checkout line endings.

Sanitized JSON evidence is in `phase-03a1-evidence/`. Full logs, screenshots,
disposable checkouts, tarballs and test databases remain ignored under
`.cache/phase03a1` and `.cache/test-output`. Synthetic document markers and
socket origin/path are retained; credentials and ticket queries are excluded.

## Failed attempts and remaining limitations

The first browser-control probe used a CDP command that requires
`--enable-automation`; it failed on the normal installed browser. The corrected
probe reads that launch's `chrome://version` command line and then verifies a
page operation. It passed without changing launch flags. An upstream ExcelJS
lockfile request returned HTTP 404; the release build source and the 15-module
source-map comparison supplied provenance instead. Package-export restrictions
blocked the initial PPTXGenJS metadata lookup; reading its installed manifest
confirmed 4.0.1. Raw Git-blob/checkout hashes initially differed because of
line-ending conversion; LF-normalized text comparison passed, with font and
notice bytes compared exactly. No application test failure was suppressed.

The font harness emitted the existing Node experimental localStorage warning.
Conditional test skips and the five lint warnings remain recorded. Network
controls do not filter all native non-proxy transports. Hosted runtime settings,
public HMR exposure and remote automation trust boundaries were not attested.
No destructive WebSocket flood was attempted. Browser-path observations and
static source review do not prove that every possible future integration is safe.

**AUD-004 remains partially resolved.** The managed graph is clean, but the
identified vendor code remains unpatched. The reviewed local workbook path uses
UUID v4, production has native WebSocket, and browser control uses a local pipe.
Those findings bound the observed exposure; they are not a universal fix or an
approved exception. The release conditions above remain necessary.

Preserve prior statuses: AUD-003 provisionally resolved; AUD-005, AUD-008,
AUD-011, AUD-013 and AUD-014 partially resolved. Operator identity, support and
privacy contacts, and legal review remain owner actions. Phase 04A browser
memory, retained prior core, single-client SQL overhead and large-document
latency limitations remain. No Phase 03B.1, Phase 04D or release work was started.

## Local checkpoint integrity

All three follow-up database wrappers reported successful database removal.
Initial cleanup inspection inside the restricted sandbox timed out on local
PostgreSQL and could not see its running process. Those results were not relied
on: an approved inspection outside the sandbox confirmed the task-owned cluster
and queried its remaining databases (`postgres`, `template0`, `template1` only).
After verifying its absolute data directory, `pg_ctl stop -m fast -w` shut down
that cluster successfully. The final unrestricted status reported no server
running, its recorded process was absent, and no listeners remained on task
ports 4630, 4631, 4650, 4651 or 4679. No unrelated cluster was modified.

The local checkpoint uses an explicit file inventory, a credential-pattern
scan and staged whitespace checks. Its binary-capable patch is saved as
`.cache/phase03a1/phase03a1.patch`. Forward and reverse checks and an isolated
Git-index tree round trip verify that patch against the starting checkpoint.
Exact patch SHA-256, tree IDs and the resulting commit ID are recorded in the
ignored checkpoint evidence. A clean worktree and unchanged main references
are checked after committing. No push, tag or deployment is part of this phase.

The first staging attempt was denied access to the Git index by the sandbox;
the approved retry passed. A pre-commit tag inventory command returned exit 1
because there were no tags; the checkpoint script was corrected to use
`for-each-ref refs/tags`. Both attempts stopped before any commit was created.
