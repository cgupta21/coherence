# Phase 03D â€” Local checkpoint and recovery verification

Work performed locally on 2 December 2026. This phase organizes and checkpoints
the existing remediation. It introduces no application features or behavior fixes.
No push, tag, deployment, production database connection or Phase 04A work occurred.

## Starting Git state

| Item | Observed baseline |
| --- | --- |
| Branch | `main` |
| HEAD, local main and origin/main | `3c55640dd6480206bf866e9242df34bb58b13d87` |
| Remote | `https://github.com/cgupta21/coherence.git`, fetch and push URLs |
| Index | Empty |
| Tracked files | 214 |
| Modified tracked / untracked | 48 / 253 |
| Total changed files | 301 |
| Tracked-only diff | +1,795/âˆ’772 |
| Complete cumulative patch | 301 files, +32,322/âˆ’772; reverse check passed |
| Existing branches/tags | Local main only; origin/main and origin/HEAD; no tags |
| Reachable history | 40 commits |
| Repository metadata size | 12,174,631 logical bytes in `.git` |
| Working-tree size | 9,829,246,533 logical bytes, 369,000 files, excluding `.git` |

The supplied Phase 03C counts and original commit were confirmed against the
actual tree and cumulative patch. The entire 467-file project snapshot was
reviewed; required files were not inferred from tracked status alone. Logical
size measurement did not follow reparse/symbolic-link targets and had no read
errors. Size collection included the small ignored inspection artifacts created
during baseline review. Most disk space was ignored dependency/build/test state;
`.cache` alone measured 8,060,746,786 bytes.

Local dotenv files and `data/` plus `server/data/` were present and excluded from
ordinary backup/staging. Their contents were not used, printed or relocated.
The Phase 01 report mentions a pre-existing `output/`; that directory was absent
at the Phase 03D baseline. No output directory or user-created output file was
deleted by this phase. Existing tracked branding/assets and all currently present
project files are included in the full source snapshot.

## Complete file classification

[File inventory](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03d-evidence/file-inventory.json) lists every one of the
301 changed files, its category, reason, original byte size and SHA-256. The
following classifications concern the changed set, not installed packages.

| Category | Changed files | Decision |
| --- | --- | --- |
| A â€” Production application/schema source | 28 | Commit; includes shared client/server code identity, session and Awareness modules |
| B â€” Permanent tests/helpers | 39 | Commit; includes full verification orchestration and all new regression programs |
| C â€” Dependencies and supported configuration | 6 | Commit manifests, both client locks, build configuration and CSP policy module |
| D â€” Permanent architecture/security/testing guidance | 5 | Commit unchanged remediation guidance |
| E â€” Audit reports and useful evidence | 223 | Commit; retain historical reports, failures, selected SQL/Office evidence and screenshots |
| F â€” Generated builds/dependencies | 0 | Existing ignored trees remain outside commits and ordinary backup |
| G â€” Temporary diagnostic/test artifacts | 0 | Existing ignored `.cache` stays local; selected recovery patches copied externally |
| H â€” Duplicate evidence | Secondary classification on four E files | Two identical screenshot pairs retained at referenced historical paths |
| I â€” Unrelated user-created files | 0 in the changed set | Preserve all present project assets; no `output/` existed at baseline |
| J â€” Credentials/sensitive local state | 0 in the proposed commit | Local dotenv/database directories remain ignored and untouched |

The duplicate screenshots are the Phase 02A legacy-offline and legacy-rename
images also referenced by Phase 03B. Removing either path would break historical
evidence. The same audit result may appear in separate phase files because each
records a different measured run; those small records are not automatically
discarded as redundant. No earlier audit report or screenshot was edited.

## External backup and actual recovery tests

Backup location:

`C:/CG_PROJECT/Coherence_Backups/coherence-phase03d-20261202T142519Z`

The initial backup contained 489 payload files totaling 65,254,116 bytes:
467 byte-exact project files, 13 historical phase/baseline/cumulative patches,
redacted baseline/review metadata, recovery instructions and an original-history
Git bundle. After size/recovery proof and the implementation bundle were appended,
it contained 492 payload files and 74,699,170 bytes. The backup manifest itself is
excluded from these payload totals. Final documentation/bundle metadata is appended
after the documentation commit; the latest counts and SHA-256 values are in the
external `manifest.json` and `final-state.json`.

Every copied file was hashed at source and destination. All 48 modified tracked
and 253 required untracked files were present. No installed dependencies, builds,
local dotenv files, database directories or unrelated machine configuration were
copied. Git bundles contain repository objects/refs, not local `.git/config` or
credential stores. The original backup payload has not been deleted or replaced.

Two isolated recovery tests succeeded before committing:

1. Clone `original.bundle`, then overlay the saved `workspace/` into the new
   directory. All **467 files matched byte-for-byte**, with the original 48 modified
   tracked files and 253 untracked files restored at the original HEAD.
2. Clone the original bundle with canonical Git line endings, check and apply the
   cumulative Phase 03C patch forward. All **467 project files matched** after
   normalized text line endings; binary bytes matched exactly.

Recovery directories are `.cache/phase03d/restore-original` and
`.cache/phase03d/restore-patch`. Neither operation overwrote the active workspace.
Both original-history and implementation bundles passed `git bundle verify`.
The final bundle is verified after the documentation commit. See
[backup and recovery proof](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03d-evidence/backup-recovery.json).

## Repository organization and sensitive-data review

The existing ignore rules already cover dependencies, `.next`, build output,
`.cache`, local database data and dotenv credentials. No additional ignore rules
were needed. No source or test directory was ignored to make status clean.
Historical recovery patches were archived externally as verified copies; the
originals and referenced diagnostics remain at their documented local paths.
No baseline files were moved or deleted, and no original user output was removed. Only the newly created disposable verification database may be removed after its confirmed shutdown.

No installed gitleaks/trufflehog/detect-secrets command was available. A local
stdlib scanner read all 467 proposed checkpoint files and 13 historical patches,
then manually reviewed its 83 pattern matches without printing candidate values.
They were setup placeholders, loopback audit URLs, environment/variable references,
fresh random test values, synthetic OAuth fixtures and a deliberately fake ticket
in a sanitizer test. No usable credentials were identified. Two actual local
dotenv files and local DB trees were excluded by path and never staged.

Existing reachable history was also scanned: 1,293 objects and 738 text blobs,
with no provider-token, private-key or JWT matches. All 66 existing project images
were visually reviewed using six ignored contact sheets, including all 59 audit
screenshots. Four synthetic Office export archives were inspected through their
XML/relationship entries using the already installed ZIP library; no sensitive
patterns were found. No scanning dependency was added. Pattern scanning and visual
inspection are bounded review methods, not proof against every possible secret
format. See [review evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03d-evidence/review.json).

All 171 local documentation links in the pre-checkpoint project resolved. Existing
audit links and reports were preserved. Commit staging used an explicit NUL-delimited
301-file inventory, verified against the actual index, never `git add -A`.

## Local checkpoint commits and preservation

Development branch: `fix/coherence-audit-remediation`.

Implementation commit:

`5a6bdcd708398312d1c1b5cb349cfa6d2abd584a`

Message: `fix: checkpoint collaboration, authentication and regression remediation`

The implementation commit includes all 301 reviewed changes in one coherent
checkpoint. Reconstructing historical phases would split interdependent runtime
schemas, scripts, dependencies and tests. The commit preserves the existing source
behavior and all prior audit reports; no historical commit dates were fabricated.
Only sample hooks existed. An empty per-command hook directory ensured checkpoint
creation could not invoke an external deployment/push hook.

The staged whitespace check returned **exit 2 with 148 pre-existing formatting
warnings in 25 files**, including preserved terminal logs/reports and blank lines
at EOF in new source/tests. The first checkpoint helper stopped at that guard;
no commit was made on that attempt. After recording and reviewing the warning
inventory, the exact previously backed-up content was committed unchanged.
This formatting check is not reported as a pass. No broad whitespace suppression,
new ignore rule or audit-report rewrite was used. Working-tree `git diff --check`
after the checkpoint is recorded separately from the historical commit diff.

The checkpoint tracks **467 files**, including 92 client source files, 23 server
source files, 49 client test/helper files, 32 server test/helper files, the SQL
schema and the CSP policy module. Both manifests, client Bun/npm locks and server
Bun lock are tracked. The shared code workspace, compatibility gate, session and
Awareness modules are all present. See [checkpoint evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03d-evidence/checkpoint.json).

This report and Phase 03D evidence form a subsequent local documentation commit:
`docs: record local checkpoint and recovery verification`. Its own SHA is available
only after creation; the final response and external `final-state.json` record it.
It can also be retrieved with:

```sh
git log -1 --format=%H -- docs/audit/PHASE-03D-REPORT.md
```

## Independent clean-checkout verification

The clean clone at `.cache/phase03d/clean-checkout` was created from the local
implementation branch with `--no-hardlinks`. Its initial HEAD was exactly the
implementation commit, its Git status was clean, and all 467 project files were
tracked. Both `node_modules` trees and developer dotenv files were initially absent.
The clone's origin points to the local repository; it was not cloned/fetched from
GitHub. Bun's ordinary global package download cache is allowed; no untracked
application source or installed dependency directory from the dirty workspace was
copied or linked into the clone.

Fresh locked installs passed: client in 67.323 seconds and server in 2.612 seconds,
using `bun --no-env-file install --frozen-lockfile --ignore-scripts`. A new audit-only
PostgreSQL 18.6 cluster was initialized on `127.0.0.1:4649`, separate from all
existing local database directories. It contains synthetic test state only.

A temporary Windows wrapper captured `pg_ctl` through pipes and remained waiting
after the service had reached readiness. Only that wrapper was stopped; the owned
fresh database service remained available. Verification resumed with file-based
stdio. This setup interruption executed no application tests and changed no project
source. It is retained in the attempt record. The Windows Store Python alias was
also unavailable for image review; built-in System.Drawing supplied the contact
sheets. An initial size-helper syntax error was corrected before measurement.

The first complete attempt planned 24 commands: **18 passed**, the production build failed, four production browser commands failed for lack of that build, and code-browser was **unexecuted** after its managed frontend preflight failed. All five generated PostgreSQL databases were dropped. The build log records seven public Google font connection/timeout warnings; the later internal-font module errors were a consequence of the failed retrieval. Public font and npm endpoint probes subsequently succeeded. The same unchanged build passed in **11.879 seconds**, and the npm audit retry passed with **zero findings** after an initial registry ECONNRESET. No TLS bypass, font mock, dependency change or application fix was used.

A second complete workflow then passed **24/24 commands, zero failures and zero unexecuted suites** in **509.784 seconds**, with all five disposable browser databases dropped. The fresh real-PostgreSQL backend ran 283 tests; embedded backend ran 273 with 11 deliberate PostgreSQL-only skips. All other executed suites reported zero skips where enumerated. No assertion or browser checkpoint was disabled.

| Suite | Final seconds | Final coverage |
| --- | --- | --- |
| server-embedded | 48.502 | 273 pass, 0 fail, 11 skip |
| server-postgres | 53.003 | 283 pass, 0 fail, 0 skip |
| server-types | 1.912 | Completed; assertions not enumerated |
| client-build | 6.899 | Production build completed; progress checkmarks are not assertions |
| client-types | 6.986 | Completed; assertions not enumerated |
| client-lint | 11.105 | Completed; assertions not enumerated |
| infrastructure | 0.842 | 4 pass, 0 fail, 0 skip |
| logic | 3.073 | 6/6 programs; assertions not enumerated |
| collab | 11.06 | 7/7 programs; assertions not enumerated |
| sync | 6.709 | 2/2 programs; 14 named checks |
| history | 1.778 | 6 named checkpoints |
| mentions | 1.47 | Completed; assertions not enumerated |
| timeline | 6.332 | 2/2 programs; 15 named checks |
| dom | 60.55 | 14/14 programs; 147 named checks |
| code-identity | 0.403 | 9 named checkpoints |
| offline-storage | 0.435 | 3 pass, 0 fail, 0 skip |
| dependencies | 1.575 | 10 pass, 0 fail, 0 skip |
| csp | 0.324 | 4 pass, 0 fail, 0 skip |
| stock-browser | 87.45 | 12 named checkpoints |
| code-browser | 25.385 | 9 named checkpoints |
| offline-browser | 45.249 | 7 named checkpoints |
| session-browser | 51.692 | 8 named checkpoints |
| dependency-browser | 26.836 | 7 named checkpoints |
| security-browser | 43.623 | 6 named checkpoints |

Stock ten-browser verification completed all 12 checkpoints, reconstructed identical binary Yjs state across ten contexts and matched independently decoded persisted PGlite state. The separate production security scenario decoded all ten collaborator markers from real PostgreSQL. Code identity, blocked recovery, account-scoped caches, session expiry, ticket generations, rejected ACKs, CSP/Awareness/private media and Office regressions all passed. The final npm, client Bun and server Bun audits each reported **zero managed findings**; the initial failed npm endpoint response is not counted as a clean audit. Existing AUD-004/AUD-005/AUD-008 limitations remain.

Exact command in the clean clone root:

```powershell
$env:PG_TEST_URL = 'postgresql://audit@127.0.0.1:4649/postgres'
node scripts/verify.mjs full
```

Audit commands were `bun --no-env-file audit --json` in client and server, and `npm audit --json` in client. [Verification evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03d-evidence/verification.json) retains both workflow attempts, timings, setup interruptions, manual retries, cleanup and initial source-independence proof. Complete raw logs remain ignored under .cache/phase03d and the clean clone's .cache/test-output. [Security/SQL](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03d-evidence/security-browser.json), [Office/SQL](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03d-evidence/office-browser.json) and [session/SQL](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/phase-03d-evidence/session-browser.json) contain selected final browser evidence.

The clean clone is advanced to the final documentation commit using the verified
local bundle. The application/configuration/test tree must remain identical to
the tested implementation commit; only Phase 03D documentation/evidence is added.
Final status, main/origin preservation, staged/untracked accounting, bundle hashes
and the final documentation SHA are recorded externally after commit creation.

## Recovery instructions

For the committed final checkpoint, use a **new** destination:

```powershell
git bundle verify C:/CG_PROJECT/Coherence_Backups/coherence-phase03d-20261202T142519Z/checkpoint-final.bundle
git clone --branch fix/coherence-audit-remediation C:/CG_PROJECT/Coherence_Backups/coherence-phase03d-20261202T142519Z/checkpoint-final.bundle C:/CG_PROJECT/Coherence_Restored_New
```

For the exact previous uncommitted state, clone `original.bundle` into a different
new destination and overlay `workspace/` there. The tested overlay restores the
original byte hashes, including all new files. Use the external manifest to verify
each SHA-256. Historical phase/cumulative patches remain under `patches/`.
Credentials are deliberately absent: supply local configuration separately through
the approved configuration process. Never overlay a backup onto the active workspace.

Install using the committed lockfiles, then follow [testing instructions](../testing.md).
The full lane requires an explicit loopback audit PostgreSQL URL, Bun/Node and an
installed Chromium-compatible browser; production builds fetch public fonts.
All subsequent remediation development belongs on the new development branch.

## Audit statuses and remaining risks

| Finding | Preserved status |
| --- | --- |
| AUD-001 | Resolved locally |
| AUD-002 | Resolved locally within compatibility scope |
| AUD-003 | Provisionally resolved |
| AUD-004 | Partially resolved; vendored UUID/ws review pending |
| AUD-005 | Partially resolved; inline script/style permissions remain |
| AUD-006 | Resolved |
| AUD-007 | Resolved |
| AUD-008 | Partially resolved; proxy and Playwright transport causes remain unexplained |
| AUD-009â€“AUD-014 | Pending |

No finding was closed because Git organization succeeded, and no security exception
was approved. This local checkpoint is not a release approval. Hosted CI, production
settings, other operating systems and independent remote activity are not attested.
The existing legacy workspace and offline recovery constraints still apply.
Original local main and origin/main remain at the baseline commit; no remote refs
were written, no tags were created and no deployment was triggered.

At documentation review, all **467 original project files remained byte-exact**, original main and origin/main were unchanged, and the tested clean clone had empty Git status. The read-only GitHub query also confirmed main at the original SHA and no remote development branch. The only remaining untracked files were this report and its 13 explicitly reviewed evidence files; they form the documentation commit, bringing the project to **481 tracked files**. After that commit, the active development workspace and final clean clone are checked again for empty staged/unstaged/untracked status. Ignored dependency/build/cache trees, local dotenv files and existing local data remain intentionally excluded. The final local bundle and external final-state record provide the exact final HEAD and post-commit verification; no release tag or remote write is involved.
