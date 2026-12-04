# Phase 06D — Final Hosted Preview Qualification Report

**Date**: 2026-12-04  
**Branch**: `fix/coherence-audit-remediation`  
**Candidate HEAD**: `0eede874b54e82a67bee83a0f2c04317840dcf2f`  
**Vercel Preview Project**: `studds/coherence-preview` (`prj_Ul7V2oNVMO6XZKlIweJmrX3m6Yg3`)  
**Protected Preview Alias**: `https://coherence-preview.vercel.app` → `https://coherence-preview-7r1t2fpsx-studds.vercel.app` (`dpl_6amYnzy7Gpxs9juUDPj2SMJ6ZqFr`)  
**Isolated Preview Backend**: `https://coherence-preview.onrender.com` (`wss://coherence-preview.onrender.com/ws`)

> **Scope Boundary**: All hosted checks in this report were executed against the isolated preview environment (`studds/coherence-preview` and `coherence-preview.onrender.com`). Preview evidence does **not** verify production (`studds/coherence` / `https://coherence-dev.vercel.app`, production Render, or production PostgreSQL).

---

## 1. Candidate Deployment & Alias Cutover

- Deployed committed candidate `0eede874b54e82a67bee83a0f2c04317840dcf2f` via Vercel remote Linux cloud build (`iad1`) without `--prebuilt` or `--prod`:
  - Deployment `dpl_6amYnzy7Gpxs9juUDPj2SMJ6ZqFr` (`READY`, `environment: "preview"`).
  - Build log confirmed two-pass CSP verification with route-level coverage: `CSP build verified: 71 hashes; 12 HTML files; 4369 header bytes`.
- Updated alias `https://coherence-preview.vercel.app` to `coherence-preview-7r1t2fpsx-studds.vercel.app`.
- Confirmed `ssoProtection.deploymentType: "all"`: unauthenticated `GET https://coherence-preview.vercel.app/` returned `HTTP/1.1 302 Found` → `https://vercel.com/sso-api?...`.
- Production (`studds/coherence` / `https://coherence-dev.vercel.app`), Git remotes, branches, and tags were not modified.

---

## 2. Hosted Preview Qualification Results & Scope Distinctions

| Check | Target | Observed Result & Evidence Boundary |
| --- | --- | --- |
| **Hosted CSP & Runtime Dependencies** | `https://coherence-preview.vercel.app` | All 8 routes (`/`, `/app`, `/login`, `/signup`, `/profile`, `/cookie-policy`, `/privacy-policy`, `/terms-of-service`) returned `200 OK` with `X-Coherence-Csp: 2`, `0` missing inline script hashes against the 71-hash `Content-Security-Policy`; `/404` returned `404` with `X-Coherence-Csp: 2`; `18` runtime JS/CSS/font assets returned `200 OK`; proxied `/api/health` returned `200 ok`. |
| **Firefox & WebKit HTTPS Auth & Collaboration** | `https://coherence-preview.vercel.app` + `wss://coherence-preview.onrender.com/ws` | Playwright Firefox and WebKit both signed up over HTTPS, stored `Secure` `HttpOnly` `SameSite=Lax` `coherence_token`, passed `/api/me` (`200` — resolving Phase 05 WebKit loopback HTTP cookie issue), connected over `wss://`, exchanged bidirectional RichEditor edits (`"Hello from Firefox! Reply from WebKit!"`), and recorded `0` app CSP violations. |
| **Role Enforcement** | `https://coherence-preview.onrender.com` | Stranger `GET /api/docs/:id` and `POST /api/ws-ticket` rejected (`403`/`404`). Viewer `PATCH` (`workspace`), `DELETE`, and `POST /snapshots` returned `403`; viewer WS edits did not persist (`ViewerForbidden` absent after promotion). Collaborator removal (`DELETE /collaborators/:uid`) revoked access (`404`). |
| **Tampered JWT Rejection & Active WS Revocation** | `https://coherence-preview.onrender.com` | **Tampered-token rejection**: A forged JWT with past `exp` and invalid signature returned `401` on `/api/me` and `/ws`. **Genuine signed-JWT `exp` expiry** was **not** re-tested on hosted Render (reused Phase 05 local `server/test/session-expiry.test.ts` and `client/test/session-expiry-browser.ts`). **Active WS revocation**: `POST /api/auth/logout` (`200`) blocked new `/api/ws-ticket` (`401`) and terminated the already-open WebSocket within the `30 s` `revalidateConnections()` window (observed `close code 1006` via Render proxy). |
| **Persistence & Convergence (API/WS Reload vs Direct PostgreSQL)** | `https://coherence-preview.onrender.com` | **Hosted API/WS reload**: Concurrent edits from Owner A (`AlphaPG`) and Editor B (`BetaPG`) converged to `<paragraph>BetaPG</paragraph><paragraph>AlphaPG</paragraph>`, and a fresh `Y.Doc` WebSocket session after disconnect reloaded the identical XML state. **Direct PostgreSQL verification** (SQL inspection, schema/migration, advisory locks) was **not** run against Render's database; direct PostgreSQL behavior is reused from Phase 05 local PostgreSQL 18.6 (`298` passing tests). |
| **Service Worker Caching, Shell Reload & Account Isolation** | `https://coherence-preview.vercel.app` | **SW caching & shell reload**: `/sw.js` registered under `worker-src 'self'` (`coherence-shell-v6`, `coherence-assets-v3`, `7` cached URLs, `0` `/api/` URLs cached), and `page.reload()` while offline loaded `/app` from SW cache. **Actual offline draft recovery** (editing while offline, cold reload, and merging upon reconnect) was **not** repeated on hosted preview; it is reused from Phase 04/05 local browser suites (`offline-isolation-browser.ts`, `browser-collaboration.ts`). **Account isolation**: Signing out Account A and signing up Account B in the same context showed no Account A content. |
| **Previously Completed Chromium & Local Suites (Reused)** | Phase 06C / Phase 05 | Chromium two-user collaboration, persistence, logout/revocation (`dpl_9rPePgN5kCdmFQn95NtCRP5i6vNr`), `npm run test:csp` (7/7), `tsc --noEmit` (0), and Phase 05 24-lane local qualification (`288` embedded / `298` PostgreSQL server tests, managed audits `0` findings). |

---

## 3. Reconciliation of All 14 Audit Findings (`AUD-001` – `AUD-014`)

| Finding | Status on Candidate / Preview | Evidence | Residual Risk / Owner Action |
| --- | --- | --- | --- |
| **AUD-001** (Authenticated GETs cached by SW) | **Resolved (preview + local)** | Hosted `sw.js` cached `7` shell/asset URLs and `0` `/api/` URLs; offline `/app` shell reload succeeded; Account B saw no Account A data; Phase 05 verified local offline isolation. | Standard browser profile separation on shared OS accounts; production SW behavior must be confirmed at production cutover. |
| **AUD-002** (Code rename replaces CRDT identity) | **Resolved (local)** | Reused Phase 02A–05 evidence: stable file IDs and format gates verified across rename, offline sync, and restart. | Preserve Yjs `CODE_FORMAT` compatibility on rollback. |
| **AUD-003** (Open socket omits session expiry) | **Resolved (preview + local)** | Hosted preview verified tampered JWT `401`, post-logout `/api/ws-ticket` `401`, active WS termination within `30 s`, and WebKit HTTPS `/api/me` `200`; genuine signed-JWT `exp` expiry verified locally in Phase 05. | Active sockets close at the `30 s` `WS_REVALIDATE_MS` cadence rather than synchronously on `/api/auth/logout` HTTP return. |
| **AUD-004** (Client lockfile advisories) | **Resolved (managed)** / **Residual (vendored)** | Phase 05 managed audits (`bun`/`npm`) exited `0`. Next (`ws 8.2.3`) and ExcelJS (`uuid 8.3.2`) retain vendored code; production uses native Node/Bun WS and `uuid.v4()` without destination buffer. | **Owner**: Monitor Next.js and ExcelJS upstream releases; keep dev HMR/Playwright transports local. |
| **AUD-005** (Client CSP permits inline/eval scripts) | **Resolved (preview + local)** | Fixed Vercel scoped artifact scanning (`scripts/csp-build-lib.mjs`, `build-policy.ts`, `csp.test.ts`). Hosted preview `dpl_6amYnzy7Gpxs9juUDPj2SMJ6ZqFr` enforces 71 `sha256` script hashes across all 8 routes (`0` missing hashes, `0` app CSP violations in Chromium, Firefox, WebKit). | `style-src 'self' 'unsafe-inline'` remains required for TipTap/CodeMirror dynamic styling; Vercel Preview Comments (`vercel.live`) is blocked by design on preview. |
| **AUD-006** (Awareness fields client-controlled) | **Resolved (local)** | Reused Phase 03/05 & collaboration-hardening tests: server enforces per-connection Awareness IDs, size limits (`64 KiB`), and rate bounds. | Single-instance synchronization model (horizontal scaling requires shared pub/sub). |
| **AUD-007** (DOM suite spreadsheet import) | **Resolved (local)** | Reused Phase 05 evidence: full DOM suite and ExcelJS import/export pass. | None. |
| **AUD-008** (Browser regression reliability & HTTP transport) | **Resolved (preview + local prod)** / **Residual (dev proxy)** | Hosted preview steady-state requests, `/api/health`, WebSocket upgrades, and cross-browser runs passed cleanly. | Historical Phase 04D/05 dev-only Next proxy `ECONNRESET` 500s remain unattributed in dev mode. |
| **AUD-009** (Same-origin login warm-up path) | **Resolved (preview + local)** | Hosted `/signup` warm-up and `/api/health` proxy rewrite (`200 ok`) verified on `https://coherence-preview.vercel.app`. | None. |
| **AUD-010** (Auth form label associations) | **Resolved (preview + local)** | Programmatic `#signup-*` / `#login-*` labels verified in Chromium, Firefox, and WebKit. | Full screen-reader assistive-technology audit remains separate. |
| **AUD-011** (Website claims vs guarantees) | **Partially Resolved** | Policy copy matches implemented behavior; hosted `/privacy-policy`, `/terms-of-service`, `/cookie-policy` verified `200 OK` on preview. | **Owner action**: Supply verified operator identity, reachable support/privacy contacts, and legal review before public release. |
| **AUD-012** (Revalidation overlap under DB latency) | **Resolved (local)** / **Exercised (preview)** | `SerialSaver` fences and `revalidateConnections()` verified locally (Phase 04D/05) and exercised via hosted preview WS revocation. | Keep `1` active Bun sync instance per PostgreSQL database (advisory lock enforced). |
| **AUD-013** (Full-state persistence bounds scale) | **Known Limitation** | Hosted preview API/WS convergence verified for normal documents; Phase 04D measured bounded core retention within the documented envelope. | Operate within `docs/performance.md` envelope (`16 MiB` frame/buffer cap); larger documents require chunked sync. |
| **AUD-014** (Production build network dependency) | **Resolved (app)** / **Residual (OS isolation)** | Fonts are committed locally (`Inter`, `Sora` WOFF2s served `200 OK` from `/_next/static/immutable/media/*`); restricted-transport builds pass locally. | OS-wide network denial with loopback preservation remains unverified if strict air-gap claims are made. |

---

## 4. Cleanup & Production Cutover Boundary

- **Cleanup**: Temporary Vercel Protection Bypass secret (`4ilynwGRCIWM5wGCa2dKu592sjSLCCN4`) was disabled (`protectionBypass: { enabled: false, count: 0 }`); `ssoProtection.deploymentType` remains `"all"`. Temporary Phase 06D scratch scripts were deleted.
- **Preview Qualification Verdict**: **PASSED** on isolated preview (`https://coherence-preview.vercel.app`, `dpl_6amYnzy7Gpxs9juUDPj2SMJ6ZqFr`).
- **Production Cutover**: Production (`studds/coherence` / `https://coherence-dev.vercel.app`, production Render, and production PostgreSQL) remains **unverified and untouched** until cutover execution and owner sign-off (see [RELEASE-BLOCKERS.md](RELEASE-BLOCKERS.md)).
