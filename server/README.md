# Coherence server (Bun + PostgreSQL + Yjs)

```bash
cp .env.example .env && bun install && bun run dev   # http://localhost:4000
bun test
```

REST under `/api/*`, WebSocket sync at `/ws?doc=<id>` (authenticated by the HttpOnly session cookie, or an `Authorization: Bearer` header for scripts; a token in the URL is not accepted).

## Database

PostgreSQL only. Set `DATABASE_URL` in `.env` for a real server:

```bash
DATABASE_URL=postgresql://coherence:coherence@localhost:5432/coherence
```

or leave it empty to run the embedded PostgreSQL (PGlite) stored in `./data/pglite`.

The schema in `db/schema.sql` is applied automatically at startup. It follows the project ER
diagram (`users`, `documents`, `snapshots`, `activity`, `document_collaborators`, `favorites`)
and includes the supporting `workspaces`, `media`, `oauth_accounts`, `chat_messages` and
`chat_reads` tables.

To apply it manually:

```bash
psql "$DATABASE_URL" -f db/schema.sql
```
