# Phase 05 final release qualification

Started 4 December 2026 on `fix/coherence-audit-remediation` at
`fed3ca152ab6cc247ec4cd63ec11dbb35c42d43f`, with a clean worktree. Local `main`
and `origin/main` were both `3c55640dd6480206bf866e9242df34bb58b13d87`.
Qualification uses independent clean source exports from Git with locked installs
and a fresh loopback-only PostgreSQL 18.6 cluster. No production service was accessed.

## CSP consistency

The Phase 04D failed and successful Bun outputs have the same Flight JavaScript
chunk references. After normalizing their differing build IDs, the sampled Flight
payloads differ in the content-addressed global CSS reference. The emitted CSS
differs by the `.m-6` utility. Phase 05 reproduced the guard failure once in
three fresh baseline Bun builds. Comparing that failed output with an accepted
output identified the same CSS reference mechanism, this time with an extra
unprefixed `.p-9` utility. Application markup uses `sm:p-9` in auth forms and
does not use those unprefixed fixtures. The exact file that supplied the historical
incidental tokens could not be recovered from final artifacts.

The stylesheet now disables automatic Tailwind source discovery and explicitly
scans `client/src`. A controlled compiler/scanner fixture detected `m-6` and
`p-9` under broad discovery, then excluded them from the scoped output while
retaining the in-source `flex` utility. The framework's two-pass build, script
hashes, canonical HTML coverage, startup validation and report-only boundaries
are unchanged. No output HTML or route header manifest was edited.
[Tailwind source detection](https://tailwindcss.com/docs/detecting-classes-in-source-files).

| Fresh output | Baseline | Scoped candidate |
| --- | --- | --- |
| Bun 1 | PASS | PASS, 31.28 s |
| Bun 2 | PASS | PASS, 29.89 s |
| Bun 3 | FAIL, unexpected Flight script hash | PASS, 34.94 s |
| npm compatibility | PASS | PASS, 64.62 s |

Each successful scoped build verified 71 executable hashes across 12 canonical
HTML files and a 4,284-byte enforced CSP. The emitted CSS fingerprint matched
across all four runs. The restricted transport harness recorded zero external
proxy requests. Both repository-owned WOFF2 fingerprints matched. This verifies
local consistency within the sample. Continue enforcing the existing fail-closed
guard on the build platform and inspect the actual deployed policy.

## Production HTTP reliability

The fixture replays docs, workspaces, activity and collaborators against real
PostgreSQL with production-mode Next and Bun. Each wave compares the Next rewrite
and a direct Bun request using a synthetic account. The run records route group,
client request identifier, backend epoch, steady or downtime stage, HTTP status
and elapsed time. The request identifiers identify fixture observations. The
production server was not changed to emit correlation logs. A deliberate backend
outage separately measures how the rewrite behaves with no upstream listener.

Each completed HTTP run recorded 512 successful ready-state requests with the
expected JSON payload. The rewrite and direct backend each accounted for 256.
The deliberate outage returned four rewrite HTTP 500s and four direct connection
failures. The same account and document were readable after the backend reacquired
database ownership. This distinguishes a stopped upstream from a steady-state
failure. The four Phase 04D development-mode 500s were not reproduced in production
mode, and their exact causes remain unknown. No production API defect was confirmed.

The repaired stock development fixture passed all 12 collaboration checkpoints.
It observed 13 HTTP 5xx responses during marked downtime and five API 500s while
the same backend epoch was marked ready. Those five involved presence, activity
and collaborators. The Next development proxy logged `ECONNRESET` for those
route groups. The logs lack request identifiers to join a particular reset to
each browser response. This leaves the development transport failure open and
supports a hosted steady-state and restart gate.

Firefox 159 opened the workspace over loopback HTTP with no CSP or page errors.
WebKit 27.2 submitted the same login successfully and stored the Secure session
cookie. Its post-login `/api/me` reported no session cookie, returned 401 and
left the workspace unloaded. That result is limited to this loopback HTTP run.
The first attempts also encountered hydration timing, and one diagnostic
attempt assumed WebKit would expose `Set-Cookie` through Playwright's response
API. The final check observes cookie metadata and request header presence without
reading cookie values into evidence. WebKit workspace access over hosted HTTPS
remains a release gate. The application continues to issue Secure cookies.

## Deployment preflight and security

The installed Next trace lists both policy files. The final local outputs were
checked after the wrapper returned. Build ID, enforcement mode, one serialized
CSP, metadata fingerprints and all canonical HTML fingerprints agree. A hosted
Vercel adapter can capture output inside the final Next invocation while the
verification file is pending. Local traces cannot prove when the hosted adapter
copies the bytes. The Vercel build also needs `scripts/` and shared `server/src/`
files when the application root is `client`. Verify dashboard source inclusion
and build/output capture settings in Phase 06.
[Vercel monorepo settings](https://vercel.com/docs/monorepos/monorepo-faq).

The Bun backend probes PostgreSQL, acquires its independent session advisory lock,
and applies the schema before binding its HTTP listener. A local production-mode
restart reused the same disposable database and its synthetic document. The full
server suite exercises counter backfill, lock loss, owner handover and persistence.
Use a compatible backend before the candidate frontend, with one active owner.
Confirm the actual Render commands, health path, runtime, credentials and handover
behavior during hosted verification. Earlier pre-handover versions require a
controlled stop before assigning ownership to a replacement.
[Render deployment settings](https://render.com/docs/deploys).

The advisory refresh returned eight ws and two UUID entries including the withdrawn
duplicate UUID record. Phase 03A.1 fingerprints are rechecked against installed
bundles. Next's ws 8.2.3 and Playwright's ws 8.21.0 remain below 8.23.0 for the
outstanding automatic-pong issue. Next's copy also predates the reviewed fragment,
close-argument and upgrade-header fixes. Production uses native Node WebSocket
and direct Bun sockets in the reviewed local setup. Playwright uses a local pipe.
Hosted runtime and remote automation remain separate exposure conditions.
[ws advisory](https://github.com/advisories/GHSA-37g9-w4hg-h9qr).

ExcelJS embeds UUID 8.3.2. The reviewed workbook code uses v4 without a supplied
output buffer. No new affected v3/v5 reachability was identified. The managed
UUID and ws dependencies are separate from these copies. A clean managed audit
does not resolve the vendored risk.
[UUID advisory](https://github.com/advisories/GHSA-w5hq-g745-h8pq).

## Audit dispositions

| Finding | Disposition at Phase 05 | Residual scope |
| --- | --- | --- |
| AUD-001 | Resolved in verified application flow | Public-only shells and network-only private API. Hosted worker/cache delivery remains a deploy check. |
| AUD-002 | Resolved within verified compatibility | Stable file identity and format gates survive rename, offline sync and restart. Preserve format compatibility in rollback. |
| AUD-003 | Provisionally resolved | Local expiry, generation, reauthentication and persistence pass. Hosted cookie, clock and socket behavior need verification. |
| AUD-004 | Partially resolved | Managed audits and separate embedded risks. Hosted native WebSocket and trust boundaries remain required. |
| AUD-005 | Partially resolved | Verified hash enforcement and scoped build inputs. Inline styles are still needed. Hosted packaging, headers and CDN behavior remain open. |
| AUD-006 | Resolved within verified single-instance protocol | Server normalizes presence and bounds rate. Distributed operation is outside scope. |
| AUD-007 | Resolved | Spreadsheet import and the full DOM suite pass. |
| AUD-008 | Partially resolved | Local production ready requests pass. Historical development proxy and pipe causes remain unresolved. |
| AUD-009 | Resolved locally | Same-origin readiness, deadlines and retry pass. Hosted health routing remains a deploy check. |
| AUD-010 | Resolved within tested scope | Native form labels, keyboard, errors and responsive behavior. Full assistive-technology coverage remains separate. |
| AUD-011 | Partially resolved | Accurate policy copy and known recovery limits. Operator identity, contacts and legal/privacy actions remain pending. |
| AUD-012 | Resolved locally | Single-flight revalidation and bounded failure policy. Hosted supervisor behavior still needs verification. |
| AUD-013 | Partially resolved | Prior measured conservation of durable state and bounded core retention. Heap drift and finite architecture envelope remain. |
| AUD-014 | Partially resolved | Local font inputs and restricted transport builds. OS-wide network denial and full byte reproducibility remain unverified. |

## Final verification and decision

The single full-lane invocation caught a TypeScript error in the newly added test
fixture during the build and type checks. While restoring the verified scoped
artifact, the stock development fixture had already started writing to `.next`.
It exited on a Turbopack missing-cache-file panic and the production artifact was
placed one directory too deep. The code browser did not start. The offline,
session, Office and security browsers also failed to start production Next before
the layout was repaired. These initial failures remain in the verification record.
The fixture's type declaration was corrected. The recheck launcher needed Windows
line-ending normalization before it could select suites. The subsequent stock
preload returned a development-only `/app` 500 and the build also failed because
the disposable checkout's `rimraf` directory was empty. That failure concerns the
workspace shell and does not identify the API causes from Phase 04D. The missing
locked `rimraf` 2.7.1 files were restored after two independent installs agreed
byte for byte. The rechecks use fresh build output and execute the affected
suites without a second full invocation.

| Verification | Result |
| --- | --- |
| `node scripts/verify.mjs full` | One invocation. 16 of 24 lanes passed. Eight failed, including one browser suite that could not start. |
| Targeted recovery | Fresh build and all six browser lanes passed. Client type checking and focused fixture lint passed. All 24 intended lanes are covered across the full invocation and targeted recovery. |
| Server tests | 288 embedded passed, 11 skipped, 0 failed. Real PostgreSQL passed 298, 0 failed. |
| Browser checkpoints | Chromium stock 12, code 9, offline isolation 7, session 8, Bun Office 8, security 6. Firefox passed the added production flow. WebKit was limited as recorded above. |
| Supplemental suites | Seven passed. Authentication/accessibility 15 groups, font capture 52 cases, typography comparison 52 pairs, legacy worker upgrade, five startup refusals, vendored transport and npm Office 8 checkpoints. |
| Managed dependency audits | Client Bun, client npm and server Bun each exited zero and reported zero findings. |

The typography comparison was rerun because Tailwind source scoping changes the
generated stylesheet. Phase 04D soak, memory, backup and performance evidence
was carried forward. Limits around development transport, WebKit, network
isolation, assistive technology and the supported document envelope remain.

**Local release candidate: CONDITIONAL PASS. Controlled deployment readiness:
CONDITIONAL.** Before promotion, verify the hosted Vercel artifact set and CDN
headers, Render migration and one-owner startup, the native WebSocket boundary,
HTTPS authentication, steady-state and restart reliability, and the owner
prerequisites for the intended audience. No residual vendored risk was accepted.

The qualification databases were dropped. The disposable PostgreSQL cluster was
stopped and the task ports and processes were clear. The local checkpoint patch
is saved under `.cache/phase05/phase05.patch`. Forward and reverse application
are checked against exact Git trees before committing. No push, merge, tag or
deployment was performed.

[Build and packaging evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-05-evidence/builds.json) Â·
[HTTP evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-05-evidence/http.json) Â·
[Test results](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-05-evidence/verification.json) Â·
[Advisories and audits](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-05-evidence/security.json) Â·
[Cleanup](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-05-evidence/cleanup.json).

See the [release blocker register](RELEASE-BLOCKERS.md) and
[Phase 06 runbook](PHASE-06-DEPLOYMENT-RUNBOOK.md) for owner actions, ordering,
stop conditions and rollback limits.
