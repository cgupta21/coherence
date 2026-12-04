# Phase 04B — Accessibility, authentication UX and product accuracy

Date: 3 December 2026. Scope: AUD-009, AUD-010 and AUD-011, with directly related
public/authentication UX corrections. Local work only; no push, tag or deployment.

## Starting state and preservation

The required branch was `fix/coherence-audit-remediation`, HEAD
`4c48eebadbf9216e67664aac7727fe27e3c2e6e7`, with clean Git status before changes.
Both `main` and `origin/main` were
`3c55640dd6480206bf866e9242df34bb58b13d87`. Previous audit reports, collaboration,
authentication, dependency and performance documentation informed this phase.
A baseline SHA-256 inventory is retained in `.cache/phase04b/baseline.json`.
The 255 protected prior audit/evidence files, manifests and lockfiles remained
byte-exact at preservation review. No dependency was added. Existing offline,
session, socket, CSP, awareness and persistence implementations were preserved.

Testing used a new task-owned PostgreSQL 18 cluster at `127.0.0.1:4649` and fresh
phase-prefixed disposable databases with synthetic accounts. Bun was started with
`--no-env-file` and explicit local database/session configuration. No production
Neon connection or deployed provider credentials were used. Existing dotenv files
and prior phase clusters/artifacts were not copied into evidence or modified.

## Findings and baseline

- **AUD-009:** empty API base made `warmServer()` fetch frontend `/health`, while
  only `/api/*` was proxied. Production-browser baseline reproduced **14 health
  HTTP 404s**. There was no visible readiness/failure/retry state.
- **AUD-010:** visible login/signup labels lacked programmatic associations;
  input IDs/autocomplete and password-toggle names/states were missing. On mobile,
  the main page heading was hidden with promotional content. Errors were brief
  toasts; a fixed cookie overlay could cover lower controls.
- **AUD-011:** public copy advertised E2E encryption, local vaults, SQLite,
  zero-loss/instant/unlimited behavior, unsupported formats/desktop links and
  unverified company/legal/contact details. Earlier fixes had improved profile,
  dialogs and account isolation but had not addressed these public claims/forms.

Before editing the application, the production build was captured across six
public routes at 320/360/390/768/1024/1440/1920px (42 combinations), plus authenticated
profile at 390px. Baseline had no measured page-level overflow; that alone did not
establish usability or accessibility. The baseline evidence and ten screenshots
remain in `.cache/phase04b/baseline/`.

## Implementation

`readiness.ts` sends a credential-free, no-store `GET /api/health` through the
existing rewrite, or appends that path to a direct backend base. Bun exposes that
alias and retains `/health` for existing probes; both return only plain `ok`, with
security headers and no-store. No database/account information is exposed.
Concurrent calls share one flight; passive calls reuse the result for 30 seconds.
An explicit retry or credential submission forces a check. A five-second abort
covers headers and response body. No polling or external uptime service was added.
Health success is only readiness, not authorization or a future availability promise.

Login/signup present persistent offline, unavailable/startup, network, timeout,
credential and generic provider feedback without raw server internals. API request
timeouts now cover JSON-body consumption as well as headers (20 seconds by default).
The overall sign-in path can include sequential readiness, credentials and cookie
confirmation requests; each is bounded, rather than a promise of a five-second
complete login. Submission refs prevent duplicate requests and finally clears
loading. Visible button text, form `aria-busy` and polite loading status explain
pending work. Validation focuses the first invalid field. The credential endpoint's
expected HTTP 401 is handled by the form without the global session-expiry redirect;
protected-request 401 expiry enforcement remains enabled and regression-tested.

Labels now have stable IDs, `htmlFor`, appropriate types/autocomplete and visible
required indicators. Errors use `aria-invalid` and described field messages.
Password toggles have show/hide names, pressed state, controls references and 44px
hit areas. Copy/paste remains available. Optional workspace remains optional.
The unused remember-me control was removed; password reset now truthfully states
that it is unavailable instead of claiming an email was sent. OAuth routes, session
architecture and generation policy remain unchanged.

Profile keeps its existing account controls and draft-preserving behavior, adds
bounded duplicate-save guarding, a required-name error association, pending-state
semantics and distinct expired-session messaging with sign-in action. Public/auth
focus styling and reduced-motion handling are scoped away from editors. The warm
palette, fonts, brand, split layout and rounded cards remain. Primary contrast was
improved, mobile padding adjusted, and page-level overflow hiding removed.
Cookie information is a nonmodal region in normal flow, avoiding an unfocused
false modal and fixed overlay over authentication controls. The mobile navigation
exposes expansion/control state and supports Escape with focus return.

## Public copy and owner facts

The owner confirmed that there is no verified company identity, business address,
or dedicated support/privacy contact. Coherence is independently developed.
No replacement legal entity, address, contact or compliance statement was invented.

| Earlier copy/behavior | Current description |
| --- | --- |
| E2E encryption, encrypted client vaults, biometric/transport guarantees | No application E2E or local encryption; backend processes synced content; hashed passwords/HttpOnly credentials; TLS and database encryption depend on deployment. |
| SQLite and instantaneous/zero-loss saving | Account-scoped IndexedDB drafts, local Yjs state, PostgreSQL persistence and distinct server acknowledgements; storage can fail. |
| Unlimited collaboration, universal offline/instant sync | Previously opened account drafts; connection/session/permission and finite resource limits; private media requires server access. |
| Revocation implied to erase local content | Revocation blocks server access and cannot erase an existing offline copy. |
| Unsupported raw HTML/JSON exports, desktop download/whitepaper/social placeholders | Actual rich TXT/MD/DOCX/PDF, code ZIP, sheet XLSX/CSV, slide PPTX/PDF; functional project links; no downloadable desktop claim. |
| Coherence Inc., placeholder office and `.example` legal/privacy addresses | Independent project, verified operator/contact details pending; misleading details removed. |
| Unsupported compliance, account-erasure and retention promises | Factual storage/trash/local cleanup behavior; no account-delete route; deployment inventory, request process, retention/backups and legal review pending. |
| Zero telemetry/provider assurances | No repository analytics/advertising integration; external OAuth/avatar/hosting behavior requires operator inventory. |

Landing, login/signup, footer, metadata/OpenGraph, public privacy/terms/cookie pages,
root/client READMEs and [product behavior](../product-accuracy.md) are aligned.
Historical audit evidence remains unchanged and is not current marketing.
The privacy/terms notices explicitly state that they are not professionally reviewed
legal agreements or compliance certifications.

Owner actions: publish verified operator identity and applicable business details;
provide verified support/privacy contacts and a request process; inventory actual
hosting/providers/logs/backups/retention/deletion; obtain professional legal review.
The missing facts prevent full AUD-011 resolution.

## Accessibility and responsive evidence

Evaluation target: [WCAG 2.2 AA](https://www.w3.org/TR/WCAG22/), with a focused scope.
Existing JSX accessibility lint rules were used. No additional audit dependency
was installed. DOM assertions and actual Chromium keyboard/touch interaction are
reported separately from assistive-technology testing.

| Page/component | Requirement and previous behavior | Current behavior / method | Result and limitation |
| --- | --- | --- | --- |
| Login/signup | Persistent labels; previously unassociated inputs | Production DOM label queries, unique IDs, types/autocomplete at all widths | PASS; password-manager semantics checked, no vendor-specific manager test. |
| Login/signup | Required/error relationships and focus | Submit invalid forms; first invalid input focused, visible messages referenced by describedby and invalid state | PASS. |
| Password controls | Previously unnamed icons | Tab from password, Space toggle twice, name/pressed/type assertions, visible outline and 44px geometry | PASS; real keyboard interaction. |
| Auth failure/loading | Transient errors and spinner-only text | Visible errors, disabled submit, busy form, polite status, duplicate event dispatch under controlled pending response | PASS; actual screen-reader speech not verified. |
| Main headings/landmarks | Promotional h1 hidden on mobile | One visible h1/main per public page; useful mobile form h1 | PASS; automated DOM evidence. |
| Mobile navigation | Missing expansion semantics/Escape return | Keyboard Enter/Tab/Escape with expanded state and trigger focus return | PASS; desktop navigation retained. |
| Profile/theme | Existing labeled responsive controls | Seven widths, light/dark pressed state; existing full profile DOM regressions | PASS. |
| Avatar/recovery dialogs | Existing traps/Escape handling | Real keyboard open, Tab containment for clear-data dialog, Escape and focus restoration for both | PASS; cancellation does not clear data. |
| Cookie notice | False modal semantics; fixed overlay | Named nonmodal normal-flow region, no covered authentication controls | PASS source and before/after visual inspection. |
| Text/focus contrast | Primary warm button contrast insufficient | Unit checks normal text >=4.5:1 and focus >=3:1 for selected auth/profile palette pairs; darker primary and brighter accent text | PASS selected pairs; no exhaustive full-editor/overlay contrast certification. |
| Responsive pages | 42 baseline cases without page overflow | Final six public routes plus profile at all seven widths | PASS; no overflow masking added. |
| Touch/zoom/motion | Unverified | 390px touch password toggle, 200% Chromium CSS zoom reflow, reduced-motion animation assertion | PASS; CSS zoom is not the full OS/browser zoom matrix. |
| Offline/expired notices | Generic profile offline notice | Expired text/sign-in action; existing real expiry/reauthentication/account-isolation browser suites | PASS full regression; focused run checks expired-query feedback/offline login. |
| Screen readers | No real reader session exercised | Live-region, labels and described-error semantics inspected only | NOT VERIFIED; no speech/navigation or complete WCAG compliance claim. |

Other editor accessibility, every possible document/tool dialog, all contrast
combinations, other engines/OSes and real assistive technologies remain outside this
focused evaluation. Landing's illustrative editor is not the production editor;
this phase does not certify all its demo interactions as editing functionality.

## Verification and mandatory coverage

Full workflow command, from root:

```powershell
$env:PG_TEST_URL='postgresql://audit@127.0.0.1:4649/postgres'
node scripts/verify.mjs full
```

The established 24-command workflow includes the new readiness tests in its logic
lane. Full attempt 1 passed 24/24 before the credential redirect correction. Final
full attempt 2: **24/24 passed, zero failures, no unexecuted commands**. Each run executes all commands once without automatic
retry. Embedded backend: 288 pass, 11 explicit PostgreSQL-only skips. Real PostgreSQL:
298 pass, zero failures. Those 11 skips are covered by the real PostgreSQL lane and
are not counted as embedded passes. The new readiness/authentication unit file has four passing tests. Existing five unused-import lint warnings,
Node experimental-storage and test React-act warnings remain documented; no new
lint error or warning is accepted. The infrastructure suite deliberately tests a
failing/timeout child and reports named failure markers while its parent exits zero;
those are expected fixture outcomes, not suppressed application failures.

Additional browser command uses the permanent `auth-accessibility-browser.ts` with
explicit fresh loopback `AUTH_UX_DATABASE_URL`, ignored `AUTH_UX_OUTPUT` and
`AUTH_UX_MODE=final`, after the same production build. Local reproduction wrapper:
`node .cache/phase04b/run-browser.cjs final-attempt8`. It creates/drops only its own
database. See [testing](../testing.md) for standalone permanent-program instructions.
The first complete focused browser run (attempt7) passed all **15 scenario groups**.
After visual review corrected the illustrative preview’s status text/example domain,
the build/types/lint/profile checks and focused browser were rerun on the final copy.
Final focused browser result: **attempt8 passed all 15 scenario groups**, including
49 width/route combinations and zero page errors. Installed Chromium was
158.0.8127.89. The final types check also covers the completed permanent browser program.
Both complete browser runs dropped their fresh databases and stopped owned children.

| Mandatory regression scenarios | Permanent coverage |
| --- | --- |
| 1–3 same-origin/direct health; no frontend /health404 | Readiness unit URL assertions; production browser proxied/direct health body/no-store and observed health paths. |
| 4–6 slow/startup/503 recovery | Native stalled-body unit deadline; frontend-before-backend browser, manual recovery and controlled 503. |
| 7 auth timeout | Native request-body timeout plus real browser default20s credential timeout. |
| 8 offline login | Browser offline submission ends loading and explains retained account drafts. |
| 9–11 invalid credentials/retry/duplicates | Unit credential401 vs protected401; browser wrong password, controlled failures, duplicated submit events, later successful signup/login. |
| 12–15 labels/autocomplete/password controls | Production seven-width form DOM assertions plus keyboard toggle state/name/type/target assertions. |
| 16–19 keyboard/errors/loading/responsive | Actual Tab/Space/Enter/Escape; invalid described fields; controlled pending disabled/busy/live status; seven widths. |
| 20 expiry recovery | Existing session-browser includes real short JWT expiry, explicit reauth, retained drafts and account isolation; focused expired-query notice. |
| 21 OAuth configuration | Existing server OAuth state/configuration tests and focused unconfigured Google/GitHub503 configuration responses. Real external provider login not executed. |
| 22 critical public claims | Production privacy/terms assertions for storage, no E2E/local encryption, finite limits, formats and pending contacts; manual source review. |
| 23 public navigation | Real public home link requests/fragment target assertions and keyboard mobile navigation. |

All three audits completed with exit0: `bun --no-env-file audit --json` in client
and server returned `{}`; client npm audit (installed npm CLI through Node) returned
zero vulnerabilities at all severities. Three managed graphs remain clean at this
scan; vendored dependency limitations and AUD-004 partial status remain. Manifests
and all locks are unchanged. No security exception was approved.

## Failed attempts, retries and unexecuted work

- Initial auth source transformation accidentally removed login handlers along with
  transient-toast code. Type check found three missing names; handlers were restored.
  A later check found the remaining Toast JSX and it was removed. No failing source
  was accepted as a successful build.
- One edit/type helper ran from the wrong directory and failed before edits; a root
  `bun x --no-install tsc` could not resolve the client-local binary. Both were
  corrected with the proper working directory. Several read-only inspections used
  stale paths or PowerShell-incompatible path braces. Patch helper attempts with
  conflicting file operations/contexts were corrected; none is counted as a test pass.
- Initial unit run under restricted loopback access returned network failure instead
  of its expected timeout. It also exposed `!navigator.onLine` treating unknown state
  as offline. The check now requires explicit false; the permitted local-network run
  passed and full workflows include the native timeout fixture.
- Focused browser attempt1 stopped at a strict selector matching both the form alert
  and Next route announcer. The selector was scoped to main; completed earlier groups
  and remaining unexecuted groups are recorded in its failure evidence.
- Focused browser attempts2–4 could not complete controlled-failure observations.
  Attempt2 lost the pending-state observation; a response gate replaced short sleeps.
  Attempts3 and4 then observed zero intercepted credential requests. Investigation
  found that invalid credentials invoked the global expiry redirect (source and new
  unit regression), which was corrected, and that service workers can bypass
  page-route interception. The repeated failure after the credential correction
  isolated the fixture boundary. The focused context now blocks service workers,
  as described in [Playwright network guidance](https://playwright.dev/docs/network#missing-network-events-and-service-workers).
  Only injected-failure testing uses that context; existing real worker/offline
  suites remain enabled and passed twice. No application service-worker policy or
  existing assertion was weakened. Failed records retain completed and unexecuted groups.
- The first Git diff check reported mixed-line-ending whitespace in the edited login
  file. Only that file was normalized; inherited formatting-warning history and prior
  reports were retained. A final profile danger-text color correction follows the
  app theme explicitly; affected build/types/lint/profile and browser checks are rerun.
- Attempt5 completed credential503/network/default20s-timeout, offline and slow-health
  recovery groups, then failed an incorrect fixture expectation that unconfigured
  OAuth redirects. The existing routes return explicit503 configuration errors;
  the assertion was corrected to that documented behavior without changing routes.
- Attempt6's added native-browser direct health probe incorrectly called Response.status
  as a function. It stopped before later groups. The final direct endpoint check uses
  APIRequestContext's correct status method and verifies Origin/CORS, plain body and
  no-store, alongside direct URL unit coverage. The frontend build itself remains
  same-origin; a separate direct-base frontend build was not executed.
- Attempt7 passed all groups. Visual review then clarified the landing illustration
  rather than implying real server acknowledgement or an unverified email domain.
  This copy-only follow-up was verified with build/types/lint/profile checks and a
  fresh focused browser run; full attempt2 remains the functional regression result.
- Attempt8 passed all 15 groups after the final copy corrections. No application
  assertions were removed and no timeout was increased to mask a failure.

No real screen reader, external configured Google/GitHub login, production deployment,
hosted CI, other browser engines/OSes or legal/compliance certification was executed.
The earlier 15-minute ten-browser performance soak was not repeated in this UX phase;
Phase 04A's original evidence and limitations remain preserved. No Phase 04C began.

## Screenshots and delivered evidence

Representative sanitized screenshots use synthetic data only:

- [Before mobile login](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04b-screenshots/before-login-390.png) and
  [after mobile login](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04b-screenshots/after-login-390.png).
- [Before desktop home](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04b-screenshots/before-home-1440.png) and
  [after desktop home](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04b-screenshots/after-home-1440.png).
- [Signup validation/focus](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04b-screenshots/signup-validation-390.png),
  [loading](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04b-screenshots/login-loading-390.png),
  [unavailable feedback](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04b-screenshots/login-unavailable-390.png),
  [privacy](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04b-screenshots/privacy-390.png) and
  [profile](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-04b-screenshots/profile-390.png).

Compact verification, baseline/final browser, failed-attempt, audit and preservation
records are in `phase-04b-evidence/`. Full logs, generated builds, screenshots and
phase-specific patch/integrity records remain ignored in `.cache/phase04b/` and
`.cache/test-output/`. Raw database files, credentials, cookies, tickets, dotenv
values and browser traces are not part of delivered evidence.

## Changed files and deployment implications

Changes are grouped by purpose: readiness/API feedback and public health alias;
login/signup/profile and shared connection component; scoped focus/motion CSS,
navigation/cookie region; public landing/copy/metadata/legal-information component;
README/authentication/product/testing documentation; permanent unit/browser tests
and audit evidence. No dependency graph or editor/sync protocol change was made.

Deployment is not performed. A future deployment needs the matching backend health
alias and frontend, the existing API rewrite or explicitly configured direct base,
and normal cookie/CORS/TLS configuration. Existing public service-worker private
cache exclusions remain. Verify deployed settings/provider inventory separately;
this checkpoint is not release approval and does not approve an exception.

## Disposition and local checkpoint

- **AUD-009: resolved locally.** Correct backend readiness, bounded operations and retry
  are verified by production browser and unit evidence.
- **AUD-010: resolved for the identified form defects and focused tested scope.**
  Associations/control semantics and keyboard behavior pass; no full WCAG or
  screen-reader compliance claim.
- **AUD-011: partially resolved.** Unsupported copy/placeholders removed; verified
  operator identity, contacts, deployment facts and legal review remain owner actions.

Preserved: AUD-003 provisionally resolved; AUD-004/005/008/013 partially resolved;
AUD-014 pending. Phase 04A browser memory drift/one destroyed retained prior core,
single-client SQL overhead and large-document latency concerns remain open.

The phase-specific binary patch is saved as
`.cache/phase04b/phase04b.patch`. Final staging is checked for whitespace, unexpected
paths, credentials, cookies, private keys and raw database/trace data. Patch validation
uses forward/reverse checks and an isolated-index round trip against the starting
HEAD and staged tree. Exact patch SHA/tree records and final commit/clean-status
checks are retained in the ignored Phase 04B checkpoint records; the commit SHA is
reported in the final handoff because a commit cannot embed its own hash.

All phase-owned databases were dropped. The task-owned PostgreSQL cluster is stopped,
and ports 4630/4631/4649/4650/4651 are available. Prior audit/evidence/manifests/locks
remain byte-exact. Only the required remediation branch is checkpointed locally;
main and origin/main stay at their original SHA. No push, tag or deployment occurs.
The local checkpoint is not a release approval.
