<p align="center">
  <img src="client/public/logos/Coherence_Logo_Horizontal_Dark.svg" alt="Coherence" width="260" />
</p>

# Coherence

Coherence is a real-time and offline-first collaborative workspace for rich documents, quick notes, code workspaces, presentations, and spreadsheets, paired with persistent per-document chat.

- **Live Demo**: https://coherence-dev.vercel.app
- **Current Release**: `v0.2.1` (controlled pre-release; see [Development History](docs/development-history.md), [Phase 07C Production Smoke Report](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-07C-REPORT.md), and [Release Blocker Register](docs/audit/RELEASE-BLOCKERS.md))
- **Prepared candidate** `v0.3.0` for isolated preview qualification. [SC-07A candidate manifest](docs/sc07a-hosted-preview-preparation.md#release-candidate-manifest)

<p align="center">
  <img src="docs/audit/screenshots/landing-1536.png" alt="Coherence landing page" width="760" />
</p>

---

## Overview

Coherence combines a Next.js web client with a Bun and PostgreSQL synchronization server. Document contents are modeled as [Yjs](https://docs.yjs.dev/) CRDTs so concurrent edits merge deterministically across collaborators and offline sessions without relying on last-write-wins overwrites.

Local browser storage (IndexedDB) retains drafts asynchronously for the active account, while durable server persistence is confirmed separately through revision-specific acknowledgements after batched PostgreSQL writes complete.

---

## Supported Editors and Features

**Account deletion.** While signed in, open Profile & Settings → Danger Zone and type `DELETE` to confirm. Deletion removes the account and its owned documents, including shared documents, from the live database. Offline copies on other devices and retained backups may remain. [Deletion and recovery details](docs/collaboration.md#account-deletion).

All five document kinds are accessible from **Sidebar → New** and support live collaboration, role-based sharing (**Owner**, **Editor**, **Viewer**), manual version snapshots (**History**), soft deletion (**Trash / Restore**), **Focus mode**, **Light / Dark** themes, and **Per-Document Chat**.

| Kind | Capabilities | Import / Export |
| --- | --- | --- |
| **Document** & **Quick Note** | TipTap rich text (headings, lists, task lists, quotes, alignment, font sizes), live cursors, inline images, video, audio, and file attachments | Export Markdown, plain text, `.docx`, and PDF |
| **Code Workspace** | Multi-file explorer and tabs, CodeMirror 6 syntax highlighting (~15 languages), auto-indent, live cursors, editable SVG + media/PDF preview, folder upload (up to 400 files / 4 MB; skips `node_modules`, `.git`, build artifacts, binaries, and files > 400 KB). **Editor only — code is never executed.** | Upload folder / files; export `.zip` |
| **Presentation** | 16:9 slide deck with text boxes, shapes, pictures (including GIF/SVG), video and audio playback, typography controls, layering, and **Present** mode | Import `.pptx`; export `.pptx` and PDF |
| **Spreadsheet** | Multi-sheet grid (up to 2,000 rows × 100 columns), ~60 formulas (`SUM`, `IF`, `VLOOKUP`, `SUMIF`, etc.), cell/number formatting, font sizes with auto row height, column resize, insert/delete, sort, fill, and live peer cell indicators | Import `.xlsx`; export `.xlsx` and `.csv` |

### Collaboration, Chat, and Timeline

- **Per-Document Chat**: Available across all five document kinds in the right panel **Chat** tab. Stored in PostgreSQL (`chat_messages`, `chat_reads`) independently of Yjs snapshots, with `@mentions`, typing indicators, unread counts, message editing/soft deletion, and an offline retry queue.
- **Sync Timeline**: Tracks document activity with cursor pagination (`GET /api/docs/:id/activity`) and calendar-day retention (all current India-calendar-day entries plus the 3 most recent prior-day entries).
- **Presence**: Distinguishes active document editing (live Awareness cursors, away detection on tab hide or 60 s idle) from workspace-level online leases (`POST /api/presence`).

<p align="center">
  <img src="docs/audit/screenshots/editor-doc.png" alt="Document editor" width="380" />
  <img src="docs/audit/screenshots/editor-code.png" alt="Code workspace" width="380" />
</p>
<p align="center">
  <img src="docs/audit/screenshots/editor-slides.png" alt="Presentation editor" width="380" />
  <img src="docs/audit/screenshots/editor-sheet.png" alt="Spreadsheet editor" width="380" />
</p>

---

## Technology Stack

- **Frontend (`client/`)**: Next.js `16.4.5` (App Router, Turbopack, Cache Components, Partial Prefetching, React Compiler), React `19.3.0`, TypeScript `5.9.3`, Tailwind CSS v4, Yjs `13.6.27`, `y-indexeddb`, TipTap `3.32.2`, CodeMirror 6, `docx`, `exceljs`, `pptxgenjs`, `fflate`, Service Worker (`client/public/sw.js`).
- **Backend (`server/`)**: Bun (`1.4.4`), TypeScript, `yjs`, `y-protocols`, `lib0`, PostgreSQL via `pg` (with embedded `@electric-sql/pglite` for zero-setup local development).
- **Fonts**: Committed local WOFF2 assets (`Inter` and `Sora` in `client/src/fonts/`) with SIL Open Font License notices in `client/public/font-licenses/` (no runtime or build-time dependency on Google Fonts).

---

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser Client (Next.js App + Service Worker)"]
    UI["Editors (TipTap / CodeMirror / Slides / Sheet) & Chat"]
    YDOC["Y.Doc + y-indexeddb (Account-Scoped Offline Drafts)"]
    SP["SyncProvider (WebSocket + Heartbeat + Durable Ack)"]
    SW["sw.js (Public Shells & Immutable Static Assets Only)"]
    UI --> YDOC --> SP
  end

  subgraph Edge["Vercel (client/)"]
    CDN["Static Routes + Strict Hash-Pinned CSP"]
    PROXY["/api/* Rewrite Proxy (Same-Origin Cookies)"]
  end

  subgraph Backend["Bun Single-Instance Server (server/)"]
    API["REST API & Auth (server/src/api.ts)"]
    SYNC["Room Sync, Awareness & Chat (server/src/sync.ts)"]
    SAVER["SerialSaver Batched Persistence (server/src/saver.ts)"]
    LOCK["Advisory Lock & Handover (server/src/instanceLock.ts)"]
    API --> LOCK
    SYNC --> SAVER
  end

  subgraph DB["PostgreSQL (Neon / Local PG / Embedded PGlite)"]
    TABLES["users, documents, document_collaborators, snapshots, media, activity, chat_messages"]
  end

  Browser -- "HTTPS (Pages & Assets)" --> CDN
  Browser -- "HTTPS /api/* (HttpOnly Cookie)" --> PROXY --> API
  Browser -- "WSS /ws?doc=...&ticket=..." --> SYNC
  API --> DB
  SAVER --> DB
  LOCK -- "Direct Session Connection (LISTEN/NOTIFY)" --> DB
```

### Real-Time Collaboration & Persistence

- **CRDT Synchronization**: Each open document owns one `Y.Doc`, one `y-indexeddb` persistence binding, and one `SyncProvider` (`client/src/lib/sync/SyncProvider.ts`). Concurrent typing in rich text, code files, titles, slide text, and spreadsheet cells uses character-level CRDT operations (`textFields.ts` upgrades legacy string fields automatically).
- **WebSocket Wire Protocol**:
  - `0`: Standard Yjs `syncStep1`, `syncStep2`, and incremental updates.
  - `1`: Yjs Awareness (server-validated per connection ID, bounded to `64 KiB`, 50 ms cursor coalescing).
  - `2`: Per-document chat events.
  - `3`: Revision-specific durable persistence acknowledgement (resolved only after `SerialSaver` commits the PostgreSQL batch).
  - `4`: 15-second application heartbeat.
- **Single-Instance Backend Model**: Live Yjs rooms, rate-limit counters, OAuth CSRF state, single-use WebSocket tickets, and upload memory budgets live in process memory. `instanceLock.ts` enforces **one active server process per database** via a PostgreSQL session advisory lock (or PID lock file for embedded PGlite). On Render deployments sharing `RENDER_SERVICE_ID`, a replacement instance coordinates graceful drain and handover over `LISTEN`/`NOTIFY` before taking ownership.
- **Database Schema & Atomic Quotas**: `server/src/db.ts` applies `server/db/schema.sql` idempotently on startup (`users`, `documents`, `document_collaborators`, `favorites`, `workspaces`, `snapshots`, `media`, `activity`, `chat_messages`, `chat_reads`, `oauth_accounts`, and `shared_with_me` view). Media uploads reserve document quota atomically in a single SQL statement (`UPDATE documents ... WHERE media_bytes + n <= quota` feeding `INSERT INTO media`).

---

## Repository Structure

```text
coherence/
├── client/                     # Next.js frontend (Vercel Root Directory)
│   ├── public/                 # Logos, avatars, font-licenses/, manifest, sw.js
│   ├── security/               # CSP policy builder (csp.ts) & startup validator (build-policy.ts)
│   ├── src/
│   │   ├── app/                # App Router static routes (/, /app, /login, /signup, /profile, policies)
│   │   ├── components/         # Workspace editors, chat, dialogs, navigation, UI primitives
│   │   ├── context/            # AuthContext, ThemeContext
│   │   └── lib/                # API client, offlineStore, sync/, code/, slides/, sheet/, export/
│   ├── test/                   # Unit, DOM (jsdom), E2E, and Playwright browser tests
│   ├── AGENTS.md               # Next.js version-specific guidance for coding agents
│   ├── next.config.ts          # Proxy rewrites, CSP & security headers, Turbopack config
│   └── vercel.json             # Branch deployment controls
├── server/                     # Bun API & WebSocket sync server (Render Root Directory)
│   ├── db/schema.sql           # PostgreSQL schema, views, and idempotent migrations
│   ├── src/                    # api.ts, auth.ts, sync.ts, saver.ts, db.ts, instanceLock.ts, ...
│   └── test/                   # Bun test suite & PostgreSQL concurrency tests
├── scripts/                    # Two-pass CSP build wrapper (build-csp.mjs), verification harness (verify.mjs)
└── docs/                       # Architecture, security, performance, testing, and Phase 01–07C audit reports
```

---

## Local Setup

### Prerequisites
- **Bun** `1.4.4+` (required for the backend and `bun test`)
- **Node.js** `20+` (used by Next.js / `tsx` test scripts; production runs on Node `26.x`)
- **PostgreSQL** (optional — leave `DATABASE_URL` empty to use embedded PGlite at `server/data/pglite`)

### 1. Start the Backend (`http://localhost:4000`)

```bash
cd server
cp .env.example .env
bun install
bun run dev
```

On first start, `server/src/db.ts` initializes the schema from `server/db/schema.sql`. In development with `JWT_SECRET` left empty, a random secret is generated in `server/data/.jwt-secret`.

### 2. Start the Frontend (`http://localhost:3000`)

```bash
cd client
cp .env.example .env.local
bun install
bun run dev
```

Open `http://localhost:3000`, create two accounts in separate browser contexts/profiles, and share a document via **Share → Invite**.

---

## Environment Variables

Do not commit `.env`, `.env.local`, or secret values. See `client/.env.example` and `server/.env.example` for full inline documentation.

### Client (`client/.env.local` / Vercel)

| Variable | Local Default | Production Purpose |
| --- | --- | --- |
| `API_PROXY_TARGET` | `http://localhost:4000` | Server-side target for Next.js `/api/:path*` rewrite proxy |
| `NEXT_PUBLIC_WS_URL` | `ws://localhost:4000/ws` | Direct WebSocket endpoint (`wss://.../ws` in production) |
| `NEXT_PUBLIC_API_URL` | *(empty)* | Leave empty in production to keep REST and OAuth same-origin |

### Server (`server/.env` / Render)

| Variable | Description |
| --- | --- |
| `PORT` / `NODE_ENV` | HTTP/WS port (`4000` locally) and `development` / `production` |
| `CLIENT_ORIGIN` / `APP_URL` / `API_URL` | Exact allowed frontend origin (CSRF & WS Origin check) and backend URL |
| `JWT_SECRET` | Required in production: ≥ 256-bit random secret (64+ hex or 43+ base64 chars; server refuses placeholders) |
| `DATABASE_URL` / `PG_SESSION_URL` | PostgreSQL connection string (empty = PGlite); optional direct URL for advisory lock + `LISTEN`/`NOTIFY` |
| `PGSSL` / `PGSSL_STRICT` | Enable TLS (`true` for Neon) and strict certificate verification |
| `SINGLE_INSTANCE_LOCK` | Must remain `on` in production (`off` is rejected when `NODE_ENV=production`) |
| `COOKIE_SAMESITE_NONE` | Keep `false` when using the Next.js `/api` rewrite proxy (`SameSite=Lax`) |
| `TRUSTED_PROXIES` / `DEBUG_CLIENT_IP` | CIDR list for `X-Forwarded-For` rate-limit extraction (`10.0.0.0/8,172.16.0.0/12,192.168.0.0/16` on Render) |
| `WS_REVALIDATE_MS` | Active WebSocket session revalidation interval (default `30000` ms) |
| `MAX_JSON_BODY_MB`, `MAX_MEDIA_MB`, `MAX_DOC_MEDIA_MB`, `MAX_INFLIGHT_UPLOAD_MB` | Validated body and upload quota limits (defaults: `1`, `25`, `250`, `200` MB) |
| `AUTH_RATE_LIMIT_MAX`, `DOC_CREATE_RATE_LIMIT_MAX`, `UPLOAD_RATE_LIMIT_MAX` | Per-IP 60-second rate limits (defaults: `10`, `30`, `60`) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` | Optional Google OAuth 2.0 credentials (callback: `<frontend-origin>/api/auth/google/callback`) |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_CALLBACK_URL` | Optional GitHub OAuth credentials (callback: `<frontend-origin>/api/auth/github/callback`) |

---

## Security, Authentication & Offline Behavior

- **Sessions & CSRF**: Browser sessions use `HttpOnly`, `SameSite=Lax`, `Secure` (in production) cookies (`coherence_token`). State-changing cookie requests validate `Origin` / `Referer` against `CLIENT_ORIGIN`. WebSocket handshakes use short-lived, single-use, document-bound tickets (`POST /api/ws-ticket`) and re-check `token_version` and expiry on `WS_REVALIDATE_MS`.
- **OAuth Account Linking**: Google and GitHub OAuth use HMAC-signed CSRF state cookies and link accounts by verified email.
- **Content Security Policy (CSP)**: Production builds run a two-pass wrapper (`scripts/build-csp.mjs`): Pass 1 (`collect`) builds the app and hashes every inline framework script across all static HTML routes in `.next/server` (including Vercel scoped `route-cache` outputs); Pass 2 (`enforce`) serializes the 71 `sha256-...` hashes into `Content-Security-Policy` (`script-src 'self' 'sha256-...'`, `script-src-attr 'none'`, `object-src 'none'`, `frame-ancestors 'none'`, no `'unsafe-eval'`). `client/security/build-policy.ts` verifies the build ID, HTML hashes, and serialized policy before production server startup.
- **Service Worker & Offline Isolation**: `client/public/sw.js` caches only public static shells (`X-Coherence-Public-Shell: 1` with `X-Coherence-CSP: 2`) and immutable `/_next/static/*` assets (`coherence-shell-v6`, `coherence-assets-v3`). Authenticated `/api/*` responses are never cached by the service worker. Cached offline profiles are display-only conveniences—never credentials—and remote writes remain blocked until the server validates the session cookie.

---

## Testing

### Backend (`server/`)
```bash
cd server
bun x tsc --noEmit
bun test                              # Embedded PGlite suite
# Real PostgreSQL concurrency, advisory lock, and quota tests:
PG_TEST_URL=postgresql://user:pw@localhost:5432/postgres bun test test/postgres.test.ts
```

### Frontend (`client/`)
```bash
cd client
node ./node_modules/typescript/bin/tsc --noEmit
npm run lint
npm run test:csp                      # CSP policy, scoped build inventory & SW checks
npm run test:collab                   # Concurrent typing, IME & cursor regressions
npm run test:sync                     # SyncProvider vs live Bun server & offline reload
npm run test:dom                      # JSDOM editor UI & export suites
npm run test:logic                    # Code workspace, formulas, .pptx/.xlsx round trips
npm run test:history                  # Version snapshot dialog regressions
npm run test:mentions                 # Chat @mention suggestions & sending
npm run test:timeline                 # Activity pagination & India-calendar-day retention
npm run test:browser                  # Multi-context Playwright collaboration suite
```

---

## Deployment

Deploy the **backend first**, then the **frontend**:

1. **PostgreSQL (Neon)**: Provision a PostgreSQL database and retain a direct primary connection string for the advisory lock and `LISTEN`/`NOTIFY`.
2. **Backend (`server/` on Render)**:
   - Root Directory: `server`
   - Build Command: `bun --version && bun install --frozen-lockfile --ignore-scripts`
   - Start Command: `bun --no-env-file src/index.ts`
   - Health Check Path: `/health`
   - Scale: **1 instance** (`SINGLE_INSTANCE_LOCK=on`), Auto-Deploy `Off` for controlled releases.
3. **Frontend (`client/` on Vercel)**:
   - Root Directory: `client`, **Include source files outside of the Root Directory** enabled (required for `scripts/build-csp.mjs`).
   - Install Command: `npm ci --ignore-scripts --include=dev`
   - Build Command: `npm run build`
   - Use Vercel's remote Linux cloud build (`vercel deploy --prod`; use `--force` to bypass stale build caches across major asset/CSP changes—see [Phase 07C Report](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-07C-REPORT.md)).

---

## Known Limitations

- **Operator & Recovery Gaps (`RELEASE-BLOCKERS.md`)**: As an independently developed `v0.2.1` pre-release, published operator identity, dedicated support/privacy contacts, legal review (`AUD-011`), and self-service password reset are not yet established.
- **Account Deletion, Challenge & Session-Only Trade-off**: Profile's Danger Zone supports permanent self-service account deletion for email/password and OAuth users via exact `DELETE` confirmation and a two-minute, single-use, session-bound challenge (`POST /api/me/delete-account/challenge` followed by `POST /api/me/delete-account`). Because authorization is session-only (no separate password or provider re-authentication), anyone holding a valid session or unattended signed-in browser can initiate deletion; the challenge prevents replay of a prior confirmation rather than providing additional identity proof. Deletion removes the account, owned documents (including shared ones), uploaded media, snapshots, messages, memberships, and activity from the live database and clears the initiating browser's IndexedDB data, while offline copies on other devices, exports, service logs, hosting backups, and collaborator edits may remain.
- **Backend Rollback Restrictions**: `v0.2.0` introduces backend schema and session/deletion-handling updates for permanent account deletion; rolling back the backend to `v0.1.0` without accounting for schema/session compatibility is restricted, and Render Free rollback availability is limited to the two most recent previous deployments (see [Phase 06 Deployment Runbook](docs/audit/PHASE-06-DEPLOYMENT-RUNBOOK.md)).
- **No End-to-End Encryption**: Data in browser IndexedDB and on the server is not end-to-end encrypted.
- **Single-Instance Scale Envelope**: Live rooms and in-memory state run on one backend process per database. Full-state snapshots and `16 MiB` WebSocket frame/buffer caps bound document scale (see [Performance Limits](docs/performance.md)).
- **Editor-Specific Constraints**:
  - Code workspaces do not execute code; renaming a file while a peer is typing in it can drop concurrent edits in that file.
  - Presentations are 16:9; box-level text formatting; video/audio do not export into `.pptx`.
  - Spreadsheets cap at 2,000 × 100 cells without charts, merged cells, frozen panes, or cross-sheet formula rewriting on row/column insert.
  - Inline styles (`style-src 'self' 'unsafe-inline'`) remain enabled for TipTap and CodeMirror dynamic styling.
- **Vendored Subdependencies (`AUD-004`)**: Managed dependency audits pass with zero findings, while Next.js (`ws 8.2.3`) and ExcelJS (`uuid 8.3.2`) bundle older vendored code mitigated by using native WebSockets and `uuid.v4()` without destination buffers (see [Dependencies](docs/dependencies.md)).

---

## Documentation Index

- [Authentication & Sessions](docs/authentication.md) · [Collaboration Architecture](docs/collaboration.md) · [CSP Deployment Contract](docs/csp-deployment.md)
- [Security](docs/security.md) · [Dependencies](docs/dependencies.md) · [Font Provenance & Licenses](docs/fonts.md)
- [Performance Envelope](docs/performance.md) · [Product Accuracy](docs/product-accuracy.md) · [Testing Guide](docs/testing.md) · [Development History](docs/development-history.md)
- [Phase 06 Deployment Runbook](docs/audit/PHASE-06-DEPLOYMENT-RUNBOOK.md) · [Phase 06D Preview Report](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-06D-REPORT.md) · [Phase 07C Production Smoke Report](https://github.com/cgupta21/coherence/blob/v0.1.0/docs/audit/PHASE-07C-REPORT.md) · [Release Blocker Register](docs/audit/RELEASE-BLOCKERS.md)

---

## License

Copyright (c) 2026 Chandan Kumar Gupta and Adarsh Das. All rights reserved. Coherence is a college minor project; see [LICENSE](LICENSE) for full terms. No general permission is granted to copy, modify, redistribute, or commercially use original Coherence code without prior written authorization from the copyright holders, subject to applicable law and GitHub's terms. Bundled `Inter` and `Sora` web fonts remain under the SIL Open Font License 1.1 (`client/public/font-licenses/inter-OFL.txt` and `client/public/font-licenses/sora-OFL.txt`), and third-party dependencies retain their respective licenses.

---

## Project Team

Coherence is a college minor project developed by:

- [Chandan Kumar Gupta](https://github.com/cgupta21) (`@cgupta21`)
- [Adarsh Das](https://github.com/adarshdas13) (`@adarshdas13`)
