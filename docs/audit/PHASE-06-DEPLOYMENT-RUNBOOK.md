# Phase 06 controlled deployment runbook

For the v0.3.0 upgrade, the owner approved reusing the existing Render, Neon
and Vercel resources. Follow the SC-07B.1 gate-off deployment order, recovery
point and production activation controls. The preview steps below document
the earlier Phase 06 qualification. [SC-07B.1 production upgrade](../sc07b1-production-upgrade-preparation.md)

Use this runbook after an owner approves a controlled deployment of the Phase 05
candidate. Record the exact candidate commit, selected lock graph, runtime versions,
database target, participating operators and decision for each release condition.
Keep sensitive connection strings, credentials and user data out of the record.
[Release blocker register](RELEASE-BLOCKERS.md).

## Phase 06A operator checklist

Prepared 4 December 2026 for application commit
`9182b573613699a19c8847a4c72689b73db35a24` on
`fix/coherence-audit-remediation`. The settings below are the required targets.
Record the effective settings and deployed revisions during an authorized
read-only owner review. Phase 06A used repository and public provider evidence
only. [Phase 05 qualification](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-05-REPORT.md).

### Dashboard settings and environment

| Surface | Required configuration |
| --- | --- |
| Vercel project → Settings → Build and Deployment | Framework Preset **Next.js**, Root Directory `client`, **Include source files outside of the Root Directory** enabled, Output Directory override off, Node.js **24.x**. This is the latest documented major and differs from Phase 05's Node 26.13.1. Capture the actual patch version and qualify it. |
| Vercel Install Command | `npm --version && npm ci --ignore-scripts --include=dev`. Use the verified npm lock explicitly because the directory contains both lockfiles. Record the actual npm version and retain build dependencies. The Phase 05 npm reference used 11.20.0. |
| Vercel Build Command | `node -e "console.log(process.version, typeof globalThis.WebSocket); if (typeof globalThis.WebSocket !== 'function') process.exit(1)" && npm run build`. Keep the Next preset's adapter. No custom start command, static export, Edge override, custom output directory or project-level CSP header. |
| Vercel Settings → Environments / Git | Verify the Production environment's branch, the production domain aliases and auto-assignment policy, all Git connections, integrations and deploy hooks. Keep current production aliases in place. Assign preview variables only to the isolated preview project or branch. For the separate preview project, prefer no Git connection and use **Standard Protection** for a generated preview URL. |
| Render Web Service → Settings | Runtime **Node** (native Node/Bun), Root Directory `server`, Build Command `bun --version && bun install --frozen-lockfile --ignore-scripts`, Start Command `bun --no-env-file src/index.ts`, Health Check Path `/health`, one **Free** instance, Auto-Deploy **Off**. Use the approved existing service and pinned commit in production. Leave any pre-deploy migration command blank. Prefer a region close to Neon. |
| Neon Console → project / branch / Connect | Record the branch ID, database, role and endpoint IDs. Use separate preview credentials and a separate preview project, or an isolated empty/schema-only branch allowed by quota. For production identify a direct primary endpoint and verify the actual restore window before the change. |

[Vercel build settings](https://vercel.com/docs/builds/configure-a-build) ·
[Vercel monorepo settings](https://vercel.com/docs/monorepos/monorepo-faq) ·
[Vercel Node versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions) ·
[Vercel deployment protection](https://vercel.com/docs/deployment-protection) ·
[Render deploy settings](https://render.com/docs/deploys) ·
[Render Bun version](https://render.com/docs/bun-version) ·
[Neon branch management](https://neon.com/docs/manage/branches).

For the SC-06D.2 candidate, use the same Render `server` root and append
`&& bun --no-env-file run build` to its frozen install command. This checks
the pinned compiler, Bun and Yjs versions and release notices before startup.
The matching runtime files ship inside `server/`. The SC-06D.2 report specifies
the format-aware rollback procedure and the separate hosted preview gates.
[SC-06D.2 packaging and recovery](../sc06d2-security-recovery-packaging.md)

SC-06E defines a separate approved synthetic preview with production-mode
authentication and CSP. Preview identity, anchored admission and synthetic
migration have separate controls. Follow its provider, rollback and qualification
instructions for that service pair.
[SC-06E isolated preview](../sc06e-independent-final-verification.md#isolated-hosted-preview-configuration)

| Scope | Variables and checks |
| --- | --- |
| Vercel, separately scoped | `API_PROXY_TARGET` is the intended Render HTTPS origin. `NEXT_PUBLIC_WS_URL` is that service's direct `wss://…/ws` URL. Leave `NEXT_PUBLIC_API_URL` unset or empty to keep REST and OAuth same-origin. Public values are compiled in and require a fresh build when changed. Leave `COHERENCE_CSP_STAGE`, `CSP_ROLLOUT_MODE`, `CSP_EVALUATE_INLINE` and `CSP_EVALUATE_STYLES` unset. No database or signing credentials belong here. |
| Render, required | `BUN_VERSION=1.4.4`, `NODE_ENV=production`, `SINGLE_INSTANCE_LOCK=on`, `CLIENT_ORIGIN` is the exact approved frontend HTTPS origin, and `JWT_SECRET` is generated from at least 32 random bytes in accepted hex or base64 form, separately per environment. Preserve the existing production signing secret for continuity unless rotation is authorized. `PORT` and `RENDER_SERVICE_ID` come from Render. Confirm the actual service ID without overriding it. |
| Render, database | Set `DATABASE_URL` and `PG_SESSION_URL`. Prefer the same direct endpoint for both in this single-instance setup. If using pooled SQL traffic, use a direct endpoint for `PG_SESSION_URL` on the **same** branch and database. Set `PGSSL=true` and `PGSSL_STRICT=true`. With those flags, provide backend URLs without `sslmode`, `sslrootcert`, `sslcert` or `sslkey` overrides so node-postgres uses the application's certificate-verifying TLS options. CLI PostgreSQL profiles use their own `sslmode=verify-full` configuration. Verify effective TLS on both endpoints during preview. |
| Render, optional | Leave `COOKIE_SAMESITE_NONE` and `DEBUG_CLIENT_IP` unset for same-origin REST. Use `TRUSTED_PROXIES` only with verified trusted ingress peers and observed correct client IP resolution. Verify rate limits with distinct synthetic clients. Omit `TEST_DATABASE_URL`, `BUN_TEST` and `PGLITE_DATA_DIR`. Keep `PG_POOL_MAX`, `PG_CONNECT_TIMEOUT_MS`, `PG_IDLE_TIMEOUT_MS` and `WS_REVALIDATE_MS` at current verified defaults unless separately reviewed. |
| Render, OAuth if approved | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` and/or `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_CALLBACK_URL`. Register exact frontend HTTPS callback URLs ending in `/api/auth/google/callback` or `/api/auth/github/callback`. Include the same-origin proxy path in the test. Leave provider credentials unset if OAuth is out of scope. `APP_URL` is a callback redirect fallback and is unnecessary with `CLIENT_ORIGIN` set. |

[node-postgres TLS configuration](https://node-postgres.com/features/ssl) ·
[Neon connection pooling](https://neon.com/docs/connect/connection-pooling) ·
[Render-provided environment variables](https://render.com/docs/environment-variables).

### Safe source delivery and preview isolation

For a source-only push of `fix/coherence-audit-remediation`, the exact branch
is disabled in `client/vercel.json`. Vercel reads this file when the connected
project's Root Directory is `client`. Confirm that setting on every connected
project before pushing. The rule leaves `main` and other refs at their existing
defaults, and does not cover a push under a different branch name or any Render,
CI or external deployment trigger. The first push must include this rule.

1. First inventory **every** production watcher, including Vercel Production
   Branch, Render Linked Branch and Auto-Deploy, deploy hooks, CI and Git-provider
   webhooks. Some automation reacts to branch creation or any push. Check that
   the current live branch is different from the proposed preview source and
   that no production watcher matches it. The checked-out local branch alone
   proves neither condition.
2. Preferred frontend path uses a separate CLI-linked Vercel project with no
   Git integration. Link a disposable clean export of the pinned SHA, excluding
   local environment, database, cache and credential files. Use the preview
   environment and the protected, stable preview origin. A Git branch is
   unnecessary for this path. Where Render needs a Git branch, use a dedicated
   preview ref in a repository with verified deployment controls.
3. If a branch push is later authorized, use an explicit source SHA and target
   ref. An example from the approved repository is
   `git push origin 9182b573613699a19c8847a4c72689b73db35a24:refs/heads/preview/phase06a`.
   Confirm the ref is unused, and avoid force, tags, PR creation and automated
   promotion. For a source-only push, use a destination with no deployment
   watchers or an existing verified skip rule. Vercel's `git.deploymentEnabled`
   can exclude the exact branch if separately configured. A dashboard Ignored
   Build Step returning 0 skips the build but can still create a canceled
   deployment entry. A draft PR, skip marker or push dry run alone does not
   prove production isolation.
4. Reserve one stable preview origin before authenticated tests, such as the
   protected Vercel branch alias or an approved staging alias. Use it
   consistently for redirects, cookies, service workers and WebSocket Origin.
   The preview Render service has its own signing secret, exact `CLIENT_ORIGIN`
   and dedicated Neon credentials. Use synthetic data. Never attach preview
   credentials or a second service to the production database. If the available
   quota cannot accommodate isolation, stop at build-only verification.
5. A production-target Vercel deployment with domain assignment suppressed is
   a later, separately authorized release step. `--prod --skip-domain` creates
   a **production** deployment using production variables. It is unsuitable for
   an isolated preview. Do not promote a preview built with preview endpoints.

[Vercel Git configuration](https://vercel.com/docs/project-configuration/git-configuration) ·
[Ignored Build Step](https://vercel.com/kb/guide/how-do-i-use-the-ignored-build-step-field-on-vercel) ·
[Vercel CLI deployment options](https://vercel.com/docs/cli/deploy) ·
[Vercel Hobby plan](https://vercel.com/docs/plans/hobby).

### Authorized execution order

1. Owner confirms plan eligibility, account/quota headroom, exact environments,
   preview watchers, data isolation and acceptance criteria. Confirm the
   current production backend revision, whether it supports handover, the last
   compatible frontend artifact and the database restore owner. Equipment and
   access checks precede every push, backup or deploy.
2. In preview use a fresh isolated database. Deploy the pinned Render backend
   first and prove one-owner startup and schema compatibility. Restart that
   **same** service once in the rehearsal. Confirm data survives and distinguish
   scheduled downtime from ready-state errors. Then build and inspect Vercel
   artifacts, deploy the inspected preview, and run the hosted gates below.
3. Only after preview sign-off and a separately authorized production window,
   record a pre-migration Neon recovery point and verify a recoverable backup.
   Drain writes or schedule a maintenance window if the live backend lacks the
   tested same-service handover. Never bring up a second Render service against
   production or use a concurrent migration command.
4. Manually deploy the approved SHA to the **existing** Render service. Validate
   TLS, lock ownership, schema completion, `/health` and proxied `/api/health`.
   For a compatible handover verify drain and release by the old owner. A body
   of `retired` on `/health` is liveness only. Use a short maintenance window if
   there is no tested way to stop and replace a legacy owner safely. Stop on
   lock contention, partial migration, crash loop or missing readiness.
5. Build a fresh frontend artifact using the verified production env scope.
   Keep domain assignment off until the owner has checked adapter capture.
   For the prebuilt route, use `vercel pull --environment=production`,
   `vercel build --prod`, inspect the final artifact, then use
   `vercel deploy --prebuilt --prod --skip-domain`. Production-scoped env files
   are sensitive and stay in a separate controlled workspace. Verify protected
   candidate HTML, CSP and assets before moving the alias.
   An unaliased Vercel URL has a different origin and cannot qualify
   production login under the exact origin policy. Qualify full auth during
   the authorized staged-domain cutover on the real alias, with a stop owner
   present. Never loosen origin checks to test a generated URL.
6. Assign production aliases only after approval, for example with
   `vercel promote "$approvedProductionDeployment"` and the immutable URL of
   the inspected production build. Verify real-domain cache
   paths, auth (including WebKit), REST, WebSocket and offline persistence with
   synthetic users. Record the rollout window, tested revisions, lock owner,
   status and exit decision. Stop on any failed gate below.

### Neon recovery and single-owner migration

Preview starts with an empty database or a schema-only fixture and synthetic
rows. Ask the owner to check the project’s available history and storage.
Neon documents up to six hours of Free instant-restore history, capped by
1 GB of changes per project. Record the actual recoverable timestamp and
recovery deadline. Treat this as a finite recovery window. For an authorized
production change, take a logical backup to encrypted owner-controlled
storage outside the repository. Use a current PostgreSQL client compatible
with the server, direct connection profiles configured privately in
`pg_service.conf`, and a protected passfile or equivalent secret provider.
The two profiles below must point at different databases. Confirm them before
running a restore. The restore target is an empty disposable recovery database,
never the live database or the active preview service's database.

```powershell
psql 'service=coherence-source-direct' -X -v ON_ERROR_STOP=1 -c '\conninfo'
psql 'service=coherence-recovery-direct' -X -v ON_ERROR_STOP=1 -c '\conninfo'
pg_dump --dbname='service=coherence-source-direct' --format=custom --file="$dumpPath"
if ($LASTEXITCODE) { throw 'Backup failed' }
pg_restore --list "$dumpPath" | Out-Null
if ($LASTEXITCODE) { throw 'Backup inventory unreadable' }
Get-FileHash -Algorithm SHA256 -LiteralPath "$dumpPath"
pg_restore --dbname='service=coherence-recovery-direct' --exit-on-error --single-transaction --no-owner --no-privileges "$dumpPath"
if ($LASTEXITCODE) { throw 'Restore validation failed' }
```

Capture the encrypted backup checksum, UTC recovery point, private location and
restore proof. Record role/grant and extension requirements separately because
this dump is per database and the rehearsal omits original ownership and ACLs.
Validate restored schema, representative row counts and access without recording
user data. Compare the live revision's `server/db/schema.sql` with the candidate,
then test startup and second application in the isolated rehearsal. Coherence
probes PostgreSQL, takes its dedicated session lock, runs the schema and only
then binds the listener. For an approved read-only ownership check:

```sql
SELECT l.pid, a.application_name, l.granted, s.ssl, s.version AS tls_version
FROM pg_locks AS l
JOIN pg_stat_activity AS a ON a.pid = l.pid
LEFT JOIN pg_stat_ssl AS s ON s.pid = l.pid
WHERE l.locktype = 'advisory'
  AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND l.classid = 1129269317::oid AND l.objid = 1380273731::oid AND l.objsubid = 2;
```

Run it through `psql 'service=coherence-ownership-direct' -X -v ON_ERROR_STOP=1`
after checking the selected database. Expect one granted row with TLS and
`coherence:<approved Render service ID>` once active. Check logs and an
end-to-end write/read as well. The approved operator account may need visibility
into the application session. Do not take or forcibly release the lock to
perform the check. A restored database is a separate recovery candidate and
needs explicit approval for traffic or credential cutover.
[Neon plans and history](https://neon.com/docs/introduction/plans) ·
[Neon dump and restore procedure](https://neon.com/docs/import/migrate-from-postgres).

### CSP artifact capture gate

Use an approved clean Linux build workspace on the Vercel-selected Node 24.x,
the linked **preview** project and a reviewed Vercel CLI version. From the
linked repository root run `vercel pull --environment=preview` and then
`vercel build`. Confirm the project and downloaded environment scope before
building. Those files stay private. Verify console output contains
`CSP build pass: collect`, `CSP build pass: enforce` for the same build ID,
and `CSP build verified`, and that the outer build exited zero. Inspect the
actual `.vercel/output` for that build, including its routing manifest, packaged
HTML/static assets and files inside each server function. If the linked CLI
puts output below the configured app root, use that actual output directory.
From the repository root, with `$artifact` set to that absolute directory:

```powershell
$metadata = Resolve-Path 'client/security/.generated'
$policy = Get-Content "$metadata/csp-policy.json" -Raw | ConvertFrom-Json
$verified = Get-Content "$metadata/csp-verification.json" -Raw | ConvertFrom-Json
$id = (Get-Content 'client/.next/BUILD_ID' -Raw).Trim()
if ($policy.state -ne 'ready' -or $verified.state -ne 'verified' -or
    $verified.mode -ne 'enforce' -or $policy.buildId -cne $id -or
    $verified.buildId -cne $id -or -not $verified.pages.Count) {
    throw 'Final CSP metadata is incomplete or mismatched'
}
foreach ($name in 'csp-policy.json','csp-verification.json') {
    $copies = @(Get-ChildItem -LiteralPath $artifact -Filter $name -File -Force -Recurse)
    $expected = (Get-FileHash -LiteralPath "$metadata/$name").Hash
    if (!$copies.Count) { throw "Adapter did not capture $name" }
    foreach ($copy in $copies) {
        if ((Get-FileHash -LiteralPath $copy.FullName).Hash -cne $expected) {
            throw "Adapter captured stale $name"
        }
    }
}
```

Using the adapter's routes, map packaged HTML to `$verified.pages` and compare
each canonical SHA-256. Confirm every generated route points to the actual
matching file or function, static assets are present, and the effective route
rules serialize exactly the enforcing policy in `$verified.headers.csp`.
Check both metadata files are co-located where the receiving function trace
expects them. Record the adapter's declared runtime for any packaged functions
and the build probe's Node version. The build probe does not attest the
deployed runtime. Use provider runtime evidence and the direct socket smoke
test to qualify the hosted trust boundary. A trace entry, success log, or passing CDN response alone cannot
prove the adapter captured the final metadata. A missing, `pending`, mismatched,
or uninspectable copy stops upload. If the default adapter captures too early,
qualify a supported packaging stage after wrapper completion and reverify the
actual artifact. Do not repair generated JSON, HTML or header files by hand.
Once separately approved, `vercel deploy --prebuilt` from the linked preview
workspace uploads the inspected bytes. Record its immutable deployment URL
and run the hosted checks against that exact artifact and its stable alias.
A hosted rebuild needs its own capture evidence. A local prebuilt result does
not certify a different Vercel Git build. [Vercel build](https://vercel.com/docs/cli/build) ·
[Vercel prebuilt deployment](https://vercel.com/docs/cli/deploy) ·
[CSP deployment contract](../csp-deployment.md).

### Hosted verification commands

Run these only in an approved test window with `$front` set to the exact HTTPS
origin and `$backend` to its matching Render HTTPS origin. Take one cold
observation and record it separately. Free Render may spin down after 15 minutes
idle, may take about a minute to wake and loses local disk on restart. Expect
`200`, body `ok` and `Cache-Control: no-store` from both ready probes.

```powershell
curl.exe --silent --show-error --max-time 90 --include "$backend/health"
curl.exe --silent --show-error --max-time 90 --include "$front/api/health"
# For the protected preview, substitute the following frontend probe.
vercel curl "$front/api/health" -- --silent --show-error --max-time 90 --include
```

Run `vercel curl` only with the owner-approved preview bypass mechanism. It can
create a token for some linked deployments. Never run it verbose or send its
headers to a different host. On Hobby, if protection prevents curl access, keep
protection enabled and capture the equivalent responses in an owner-authenticated
browser. For shell comparisons, save headers and decoded HTML in a private
empty evidence directory. Use the actual GET responses and check cache status.

```powershell
$paths = [ordered]@{ home='/'; login='/login'; app='/app'; missing='/phase06-missing-check' }
foreach ($item in $paths.GetEnumerator()) {
    foreach ($pass in 1,2) {
        $file = "$($item.Key)-$pass"
        curl.exe --silent --show-error --compressed --max-time 30 --dump-header "$file.headers" --output "$file.html" "$front$($item.Value)"
        if ($LASTEXITCODE) { throw "Unable to capture $file" }
    }
}
```

For protected preview use `vercel curl "$front$($item.Value)" --` followed by
the same curl options and no trailing URL. Record cached and uncached samples
using the actual `x-vercel-cache` value and a fresh deployment/uncached request.
Require 200 for landing, login and app and 404 for the missing route. Check
one enforcing CSP, no report-only header, marker `X-Coherence-CSP: 2` on served
shells, and no script `unsafe-inline` or `unsafe-eval`. From the built `client/`
directory with `$captures` set to the capture directory, run this comparison
against the **uploaded** artifact's verified manifest:

```powershell
@'
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';

const directory = process.argv[2];
const verification = JSON.parse(readFileSync('security/.generated/csp-verification.json', 'utf8'));
assert.equal(verification.state, 'verified');
assert.equal(verification.mode, 'enforce');
const routes = { home: 'server/app/index.html', login: 'server/app/login.html',
  app: 'server/app/app.html', missing: 'server/app/_not-found.html' };
const executable = new Set(['', 'module', 'text/javascript', 'application/javascript']);
for (const [name, file] of Object.entries(routes)) {
  const expected = verification.pages.find(page => page.file === file);
  assert.ok(expected, file);
  for (const pass of [1, 2]) {
    const base = join(directory, name + '-' + pass);
    const head = readFileSync(base + '.headers', 'utf8').trim().split(/\r?\n\r?\n/).at(-1);
    const html = readFileSync(base + '.html', 'utf8');
    assert.match(head, name === 'missing' ? /^HTTP\/\S+ 404\b/ : /^HTTP\/\S+ 200\b/);
    const policies = [...head.matchAll(/^content-security-policy:\s*(.*)$/gim)];
    assert.equal(policies.length, 1, base);
    assert.equal(policies[0][1].trim(), verification.headers.csp, base);
    assert.doesNotMatch(head, /^content-security-policy-report-only:/im);
    if (name !== 'missing') assert.match(head, /^x-coherence-csp:\s*2\s*$/im);
    assert.equal(createHash('sha256').update(html).digest('hex'), expected.sha256, base);
    const dom = new JSDOM(html);
    try {
      for (const script of dom.window.document.querySelectorAll('script:not([src])')) {
        if (!executable.has(script.getAttribute('type') || '')) continue;
        const hash = createHash('sha256').update(script.textContent || '').digest('base64');
        assert.ok(verification.scriptHashes.includes(hash), base);
      }
    } finally { dom.window.close(); }
    console.log('PASS ' + name + '-' + pass);
  }
}
'@ | node --input-type=module - "$captures"
```

Check that referenced same-origin chunks and fonts return correctly. If the
adapter maps the 404 to a different build-owned page (for example
`server/pages/404.html`), confirm that mapping in the actual artifact before
substituting that manifest path. Review a provider-generated error page
separately and stop until its policy and behavior are qualified. Recheck on the
live alias and verify the service worker is served with `Cache-Control: no-cache`.
[Vercel curl](https://vercel.com/docs/cli/curl) · [Render free service limits](https://render.com/docs/free).

From `client/` with the locked Playwright package and installed browser engines:

```powershell
node node_modules/playwright/cli.js open --browser webkit "$front/login"
node node_modules/playwright/cli.js open --browser chromium "$front/login"
```

Use the owner's Vercel sign-in for protected preview, and separate synthetic
Coherence accounts. In WebKit confirm login POST 200, the browser stores and
sends the Secure/HttpOnly Coherence cookie, `/api/me` returns 200, workspace
opens and reload still works. Log out and confirm `/api/me` returns 401. Use
the stable alias for all these checks. Avoid persisting browser state files or
exporting cookie values.

In Chromium create a synthetic document, invite the second synthetic user and
open it in two independent browser contexts. Use the Network panels to confirm
same-origin `POST /api/ws-ticket` succeeds and the authorized direct backend
`wss://…/ws` handshake returns 101. Compare scheme, host and path only. Never
retain the ticket, query string or WebSocket frames in evidence. Observe the
expected two-user convergence and the durable UI status, then close both tabs,
restart the authorized preview service and reopen both. The marker must remain.
Check a user without membership is denied and a revoked session cannot keep
writing. Test expiry using an approved synthetic session/time window.

In an authenticated browser console on the **exact** origin, run the following.
Use a real synthetic document ID visible in the test workspace. It checks the
four Phase 04D route groups at a modest rate without exporting the session:

```javascript
const doc = encodeURIComponent(prompt('Synthetic document ID'));
const checks = new Map([
  ['/api/docs', 'docs'], ['/api/workspaces', 'workspaces'],
  ['/api/docs/' + doc + '/activity', 'activity'],
  ['/api/docs/' + doc + '/collaborators', 'collaborators']
]);
for (let round = 0; round < 8; round++) {
  await Promise.all([...checks].map(async ([path, key]) => {
    const id = crypto.randomUUID();
    try {
      const response = await fetch(path, {
        cache: 'no-store', headers: { 'X-Request-Id': id }, signal: AbortSignal.timeout(10000)
      });
      const valid = response.ok && Array.isArray((await response.json())[key]);
      console.log({ id, time: new Date().toISOString(), round, route: key,
        status: response.status, valid, edge: response.headers.get('x-vercel-id') });
    } catch (error) {
      console.log({ id, time: new Date().toISOString(), round, route: key, error: error.name });
    }
  }));
  await new Promise(done => setTimeout(done, 1000));
}
```

Run once after readiness and again after the approved preview restart. Require
every ready response to return 200 and the expected shape. Correlate anomalies
by time, category, edge ID, client ID if observable and backend epoch. The
application does not automatically log that client header. A separate authorized
backend probe uses the matching health endpoint and its logs. Direct browser
REST with forwarded frontend cookies is outside the design.

In Chromium DevTools → Application → Service Workers check an active worker.
With two same-account tabs, toggle Network Offline and reload the anonymous
shell, edit a synthetic document and confirm the draft is local without a
durable acknowledgement. Confirm the Cache Storage UI shows no private API
responses. Reconnect, watch synchronization and reload both clients to check
durability. Verify a second account cannot see the first account's offline
draft internally. For the upgrade gate, keep a prior compatible shell open
while moving the same isolated alias to the candidate. Observe both tabs update
and the first account's draft survive on a cold offline reload. Keep the test's
site data through the upgrade and avoid a worker bypass or forced storage clear.

### Owner approvals and unsafe rollback pairs

- Approve preview resources, deployment triggers and the permitted source-delivery
  method. Before production, approve the backup location and retention, restore
  operator, data-loss boundary, maintenance window and who can stop rollout or
  move the production alias. A production restore needs separate authorization.
- Confirm Hobby personal/non-commercial eligibility, provider quotas, acceptable
  cold start, public-use operator identity, contacts, privacy intake,
  account-recovery limits and legal review. Confirm vendored WebSocket/UUID
  exposure remains inside the reviewed trust boundary on the selected runtime.
  [Vendored runtime review](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-03A.1-REPORT.md).
- Reject mixed builds (old metadata with new HTML, cached old shell served with
  new hashes, or old JavaScript/assets with new HTML), a permissive worker, a
  preview artifact built with preview endpoints on the production alias, or a
  backend older than required for the current schema, session lifecycle or
  code/CRDT formats. Reject a backend that cannot enforce one-owner migration
  or does not preserve accepted edits. Restore changes data and recovery point,
  while a frontend/provider rollback does not. Preserve offline drafts.
- Confirm the exact previous eligible deployment and service revision while
  available. Vercel rollback requires an eligible previously aliased deployment.
  Render Free rollback availability is limited to the two most recent previous
  deploys. Before choosing either, verify the actual schema/API/cache/format
  compatibility. Prefer forward recovery when compatibility cannot be proven.
  [Vercel rollback](https://vercel.com/docs/instant-rollback) ·
  [Render free rollback limits](https://render.com/docs/free).

**Next action after Phase 06A** is an owner-authorized read-only dashboard and
Git-trigger review. Record effective settings, preview isolation and plan
eligibility before requesting authorization for an isolated build or preview.

## Stop and rollback conditions

Stop before promotion if artifact verification fails, hosted responses mix builds
or weaken CSP, source files are missing, production runtime differs from the
verified trust boundary, migration or lock ownership is uncertain, startup repeats,
or the agreed owner conditions are unfinished. Stop a pilot on unexplained recurring
5xx during steady operation, lost or falsely acknowledged edits, sensitive cache
entries, account crossover, unauthorized collaboration or failed draft recovery.
Capture sanitized timestamps and request identifiers, isolate the affected path and
pause promotion. Keep user drafts on the device.

Prefer a forward fix. Roll back only to a verified complete build whose policy,
shell, assets, API and code format are compatible with the installed clients and
current schema. Preserve account isolation, hashed scripts, worker cache checks,
socket expiry, durability and the single database owner. A frontend rollback does
not undo schema or CRDT changes and cannot instantly replace offline documents.
Database restore is a separate owner-authorized recovery action with a known data
loss boundary. Never restore a permissive worker or clear drafts as a workaround.
Record final owner approval separately from Phase 05 local qualification.
