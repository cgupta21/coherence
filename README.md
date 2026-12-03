# Coherence — real-time & offline-first collaborative workspace

Next.js client + Bun/PostgreSQL sync server. Documents are Yjs CRDTs. Edits update local state; an account-scoped IndexedDB binding retains drafts asynchronously when browser storage is available. WebSockets exchange authorized updates with the server. Local retention and server-acknowledged persistence are separate.

Inter/Sora typography uses committed, licensed local WOFF2 assets. Production builds
do not need Google Fonts retrieval after locked dependencies are installed. See
[font provenance, redistribution and build verification](docs/fonts.md); keep the
public font-license notices in deployment packages.

Concurrent typing uses character edits, including titles, presentation text and spreadsheet cells.
Spreadsheet inputs keep a CRDT draft until Enter/blur, so committing an older draft preserves
changes received while it was open. Legacy string fields upgrade automatically, including offline
caches. Cell values are still interpreted as formulas/numbers after the text merges.

The sync indicator waits for a server persistence acknowledgement; an open socket alone does not
mean edits are saved. Deploy the client and server together and reload existing browser tabs when
upgrading (the acknowledgement protocol and shared text field schema changed).
Run `cd client` then `npm run test:collab` for concurrent typing regressions and `npm run test:sync`
for real server reconnect tests, including an IndexedDB offline reload.

The database is **PostgreSQL**. The schema in `server/db/schema.sql` follows the project's ER
diagram: `users`, `documents`, `snapshots`, `activity`, `document_collaborators`
(collaborates_on) and `favorites`, plus supporting tables for workspaces, media, OAuth and chat.

## What you can create (sidebar → **New**)
| Kind | What it is |
|---|---|
| **Document / Quick note** | Rich text (Tiptap): bold, italic, underline, headings, lists, tasks, quotes, alignment. **Images, video, audio and any file** (PDF, ZIP, Word…) — upload, drag-and-drop or paste |
| **Code workspace** | Code with friends: file explorer, tabs, syntax highlighting for ~15 languages, auto-indent that follows each file's style, live cursors. **Editor only — nothing is ever executed.** Upload a project folder (button or drag-and-drop): source goes to the editor; pictures, SVG (editable + live preview), video, audio, PDFs and other files are kept and viewable. Download everything back as a ZIP |
| **Presentation** | Slides with text boxes, shapes, pictures (incl. GIF/SVG), **video and audio**; fonts, size, bold/italic/underline, colours, alignment, layering; Present mode; **import a .pptx**; export **.pptx** or PDF |
| **Spreadsheet** | Excel-style grid with ~60 formulas (SUM, IF, VLOOKUP, SUMIF…), multiple sheets, cell formatting, number formats, column resize, insert/delete rows & columns, sort, fill, copy/paste (also to/from Excel), live friends' cells; **import / export .xlsx**, export CSV |

All five kinds support authorized live sharing (Editor/Viewer), snapshots and Trash. Previously opened documents may be usable offline for their account; unopened documents and private media are not guaranteed offline.
Documents and quick notes have font size controls for selected text; Word and PDF exports keep those sizes.
Spreadsheets support cell font sizes with automatic row heights and Excel import/export. Code text size is a personal browser preference, available to viewers too. Slides already include a font size field.
All five kinds also include **Per-Document Chat** with live delivery, presence-based typing indicators, unread badges, offline send queue with auto-retry, and message editing & soft deletion.

**More room to write:** hide the document list with the ⟪ button, drag the divider to resize it (double-click resets), or press **Focus** to hide every panel at once (Chat remains accessible via the header button as an overlay drawer).

## Run it (two terminals)

There are two PostgreSQL modes. Both run the exact same schema and SQL.

**Option A - zero setup (embedded PostgreSQL, best for a quick look):** leave `DATABASE_URL` empty.
The server starts PGlite (PostgreSQL compiled to WebAssembly) and persists to `server/data/pglite`.

**Option B - a real PostgreSQL server (recommended):**

```bash
# create a free PostgreSQL database on Neon / Supabase (or install PostgreSQL locally), then in server/.env:
# DATABASE_URL=postgresql://user:password@host:5432/dbname
# PGSSL=true   # Neon/Supabase require TLS
```

```bash
# 1) server  (http://localhost:4000)
cd server
cp .env.example .env        # production: set JWT_SECRET (32+ random chars); dev: leave empty, one is generated. DATABASE_URL optional
bun install
bun run dev

# 2) client  (http://localhost:3000)
cd client
cp .env.example .env.local
bun install
bun run dev
```

Open http://localhost:3000, sign up, then open the same document in a **second browser/profile**
(sign up a second account and share via **Share → Invite**).

The schema is created automatically on the first server start. To inspect or apply it manually:

```bash
psql "$DATABASE_URL" -f server/db/schema.sql
```

## Code workspace tips
- **New → Code workspace**, then **Share** to invite friends. Everyone edits the same files with live cursors.
- Upload: the folder button (or drop a folder on the screen). `node_modules`, `.git`, build folders, binaries and files over 400 KB are skipped; max 400 files / 4 MB.
- Renaming a file while a friend is typing in it can lose their last keystrokes (rename = copy + delete).

## Presentation tips
- Double-click a box (or press Enter) to type. Drag to move, drag the white handles to resize, arrow keys nudge, Ctrl+D duplicates, Del removes, Ctrl+Z undoes.
- Fonts must be installed on the viewer's computer (Arial, Calibri, Georgia… are available on most). PowerPoint uses the same font names.
- Import keeps text boxes, simple shapes, pictures and solid backgrounds. Tables, charts, SmartArt, groups and gradients are skipped (you get a message).

## Document Chat & Real-Time Discussion
- **Universal:** Available in all 5 document kinds via the existing right panel **Chat** tab and collapsed-panel chat control.
- **Persistent & Decoupled:** Messages stored in PostgreSQL (`chat_messages`, `chat_reads`), independent from Yjs document snapshots (snapshot restore never wipes or rewinds chat).
- **Permissions:** Owner, editors, and viewers can read and send messages. Authors can edit their own messages; owners can delete any message. Removed collaborators lose chat access immediately.
- **REST Endpoints:**
  - `GET /api/docs/:id/chat?before=&after=&limit=50`: Paginated history and reconnect gap-fill.
  - `POST /api/docs/:id/chat`: Idempotent send with client-generated id. Text 1–2000 chars trimmed.
  - `PATCH /api/docs/:id/chat/:mid`: Author edit message.
  - `DELETE /api/docs/:id/chat/:mid`: Soft-delete message (author or doc owner).
  - `POST /api/docs/:id/chat/read`: Mark read up to current timestamp.
  - `GET /api/docs/:id/chat/unread`: Lightweight unread count.
- **Limits:** 20 messages / 10 s per user (HTTP 429).
- **Real-Time Delivery:** WebSocket message type 2 broadcasts new messages, edits, and deletes to all clients in the document room.
- **Typing Indicator:** Powered by awareness state (`typing: boolean`).
- **Mentions:** Type `@` to choose a document member in chat or message edits. Mentions are highlighted inside chat. The workspace has no separate mention notification bar or inbox.
- **Offline Reliability:** Offline sends are queued, displayed with state (sending/failed with Retry), and auto-sent when reconnected.

## Manual Acceptance Script (Walkthrough)
1. **Setup:** Open two browser windows with two accounts (User A = Owner, User B = Collaborator/Viewer) on the same shared document.
2. **Real-Time Exchange:** User A sends a message in Chat → User B receives it over the live connection; latency depends on the network and workload.
3. **Offline Queue & Reconnect:** User B clicks **Go offline**, types and sends a message → message shows as *Failed to send* with a **Retry** button and offline warning banner. User B clicks **Go online** → message is delivered once, verified by User A.
4. **Access Revocation:** User A removes User B from **Share** → User B's live sync and chat WebSocket close immediately (4403), and further chat REST requests return 403/404.
5. **Editing & Deletion:** User A edits an existing message → "(edited)" indicator updates live for everyone. User A deletes a message → soft-deleted indicator ("This message was deleted") is shown.
6. **Persistence & Unread:** Refresh the page → history, deleted state, and unread counts are properly restored.
7. **Mention:** User A types `@` in the existing Chat tab and chooses User B. Send the message → the mention appears highlighted in the conversation for both users.

## Demo script for your guide
1. Both users edit the same document → text appears live; presence shows in the right panel.
2. User B clicks **Go offline** (right panel) and keeps typing → status: *Offline — changes saved locally*.
3. User A keeps typing meanwhile. User B clicks **Go online** → *Syncing… → Synced*, both edits are merged.
4. Both go offline, edit the same sentence, reconnect → CRDT merges, no "last write wins".
5. **History → Create** a snapshot, edit, then **Restore** (owner only).
6. Delete a doc → **Trash** → Restore / Delete forever. **Export** → PDF, DOCX, Markdown, TXT.

## PWA / real offline reload
Service workers only register in production builds:
```bash
cd client && bun run build && bun run start
```
Visit once online, then DevTools → Network → *Offline* and reload: the app shell and your cached
documents still open. (Chrome offers "Install app".)

## Authentication — Google OAuth & GitHub OAuth
Coherence supports local password authentication as well as unified **Google OAuth 2.0** and **GitHub OAuth**:
- **Unified Account Linking:** Users signing in via Google or GitHub with the same verified email automatically link to the same workspace profile.
- **Secure Sessions:** Uses HttpOnly, SameSite=Lax session cookies with HMAC-signed CSRF state verification on OAuth callbacks.
- **Fallback Compatibility:** The server supports Authorization Bearer credentials for API clients. The browser uses HttpOnly cookies; its retained offline profile is not a credential.

### Setting Up Google OAuth 2.0
1. Open the [Google Cloud Console](https://console.cloud.google.com/).
2. Create or select a project, then navigate to **APIs & Services > Credentials**.
3. Configure the OAuth Consent Screen (External, user support email, scopes: `.../auth/userinfo.email`, `.../auth/userinfo.profile`, `openid`).
4. Click **Create Credentials > OAuth client ID** (Application type: *Web application*).
5. Set **Authorized redirect URIs** to:
   ```
   http://localhost:4000/api/auth/google/callback
   ```
6. Copy the Client ID and Client Secret into `server/.env`:
   ```bash
   GOOGLE_CLIENT_ID="your-client-id.apps.googleusercontent.com"
   GOOGLE_CLIENT_SECRET="your-client-secret"
   GOOGLE_CALLBACK_URL="http://localhost:4000/api/auth/google/callback"
   ```

### Setting Up GitHub OAuth
1. Go to GitHub **Settings > Developer Settings > OAuth Apps**.
2. Click **New OAuth App**.
3. Set **Homepage URL** to `http://localhost:3000`.
4. Set **Authorization callback URL** to:
   ```
   http://localhost:4000/api/auth/github/callback
   ```
5. Click **Register application**, generate a client secret, and set in `server/.env`:
   ```bash
   GITHUB_CLIENT_ID="your-github-client-id"
   GITHUB_CLIENT_SECRET="your-github-client-secret"
   GITHUB_CALLBACK_URL="http://localhost:4000/api/auth/github/callback"
   ```

## Free deployment (no Docker needed)

Coherence needs no Docker. Deploy as three pieces:
1. **PostgreSQL** - a free hosted database (Neon or Supabase). Set `DATABASE_URL` and `PGSSL=true` on the server.
2. **Server** (`server/`, Bun) - a free web-service host that supports WebSockets and a Bun/Node runtime, e.g. Render. Build: `bun install`, start: `bun src/index.ts`. Run exactly ONE instance.
3. **Client** (`client/`, Next.js) - Vercel. Set `API_PROXY_TARGET` to the server's public URL (e.g. `https://coherence-server.onrender.com`) to proxy `/api/*` same-origin, and set `NEXT_PUBLIC_WS_URL` to `wss://coherence-server.onrender.com/ws`.

Server env on deploy: `NODE_ENV=production`, `JWT_SECRET`, `CLIENT_ORIGIN=https://coherence-dev.vercel.app`, `APP_URL=https://coherence-dev.vercel.app`, `API_URL=https://coherence-server.onrender.com`, `DATABASE_URL`, `PGSSL=true`, `COOKIE_SAMESITE_NONE=false` (first-party session cookie via Next.js proxy), and `TRUSTED_PROXIES=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`. Register Google/GitHub OAuth callback URLs on the client domain: `https://coherence-dev.vercel.app/api/auth/google/callback` and `https://coherence-dev.vercel.app/api/auth/github/callback`.

**Proxy IP Debugging**: If requests arrive through a proxy rewrite and you want to verify real client IP extraction, temporarily set `DEBUG_CLIENT_IP=true` on Render. The server will log the direct `peerIp` and incoming `X-Forwarded-For` hops for the first 10 requests to help identify proxy addresses to add to `TRUSTED_PROXIES`. Turn it off (`DEBUG_CLIENT_IP=false`) once verified.

## Database schema (ER diagram)

The server creates and migrates these tables automatically from `server/db/schema.sql`:

| Table | ER relationship | Key columns |
|---|---|---|
| `users` | User entity | `id`, `name`, `email`, `avatar`, `provider`, `created_at` |
| `documents` | Document entity; `owns` User→Document | `id`, `owner_id`, `title`, `created_at`, `updated_at`, `deleted_at`, CRDT `document_state` |
| `document_collaborators` | `collaborates_on` (M:N, role, created_at) | `doc_id`, `user_id`, `role`, `created_at` |
| `favorites` | `favorites` (M:N) | `user_id`, `doc_id`, `created_at` |
| `snapshots` | `has_snapshot`; `creates` User→Snapshot | `id`, `doc_id`, `name`, `document_state`, `created_at` |
| `activity` | `performs` User→Activity; `logs` Activity→Document | `id`, `doc_id`, `user_id`, `action`, `created_at` |

`shared_with_me` is exposed as a PostgreSQL view derived from `document_collaborators`, exactly as
the ER notes describe. Soft-delete (`documents.deleted_at`) powers Trash/Restore, and permanent
delete cascades to collaborators, favorites, snapshots, media, activity and chat.

## Deployment model: ONE server instance (read before deploying)

Coherence runs as **a single backend process per database**. This is deliberate, not an omission: the following state lives in that process's memory and is **not** shared between processes:

| State | Where | If two instances ran |
|---|---|---|
| Live collaboration rooms (Yjs) | `server/src/sync.ts` | people connected to different instances would never see each other's edits |
| Rate limits | `server/src/api.ts` | each instance counts separately (limits multiply) |
| OAuth one-time state | `server/src/auth.ts` | a callback could be replayed on the other instance |
| WebSocket auth tickets | `server/src/ticket.ts` | ticket issued on one instance would not be found on another |
| Upload memory budget | `server/src/api.ts` | budgets are per process |

The server **allows only one active instance** against the same database (PostgreSQL session advisory lock; for the embedded database a PID lock file). This guard cannot be turned off in production (`SINGLE_INSTANCE_LOCK=off` is for development/tests only). Run **one replica** (e.g. `replicas: 1`, one VM/dyno/container) and scale it *vertically*. Horizontal scaling would need a shared Yjs update bus, shared rate limiting and shared OAuth-state storage; none of that is implemented.

**Render deployments:** Render starts a replacement before stopping the old instance, even with one replica. Two versions of this server with the same automatically supplied `RENDER_SERVICE_ID` cooperate using PostgreSQL `LISTEN`/`NOTIFY`: the old instance rejects new application requests, closes editor sockets with restart code `1012`, finishes accepted requests, saves document edits, and releases its lock. The replacement waits up to 90 seconds for ownership before initializing its database and opening its HTTP listener. The retired instance keeps only `/health` liveness until Render switches traffic and sends `SIGTERM`, avoiding an automatic restart of the old deployment. Application requests can briefly return `503` with `Retry-After: 2` during the transition; this is not a zero-downtime application deployment. Configure Render's health check path as `/health`.

**Installing this update for the first time:** an older running server cannot receive the handover request or publish its service identity. After pushing this version, stop/suspend the old backend once and start the updated commit. Confirm the resumed deployment uses the new commit. Subsequent replacements for the same service can hand over automatically. A server belonging to another Render service, or a server without this service identity, still blocks startup. If the replacement fails after handover, restart the service with a known working version; the retired instance exits after 15 minutes if Render has not stopped it.

The advisory lock and notification listener require a **direct PostgreSQL connection or session-mode pool**, separate from the normal query pool. Neon `-pooler` URLs in `DATABASE_URL` automatically use the matching direct Neon endpoint for this session. For another provider with transaction pooling, set `PG_SESSION_URL` to a direct/session-mode URL for **the same database**. Do not use a transaction-mode pool for the lock. Loss of the lock session stops the active server immediately rather than letting it continue writing without ownership.

Persistence inside the one instance is safe: saves per document are serialised so an older snapshot can never overwrite a newer one, failed writes are retried and kept in memory, and shutdown reports documents it could not save.

### Upload quota guarantees (PostgreSQL vs the embedded PGlite)
Each document has a `media_bytes` counter. An upload reserves quota and stores the file in **one SQL statement** (`UPDATE documents SET media_bytes = media_bytes + n WHERE media_bytes + n <= quota` feeding `INSERT INTO media`). PostgreSQL row-locks the document, so concurrent uploads — even from independent connections or processes — are serialised by the database and cannot exceed the quota; if the insert fails, the whole statement rolls back and no quota is consumed.
- **PostgreSQL (`DATABASE_URL`)**: the guarantee holds across any number of connections and processes (verified by tests with two independent server processes and two connection pools on a real PostgreSQL 16).
- **Embedded PGlite (no `DATABASE_URL`)**: the same SQL is used, but PGlite is a single-connection, single-process database, so statements simply run one at a time. The guarantee holds; "multiple instances" is not possible there (the lock file prevents it).
- Migration: existing databases get the `media_bytes` column and a back-fill automatically on the next start (`db/schema.sql` is idempotent and also repairs counter drift). No manual step.
- Memory: each upload reserves memory (2x file size when the length is declared, 3x when streamed without a length) until it is fully written, bounded by `MAX_INFLIGHT_UPLOAD_MB`; excess uploads get `503`, never an out-of-memory crash.

## Tests
```bash
cd server && bun test            # REST, permissions, sync, OAuth, snapshots, trash, media, quotas, limits
# real-PostgreSQL concurrency/lock/migration tests (skipped with a notice if PG_TEST_URL is not set):
cd server && PG_TEST_URL=postgresql://user:pw@localhost:5432/postgres bun test test/postgres.test.ts
cd client && npm run test:sync   # browser SyncProvider vs real server (needs bun on PATH)
cd client && npm run test:logic  # code-workspace helpers, .pptx/.xlsx round trips, formulas, slide rendering
cd client && npm run test:dom    # drives every editor's real UI (jsdom): buttons, keys, uploads, exports
```

## Architecture
- `client/src/lib/sync/SyncProvider.ts` – WebSocket + awareness + chat events + reconnect/backoff, status `offline|connecting|syncing|synced`
- `client/src/lib/sync/useCollabDoc.ts` – Y.Doc + y-indexeddb + provider per open document, presence & typing indicators
- `client/src/components/workspace/ChatPanel.tsx` – Reusable document chat panel (history, live delivery, typing, edit/delete, linkify)
- `client/src/components/workspace/RichEditor.tsx` – Tiptap rich-text editor bound to the shared Yjs document
- `client/src/components/workspace/CodeWorkspace.tsx` – Code workspace with multi-file explorer and CodeMirror editor
- `server/src/sync.ts` – rooms, y-protocols sync, chat broadcast (type 2), viewers are read-only **on the server**, debounced persistence
- `server/src/api.ts` – auth (JWT + session cookies), OAuth callbacks (Google & GitHub), chat REST, sharing, snapshots
- `server/src/instanceLock.ts` – single-instance guard (see Deployment model)
- `server/src/db.ts` – PostgreSQL adapter (node-postgres when `DATABASE_URL` is set, embedded PGlite otherwise); runs `server/db/schema.sql` on startup

## Known limits (be upfront about these)
- Google/GitHub OAuth require valid OAuth client credentials in `server/.env` to complete live sign-in; local email+password sign-in is always available without external credentials.
- Documents created before the Tiptap switch are converted to plain paragraphs (their Markdown symbols stay as typed).
- Local data is **not encrypted**. No end-to-end encryption is implemented.
- Comments/annotations are not implemented.
- Slides are always 16:9; text formatting applies to a whole box (not per word). Video/audio on slides play in the slideshow but cannot be embedded in an exported .pptx (pictures can).
- Uploaded files live on the server (limit 25 MB each, 250 MB per document; change with `MAX_MEDIA_MB` / `MAX_DOC_MEDIA_MB` in `server/.env`; invalid values stop the server at startup). Media is loaded with your HttpOnly session cookie — no token appears in any URL. Pictures need a connection to *view* unless the browser cached them.
- **Offline sign-in is a convenience, not authentication.** After a restart with no server, the app shows your last signed-in profile and the documents cached on this device, marked "Offline". Nothing is sent to the server until it has validated your real session cookie; the stored profile (id, name, email) is never a credential. If the session turned out to be expired, the open editor keeps account-specific drafts pending and requires explicit sign-in before remote synchronization. Logging out while offline ends the local session immediately and finishes the server-side logout when the server is reachable.
- The automated UI tests run in a simulated browser (jsdom). They cannot judge how things *look* (spacing, colours, overlap) or check real mouse dragging on screen — look through each screen yourself.
- Spreadsheet: up to 2000 rows × 100 columns; formulas that refer to a sheet from another sheet are not rewritten when you insert rows/columns there; charts, merged cells and frozen panes are not available.
- Star / workspace / trash / share actions need a connection; edits and new documents work offline.

## Product status and verified limits

Coherence is an independently developed web application. No registered company, dedicated support/privacy contact, downloadable desktop client or compliance certification is asserted. Verified operator identity, contacts, deployment/retention details and professional legal review remain owner actions. See [product accuracy](docs/product-accuracy.md) and [measured performance limits](docs/performance.md). Neither unlimited collaboration/document sizes nor zero data loss is guaranteed. Keep exports and browser drafts through recovery.
