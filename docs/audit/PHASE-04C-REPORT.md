# Phase 04C — Reproducible build inputs and local fonts

Date: 3 December 2026. Scope: AUD-014 only. This is a local implementation checkpoint,
not deployment or final release verification.

## Starting state and preservation

Started on `fix/coherence-audit-remediation` at
`4e728c5b854ac84ae6d5f8a2585e76c44fbe10ca`, with clean Git status. `main` and
`origin/main` were both `3c55640dd6480206bf866e9242df34bb58b13d87`.
Previous audit reports and dependency/testing/product documentation informed this
work. A complete starting file-hash inventory is retained in
`.cache/phase04c/baseline.json`; prior audit evidence and all manifests/lockfiles
are checked again before the checkpoint.

Isolated checkouts came from the starting Git archive, with current phase changes
overlaid only in final verification directories. They contained no developer dotenv,
production credentials, shared node_modules or generated build output. Existing
locked dependencies were installed with network available. Bun 1.4.4 remains the
primary workflow; the separate npm-ci graph was tested independently. No dependency
version, manifest, lockfile or installation-script trust decision was changed.
Local browser tests used a new task-owned PostgreSQL 18 cluster at 127.0.0.1:4669,
fresh disposable databases and synthetic accounts. Backend processes used
`--no-env-file` with explicit loopback configuration. Production Neon was never used.

## AUD-014 baseline and actual restriction method

The finding was still present: root layout imported Inter/Sora through
`next/font/google`, causing build-time Google stylesheet/font retrieval. Baseline
runtime already self-hosted emitted fonts; this phase does not claim to have removed
an existing browser CDN dependency.

A normal isolated baseline production build succeeded. Its initial uninstrumented
compile reported 25.6 seconds; total wall time for that exploratory run was not
instrumented. The comparable recording-proxy baseline succeeded in 30.989 seconds,
observing 2 CONNECT requests to `fonts.googleapis.com:443` and 9 to
`fonts.gstatic.com:443`. It emitted 9 distinct WOFF2 files.

The first managed-network-denied attempt could not complete past optimized-build
startup and was explicitly interrupted. Independent probes showed external DNS
failure, EACCES on a direct external socket, **and EACCES on local loopback connect**.
That boundary also prevents required local build-worker traffic; it is not counted
as a completed external-only build test or a font-specific reproduction. WSL was
not installed and Docker/Podman were not available. No system firewall/security
configuration was modified and no new virtualization platform was installed.

The usable enforcement method is an actual local HTTP/CONNECT proxy that refuses
external requests, plus an inherited Node socket/DNS guard that rejects non-loopback
connections while preserving build IPC. The permitted control proved the native
Next font transport used this proxy. The fresh baseline under denial failed in
31.588 seconds, exit 1, with 4 rejected Google stylesheet connections and explicit
`Failed to fetch Inter from Google Fonts` and `Failed to fetch Sora from Google Fonts`
diagnostics. This is observed failure, not an offline environment flag or a mocked
font response.

**Boundary:** this enforces the measured HTTP(S)/Node build transports. Native
programs ignoring proxy settings are not OS-filtered by the helper; it is not a
machine-wide firewall, general adversarial sandbox or hardware air-gap test. The
separate managed OS-level restriction could not be used while retaining loopback.
These limits remain explicit rather than presenting that interrupted attempt as a pass.

## Font inventory, source and licenses

See [complete provenance and behavior](../fonts.md) and
[the machine-readable manifest](../../client/src/fonts/manifest.json).

| Family | Binary version | Weights/style preserved | WOFF2 bytes | SHA-256 |
| --- | --- | --- | --- | --- |
| Inter | `4.001;git-66647c0bb` | normal, variable 100–900 | 236,444 | `b33cb85c06adfd76d777d9de472c8a33b85154e2e7e686af467387e1e43ed494` |
| Sora | `2.000` | normal, configured 400–700 (previous 400/500/600/700) | 49,240 | `0e65a6701cc0d013c8fed9904787fdbf64dd9014c4c0736f7c732eb978a528a7` |

Official Google Fonts distribution commits are
`dbfdcd6cf817c18d0ea706577a40d9c490f2d821` for Inter and
`a926665019d3f7f25c8b1212cecbfa871e70de82` for Sora. The pinned metadata identifies
upstream commits `66647c0bbbe41a850d79d9c76fb13add3378940f` and
`7f9a9c5d0ccd1c099cfac420aa27133df1c5fdc4`, respectively. Source TTF hashes, exact
raw URLs, metadata URLs, license hashes and copyright attributions are in the
manifest. No arbitrary font site or proprietary asset was used.

Both licenses are **SIL Open Font License 1.1**. Exact upstream notices are retained
and publicly served under `/font-licenses/`. Inter's notice attributes Copyright 2020
The Inter Project Authors while its binary retains upstream Copyright 2016; both are
preserved. Sora attributes Copyright 2019 The Sora Project Authors. The supplied
notices declare no specific Reserved Font Name after the copyright statement.
OFL's modification/bundling/notice conditions were reviewed: format conversion is
a modification, the names remain unchanged, no endorsement is asserted, and the
software retains OFL with complete notices. Custom distribution packages must
include those notices. `.gitattributes` preserves exact license/font bytes on checkout.

Preparation used an isolated FontTools 4.69.1/Brotli 1.2.1 tool directory, not new app
dependencies. Inter's optical size was pinned at 14 to match the prior weight-only
Google request, and both source TTFs were compressed to WOFF2 while preserving
source timestamps/names/notices. Regeneration instructions and source checks are
in the font documentation; preparation never runs during production build.

Inter's 2,849 mapped characters include all 1,622 previously supplied characters.
Sora's 378 include all 355 previous characters. Inspected common-weight glyph
advances had no differences. Inter outlines matched in 6,760 comparisons; Sora had
three small copyright-symbol outline differences at weights 500/600/700 in 1,464
comparisons, without advance changes. The selected versions/families remain the same;
this is not a claim of pixel-identical rendering at every glyph/size/platform.
Only normal assets existed before; browser-synthesized italics remain unchanged.

## Local architecture, CSP and upgrade behavior

Root layout now uses supported `next/font/local`, retaining `--font-inter`,
`--font-sora`, existing classes, swap display, preload, adjusted Arial fallback and
static rendering. Two variable files avoid duplicate files for each weight and
preserve coverage. Generated family names differ only in capitalization; CSS family
matching is case-insensitive. Actual rendered-font probes identify Inter/Sora before
and after. Existing code/system font stacks, slide-family preferences and export
implementations are unchanged. No runtime JavaScript/font CDN was added.

The existing standalone dark-logo SVG also declares Poppins/DejaVu Sans/Arial
fallbacks without a font URL or stylesheet. It is unchanged, as are named OS/Office
fonts in selectors and exports. These are separate font sources from next/font;
no unrelated font family was silently substituted or newly bundled.

Production `font-src 'self'` already supported these assets; no CSP origin, script,
style or worker permission was broadened. Existing partial AUD-005 status remains.
The worker's existing same-origin hashed-font allowlist and MIME checks accept the
emitted WOFF2 files. Shell v5 retires v4/v3 shells while preserving the approved asset
cache and IndexedDB. It does not broaden generic caching or delete drafts.

A real upgrade test loaded the previous 4B production build/worker, opened a document,
went offline and created `UnsyncedFontUpgradeMarker`. The owned backend was then
stopped, preventing upload. The frontend was replaced with the final isolated build,
worker update installed/activated, the old shell retired, and the draft survived.
A new page then cold-reloaded offline with browser HTTP cache disabled: both current
font hashes were present in the approved worker cache, both faces loaded, the same
account database remained, and the unsynchronized marker rendered. No private API
path appeared in the cache. The test passed on both Bun and npm production checkouts.
Previously cached old hashed assets can remain for old tabs; no broad cleanup was added.

## Clean builds and asset measurements

Every measured denied build began without `.next`, developer dotenv or a reused
Google font build cache. Dependencies were preinstalled, and generated output was
archived between repetitions. No install happened during build. Static generation
and type checks completed; all 11 prerender-manifest entries, including the intended
public/auth/workspace pages, were present. Production startup and font rendering
were tested from the isolated outputs, not merely the developer's existing build.

| Build | Exit | Seconds | External proxy requests | Fonts / bytes |
| --- | --- | --- | --- | --- |
| Baseline control, frozen Bun | 0 | 30.989 | 11 permitted official font connections | 9 / 256,244 |
| Baseline, active transport denial | 1 | 31.588 | 4 rejected Google stylesheet connections | build failed |
| Final frozen Bun, clean 1 | 0 | 40.689 | 0 | 2 / 285,684 |
| Final frozen Bun, clean 2 | 0 | 34.819 | 0 | 2 / 285,684 |
| Final npm-ci graph, Bun script runner | 0 | 54.821 | 0 | 2 / 285,684 |
| Final npm-ci graph, npm run build | 0 | 32.743 | 0 | 2 / 285,684 |

Each final build also recorded a refused `registry.npmjs.org` Node lookup. It was
nonessential: compilation/static generation succeeded and manifests/locks did not
change. It is recorded as an attempted, blocked lookup rather than falsely claiming
zero network attempts or successful dependency downloads during build.

Baseline/final emitted JS bytes were both 4,762,827. CSS bytes changed from 142,246 to
138,223. Emitted font bytes increased 29,440 (about 11.5%); initial Latin preload bytes
increase from 73,672 to 285,684 because the two files contain complete coverage rather
than selectively downloaded subsets. This is an explicit size tradeoff, not a speed
improvement claim. Runtime font response hashes match the committed inputs.

Fresh verification public directories measured 930,659 baseline and 939,314 final
bytes. Notices add 8,762 bytes; worker text/checkout EOL differences affect the raw
public total. The original working tree measured 939,164 bytes after changes, due to
preexisting text EOL differences relative to archive-created copies. Binary font
measurements are exact; no unrelated asset normalization was performed. Screenshots
and audit records add repository size but are not shipped client public assets.

These few local timings are not a performance benchmark or byte-for-byte build
reproducibility proof. Font hashes match across runs/graphs, but whole output
hashes/build IDs were not established deterministic.

## Typography, accessibility and export verification

Captured baseline before application edits, then supplemented using the unchanged
baseline build for actual rendered-font probes. Coverage is 13 views × 320/390/768/1440px:
landing, login, signup, privacy, terms, cookie information, profile, workspace shell,
rich document, Quick Note, code, spreadsheet and slides. Reduced-motion settings,
content and browser were equivalent (Chromium 158.0.8127.89).

All 52 paired cases passed stack/weight/style, page-height, text-wrap and no-overflow
checks. Page heights were unchanged. Two code-preview samples at 768/1440px had a
3.15625px narrower content area, without a height/wrap/overflow failure. No unrelated
component was changed to hide it. Actual rendered fonts, loaded font faces, button/
form layout, toolbars and type styles are recorded. No pixel-identical claim is made.
Exploratory layout-shift observers had the same maximum observed value 0.0420432
(public pages 0.0298611) in baseline/final; these include UI/resize effects and are
not a controlled Web Vitals performance claim.

Final Bun and npm captures both passed 52 cases, font hashes/MIME/same-origin delivery,
public license responses, zero unexpected external requests, zero uncaught page
errors and zero ordinary CSP violations. There were no runtime Google Fonts requests
before or after. Office/editor workflows passed the established browser suite.
Additional rich/slide PDF probes invoked the actual export/print-frame flow with
print calls instrumented to avoid an OS dialog. Those frames declare no app font
faces; physical printer/Save-as-PDF output and embedded font identities were not
certified. DOCX/PPTX/XLSX retain existing declarative font choices; the app does not
embed these WOFF2 files into Office files. External viewers can substitute fonts.

## Complete workflow, focused tests and audits

The established full command was:

```powershell
$env:PG_TEST_URL='postgresql://audit@127.0.0.1:4669/postgres'
node scripts/verify.mjs full
```

**24/24 commands passed; no unexecuted command.** Embedded backend: 288 pass/11
explicit PostgreSQL-only skips/0 fail; real PostgreSQL: 298 pass/0 fail. The skips
are not counted as embedded passes and their cases run in the PG lane. Client/server
types, lint, production build, logic/collaboration/sync/history/mentions/timeline,
full DOM, ten-browser collaboration, code identity/browser, offline, expiry,
dependency/Office and CSP/worker/Awareness/security regressions all passed.
Five existing unused-import lint warnings remain; no new lint error/warning was added.
Supplemental console captures passed another 52 baseline/final pairs and explicitly
checked failed requests, font-face error state and font decoding/CSP messages. The
baseline recorded 25 warnings/errors; final recorded 44 (25 during capture, 19 in
the deliberate backend-outage upgrade). These were anonymous 401 messages and
transient closed/failed transport messages, not font failures. Ticket strings are
redacted. No failed font request, OTS/decode error or font CSP error was observed.

Existing Node storage/React-act warnings and infrastructure tests' deliberately
failing child fixtures are not suppressed application failures.

New permanent tests include actual font/notice byte integrity, metadata/character
coverage, executable external-socket rejection with permitted loopback, production
font rendering, transport-denied builds, paired typography comparison and real
worker upgrade/offline recovery. Phase 4B's four readiness/feedback tests ran in logic;
its separate authentication browser was rerun and passed all 15 scenario groups.
The final browser program was separately type-checked after adding print probes.


| Required focused coverage | Observable verification |
| --- | --- |
| 1–3 local config, assets, integrity/provenance | Compiled font bytes match local inputs; unit metadata/coverage/notice hashes and pinned source URLs. |
| 4 build without Google retrieval | Original native font transport is rejected in the baseline; four fresh final builds pass under active denial. |
| 5–7 production loading, same-origin delivery, no runtime Google | Real loaded/custom font probes, exact response hashes, MIME/path checks and browser request records on both graphs. |
| 8–10 public/auth/workspace typography | 52 cases on baseline and each final graph; actual rendered font names and computed styles; separate 4B auth regression. |
| 11–12 offline shell/fonts and private API exclusions | Real previous-version worker upgrade, unsynced draft, cold offline HTTP-cache-disabled reload, matching font cache hashes and no API entries; established offline suite. |
| 13 CSP | Unchanged policy, zero ordinary browser violations and full CSP/security negative tests. |
| 14 responsive preservation | 52 paired height/wrap/stack/weight/style/no-overflow assertions at the four requested widths. |
| 15 Office/editor workflows | Full Office/code/editor browser regressions and instrumented rich/slide print-frame flows; embedding limits remain explicit. |

Reproduction commands (after preparing explicit isolated directories/databases):

```text
bun install --frozen-lockfile --ignore-scripts
npm ci --ignore-scripts
node scripts/check-font-build.mjs .cache/phase04c/baseline/client .cache/phase04c/baseline-proxy-online fonts
node scripts/check-font-build.mjs .cache/phase04c/baseline/client .cache/phase04c/baseline-proxy-denied deny
node scripts/check-font-build.mjs .cache/phase04c/final-bun/client .cache/phase04c/final-bun-denied1 deny
node scripts/check-font-build.mjs .cache/phase04c/final-bun/client .cache/phase04c/final-bun-denied2 deny
node scripts/check-font-build.mjs .cache/phase04c/final-npm/client .cache/phase04c/final-npm-run-denied deny npm
bun x --no-install tsx --test test/font-assets.test.ts
bun x --no-install tsx test/font-browser.ts
node client/test/compare-font-evidence.mjs BEFORE_JSON AFTER_JSON OUTPUT_JSON
```

Install commands run in the respective isolated client; test commands in client;
other commands from root. Each clean build requires archiving its previous owned
`.next` first. Standalone browser environment/database guards are described in
[testing](../testing.md). All applicable audits completed successfully: client Bun
and server Bun returned `{}`, client npm returned zero vulnerabilities at every
severity, all exit0. Vendored dependency review and AUD-004 partial status remain;
no security exception was accepted.

## Failures, retries and unexecuted checks

- The first managed-network build was interrupted after it failed to complete with
  loopback blocked. No font-specific failure or successful build is attributed to
  that attempt. The later real denying-proxy baseline produced the explicit errors.
- Baseline browser attempt1 completed 44 snapshots, then failed waiting for a main
  landmark in the existing workspace shell. The harness was corrected to wait for
  the real document heading. Attempt2 passed 52 cases. A supplemental attempt3 used
  CDP probes on actual text nodes instead of the main container, which had returned
  empty font lists; it passed 52 cases. This phase does not close a separate workspace
  landmark accessibility issue.
- The bundled Fontkit inspection helper failed when applying variation instances
  (`Cannot read properties of undefined (reading tables)`). Metadata reading worked;
  geometry inspection switched to the isolated FontTools tool. Several read-only
  searches used stale component names or PowerShell-incompatible glob syntax and
  were corrected. No pass is inferred from those inspections.
- Initial font-unit run: 1 pass/2 fail. The guard needed to handle net.connect's
  normalized argument tuple; actual socket tests exposed and verified that correction.
  A second run had 2 pass/1 fail because Fontkit includes Sora's U+FFFF/.notdef sentinel
  beyond its 378 mapped Unicode characters. The check now counts mapped glyphs;
  the third run and full logic lane passed 3/3 without dropping integrity/coverage checks.
- Candidate conversion used automatic timestamps; selected assets were regenerated
  with source timestamps preserved. Only selected hashes are committed. Sora's tiny
  copyright-outline differences and the measured code-preview width delta remain
  recorded rather than being called pixel-identical.
- Final font browser attempt1 passed 52 cases plus real upgrade/cold recovery.
  Attempt2 added print-flow probes and passed again. The npm runtime independently
  passed 52 cases, print flows and upgrade/offline recovery. Supplemental baseline/final console runs also passed 52 cases and the final
  export/upgrade flows, with font failures explicitly asserted absent. No browser assertion
  was removed to obtain those passes. The separate4B authentication run passed 15 groups.

Unexecuted: OS-wide external-only egress isolation preserving loopback, other OSes/
browser engines, a real screen reader, physical print/PDF output font inspection,
hosted CI/Vercel configuration and deployment, binary reproducibility, new sustained
performance/load/heap benchmarks and configured external OAuth login. No production
infrastructure was used. None is silently counted as passing.

## Evidence, changed files and deployment

Representative pairs (all other full-size captures remain in ignored evidence):

| View / width | Before | After |
| --- | --- | --- |
| home / 1440px | [before](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/before-home-1440.png) | [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/after-home-1440.png) |
| login / 390px | [before](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/before-login-390.png) | [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/after-login-390.png) |
| signup / 320px | [before](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/before-signup-320.png) | [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/after-signup-320.png) |
| privacy-policy / 768px | [before](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/before-privacy-policy-768.png) | [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/after-privacy-policy-768.png) |
| terms-of-service / 768px | [before](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/before-terms-of-service-768.png) | [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/after-terms-of-service-768.png) |
| cookie-policy / 390px | [before](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/before-cookie-policy-390.png) | [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/after-cookie-policy-390.png) |
| profile / 390px | [before](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/before-profile-390.png) | [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/after-profile-390.png) |
| app / 1440px | [before](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/before-app-1440.png) | [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/after-app-1440.png) |
| doc / 1440px | [before](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/before-doc-1440.png) | [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/after-doc-1440.png) |
| note / 390px | [before](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/before-note-390.png) | [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/after-note-390.png) |
| code / 1440px | [before](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/before-code-1440.png) | [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/after-code-1440.png) |
| sheet / 1440px | [before](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/before-sheet-1440.png) | [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/after-sheet-1440.png) |
| slides / 1440px | [before](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/before-slides-1440.png) | [after](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/after-slides-1440.png) |

[Cold offline upgrade/draft recovery](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04c-screenshots/upgrade-offline.png).

Compact records and representative before/after screenshots are delivered under
`phase-04c-evidence/` and `phase-04c-screenshots/`. Full 52-case captures, failed logs,
clean checkouts, installs, request logs and selected-source inspection outputs remain
ignored under `.cache/phase04c/`; the full workflow has its own ignored test-output
folder. Screenshots contain synthetic fixture data only.

Changed implementation: root local font declarations; two WOFF2 inputs and manifest;
public OFL notices and byte-preserving attributes; shell-version retirement and the
corresponding existing browser assertions. Added tests/helpers verify actual font
behavior and build denial. README/dependency/testing/font/audit documentation records
provenance and limits. Editors, exporters, CSP permissions, authentication policy,
account isolation and dependency graphs are unchanged.

| Changed files | Purpose |
| --- | --- |
| `client/src/app/layout.tsx` | Supported local loading with existing variables/weights/display. |
| `client/src/fonts/*`, `client/public/font-licenses/*`, `.gitattributes` | Licensed binary inputs, exact provenance and distributed notices. |
| `client/public/sw.js`, `client/test/offline-isolation-browser.ts` | New public shell and retained exact cache-policy assertions. |
| `client/test/font-assets.test.ts`, `font-browser.ts`, `compare-font-evidence.mjs`, `suites.json` | Real integrity, rendering, upgrade/offline and paired layout regressions. |
| `scripts/check-font-build.mjs`, `build-network-guard.cjs` | Enforced, recorded build-transport denial with local IPC. |
| READMEs and dependency/testing/font/audit documents | Build instructions, rights, measurements, failures and limits. |

Future deployment should use the documented frozen Bun graph (or separately verified
npm graph), retain notices/public/static assets, and deploy shell v5 with its matching
bundles. Existing tabs/hashed assets follow current worker upgrade behavior. No local or tracked Vercel project/build configuration was present; dashboard
install/build overrides and hosted settings remain unverified. No push, tag, deployment or release approval is involved.

## Disposition and checkpoint

**AUD-014: partially resolved.** The Google Fonts build dependency is removed. Four fresh builds passed with outbound HTTP(S) proxy traffic and non-loopback Node connections denied. The available OS-level restriction also blocked loopback, so a complete build under machine-wide external network denial remains unverified. Whole-build byte reproducibility was not measured.

Preserved statuses:001 resolved locally;002 resolved within verified compatibility
scope;003 provisionally resolved;004/005 partially resolved;006/007 resolved;
008 partially resolved;009 resolved locally;010 resolved within tested scope;
011 partially resolved with owner identity/support/privacy/legal actions pending;
012 resolved locally;013 partially resolved. Phase 4A browser memory, retained prior
core, single-client SQL overhead and large-document latency concerns remain.

The phase-specific binary patch is `.cache/phase04c/phase04c.patch`. The checkpoint
uses staged integrity checks for font and license hashes, whitespace and credential
patterns, followed by an isolated-index forward and reverse patch comparison.
Exact patch and commit details are recorded in the ignored Phase 04C checkpoint files.

The staged whitespace check flagged one upstream trailing space in each OFL notice. Those two lines retain their verified source bytes. The staged check passed for all other files.

All disposable databases were removed before the restart. Automatic approval review
could not evaluate the first shutdown request because the account had reached its
usage limit. After the desktop restarted, pg_ctl found no process for the recorded
PID. Process and port checks confirmed that the test services were down. The stale
PID file remains in the ignored cluster directory.

Main and origin/main retain their starting SHA. No push, tag or deployment was made.
