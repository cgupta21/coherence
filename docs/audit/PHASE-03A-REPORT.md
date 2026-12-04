# Phase 03A â€” Dependency security remediation and lockfile integrity

2 December 2026 Â· Scope: AUD-004 only.

**Status: partially resolved.** Both client registry audits now complete successfully
with zero findings, down from eight distinct advisories. The server remains clean.
Published browser/automation bundles retain older UUID/ws implementations which
package-manager overrides cannot replace. These residuals are documented below;
no project-owner exception or release approval is granted.

## Baseline and preservation

Branch `main`; HEAD `3c55640dd6480206bf866e9242df34bb58b13d87`; fetch/push remote
`https://github.com/cgupta21/coherence.git`. Baseline tracked changes: 36 files,
+1,201/âˆ’479, with the earlier implementation and audit deliverables untracked.
The index was empty. All Phase 02A/B/C work and evidence were retained.

`.cache/phase03a/baseline.patch`, `baseline-status.txt`, `baseline/` and
`baseline-manifest.json` record the independent starting diff, working tree,
source copies and SHA-256 hashes, including the existing untracked implementation
and reports. Clean lockfiles/manifests were separately copied before modification.
The final [preservation check](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/baseline-preservation.json) verifies
all 87 baseline files still exist; only the intentionally extended client manifest
differs. Every earlier source and evidence file retains its original SHA-256.
No reset, clean, stash, commit, push, tag, deployment or production change was made.
No production Neon connection was used. All database tests used synthetic accounts
and isolated PGlite or the loopback audit PostgreSQL cluster at port 4639.

Installed tools: **Bun 1.4.4, Node.js 26.13.1, npm 11.20.0**, Windows x64. The old
client declaration named Bun 1.3.14; both manifests now name the actually verified
Bun 1.4.4. No frontend/backend framework was replaced or upgraded. No CSP,
awareness, service-worker, account-scoping or session-enforcement code was changed.

## Package-manager and lockfile authority

| Context | Established authority / limit |
| --- | --- |
| Local development | Repository instructions use Bun; `client/bun.lock` and `server/bun.lock` are primary. Both manifests now declare Bun 1.4.4. |
| Client tests | Package scripts are run with Bun and the Bun-installed graph; scripts using `tsx` execute Node. A separate clean npm graph also passes dependency/office compatibility checks and production build. |
| Server tests | Bun with `server/bun.lock`; no tracked server npm lock exists. Its lockfile is byte-for-byte unchanged. |
| CI | No tracked workflows or CI installation configuration exist. No current CI behavior is invented. |
| Vercel | README identifies Vercel, but no tracked `vercel.json`, project configuration or install override establishes the live choice. Both lockfiles exist. Both possible client graphs were clean-installed and built; actual dashboard/runtime settings remain unverified. |
| Render | README documents `bun install`, then `bun src/index.ts`, one sync instance. No Render YAML or live build-log evidence exists. The frozen server Bun graph was verified locally. |
| Dependabot / pending changes | No configuration exists in the checkout. The public open-PR API completed with HTTP 200 and an empty list. Private security alerts were not inspected. |

Vercel documents lockfile-based detection and explicit install-command overrides;
generic Bun 1 does not promise this exact tested release. See
[Vercel package managers](https://vercel.com/docs/package-managers) and the local
[dependency installation policy](../dependencies.md). Before deployment, explicitly
choose the reviewed frozen Bun workflow or the independently verified npm client
workflow. This work does not modify hosted settings.

The starting npm lock omitted Playwright even though the manifest required it.
An isolated baseline `npm ci --ignore-scripts --no-audit --no-fund` failed with
EUSAGE and missing Playwright packages. The repaired npm lock includes the existing
Bun-tested Playwright 1.65.1, now exactly pinned; no unrelated Playwright upgrade
was silently introduced. Bun and npm graphs were audited separately.

## Fresh audits and reconciliation

| Completed scan | Before | After |
| --- | --- | --- |
| Client `bun --no-env-file audit --json` | 8 advisory IDs across 7 packages: 1 critical, 4 high, 3 moderate | 0 findings, exit 0 |
| Client `npm audit --package-lock-only --json` | 14 affected package/meta-vulnerability nodes: 1 critical, 4 high, 9 moderate; same 8 underlying IDs | 0 findings, exit 0 |
| Server `bun --no-env-file audit --json` | 0 findings, exit 0 | 0 findings, exit 0 |

The first client Bun command was `bun audit --json` and printed a dotenv-file notice;
the sanitized JSON retains the actual advisory result without environment details.
Subsequent audit commands explicitly disabled dotenv loading. All registry requests
completed; no connectivity failure is counted as a clean audit. npm's larger number
counts affected parents as well as vulnerable packages, rather than additional IDs.
GitHub's `medium` and npm's `moderate` labels describe the same severity category here.
Registry range output is restricted to relevant installed versions in places where
GitHub lists additional major-version branches. No advisory was withdrawn during review.

Machine-readable [audit summary](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/audit-summary.json), individual
before/after JSON files, complete original dependency explanations and authoritative
range/CVE data are saved in `phase-03a-evidence/`. Package presence is not proof that
Coherence can reach or exploit the vulnerable function.

## Original six advisory IDs

All six were independently re-read from the GitHub Advisory Database/API and npm
registry metadata. Resolved versions and complete dependency paths were checked
against both lockfiles and actual installed consumer resolution.

| ID / CVE / current severity | Baseline affected version and verified range | Patched releases | Final disposition |
| --- | --- | --- | --- |
| [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), CVE-2026-137199, critical | cross-spawn 7.0.6; `>=7.0.0 <7.1.0` or `<6.0.7` | 7.1.0, 6.0.7 | **Resolved by verified override** to 7.1.0 |
| [GHSA-5p2g-fcmc-qvqq](https://github.com/advisories/GHSA-5p2g-fcmc-qvqq), CVE-2025-71329, high | image-size 1.2.1; `>=1.2.0 <=2.0.2` | 2.0.3 | **Resolved by verified override** to 2.0.3 |
| [GHSA-w3rx-r6r6-pgpr](https://github.com/advisories/GHSA-w3rx-r6r6-pgpr), CVE-2025-71330, high | image-size 1.2.1; `>=0.6.3 <=2.0.2` | 2.0.3 | **Resolved by verified override** to 2.0.3 |
| [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), CVE-2023-54404, high | zod 4.6.5; `<4.6.6` | 4.6.6 | **Resolved by verified override** to 4.6.6 |
| [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), CVE-2026-118764, moderate | minimatch 10.2.6; `>=7.0.0 <11.0.1` | 11.0.1; 11.0.8 chosen to cover the newer advisory too | **Resolved by verified override**, with maintained TypeScript ESLint parent upgrade |
| [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq), CVE-2026-41907, moderate | uuid 8.3.2; `<11.1.1`, `>=12 <12.0.1`, `>=13 <13.0.1` | 11.1.1, 12.0.1, 13.0.1 | **Mitigated with documented restrictions**: registry edge fixed to 11.1.1; ExcelJS browser bundle still has older dormant v3/v5 code |

### Reachability and compatibility assessment

| Package and complete primary chain | Exposure, bundled code and ordinary user input | Reviewed options, selected action and confidence |
| --- | --- | --- |
| Client dev `eslint` â†’ cross-spawn 7.0.6 | Windows tooling can spawn batch files. No import into the app/server runtime or browser bundle was found. Coherence document/media input does not reach lint commands. Repository/configuration inputs and developer/CI execution still deserve protection. | Same-major 7.1.0 satisfies the parent range and preserves API/Node requirements. Selected exact override; benign process-spawn compatibility and lint pass. High confidence in package fix; no application exploit claimed. |
| Client production `pptxgenjs` 4.0.1 â†’ image-size 1.2.1 | Both shipped PPTXGenJS entries import JSZip; their only image-size-like sizing helper is commented-out unused code. The browser mapping excludes image-size. Coherence uses browser image decoding and its own bounded picture handling, not the affected JXL/HEIF/ICNS functions. No image-size parser was found in production chunks. The backend does not use this package. | Parent remains 4.0.1; no maintained newer release resolved the edge. Reviewed 2.0.3's changed exports/Node >=18 requirements before overriding only this parent edge. No active parent call depends on the old API. Valid PNG and bounded invalid/truncated-header tests pass against the patched parser; real PPTX/image export passes. High confidence in non-reachability for this app and lock fix. |
| Client dev `eslint-config-next` â†’ `eslint-plugin-react-hooks` â†’ zod 4.6.5, also through zod-validation-error's peer edge | Lint/configuration schema validation; no browser or Bun server import. Ordinary uploaded documents do not reach these schemas. Large repository/config input remains a development risk. | Compatible 4.6.6 patch chosen; peer constraints accept it. Bounded collection rejection, lint, React Compiler presence and full DOM tests pass. High confidence. |
| Client dev `eslint-config-next` â†’ `typescript-eslint` â†’ `@typescript-eslint/parser` / plugin-utils family â†’ `@typescript-eslint/typescript-estree` â†’ minimatch 10.2.6 | TypeScript project glob matching. Consumer calls `minimatch(...,{dot:true})`; no app data path or `escape()` use was found. The original amplification requires higher optimization settings than this inspected call. This does not excuse retaining a vulnerable development dependency. | Parent 8.74.0 officially declares minimatch `^11.0.1`; the former 8.71.1 declared `^10.2.2`. Upgrade the coherent family and pin only 7+ declared minimatch ranges to 11.0.8. Keep older minimatch 3/5 consumers compatible. Literal matching, actual resolution, lint and both builds pass. High confidence. |
| Client production `exceljs` 4.4.0 â†’ uuid 8.3.2 | Node source's sole UUID consumer is `cf-rule-ext-xform.js`, calling `v4()` without a user output buffer for conditional-formatting IDs. The advisory concerns v3/v5/v6 buffer handling. Browser ExcelJS contains its own older UUID module, including v3/v5, but exposes Workbook rather than a raw UUID API. No ordinary cell/file input path to the affected functions was found. | Scoped Node edge override to 11.1.1 retains CommonJS named `v4`; conditional-formatting export and bounded v3/v5 buffer rejection pass. The published browser artifact is unchanged and not fixed by this override. Avoid unsupported library replacement or ad hoc vendor mutation. Follow-up/limits below; high confidence in v4-only consumer review, no complete vendored-code remediation claimed. |

The full `npm explain --json` output in the evidence directory records all parent
and peer paths, including multiple TypeScript ESLint branches and unaffected older
minimatch copies. It avoids reducing a multi-parent graph to one illustrative chain.

## Two newly reported advisories

| ID | Verified range / patch | Presence, exposure and disposition |
| --- | --- | --- |
| [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4), CVE-2026-140006, moderate | minimatch `>=7.4.0 <=11.0.7`; fixed 11.0.8 | Same development chain; no `escape()` consumer in Coherence found. **Resolved by verified override** to 11.0.8, covering both minimatch advisories. |
| [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr), CVE-2026-140009, high | ws `<5.2.8`, `>=6 <6.2.7`, `>=7 <7.5.14`, `>=8 <8.23.0` | Registry path: client dev jsdom 26.1.0 â†’ ws 8.22.1, fixed to 8.23.0. **Unresolved, requiring further work** for separate compiled copies in Next.js/Playwright. Coherence's Bun collaboration sockets use Bun's native implementation, not ws. |

## Changes, alternatives and lockfile integrity

| Dependency | Before â†’ after | Decision |
| --- | --- | --- |
| cross-spawn | 7.0.6 â†’ 7.1.0 | Lowest patched compatible release |
| zod | 4.6.5 â†’ 4.6.6 | Compatible patch |
| ws registry package | 8.22.1 â†’ 8.23.0 | Compatible patch; distinguish compiled copies |
| TypeScript ESLint family | 8.71.1 â†’ 8.74.0 | Maintainer-supported same-major parent update accepting patched minimatch |
| affected minimatch | 10.2.6 â†’ 11.0.8 | Within the new parent's declared major; version-scoped rule leaves legacy majors alone |
| image-size | 1.2.1 â†’ 2.0.3 | Reviewed PPTXGenJS-scoped override; parent has no active call to its old API |
| uuid registry package | 8.3.2 â†’ 11.1.1 | Reviewed ExcelJS-scoped CommonJS v4 compatibility; browser residual remains |
| Playwright | Existing Bun 1.65.1 retained; npm lock repaired | Exact pin avoids introducing an unrelated patch into only one graph |
| Next.js / React / Yjs / TipTap / CodeMirror / ExcelJS / PPTXGenJS | Existing versions retained | No framework/library replacement or blanket upgrades |

`bun audit fix --dry-run --json` independently identified the three compatible
cross-spawn/zod/ws fixes and the image-size/minimatch/uuid range blockers. It was
not blindly applied with `--latest` or `npm audit fix --force`. All changed ranges
and consumer APIs were reviewed first. Candidate graphs were generated and audited
in isolated directories before copying the supported package-manager outputs back.
No integrity hash was manually edited.

The Bun lock changes 17 existing resolved package slots, removes obsolete `queue`
from image-size 1.x and adds minimatch's maintained
`@isaacs/nonrecursive-glob-match` dependency. The TypeScript ESLint family moves
together. npm additionally fills its missing Playwright entries and resolves related
same-range ignore/semver/brace-expansion versions; its layout differs from Bun's.
These differences were inventoried and both actual graphs were tested. No incompatible
peer installation errors occurred. The [inventory](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/dependency-inventory.json)
contains every changed version and lock hash. Server Bun lock bytes are unchanged.

Both clean Bun installs and clean `npm ci` succeed. Workspace/clean lock hashes match.
All clean installs used `--ignore-scripts`; no new package install script was trusted.
The existing esbuild postinstall stays blocked. Existing sharp/unrs-resolver policy
entries are untouched. New/changed dependencies' lifecycle metadata and the complete
lock diff were reviewed; package-generation scripts are not install authorization.

## Residual vendored code and unresolved-advisory policy

### ExcelJS's UUID bundle

ExcelJS 4.4.0's supported browser entry is `dist/exceljs.min.js`, not a live import
of the separately resolved UUID package. The unminified published bundle contains
`generateUUID(value,namespace,buf,offset)` with no patched buffer-bound check. Its
UUID code has no independent published version label in this artifact; the host
version and SHA-256 are recorded instead of fabricating one. Its only consumer
uses v4 with zero arguments. Ordinary spreadsheet input does not select raw v3/v5
or a caller-owned output buffer. This is a source-confirmed residual; an exploit
through Coherence was not demonstrated.

The advisory's potential impact is incorrect writes past a caller's intended UUID
buffer region when affected UUID functions receive a short output buffer. The
workbook-only interface and zero-argument v4 consumer prevent that inspected trigger;
this finding does not establish that every possible future ExcelJS API use is safe.

No safe parent update was available in the checked release metadata: ExcelJS latest
remains 4.4.0. Switching unsupported source entries would introduce browser polyfill
and bundling changes outside a low-risk override. Replacing ExcelJS or maintaining
an independently rebuilt browser artifact needs a separate compatibility review.
Keep the public workbook-only API and do not expose raw v3/v5/buffer operations.
Prefer a maintained parent bundle incorporating the fix. **Review by 16 December
2026**, sooner if the package/API changes. This is not an approved owner exception.

### Next.js / Playwright's compiled ws copies

The registry ws override fixes jsdom's resolved package. Separate compiled copies
retain an unbounded automatic-pong receiver. Next.js 16.4.5's compiled copy is used
by development HMR and its WebSocket fallback when the host lacks a native
implementation. The verified production Node 26 host has native WebSocket and the
production application does not expose HMR. Playwright 1.65.1's bundled transport is
development/test tooling; this suite launches controlled local browsers. Neither
copy is part of the static browser application, and Bun owns collaboration sockets.
These paths can be material if development/automation endpoints or peers are untrusted.

The ws advisory describes memory exhaustion from unbounded queued pong replies when
a peer floods pings without reading responses. Trusted peers and local access reduce
exposure; they do not repair the compiled receiver or attest hosted infrastructure.

The published [Next.js 16.4.6](https://github.com/vercel/next.js/releases/tag/v16.4.6)
tarball contains a byte-identical compiled ws file. The published
[Playwright 1.65.2](https://github.com/microsoft/playwright/releases/tag/v1.65.2)
tarball still has the same unbounded receiver behavior despite mentioning dependency
advisories in its release notes. Their relevant source excerpts/hashes are recorded
in `vendored-ws-review.json`. Those updates were inspected, not installed without a
security benefit. No paused-reader/ping-flood proof of concept was executed.

Until a maintained fix or separately reviewed reproducible vendor patch is available,
restrict dev listeners/automation to trusted local access, use a supported native-
WebSocket production Node host and avoid untrusted remote browser/WebSocket peers.
Hosted runtime and exposure settings have not been attested here. Review by
**16 December 2026**. Do not approve release where a reachable material instance
remains unresolved. No exception is approved on the project owner's behalf.

## Office-file and security regression evidence

The new Node suite covers actual consumer resolution, legacy glob compatibility,
UUID v4/conditional-formatting compatibility, patched v3/v5 buffer rejection,
resource-bounded image parser workers, valid office round-trips, corrupted/truncated
files, supported styling/formulas and parser-initiated request suppression. A controlled
1,500,001-byte picture fixture verifies the existing PPTX 1.5 MB embedded-image limit.
No destructive or unbounded payloads were used. Existing upload/header/authorization
and media-size tests remain part of the full backend suite.

The production browser suite uses synthetic accounts and `coherence_phase03a_browser`
in the isolated cluster. It verifies new/existing presentations, text and shape
editing, slide add/duplicate/move/delete, local and authorized private images,
PPTX import, actual downloaded PPTX ZIPs/slide counts/image relationships, snapshots,
concurrent/offline edits and independently decoded SQL state. Spreadsheet checks
import into a populated workbook, preserve four sheet names and existing data,
round-trip formulas/formatting via actual browser XLSX/CSV downloads, restore snapshots
and persist concurrent/offline markers. Malformed office/image inputs fail without
uncaught page exceptions or external requests. All seven checkpoints pass on the
corrected harness; artifacts and screenshots are linked below.

PPTX import remains best-effort text/simple shapes/pictures/backgrounds. Video/audio,
grouped objects, charts and unsupported office features do not gain support from
these dependency changes. General archive-expansion limits and large hostile-file
capacity are not established by these bounded tests; unrelated parser redesign is
outside this phase.

## Verification results

| Verification | Final observed result |
| --- | --- |
| Clean locked installs | Client Bun frozen, client npm ci, server Bun frozen: exit 0; workspace frozen installs also exit 0; lock hashes match |
| Final registry audits | Client Bun, client npm lockfile and server Bun: completed, exit 0, zero findings |
| Server without PostgreSQL opt-in | 257 pass, 11 intentionally skipped integration tests, 0 fail |
| Server with isolated real PostgreSQL | 267 pass, 0 skip, 0 fail; includes Phase 02C expiry/ticket/security coverage |
| Server TypeScript | Exit 0 |
| Client TypeScript and lint | Exit 0 on Bun workspace and clean npm graph; final workspace recheck exit 0 |
| Dependency boundary suite | 10 pass, 0 fail under each installed graph |
| test:logic / test:collab | All 6 / 7 component scripts pass |
| test:sync / test:history | 14 / 6 checks pass |
| test:mentions / test:timeline | Pass / all 15 checks pass |
| Full test:dom | 13 component scripts, 146 checks pass |
| test:code-identity / test:offline-storage | 9 / 3 checks pass |
| test:code-browser | 9 checkpoints pass |
| test:offline-browser | 7 checkpoints pass; account isolation and draft persistence retained |
| test:session-browser | 8 checkpoints pass; expiry rejection, recovery and database evidence retained |
| Full test:browser | Unchanged retry: all 12 checkpoints pass, including ten collaborators and final binary CRDT equality; initial timing failure retained |
| Production builds | Bun workspace and two clean npm layouts pass; source-only npm repeat uses a fresh npm ci |
| Production startup | Bun and npm production browser runs pass; separate clean npm public/login HTTP probes return 200 HTML |
| New office browser checks | 7 checkpoints pass against Bun production build and 7 against source-only clean npm production build; 0 page errors/external requests |
| Additional npm office round-trips | Existing slides and spreadsheet model suites pass |

Exact commands, initial exit codes, final logs and structured SQL/browser observations
are retained in the linked evidence. The real-PostgreSQL invocation sets only the
dedicated local test database opt-in; all session/ticket assertions run rather than
being counted as skipped. Final npm lint/TypeScript checks use the actual npm-installed
source-only directory. The new browser harness accepts DEPENDENCY_TEST_CLIENT_DIR
to launch that separate production build while keeping the same assertions.

Commands ran sequentially where practical. Clean verification directories had no
developer dotenv files. Production builds explicitly used an empty public API prefix,
local proxy target and local WebSocket URL. Fonts were fetched from public build
endpoints. Vercel/Render production services were not tested or modified.

### Failed attempts, retries and significant warnings

- Baseline clean npm-ci failed on missing Playwright lock entries; the repaired
  lock passes. This is a pre-existing lock-integrity defect, not a scanner finding.
- First new dependency test run: 7 pass, 2 fail. Fixtures omitted conditional-format
  threshold values and `plainToMap`'s required sheet-name argument. The corrected
  fixtures retain the assertions. Initial TypeScript checks then caught fixture
  union/type-declaration issues; explicit existing-library types/local API signatures
  fixed them without introducing new type packages.
- First office browser run passed presentation checks then the real consent dialog
  covered the bottom sheet tab. The harness accepts the dialog normally. Another
  run found the fixture expected an unquoted Excel currency token; the app already
  canonicalizes it to `"$"#,##0.00`. The exact expected supported format was corrected;
  original data, formula, style and sheet assertions remain. Final seven checkpoints pass.
- An interrupted turn stopped the audit PostgreSQL background process. A browser
  retry failed with loopback ECONNREFUSED; after restarting only the isolated cluster,
  the test completed. A helper also had a wrong working-directory invocation and
  one metadata-inspection expression had a syntax error; corrected helper runs are
  retained separately from application verification.
- First unchanged ten-browser run passed two checkpoints then timed out resolving
  the rich editor. The failed run remains recorded; the unchanged retry passed all 12 checkpoints and final binary CRDT equality.
- The first source-only npm build could not follow a dependency junction outside
  Turbopack's root. The verified temporary junction was removed and an actual clean
  npm ci was run within that source-only root; the repeat production build succeeds.
  This was verification layout setup, with no application source change.
- Bun reports the pre-existing blocked esbuild postinstall; no trust was added.
  Node emits experimental localStorage warnings and some existing React DOM tests
  emit `act` warnings. The dev-browser harness prints Next font/compile warnings
  and expected proxy resets/refusals during deliberate backend downtime. No failure
  is hidden by replacing its initial record with only a retry.

## Production bundle measurements

Main Bun production builds, same local settings: **49 JS/CSS assets, 4,873,956 raw
bytes and 1,531,518 gzip bytes before and after: zero change**. The spreadsheet
chunk remains 930,889 raw / 255,568 gzip bytes. The inspected PPTX chunks remain
365,363 / 122,059 and 827,280 / 264,238 bytes respectively. Unchanged chunks support
the source finding that graph overrides do not rewrite ExcelJS's prebuilt UUID.
These are static assets, not first-load transfer totals or a runtime benchmark.

The first alternative npm build measured 50 assets, 4,927,925 raw / 1,541,405
gzip bytes. A second source-only clean npm installation/build removed sibling test
fixtures from its source tree and measured **50 assets, 4,927,787 raw / 1,541,377
gzip bytes**. All **48 JavaScript payload SHA-256 multisets are identical** to the
primary Bun output. The difference is CSS: +53,831 raw / +9,859 gzip bytes (two CSS
assets instead of one, including additional generated utilities). The same locked
Tailwind/native compiler versions were checked; the exact CSS source-discovery cause
is not fully isolated. This is reported as an alternative-install/build output
difference, not attributed to a particular security override or hidden as zero.
The full seven-checkpoint office browser suite also passes against this npm build.
See the per-asset inventories and npm-bundle-comparison.json for hashes and totals.

## Evidence, deployment and final disposition

- [Before/after audit summary](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/audit-summary.json),
  [authoritative advisory data](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/advisory-reconciliation-data.json),
  [dependency inventory](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/dependency-inventory.json) and
  [locked installs](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/locked-installs.json).
- [Backend command results](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/server-verification.json) and
  [initial frontend command results](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/client-verification.json),
  including initial failures; [final supplementary results](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/final-verification.json)
  and retry logs are separate, not replacements.
- [Final ten-browser retry](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/ten-browser-retry.txt),
  [session browser](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/session-browser.txt),
  [offline browser](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/offline-browser.txt) and
  [code browser](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/code-browser.txt).
- [Bun office/SQL observations](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/office-bun.json),
  [npm office/SQL observations](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/office-npm.json),
  [Bun final browser log](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/office-browser-final.txt),
  [npm final browser log](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/office-browser-npm.txt),
  [presentation screenshot](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-screenshots/presentation.png) and
  [spreadsheet screenshot](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-screenshots/spreadsheet.png).
- Actual downloaded [PPTX](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/office-bun-browser-export.pptx),
  [XLSX](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/office-bun-browser-export.xlsx) and
  [CSV](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/office-bun-browser-export.csv), with npm counterparts.
- [Vendored ws review](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/vendored-ws-review.json),
  [Bun before](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/bundles-before.json)/
  [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/bundles-after.json),
  [source-only npm asset inventory](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/bundles-npm-isolated.json),
  [cross-manager comparison](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/npm-bundle-comparison.json) and
  [npm startup probes](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03a-evidence/npm-startup-result.json).

The local .cache/phase03a directory additionally retains baseline copies/hashes,
complete verification logs, isolated install trees, candidate manifests, official
tarball inspections, initial failure screenshots and phase/cumulative patch files.
Delivered evidence contains synthetic fixtures and sanitized test output only.

No database schema or application-authentication change is required. Roll out only
after reviewing the residuals and confirming the intended hosted package manager,
runtime and exposure controls. Use frozen installs; do not remove overrides because
the registry graph is clean. A rollback should keep the security rules and all
Phase 02 account/session safeguards. The manifest/lock changes remain uncommitted;
no push, tag or deployment was performed.

AUD-004 is **partially resolved**: safe graph remediations and lockfile repairs are
implemented and verified, while vendored UUID/ws limitations remain explicit.
An unresolved reachable material vulnerability blocks release approval. No Phase
03B work, owner exception approval or production infrastructure change was made.

Final diff: Phase 03A changes 61 files (+11,898 / âˆ’97; 57 new files, including six binary artifacts). Cumulative changes against HEAD cover 147 files (+16,051 / âˆ’576; 108 new files, 35 binary artifacts). The tracked-only cumulative diff is 39 files (+1,429 / âˆ’576). Baseline preservation verifies all 87 earlier files, with only the client manifest intentionally extended. The index remains empty, branch/HEAD unchanged. Full binary patches and per-file summaries are saved locally at `.cache/phase03a/phase03a.patch`, `.cache/phase03a/cumulative.patch` and `.cache/phase03a/diff-summary.json`; both patches are reverse-checkable against this working tree.
