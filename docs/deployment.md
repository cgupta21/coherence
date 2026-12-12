# Coherence deployment and recovery

Production uses the existing Render API at https://coherence-wv26.onrender.com,
the Vercel frontend at https://coherence-dev.vercel.app, and the production
Neon branch. Deploy the approved commit to Render first, then build and stage
the matching Vercel commit. Record the commit, provider deployment IDs, build
environment and rollback point privately. Keep credentials out of the repository.

| Surface | Configuration |
| --- | --- |
| Render | Root Directory **server**, runtime **Node**, pinned Bun **1.4.4**, Build Command `bun --version && bun install --frozen-lockfile --ignore-scripts && bun --no-env-file run build`, Start Command `bun --no-env-file src/index.ts`, Health Check Path `/health`, one instance, Auto-Deploy **Off**. Leave the pre-deploy migration command blank. |
| Vercel | Root Directory **client**, Next.js preset, **Include source files outside of the Root Directory** enabled, Node **24.x**, Install Command `npm --version && npm ci --ignore-scripts --include=dev`, Build Command `node -e "console.log(process.version, typeof globalThis.WebSocket); if (typeof globalThis.WebSocket !== 'function') process.exit(1)" && npm run build`. Use the default Next adapter and output directory. |
| Neon | Retain the existing direct database and session endpoint identities, strict TLS and the single Render owner. Confirm current headroom and recovery window before an approved schema or format change. |

For a source-only push, keep Vercel Git deployment of `main` disabled in
[`client/vercel.json`](../client/vercel.json). Keep Render Auto-Deploy off
and use the `[skip render]` commit marker. Check for separate CI, hooks or
other production watchers before pushing. Keep preview services, credentials,
origins and databases isolated from production. Use synthetic preview data.

## Environment and authentication

| Scope | Variables and checks |
| --- | --- |
| Vercel, separately scoped | `API_PROXY_TARGET` is the intended Render HTTPS origin. `NEXT_PUBLIC_WS_URL` is that service's direct `wss://…/ws` URL. Leave `NEXT_PUBLIC_API_URL` unset or empty to keep REST and OAuth same-origin. Public values are compiled in and require a fresh build when changed. Leave `COHERENCE_CSP_STAGE`, `CSP_ROLLOUT_MODE`, `CSP_EVALUATE_INLINE` and `CSP_EVALUATE_STYLES` unset. No database or signing credentials belong here. |
| Render, required | `BUN_VERSION=1.4.4`, `NODE_ENV=production`, `SINGLE_INSTANCE_LOCK=on`, `CLIENT_ORIGIN` is the exact approved frontend HTTPS origin, and `JWT_SECRET` is generated from at least 32 random bytes in accepted hex or base64 form, separately per environment. Preserve the existing production signing secret for continuity unless rotation is authorized. `PORT` and `RENDER_SERVICE_ID` come from Render. Confirm the actual service ID without overriding it. |
| Render, database | Set `DATABASE_URL` and `PG_SESSION_URL`. Prefer the same direct endpoint for both in this single-instance setup. If using pooled SQL traffic, use a direct endpoint for `PG_SESSION_URL` on the **same** branch and database. Set `PGSSL=true` and `PGSSL_STRICT=true`. With those flags, provide backend URLs without `sslmode`, `sslrootcert`, `sslcert` or `sslkey` overrides so node-postgres uses the application's certificate-verifying TLS options. CLI PostgreSQL profiles use their own `sslmode=verify-full` configuration. Verify effective TLS on both endpoints during preview. |
| Render, optional | Leave `COOKIE_SAMESITE_NONE` and `DEBUG_CLIENT_IP` unset for same-origin REST. Use `TRUSTED_PROXIES` only with verified trusted ingress peers and observed correct client IP resolution. Verify rate limits with distinct synthetic clients. Omit `TEST_DATABASE_URL`, `BUN_TEST` and `PGLITE_DATA_DIR`. Keep `PG_POOL_MAX`, `PG_CONNECT_TIMEOUT_MS`, `PG_IDLE_TIMEOUT_MS` and `WS_REVALIDATE_MS` at current verified defaults unless separately reviewed. |
| Render, OAuth | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` and/or `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_CALLBACK_URL`. Register exact frontend HTTPS callback URLs ending in `/api/auth/google/callback` or `/api/auth/github/callback`. Preserve the existing provider credentials and callback registration during routine releases. `APP_URL` is a callback redirect fallback and is unnecessary with `CLIENT_ORIGIN` set. |

Keep `COHERENCE_PRODUCTION_AUTHORITY_ENABLED=1` on Render and leave
`COHERENCE_PRODUCTION_MIGRATION_ENABLED` unset for routine releases. The Vercel
production environment uses `COHERENCE_AUTHORITY_PRODUCTION` with the existing
approval and exact frontend and backend origins. Keep preview and evaluation
flags out of production. A conversion or gate change needs its own approved
window. See the [authentication guide](authentication.md) and
[collaboration architecture](collaboration.md#anchored-documents-and-quick-notes).

## Release order

1. On the existing Render service, choose **Manual Deploy → Deploy a specific
   commit** and select the approved SHA. Check the build's pinned compiler
   validation, successful startup, sole database ownership and direct
   `/health` plus proxied `/api/health` returning HTTP 200 with body `ok`.
   A `retired` response is liveness only. Stop on contention or partial schema
   application.
2. Use a clean export of that SHA in a private Linux build directory linked to
   the existing Vercel project. Run `vercel pull --environment=production`, verify
   the linked project, production variables and public origin, then run
   `vercel build --prod` using the configured Node version and locked install.
   Apply the artifact gate below before upload.
3. Upload the inspected artifact with `vercel deploy --prebuilt --prod --skip-domain`.
   Record its immutable URL and deployment ID. Confirm the current production
   alias still points to the incumbent deployment. Review the exact staged
   artifact before promotion.
4. After promotion approval, run `vercel promote <deployment-id>` in the linked
   project. Verify the production alias resolves to that deployment and
   `/api/health` returns `ok`. Check enforcing CSP, `X-Coherence-CSP: 2`,
   secure WebSockets, and relevant authentication or editor smoke checks.

## Frontend build and CSP artifact gate

Verify console output contains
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


The retained production build workflow under `.cache/sc07b2-live/` and the
successful staging evidence under `.cache/vercel-stage-604e757d/` include the
post-build metadata packaging and artifact verifier. Their release inputs
and paths are pinned to the recorded builds. Use them as a reference and
verify the new artifact rather than reusing prior verification. See the
[CSP build contract](csp-deployment.md).

## Database recovery and ownership

For an authorized production change that requires a recovery point, take a
logical backup to encrypted owner-controlled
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
user data. For format changes, capture the source inventory in the dump's
snapshot and compare it with the restored data, checkpoint and receipt digests.
Assess provider-specific schema options against that source inventory. Record
exact options unsupported by the local server and verify all remaining schema
and data properties. Compare the live revision's `server/db/schema.sql` with the candidate,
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


## Format-aware rollback

After any anchored conversion, close migration, stop new admissions and drain
accepted work before a gate-off release. Record and verify a post-drain recovery
point. Preserve queued browser edits, request IDs, generation fences, original
migration archives and all later accepted checkpoints, journal entries and
receipts. The initial conversion backup cannot cover later edits.

Use the compatible format-aware backend and matching frontend with authority
disabled if a rollback requires closing the anchored editor. Legacy editing
should remain available and legacy writes to converted documents must stay
fenced. Check health, exclusive ownership and the preserved anchored state
before reopening. Prefer a forward fix with the same compatible compiler.
A replacement database requires separately authorized recovery and reconciliation
of later accepted work. Keep the live schema, signing secret and browser
outboxes intact.

The private production backup, restore proof, qualification evidence and runner
are retained under `.cache/sc07b2-live/`. Keep these out of Git and deployment
inputs. Historical reports can be retrieved from repository history.
