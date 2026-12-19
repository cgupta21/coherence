<p align="center">
  <img src="client/public/logos/Coherence_Logo_Horizontal_Dark.svg" alt="Coherence" width="260" />
</p>

# Coherence

Coherence is a real-time and offline-first collaborative workspace for rich documents, quick notes, code workspaces, presentations, and spreadsheets, paired with temporary per-document chat.

- **Live Demo**: https://coherence-dev.vercel.app

<p align="center">
  <img src="docs/images/landing-1536.png" alt="Coherence landing page" width="760" />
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

- **Live Role Management**: The owner can change an existing collaborator between Editor and Viewer directly in Share, without requiring the collaborator to sign out or manually refresh. Downgrading removes write access while retaining accepted document content.
- **Per-Document Chat**: The Chat tab uses an authenticated Server-Sent Events (SSE) relay with account/document-scoped `sessionStorage`. New chat messages are not persisted to PostgreSQL. Send, retry, edit, delete, mentions and unread indicators remain available. History survives refresh and document switching in the same session, clears on sign-out or account change, and starts empty in a fresh independent session. Historical database records are retained separately. The relay holds up to 10,000 messages for six hours in server memory; restart clears relay replay and edit/delete targets, while cached browser history remains. Browser tab restoration, duplication and storage restrictions can affect session history; browser closure is not an absolute erasure guarantee.
- **Sync Timeline**: Tracks document activity with cursor pagination (`GET /api/docs/:id/activity`) and calendar-day retention (all current India-calendar-day entries plus the 3 most recent prior-day entries).
- **Presence**: Distinguishes active document editing (live Awareness cursors, away detection on tab hide or 60 s idle) from workspace-level online leases (`POST /api/presence`).

<p align="center">
  <img src="docs/images/editor-doc.png" alt="Document editor" width="380" />
  <img src="docs/images/editor-code.png" alt="Code workspace" width="380" />
</p>
<p align="center">
  <img src="docs/images/editor-slides.png" alt="Presentation editor" width="380" />
  <img src="docs/images/editor-sheet.png" alt="Spreadsheet editor" width="380" />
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
  - `2`: Reserved legacy chat frame type. Session chat uses the HTTP relay.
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
└── docs/                       # Architecture, security, testing, deployment and recovery
```

---

## Local Setup

### Prerequisites
- **Bun** `1.4.4+` (required for the backend and `bun test`)
- **Node.js** `20+` (used by Next.js / `tsx` test scripts; production builds use Node `24.x`)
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

### Automated test results

#### Implementation Review 4 — 19 December 2026

The final local verification combines the original run and focused reruns of the corrected chat, DOM, dependency and anchored Undo/Redo tests. The backend results include the 14 native PostgreSQL cases executed separately against a disposable loopback database.

| Verification | Result |
| --- | ---: |
| Backend named test cases | **341/341 passed** |
| Frontend individually counted test cases | **40/40 passed** |
| Frontend test programs (distinct test files) | **42/42 passed** |
| Browser scenarios and checkpoints | **212/212 passed** |
| Dependency security test cases | **11/11 passed** |
| Production build | Passed |
| Frontend and backend TypeScript | Passed |
| ESLint | Passed |
| Content Security Policy (CSP) | Passed |
| Shipped compiler package integrity and ABI | Passed |
| Compiler source reproducibility | **Outstanding** |
| Manual acceptance test cases | **166 documented** |

The frontend program count tracks distinct test files, several of which also report individual test cases. Dependency security is included in the frontend counted test cases. Browser results measure completed scenarios and named checkpoints, including collaboration across all five editors, role switching, Undo/Redo, offline recovery and temporary chat. These measurements have overlapping coverage and must be read individually. The 166 manual acceptance cases are the documented checklist below and require separate execution.

The production build, TypeScript, ESLint and CSP checks passed during the original verification. The focused reruns established the corrected test results without repeating those successful checks. The shipped authority compiler passes integrity and ABI verification, while the current source generates different bundle bytes. Compiler source reproducibility remains outstanding.

#### Historical verification results

The following reported results are retained for comparison with the earlier verification runs.

| Backend verification | Earlier baseline | Later reported PostgreSQL run |
| --- | ---: | ---: |
| Passed | 237 | 319 |
| Skipped | 11 | 4 |
| Failed | 0 | 0 |
| **Total** | **248** | **323** |

The earlier baseline is documented in [Collaboration reliability audit — Results](docs/collaboration.md#results). The later reported run represents 75 additional backend cases and 82 additional passes compared with that baseline; the environments and coverage differ.

#### Reported cross-suite verification

| Category | Successful checks reported |
| --- | ---: |
| PostgreSQL/backend | 319 |
| Structural collaboration | 136 |
| DOM test programs | 14 |
| Standard browser checks | 12 |
| Five-editor integration | 61 |
| History checks | 10 |
| **Aggregate reported checks** | **552** |

The aggregate combines assertions, scenarios and test programs from previous verification runs; it is not a deduplicated count of unique tests or a single current full-suite result.

Subsequent focused verification reported 46 OAuth authentication passes, 12 role-management checks (5 server and 7 browser), and 4 Undo/Redo integration checks. Temporary chat server, storage and browser checks also passed, but an exact aggregate count was not recorded. These focused results may overlap earlier coverage and are not added to the historical aggregate.

At the time of these historical reports, a fresh full backend count after the authentication, permission and chat changes was still pending. The IR4 results above establish the updated named-case count. Historical skipped tests remain excluded from pass counts.

### Manual acceptance testing

The checklist below contains **150 core manual cases and 16 extended cases**. These are planned checks with expected results, not a claim that all cases have passed on the hosted deployment. Automated checks and manual acceptance results are separate evidence.

**Setup:** Open the [live demo](https://coherence-dev.vercel.app) in a normal browser window (Account A, owner) and an independent Incognito window or browser profile (Account B, collaborator). Use a third disposable, uninvited account (C) for access checks. Create fresh test documents and use synthetic data. Do not modify recovery fixtures, delete real accounts, restart production services or clear browser storage containing unsynchronized drafts. Wait for **Synced** before checking durable persistence.

Record each case ID, editor type, browser, deployment commit, actual result and PASS / FAIL / BLOCKED / NOT RUN. Repeat applicable sharing, collaboration, history and offline checks across all five editors. For offline testing, use Chrome DevTools → Network → Offline, then restore No throttling. A restored or duplicated tab is not a fresh independent chat session.

| Coverage | Core cases |
| --- | ---: |
| Landing page and navigation | 8 |
| Authentication | 16 |
| Dashboard and file management | 15 |
| Document editor | 18 |
| Quick Note | 7 |
| Code Workspace | 15 |
| Presentation | 14 |
| Spreadsheet | 16 |
| Real-time collaboration | 14 |
| Sharing and permissions | 9 |
| Temporary session chat | 11 |
| Offline editing and recovery | 7 |
| **Total** | **150** |

<details>
<summary><strong>Landing page and navigation — TC001–TC008</strong></summary>

| ID | Manual action | Expected result |
| --- | --- | --- |
| TC001 | Open the homepage | Page loads without application errors |
| TC002 | Check branding, logos and images | Assets display correctly |
| TC003 | Click Get Started | Authentication or workspace opens as appropriate |
| TC004 | Click Login | Login page opens |
| TC005 | Click Sign Up | Registration page opens |
| TC006 | Toggle light/dark theme | Interface updates consistently |
| TC007 | Open Privacy Policy and Terms | Both pages load |
| TC008 | Open homepage on a mobile viewport | Layout remains usable without unintended horizontal scrolling |

</details>

<details>
<summary><strong>Authentication — TC009–TC024</strong></summary>

| ID | Manual action | Expected result |
| --- | --- | --- |
| TC009 | Register with valid unused email and password | Account created |
| TC010 | Register with an existing email | Duplicate account rejected |
| TC011 | Enter an invalid email | Validation error |
| TC012 | Enter a password that violates the form requirements | Validation error |
| TC013 | Sign in with correct email/password | Workspace opens |
| TC014 | Sign in with incorrect password | Sign-in rejected |
| TC015 | Sign in with unregistered email | Safe authentication error |
| TC016 | Sign in with Google | Successful OAuth authentication |
| TC017 | Sign in with GitHub | Successful OAuth authentication |
| TC018 | Cancel Google/GitHub authorization | Recoverable return to authentication flow |
| TC019 | Sign in again with same OAuth account | Existing account opens without duplication |
| TC020 | Refresh while signed in | Valid session remains authenticated |
| TC021 | Close and reopen browser | Authentication follows configured session lifetime |
| TC022 | Sign out | Authenticated workspace closes |
| TC023 | Press Back after sign-out | Private workspace is not exposed |
| TC024 | Open /app in a fresh signed-out context | Authentication required |

</details>

<details>
<summary><strong>Dashboard and file management — TC025–TC039</strong></summary>

| ID | Manual action | Expected result |
| --- | --- | --- |
| TC025 | Create a Document | Correct editor opens |
| TC026 | Create a Quick Note | Correct editor opens |
| TC027 | Create a Code Workspace | Correct editor opens |
| TC028 | Create a Presentation | Correct editor opens |
| TC029 | Create a Spreadsheet | Correct editor opens |
| TC030 | Rename a test document | Name saved |
| TC031 | Search for a document name | Matching documents displayed |
| TC032 | Add document to favourites | Appears in favourites |
| TC033 | Remove favourite | Removed from favourites |
| TC034 | Create a workspace folder | Folder appears |
| TC035 | Move test document into workspace | Correct location retained |
| TC036 | Trash a disposable document | Document appears in Trash |
| TC037 | Restore the disposable document | Content and metadata restored |
| TC038 | Refresh dashboard | Document list and metadata retained |
| TC039 | Switch repeatedly between test documents | No content mixing or unintended changes |

</details>

<details>
<summary><strong>Document editor — TC040–TC057</strong></summary>

| ID | Manual action | Expected result |
| --- | --- | --- |
| TC040 | Type a paragraph | Text appears and persists after Synced |
| TC041 | Apply bold, italic and underline | Formatting applied and retained |
| TC042 | Change heading levels | Heading formatting displayed |
| TC043 | Create numbered and bulleted lists | Lists rendered correctly |
| TC044 | Create task list and check items | Completion state retained |
| TC045 | Change font size and alignment | Formatting applied |
| TC046 | Insert blockquote | Quote formatting applied |
| TC047 | Insert a small image | Image displayed and retained |
| TC048 | Insert supported video/audio | Media plays |
| TC049 | Attach a small file | Authorized user can access attachment |
| TC050 | Paste formatted text | Supported formatting retained |
| TC051 | Undo by toolbar and keyboard | Previous eligible edit reverted |
| TC052 | Redo by toolbar and keyboard | Eligible edit restored |
| TC053 | Split and join paragraphs | No unexpected loss or duplication |
| TC054 | Export Markdown and TXT | Readable expected content downloaded |
| TC055 | Export DOCX | Compatible viewer opens expected content |
| TC056 | Export PDF | Readable expected content and layout |
| TC057 | Toggle Focus mode | Layout updates and returns correctly |

</details>

<details>
<summary><strong>Quick Note — TC058–TC064</strong></summary>

| ID | Manual action | Expected result |
| --- | --- | --- |
| TC058 | Write several lines | Notes persist |
| TC059 | Apply rich-text formatting | Formatting retained |
| TC060 | Create checklist | Checked states retained |
| TC061 | Insert supported media | Media displays correctly |
| TC062 | Undo and redo edits | Eligible history works correctly |
| TC063 | Refresh after Synced | Notes remain |
| TC064 | Export Markdown, TXT, DOCX and PDF | Expected content available in downloaded files |

</details>

<details>
<summary><strong>Code Workspace — TC065–TC079</strong></summary>

| ID | Manual action | Expected result |
| --- | --- | --- |
| TC065 | Create a code file | File appears in explorer |
| TC066 | Create folder and multiple files | Hierarchy retained |
| TC067 | Write HTML, CSS and JavaScript | Syntax highlighting works |
| TC068 | Write Python | Highlighting and auto-indent work |
| TC069 | Switch between file tabs | Correct file contents displayed |
| TC070 | Rename file | Contents retained |
| TC071 | Change filename extension | Supported language highlighting updates |
| TC072 | Move file into another folder | File contents retained |
| TC073 | Delete disposable file | File disappears from explorer/export |
| TC074 | Upload individual supported files | Files imported |
| TC075 | Upload small project folder | Supported files and hierarchy imported |
| TC076 | Open SVG and supported media/PDF previews | Preview displays |
| TC077 | Undo and redo code changes | Eligible edits reverted/restored |
| TC078 | Export ZIP | Archive contains expected files and paths |
| TC079 | Refresh after Synced | Code and file structure retained |

</details>

<details>
<summary><strong>Presentation — TC080–TC093</strong></summary>

| ID | Manual action | Expected result |
| --- | --- | --- |
| TC080 | Add slides | New slides created |
| TC081 | Delete a disposable slide | Correct slide removed |
| TC082 | Reorder slides | Slide order retained |
| TC083 | Insert text box | Text editable |
| TC084 | Change text size and colour | Formatting applied |
| TC085 | Insert shapes | Shapes displayed |
| TC086 | Insert images, GIF and SVG | Supported assets displayed |
| TC087 | Move and resize elements | Geometry retained |
| TC088 | Change element layering | Stacking order updates |
| TC089 | Insert video/audio | Supported media plays in editor |
| TC090 | Enter Present mode | Slides display correctly |
| TC091 | Import a simple PPTX | Supported slides and elements imported |
| TC092 | Export PPTX | Opens with supported slide content |
| TC093 | Export PDF | Slides appear in correct order |

</details>

<details>
<summary><strong>Spreadsheet — TC094–TC109</strong></summary>

| ID | Manual action | Expected result |
| --- | --- | --- |
| TC094 | Enter text and numbers | Values retained |
| TC095 | Edit populated cell | Updated value displayed |
| TC096 | Copy and paste cell ranges | Correct values copied |
| TC097 | Apply cell and number formatting | Formatting applied |
| TC098 | Resize columns and change font size | Layout adjusts |
| TC099 | Insert/delete rows and columns | Data shifts correctly |
| TC100 | Create and rename worksheets | Names retained |
| TC101 | Switch worksheets | Correct sheet contents displayed |
| TC102 | Sort numeric values | Correct order |
| TC103 | Use fill functionality | Values or relative formulas filled correctly |
| TC104 | Enter formulas from the examples below | Expected calculated outputs |
| TC105 | Change input cell used in formula | Dependent result recalculates |
| TC106 | Import valid XLSX | Supported data and formulas imported |
| TC107 | Import corrupted XLSX | Error reported without losing existing sheet |
| TC108 | Export XLSX and CSV | Expected values available |
| TC109 | Refresh after Synced | Data and formulas retained |

</details>

<details>
<summary><strong>Real-time collaboration — TC110–TC123</strong></summary>

| ID | Manual action | Expected result |
| --- | --- | --- |
| TC110 | Owner invites B as Editor | Shared document accessible to B |
| TC111 | A types in shared document | B receives live edits |
| TC112 | B types in shared document | A receives live edits |
| TC113 | A and B type on same line | Both contributions retained |
| TC114 | A formats text while B types | Content and supported formatting converge |
| TC115 | Move cursors/select text | Supported peer indicators update |
| TC116 | Leave visible editor idle for 60 seconds | Presence becomes Away |
| TC117 | Return to editing | Active presence restored |
| TC118 | Open same document in two tabs | Tabs synchronize |
| TC119 | Switch to different document | No cross-document edits |
| TC120 | A undoes own eligible edit after B types | Unrelated B contribution remains |
| TC121 | A renames code file while B types inside it | Check that both changes survive; record any loss as a known-risk regression |
| TC122 | A and B edit different presentation slides | Both changes retained |
| TC123 | A and B edit different spreadsheet cells | Both values retained |

</details>

<details>
<summary><strong>Sharing and permissions — TC124–TC132</strong></summary>

| ID | Manual action | Expected result |
| --- | --- | --- |
| TC124 | Invite B as Viewer | B can open and read document |
| TC125 | Viewer attempts to type | Document cannot be changed |
| TC126 | Owner changes Viewer to Editor | Editing enabled without manual reload |
| TC127 | Owner changes Editor to Viewer while B is editing | Further document editing disabled without manual reload; accepted content retained |
| TC128 | Viewer attempts Undo/Redo | Document cannot be modified |
| TC129 | Collaborator attempts to change own role | Not permitted |
| TC130 | Owner removes B from document | Access revoked |
| TC131 | Removed collaborator refreshes | Access denied |
| TC132 | Uninvited C opens private document URL | Access denied |

</details>

<details>
<summary><strong>Temporary session chat — TC133–TC143</strong></summary>

| ID | Manual action | Expected result |
| --- | --- | --- |
| TC133 | A sends a message to B | Live delivery |
| TC134 | B replies | A receives reply |
| TC135 | Send @mention | Mention works |
| TC136 | Edit/delete own test message | Change reflected for relevant participants |
| TC137 | Receive message with chat panel closed | Unread indicator appears |
| TC138 | Refresh page with chat history | History retained in same browser session |
| TC139 | Switch documents and return | History remains scoped to correct document |
| TC140 | Disconnect then reconnect in same session | Cached history remains; eligible missed messages replay within relay limits |
| TC141 | Sign out and sign in again | Previous chat history cleared |
| TC142 | Close browser and start fresh without restoring tabs | Chat starts empty |
| TC143 | Open same document in fresh independent browser context | Old session history not replayed |

</details>

<details>
<summary><strong>Offline editing and recovery — TC144–TC150</strong></summary>

| ID | Manual action | Expected result |
| --- | --- | --- |
| TC144 | Disable network while editor is open | Offline or reconnecting status displayed |
| TC145 | Type in existing cached document offline | Local draft retained |
| TC146 | Refresh previously loaded document offline | Cached shell and available account draft recover |
| TC147 | Restore connectivity | Authorized pending edits synchronize |
| TC148 | A edits offline while B edits online | Accepted contributions merge |
| TC149 | Close and reopen after Synced | Durably saved content remains |
| TC150 | Revoke B access while B is offline, then reconnect B | Unauthorized pending writes are not accepted as saved |

</details>

<details>
<summary><strong>Extended verification — TC151–TC166</strong></summary>

| ID | Manual action | Expected result |
| --- | --- | --- |
| TC151 | Save snapshot, edit, then restore snapshot | Selected version restored in disposable document |
| TC152 | Refresh after snapshot restoration | Restored content retained |
| TC153 | Rename/edit/share document | Supported timeline events displayed |
| TC154 | Load older timeline entries | Pagination and documented retention respected |
| TC155 | Update supported profile fields | Changes retained |
| TC156 | Change avatar | Correct avatar displayed |
| TC157 | Change theme and refresh | Preference retained |
| TC158 | Sign out of A and sign in as B | A's private drafts and documents not exposed |
| TC159 | Open private attachment URL as uninvited C | Access denied |
| TC160 | Sign in, create and edit document on mobile | Touch interaction usable |
| TC161 | Open sharing and chat dialogs on mobile | Controls accessible |
| TC162 | Navigate via Tab and Enter | Core keyboard controls accessible |
| TC163 | Zoom browser to 200% | Core controls remain usable |
| TC164 | Open in Edge and Firefox | Core workflows function |
| TC165 | Enter incorrect deletion confirmation with disposable account | Deletion rejected |
| TC166 | Type DELETE with disposable account owning only disposable documents | Account and owned documents removed; sign-in state cleared |

</details>

**Warning:** Account deletion is destructive. Run TC165–TC166 only with a purpose-built disposable account and disposable owned documents. Previously downloaded copies and retained backups are outside live database deletion.

#### Spreadsheet formula examples (TC104–TC105)

The implementation is in [formula.ts](client/src/lib/sheet/formula.ts); the automated reference cases are in [formula.e2e.ts](client/test/formula.e2e.ts). Paste the sample values into A1:C5 and enter each formula in a separate unused cell.

| Product (A) | Price (B) | Quantity (C) |
| --- | ---: | ---: |
| Pen | 10 | 5 |
| Book | 50 | 3 |
| Bag | 500 | 2 |
| Pencil | 5 | 10 |

| Formula | Expected result |
| --- | --- |
| `=SUM(B2:B5)` | 565 |
| `=AVERAGE(B2:B5)` | 141.25 |
| `=MAX(B2:B5)` | 500 |
| `=MIN(B2:B5)` | 5 |
| `=COUNT(B2:B5)` | 4 |
| `=B2*C2` | 50 |
| `=IF(B3>20,"Yes","No")` | Yes |
| `=SUMIF(B2:B5,">20",B2:B5)` | 550 |
| `=VLOOKUP("Book",A2:C5,2,FALSE)` | 50 |
| `=ROUND(AVERAGE(B2:B5),1)` | 141.3 |
| `=SQRT(144)` | 12 |
| `=B2/0` | #DIV/0! |
| `=SQRT(-1)` | #NUM! |
| `=VLOOKUP("Missing",A2:C5,2,FALSE)` | #N/A |
| `=IFERROR(B2/0,"Invalid")` | Invalid |
| `=UPPER("coherence")` | COHERENCE |

Also verify relative/absolute references when copying or filling cells, circular references (expected `#CIRC!`), and cross-sheet references. Change B2 from 10 to 20: SUM becomes 575 and B2*C2 becomes 100. Restore B2 to 10 afterward. The formula engine has a bounded supported function set; this is not a claim of full Excel compatibility.

#### Verification scope and source references

- [Automated testing guide](docs/testing.md): test commands, isolated test databases, test harnesses and historical evidence.
- [Collaboration and offline behaviour](docs/collaboration.md): synchronization, presence, permissions, durability, anchored document history and recovery.
- [Authentication](docs/authentication.md) and [security](docs/security.md): session and authorization boundaries.
- [Role-switch browser tests](client/test/collaborator-roles-browser.ts) and [server sharing tests](server/test/document-sharing.test.ts).
- [Temporary chat browser tests](client/test/temporary-chat-browser.ts), [session storage tests](client/test/session-chat.test.ts) and [server relay tests](server/test/temporary-chat.test.ts).

Manual browser checks cannot prove that messages are not written to PostgreSQL, that every authorization boundary is enforced at protocol level, or that database transactions and hosted capacity meet production requirements. Those require targeted backend, storage or load verification. Record known limitations instead of marking unsupported behaviour as a pass. Do not sum historical automated assertion counts as unique current test cases.

---

## Deployment

Deploy the backend first. Use the controlled release guide for the Render
configuration, Vercel CSP artifact gate, staged upload, promotion and recovery.
[Deployment and recovery](docs/deployment.md)

---

## Known Limitations

- **Operator and Account Recovery**: Published operator identity, dedicated support and privacy contacts, legal review and self-service password reset are still open release considerations.
- **Account Deletion, Challenge & Session-Only Trade-off**: Profile's Danger Zone supports permanent self-service account deletion for email/password and OAuth users via exact `DELETE` confirmation and a two-minute, single-use, session-bound challenge (`POST /api/me/delete-account/challenge` followed by `POST /api/me/delete-account`). Because authorization is session-only (no separate password or provider re-authentication), anyone holding a valid session or unattended signed-in browser can initiate deletion; the challenge prevents replay of a prior confirmation rather than providing additional identity proof. Deletion removes the account, owned documents (including shared ones), uploaded media, snapshots, messages, memberships, and activity from the live database and clears the initiating browser's IndexedDB data, while offline copies on other devices, exports, service logs, hosting backups, and collaborator edits may remain.
- **Backend Rollback Restrictions**: Keep the backend compatible with the live schema, document formats and session handling. Preserve accepted edits, receipts and drafts during recovery. [Format-aware rollback](docs/deployment.md#format-aware-rollback)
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
- [Performance Envelope](docs/performance.md) · [Product Accuracy](docs/product-accuracy.md) · [Testing Guide](docs/testing.md)
- [Deployment and Recovery](docs/deployment.md) · [Structural Collaboration Design](docs/structural-collaboration-design.md)

---

## License

Copyright (c) 2026 Chandan Kumar Gupta and Adarsh Das. All rights reserved. Coherence is a college minor project; see [LICENSE](LICENSE) for full terms. No general permission is granted to copy, modify, redistribute, or commercially use original Coherence code without prior written authorization from the copyright holders, subject to applicable law and GitHub's terms. Bundled `Inter` and `Sora` web fonts remain under the SIL Open Font License 1.1 (`client/public/font-licenses/inter-OFL.txt` and `client/public/font-licenses/sora-OFL.txt`), and third-party dependencies retain their respective licenses.

---

## Project Team

Coherence is a college minor project developed by:

- [Chandan Kumar Gupta](https://github.com/cgupta21) (`@cgupta21`)
- [Adarsh Das](https://github.com/adarshdas13) (`@adarshdas13`)
