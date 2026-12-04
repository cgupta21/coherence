# Phase 06C — Hosted Preview Verification Report

**Date**: 2026-12-04  
**Branch**: `fix/coherence-audit-remediation`  
**Base HEAD**: `3c6123f6e05a109bf486743f5e4d3eb0e22e34e9`  
**Vercel Project**: `studds/coherence-preview` (`prj_Ul7V2oNVMO6XZKlIweJmrX3m6Yg3`)  
**Preview Alias**: `https://coherence-preview.vercel.app`  
**Backend Origin**: `https://coherence-preview.onrender.com` (`wss://coherence-preview.onrender.com/ws`)

---

## 1. Environment Isolation & Deployment Protection

- **Project Isolation**: `studds/coherence-preview` is a standalone Vercel project with `Git Repository: Not connected`, `Root Directory: client`, and `Node.js Version: 26.x`, isolated from production (`studds/coherence` / `https://coherence-dev.vercel.app`).
- **Environment Variables**:
  - `API_PROXY_TARGET="https://coherence-preview.onrender.com"`
  - `NEXT_PUBLIC_WS_URL="wss://coherence-preview.onrender.com/ws"`
  - Render `CLIENT_ORIGIN` remains `https://coherence-preview.vercel.app`.
- **Deployment Protection**:
  - `ssoProtection.deploymentType` set to `"all"` (`All Deployments`).
  - Unauthenticated `GET https://coherence-preview.vercel.app/` returned `HTTP/1.1 302 Found` redirecting to `https://vercel.com/sso-api?...`.
  - Temporary `protectionBypass` secrets used during automated CLI/browser checks were disabled and verified cleared (`protectionBypass: { enabled: false, count: 0 }`).

---

## 2. Remote Cloud Build & CSP Root-Cause Fix

Windows prebuilt artifacts were not used; all hosted builds ran via Vercel's remote Linux cloud build (`iad1`) without `--prebuilt` or `--prod`.

| Deployment | ID | URL | Outcome |
| --- | --- | --- | --- |
| Initial build | `dpl_9pAd6xCW7UHXnmsjSf9iA2QEatDF` | `https://coherence-preview-9y998ydnb-studds.vercel.app` | `READY` — exposed CSP defect: `16 hashes; 2 HTML files` (`404.html`, `500.html` only), 7–11 missing hashes per route. |
| Corrected build | `dpl_9rPePgN5kCdmFQn95NtCRP5i6vNr` | `https://coherence-preview-drr80kfmv-studds.vercel.app` | `READY` — `CSP build verified: 71 hashes; 12 HTML files; 4369 header bytes`; aliased to `https://coherence-preview.vercel.app`. |

### Root Cause & Fix
- **Root Cause**: When `NEXT_ADAPTER_PATH` is set on Vercel, Next.js enables `useScopedBuildArtifacts` and writes prerendered App Router HTML files under `.next/server/route-cache/APP_PAGE/.../*.html` rather than `.next/server/app/*.html`. `scripts/csp-build-lib.mjs` previously walked only `.next/server/app` and `.next/server/pages`, missing all 8 application routes.
- **Fixes**:
  - `scripts/csp-build-lib.mjs`: Recursively walks `.next/server` for `.html` files and validates that every expected `/page` route in `app-path-routes-manifest.json` (resolved via sibling `.meta` `routeCache.owner.sourceRoute` or scoped/direct file paths, with `/404`/`/_not-found` and `/500`/`/_global-error` equivalence) is covered.
  - `client/security/build-policy.ts`: Accepts `server/<path>.html` entries in `verification.pages` while preserving `..` path traversal rejection.
  - `client/test/csp.test.ts`: Added targeted regression coverage for scoped `.next/server/route-cache/APP_PAGE/...` artifacts, missing-route detection, and traversal rejection.

---

## 3. Hosted Verification Results

### Route & Header Coverage (`https://coherence-preview-drr80kfmv-studds.vercel.app` & `https://coherence-preview.vercel.app`)
- All 8 application routes (`/`, `/app`, `/login`, `/signup`, `/profile`, `/cookie-policy`, `/privacy-policy`, `/terms-of-service`) returned `HTTP/1.1 200 OK` with **0 missing inline script hashes** against the 71-hash `Content-Security-Policy` header (`script-src 'self' 'sha256-...'`, `script-src-attr 'none'`, `object-src 'none'`, `frame-ancestors 'none'`).
- Security headers confirmed: `X-Coherence-Csp: 2`, `X-Coherence-Public-Shell: 1`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`.
- Static assets & endpoints confirmed `200 OK`: `/favicon.ico` (`image/vnd.microsoft.icon`, `5159` bytes), `/sw.js` (`Cache-Control: no-cache`), `/manifest.webmanifest`, `/_next/static/immutable/*`, and proxied `/api/health` (`ok`, `X-Render-Origin-Server: Render`).

### End-to-End Two-User Browser Verification (`https://coherence-preview.vercel.app`)
Verified in two isolated Playwright Chromium contexts using synthetic accounts:
1. **Signup & Secure Cookies**: Both users signed up (`POST /api/auth/signup` → `200`), navigated to `/app`, and received `coherence_token` with `Secure`, `HttpOnly`, and `SameSite=Lax`.
2. **WebSockets & Bidirectional Collaboration**: Both users connected to `wss://coherence-preview.onrender.com/ws`. Alice created a document, typed `"Hello from Alice!"`, and shared it with Bob (`editor`). Bob received `"Hello from Alice!"` in real time and replied `" Reply from Bob!"`, which synced back to Alice (`"Hello from Alice! Reply from Bob!"`).
3. **Persistence**: Opening `/app` in a fresh page in Alice's context and reopening the document loaded `"Hello from Alice! Reply from Bob!"`.
4. **Browser CSP Violations**: `0` application CSP violations (only Vercel's injected preview feedback script `https://vercel.live/_next-live/feedback/feedback.js` was blocked by `script-src`).
5. **Logout & Session Revocation**: `Sign out of Coherence` called `POST /api/auth/logout` (`200`), cleared `coherence_token`, and replaying the pre-logout `coherence_token` cookie against `https://coherence-preview.onrender.com/api/me` returned `401`.

### Local Targeted Checks
- `npm --prefix client run test:csp`: **7 passed, 0 failed**.
- `node client/node_modules/typescript/bin/tsc --noEmit -p client/tsconfig.json`: exited `0`.

---

## 4. Remaining Release Blockers

1. **Production Deployment Not Yet Executed**: Phase 06C targeted only the isolated `studds/coherence-preview` environment. Production (`studds/coherence`, `https://coherence-dev.vercel.app`), `fix/coherence-audit-remediation` merge/push, and production environment/secret cutover remain pending.
2. **Route-Level Assertion Post-Dates `dpl_9rPePgN5kCdmFQn95NtCRP5i6vNr`**: The final route-by-route assertion in `scripts/csp-build-lib.mjs` (replacing the count-only check) was verified locally via `test:csp`; `dpl_9rPePgN5kCdmFQn95NtCRP5i6vNr` already built with all 71 hashes and 12 HTML files and passed 0-missing-hash verification across all 8 routes.
3. **Vercel Preview Comments Script Blocked by CSP**: On preview deployments with Vercel Preview Comments enabled, `https://vercel.live/_next-live/feedback/feedback.js` logs a `script-src-elem` CSP error (blocked as intended by the strict `script-src` policy).
