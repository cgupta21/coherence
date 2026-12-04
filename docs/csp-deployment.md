# Static CSP build and deployment contract

From `client/`, use the frozen tested Bun or npm installation and its package
build script. `bun run build` and `npm run build` both invoke the same Node
two-pass builder. Direct `next build` bypassing the wrapper is refused by the
production configuration. Build tools, including the locked jsdom HTML parser,
must be available during both passes. No middleware, dynamic rendering, nonce,
custom server or paid hosting component is required.

The first build collects executable inline script hashes from canonical generated
App Router HTML and the generated Pages Router error documents. The second uses
the same build identity and passes the sorted hashes to Next's supported
`headers()` API. It is Next that generates the final route/header manifest.
The builder verifies final script coverage, static routes and serialized headers;
it does not rewrite framework output. Build duration includes both compilations.
The random identity identifies one build and is not a nonce or an authorization
secret. Hash generation is deterministic for the exact parsed script texts;
whole-build byte reproducibility is not claimed.

Global Tailwind discovery is limited to the client application source tree.
Phase 05 linked a stray utility to a changed stylesheet filename embedded in
Flight scripts. Keep build and test artifacts outside that source scope. If a
new UI source location is needed, register it explicitly and reverify the build
matrix and browser rendering. [Phase 05 qualification](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-05-REPORT.md).

`client/security/.generated/csp-policy.json` and `csp-verification.json` are ignored,
build-owned artifacts. Deploy them with the matching complete `.next` output.
They are included in `outputFileTracingIncludes`; confirm the hosting adapter
actually packages them. Never mix artifacts, HTML, headers or static assets from
different builds. Normal `next start` validates identity, final headers and
canonical HTML fingerprints before serving. A failed build leaves failed/pending
verification, and startup refuses it. Missing policy never selects a permissive
fallback. Concurrent builds in one checkout are refused by an exclusive lock;
after an interrupted build, verify no owned build process remains before removing
its stale lock and rebuilding.

The current global header authorizes the build's reviewed framework scripts across
routes. It keeps public pages static, supports the observed navigation/error paths,
and avoids a growing per-route header configuration. The builder rejects dynamic
HTML routes and a CSP over 8 KiB. That is a local budget, not an attestation of
every CDN, reverse proxy or browser limit. Same-origin external scripts remain
allowed and are not given SRI by this change. New framework bootstrap behavior,
dynamic HTML, server actions or application-owned inline scripts need renewed
inventory and browser verification.

For local report-only evaluation in an isolated checkout, run
`node ../scripts/build-csp.mjs --report-only`. Never deploy that output or builds
with `CSP_EVALUATE_INLINE`/`CSP_EVALUATE_STYLES` enabled. Diagnostic HTML is refused
by the worker. Enforced v6 shell responses carry their own hash policy with marker
2. Activation retires known v3/v4/v5 HTML after all new anonymous shells are cached,
preserves account drafts and approved hashed assets, and reloads shell tabs.
An old offline tab retains its prior policy until a successful update and reload.

The existing frontend architecture is Vercel's Next integration with a same-origin
API rewrite and direct Bun WebSockets. The local second-build route manifest and
`next start` header delivery are verified; actual Vercel adaptation/CDN behavior
has not been tested. Phase 06 owner checks must confirm the package build command,
both passes completing before output capture, traced policy artifacts, final
headers on every route including errors, response-header limits, cache preservation
and invalidation, no post-build script-text rewriting/minification, direct authorized sockets, OAuth configuration, two-tab upgrade
and cold offline recovery. Inspect dashboard overrides and any project-level header
rules then; do not add a second conflicting CSP. No dashboard was accessed here.
An adapter that snapshots traced files inside `next build`, before the outer
wrapper writes final verification, could capture pending metadata. That timing
must be checked and supported post-verification packaging arranged if necessary;
do not deploy unchanged if the adapter cannot preserve the verified artifact set.

Deploy/rollback the complete reviewed build as one unit. Prefer a forward fix.
Rollback must retain hash CSP, same-origin worker restrictions, anonymous-only
caching and all account/session/code-format protections. Do not restore an older
permissive worker or delete drafts to make an incompatible shell load. Preserve
the Phase 03A.1 vendored dependency release conditions and earlier performance,
operator/contact/legal and hosted-provider limitations. This contract grants no
security exception or release approval.
