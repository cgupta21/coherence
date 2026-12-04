# Phase 07C — Production Smoke Verification Report

**Date**: 2026-12-04  
**Branch**: `fix/coherence-audit-remediation` (not yet merged to `main` or tagged)  
**Candidate SHA**: `1282f3f5f614096b354cc6f326b3d74b0d9881d2`  
**Production Frontend**: `https://coherence-dev.vercel.app` (`studds/coherence`, `prj_Czx241nHybRxiSV0edv75b2z0AGI`)  
**Production Backend**: `https://coherence-wv26.onrender.com` (`wss://coherence-wv26.onrender.com/ws`)

---

## 1. Production Deployment & Stale Build-Cache Resolution

| Attempt | Deployment ID | Outcome | Notes |
| --- | --- | --- | --- |
| Initial `--prod` build | `dpl_HNy1koPU31bmxuECVBPycFCMMUAN` | `ERROR` | Restored a 15-day-old stale Vercel build cache (`Hq6sM5vrpUPDAEAz4wvbjwJrsjtF`) from the pre-audit `main` deployment; fail-closed CSP verification rejected `server/pages/404.html` (`verifyCoverage` mismatch). |
| Fresh `--prod --force` build | `dpl_AsmSe49yRRiyBr1ZbxNgAKzHgz5E` | `READY` | Ran `vercel deploy --prod --force --yes` (remote Linux build without `--prebuilt`, skipping stale build cache). `CSP build verified: 71 hashes; 12 HTML files; 4354 header bytes`. Aliased to `https://coherence-dev.vercel.app`. |

### Production Environment & Proxy Verification
- `API_PROXY_TARGET="https://coherence-wv26.onrender.com"`, `NEXT_PUBLIC_WS_URL="wss://coherence-wv26.onrender.com/ws"`.
- Direct backend: `GET https://coherence-wv26.onrender.com/health` → `200 ok`; `GET /api/health` → `200 ok`.
- Proxied frontend: `GET https://coherence-dev.vercel.app/api/health` → `200 ok` (`X-Render-Origin-Server: Render`).
- All 8 routes (`/`, `/app`, `/login`, `/signup`, `/profile`, `/cookie-policy`, `/privacy-policy`, `/terms-of-service`) returned `200 OK` with `X-Coherence-Csp: 2`, `0` missing inline script hashes; `/404` returned `404` with `X-Coherence-Csp: 2`; `/favicon.ico` → `200`; `/sw.js` → `200` (`Cache-Control: no-cache`).

---

## 2. Production Two-Account Browser Smoke Verification

Verified on `https://coherence-dev.vercel.app` + `https://coherence-wv26.onrender.com` using two isolated Playwright Chromium contexts and synthetic accounts (`ProdSmoke Alice`, `ProdSmoke Bob`):

1. **Signup, Login & Secure Cookies**: Both synthetic accounts signed up (`POST /api/auth/signup` → `200`), navigated to `/app`, and received `coherence_token` with `Secure`, `HttpOnly`, and `SameSite=Lax`. Account A also verified `/login` (`POST /api/auth/login` → `200` → `/app`).
2. **Bidirectional WebSocket Collaboration**: Both browsers connected to `wss://coherence-wv26.onrender.com/ws`. Alice created a document (`df98d47b-82ee-4ac5-89d2-1aad401277ff`), typed `"ProdSmoke Hello from Alice!"`, and shared it with Bob (`editor`). Bob received it in real time and replied `" Reply from Bob!"`, which synced back to Alice.
3. **Persistence After Reopening**: Opening `/app` in a fresh page in Alice's context and reopening the document loaded `"ProdSmoke Hello from Alice! Reply from Bob!"`.
4. **Service Worker Cache Hygiene**: `/sw.js` registered cleanly (`coherence-shell-v6`, `coherence-assets-v3`, `7` cached URLs, `0` `/api/` URLs cached).
5. **Zero Application CSP Violations**: `0` `securitypolicyviolation` events across both browser contexts.
6. **Logout & Session Revocation**: Signing out triggered `POST /api/auth/logout` (`200`), cleared `coherence_token`, and replaying the pre-logout `coherence_token` cookie against `https://coherence-wv26.onrender.com/api/me` returned `401`.
7. **Synthetic Cleanup**: Smoke document `df98d47b-82ee-4ac5-89d2-1aad401277ff` was soft-deleted and permanently deleted (`DELETE /api/docs/:id?permanent=1`), and both synthetic sessions were logged out.

---

## 3. Reused Qualification Evidence & Remaining Items

- **Reused**: Phase 05 24-lane local qualification (`288` embedded / `298` PostgreSQL tests, managed audits `0` findings), Phase 06D preview qualification (Firefox/WebKit HTTPS auth & collaboration, role enforcement, tampered JWT `401`, active WS revocation).
- **Pending Git Reconciliation**: `fix/coherence-audit-remediation` (`1282f3f5f614096b354cc6f326b3d74b0d9881d2`) has not yet been merged to `main` or tagged.
- **Open Owner Blockers**: `AUD-011` (verified operator identity, support/privacy contacts, legal review) and account-recovery policy remain owner actions prior to external public onboarding (see [RELEASE-BLOCKERS.md](RELEASE-BLOCKERS.md)).
