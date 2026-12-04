# Dependency installation and security policy

Inter/Sora WOFF2 assets are committed build inputs, not dependency packages. See
[font provenance and licenses](fonts.md); building does not retrieve Google Fonts.
Font preparation tools were isolated from both managed package graphs. Existing
manifests, lockfiles and installation-script trust decisions remain unchanged.

Bun 1.4.4 and each directory's `bun.lock` are the primary development and test
workflow. Both manifests declare this Bun version. Use, separately in `client/`
and `server/`:

```sh
bun install --frozen-lockfile --ignore-scripts
```

The client also retains a supported npm 11 `package-lock.json` graph. Verify it
independently with `npm ci --ignore-scripts`. Never delete either client lockfile
or assume their transitive layouts are identical. The earlier npm lock omitted
Playwright; Phase 03A aligns it to the existing Bun-tested 1.65.1. After a dependency
change, generate both lockfiles with their package managers, review the complete
version diff, audit both and test clean installations. Never edit integrity hashes.

The current repository has no CI workflow or Dependabot configuration. Public open
pull requests were empty during Phase 03A. Repository documentation describes Render
using Bun and the client using Vercel, but dashboard install/build overrides are not
in this checkout and were not inspected. Before deployment, explicitly choose a
frozen Bun install with the tested Bun release, or the verified npm client graph;
do not let two lockfiles ambiguously determine a production installation. Bun supports
the scoped/versioned overrides used here in the tested 1.4.4 installation. A platform's
generic Bun 1 selection does not itself promise that exact release. The local tests
cover production builds from both clean graphs; they do not attest hosted settings.

Installation scripts remain disabled during clean verification. Existing
`trustedDependencies`/`ignoreScripts` entries for sharp and unrs-resolver are unchanged.
The pre-existing esbuild postinstall remains untrusted; no new script was trusted.
The tested platforms obtained native binaries from locked optional packages. Any
future platform requiring lifecycle scripts needs a separate script review.

## Reviewed security constraints

The client pins security overrides for cross-spawn 7.1.0, zod 4.6.6, ws 8.23.0,
the maintained TypeScript ESLint 8.74.0 family, and minimatch 11.0.8 only for declared
ranges overlapping 7+. Older glob consumers retain their compatible minimatch 3/5
APIs. PPTXGenJS 4.0.1's image-size and ExcelJS 4.4.0's UUID edges are scoped to
2.0.3 and 11.1.1 respectively, following consumer-source and compatibility review.
Do not remove these rules solely because a later install reports a clean graph.

PPTXGenJS's shipped entries do not call image-size; its browser mapping excludes it.
ExcelJS's Node consumer uses UUID v4, whose CommonJS API is retained by 11.1.1.
ExcelJS's published browser bundle separately embeds older UUID code, including
v3/v5 without the patched output-buffer check. Dependency overrides do not rewrite
prebundled code. Coherence exposes only ExcelJS's workbook API and the internal call
uses v4 with no caller-supplied output buffer; no path from ordinary workbook input
to the affected v3/v5 functions was found. Do not add raw UUID v3/v5/buffer APIs or
new ExcelJS internals without revisiting this finding.

This is a documented residual limitation, not an approved exception or a claim that
the browser bundle has been patched. A maintained parent bundle containing the fix,
or a separately reviewed reproducible browser rebuild, is the preferred follow-up.
Review by 16 December 2026, sooner if the exposed API or parent bundle changes. A
reachable, material unresolved vulnerability blocks release approval. A successful
registry audit describes the scanned lock graph and does not certify vendored code.

The same distinction applies to `ws`: the registry dependency is patched to 8.23.0,
but Next.js and Playwright retain compiled copies with the older unbounded pong
handler. The inspected Next.js 16.4.6 and Playwright 1.65.2 patch tarballs do not fix
that handler, so those otherwise unrelated upgrades were not applied. Next's copy
is used by development HMR and as a WebSocket fallback when the host lacks a native
implementation. Coherence's verified Node 26 production path has native WebSocket;
its production server does not expose the development HMR listener. Playwright tests
launch controlled local browsers. Keep development listeners and automation endpoints
restricted to trusted local access; do not connect these copies to untrusted peers.
Hosted runtime/settings remain unverified. Request a maintained parent fix or a
separately reviewed reproducible patch before expanding exposure. Review this residual
by the same 16 December 2026 deadline. No release exception is approved by this work.

## Verification

Phase 03A.1 established the separate vendored versions: ExcelJS 4.4.0 contains
UUID 8.3.2, Next.js 16.4.5 compiles ws 8.2.3, and Playwright Core 1.65.1
bundles ws 8.21.0. The [Phase 03A.1 report](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-03A.1-REPORT.md) maps
the package bytes to upstream releases and reviews the advisory coverage.

For local development, explicitly bind Next to loopback with
`bun run dev --hostname 127.0.0.1` from `client/`. Keep Playwright on its
local browser pipe and keep its CLI server, remote browser endpoints, and
remote debugging ports out of public or shared environments. Production must
use the production Next entry with native WebSocket support and route document
collaboration directly to Bun. Review any new Next upgrade rewrite or native
WebSocket fallback before making it reachable to untrusted peers. These controls
limit exposure of the vendored copies. Only a verified fixed parent distribution
or separately reviewed reproducible vendor patch changes their advisory status.

After a parent dependency update, inspect the actual shipped bundle and compare
the relevant upstream fixes before accepting managed audit results. Recheck the
direct Bun socket route in the Office browser suite and run
`bun x --no-install tsx test/vendored-distribution-browser.ts` from `client/`
after a production build. Do not package Playwright with runtime application
dependencies.

`bun run test:dependencies` checks consumer resolution, retained legacy minimatch
compatibility, patched UUID buffer checks, bounded image parsing, office-file
round-trips, malformed files and absence of parser-initiated network calls.
`test:dependency-browser` exercises the actual production office bundles using a
dedicated loopback database selected by `DEPENDENCY_TEST_DATABASE_URL` with a
`coherence_phase03a_*` name. It covers private media, imports/exports, snapshots,
concurrent and offline edits, decoded SQL state and safe malformed-input failure.
The full earlier-phase suites remain mandatory. See
[Phase 03A report](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-03A-REPORT.md) for evidence and final disposition.
