# Development History

Coherence is a college minor project developed by **[@cgupta21](https://github.com/cgupta21)** and **[@adarshdas13](https://github.com/adarshdas13)**.

This document summarizes the engineering, security, and release-qualification phases leading up to `v0.1.0`. All original phase reports, machine-readable evidence archives, and historical screenshots remain permanently preserved in Git at tag [`v0.1.0`](https://github.com/cgupta21/coherence/tree/v0.1.0/docs/audit).

## Phase Summary (`v0.1.0`)

| Phase | Focus | Key Outcomes & Findings |
| :--- | :--- | :--- |
| **Phase 01** | Baseline Audit | Audited client, server, Yjs sync, offline persistence, CSP, dependencies, and auth; cataloged 14 findings (`AUD-001`–`AUD-014`). |
| **Phase 02A–02C** | Sync, Offline & Auth Recovery | Stabilized code workspace file identity across renames/offline edits (`AUD-002`), isolated offline IndexedDB drafts per authenticated user (`AUD-001`), and enforced session-expiry boundaries on WebSockets and offline replay (`AUD-003`). |
| **Phase 03A–03D** | Dependencies, CSP & Test Hardening | Remediated direct/transitive advisories where upstream fixes existed (`AUD-004` residual vendored `ws`/`uuid` documented in [dependencies.md](dependencies.md)), tightened two-pass static CSP script-hash coverage, and eliminated test flakiness/retries. |
| **Phase 04A–04D** | Performance, Auth UX, Fonts & Durability | Benchmarked CRDT/DB latencies, improved login/signup accessibility and readiness feedback, switched Inter/Sora to locally bundled WOFF2 fonts (`fonts.md`), and tightened backend shutdown/DB deadline diagnostics. |
| **Phase 05** | Clean-Tree Qualification | Scoped Tailwind CSS scanning to `client/src` for deterministic CSP hashes; verified clean-export qualification (`288` embedded / `298` PostgreSQL tests). |
| **Phase 06C–06D** | Hosted Preview Qualification | Verified HTTPS auth cookies, `wss://` collaboration, role enforcement, tampered JWT `401`, active WS revocation, and `sw.js` cache hygiene across Chromium, Firefox, and WebKit on isolated preview deployments. |
| **Phase 07C** | Production Cutover & Smoke | Deployed and smoke-tested `https://coherence-dev.vercel.app` + `https://coherence-wv26.onrender.com` with two isolated accounts, `Secure` cookies, bidirectional `wss://`, persistence, `0` CSP violations, and post-logout `401` revocation. |
| **Phase 08** | Release & Cleanup | Tagged `v0.1.0`, published governance docs (`SECURITY.md`, `CONTRIBUTING.md`, `LICENSE`), and consolidated generated audit artifacts into Git history (`v0.1.0`). |

## Known Limitations & Open Items

- **Operator & Recovery Gaps (`AUD-011`):** Public operator identity, dedicated support/privacy contacts, legal review, and self-service password reset remain pending prior to general public onboarding (see [RELEASE-BLOCKERS.md](audit/RELEASE-BLOCKERS.md)).
- **Browser Memory Drift (`AUD-013`):** Long-lived editor churn shows some remaining UI/native heap growth even though retired collaboration objects are bounded (see [performance.md](performance.md)).
- **Residual Vendored Advisories (`AUD-004`):** Next.js (`ws`) and ExcelJS (`uuid`) retain vendored sub-dependencies; production relies on native Bun/Node WebSockets and safe call paths (see [dependencies.md](dependencies.md)).
- **Product Scope:** See [product-accuracy.md](product-accuracy.md) for current storage, offline/media, authorization, and export boundaries.

## Historical Audit Archive

Complete unedited phase reports, evidence JSONs, and phase screenshots are preserved at tag `v0.1.0`:
- [Phase 01 Audit](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-01-AUDIT.md) · [Browser Evidence](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/browser-evidence.md)
- [Phase 02A](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-02A-REPORT.md) · [02B](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-02B-REPORT.md) · [02C](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-02C-REPORT.md)
- [Phase 03A](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-03A-REPORT.md) · [03A.1](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-03A.1-REPORT.md) · [03B](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-03B-REPORT.md) · [03B.1](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-03B.1-REPORT.md) · [03C](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-03C-REPORT.md) · [03D](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-03D-REPORT.md)
- [Phase 04A](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-04A-REPORT.md) · [04B](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-04B-REPORT.md) · [04C](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-04C-REPORT.md) · [04D](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-04D-REPORT.md)
- [Phase 05](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-05-REPORT.md) · [06C](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-06C-REPORT.md) · [06D](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-06D-REPORT.md) · [07C](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-07C-REPORT.md)
