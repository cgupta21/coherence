# Phase 06 controlled deployment runbook

Use this runbook after an owner approves a controlled deployment of the Phase 05
candidate. Record the exact candidate commit, selected lock graph, runtime versions,
database target, participating operators and decision for each release condition.
Keep sensitive connection strings, credentials and user data out of the record.
[Release blocker register](RELEASE-BLOCKERS.md).

## Prerequisites

- Confirm the intended scope, pilot audience and rollback owner. Supply verified
  operator identity, support and privacy contacts, a privacy request process and
  legal review before any external onboarding that requires them. Confirm the
  supported account recovery process or clearly disclose its limits.
- Use the frozen Bun or npm client lock with lifecycle scripts disabled and the
  verified runtime family. The local qualification used Node 26.13.1, Bun 1.4.4
  and npm 11.20.0. If the platform uses a different Node runtime, rerun the
  guarded build and browser smoke tests on the hosted candidate. Ensure build
  dependencies are available through both compilations. Set the Vercel root to
  `client` with source outside the root
  available, or use equivalent repository-root settings that execute the package
  build from `client`. The builder lives in `scripts/`, and editor and collaboration
  code import shared modules in `server/src/`. Check effective settings for
  source inclusion, install/build commands and platform runtime.
  [Vercel monorepo settings](https://vercel.com/docs/monorepos/monorepo-faq).
- Use `bun run build` or `npm run build` from `client`. The output must complete the
  wrapper's final validation before capture. Compare build IDs, generated policy
  and verification files, canonical HTML fingerprints, route policy and assets.
  A route trace listing a path is insufficient evidence of when its bytes were
  captured. Verify that any adapter capture includes final verified metadata.
  [CSP deployment contract](../csp-deployment.md).
- Confirm the Render backend root `server`, pinned Bun, frozen script-disabled
  install and `bun --no-env-file src/index.ts` or the equivalent package start
  with dashboard-provided environment and `NODE_ENV=production`. Bind the assigned `PORT`. Use one active
  instance and `/health` for the platform. Check `/api/health` through the frontend
  separately, since a retired process can answer `/health` during handover.
  [Render health checks](https://render.com/docs/health-checks).
- Confirm `DATABASE_URL` and `PG_SESSION_URL` identify the same database. Verify
  TLS validation and grants. The application uses an independent session or
  direct connection for advisory-lock ownership and notifications. Keep
  `SINGLE_INSTANCE_LOCK` enabled. Configure `CLIENT_ORIGIN`, `JWT_SECRET`, proxy
  trust, cookies and any verified OAuth provider callbacks. Configure
  `API_PROXY_TARGET` for the frontend rewrite and `NEXT_PUBLIC_WS_URL` for direct
  `wss:` collaboration. Confirm native WebSocket in hosted Node and keep
  development HMR and automation endpoints private.
  [Vendored runtime review](PHASE-03A.1-REPORT.md).

## Database and deployment order

1. Review `server/db/schema.sql` against a representative sanitized schema and
   confirm a restorable backup at the authorized deployment point. Rehearse
   ownership acquisition, schema applying twice, persistence and recovery with a
   disposable database. Check that the previous supported backend can read the
   resulting schema before calling it a rollback candidate.
2. Keep the backend as the single migration owner. It probes PostgreSQL, obtains
   its session advisory lock, runs the schema, then binds HTTP. Do not race it
   with a separately scheduled schema migration. Confirm the replacement can
   cooperate with the predecessor through the same Render service identity. If
   the predecessor predates handover support, arrange a controlled maintenance
   window and stop the old owner first. During a compatible handover, observe
   temporary 503s, orderly drain, persistence and release of the ownership lock.
3. Qualify the backend first. Check `/health`, `/api/health`, ownership, REST
   authentication and document access. Create a synthetic document, edit it,
   and verify persisted state and recovery. Keep the predecessor out of traffic
   once ownership is transferred.
4. Release the matching frontend artifact set as a unit only after the backend
   passes. Check that the candidate does not fetch fonts from an external service
   and that metadata describes the same build served by the CDN. Retain prior
   immutable assets needed by compatible offline shells.
5. Verify the hosted release with synthetic users. Check actual enforced CSP on
   landing, login, app and error responses, one CSP header, no diagnostic header,
   matching content/headers through cached and uncached responses, and absence of
   production inline/eval permissions. Confirm hydration, direct Bun WebSocket,
   cookie scope, logout, expiry, role changes, OAuth if enabled, editor saves and
  a two-tab offline-shell upgrade. On hosted HTTPS, explicitly confirm that
  WebKit retains and sends the Secure session cookie and opens the workspace.
  Verify persistence after reload. Check request
   correlation through frontend, proxy and backend for any unexpected 5xx.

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
