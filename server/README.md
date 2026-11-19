# Coherence server (Bun + PostgreSQL + Yjs)

```bash
cp .env.example .env && bun install && bun run dev   # http://localhost:4000
bun test
```

REST under `/api/*`, WebSocket sync at `/ws?doc=<id>` (authenticated by the HttpOnly session cookie, or an `Authorization: Bearer` header for scripts; a token in the URL is not accepted).

See [the collaboration audit](../docs/collaboration.md) for durability batching,
heartbeats, backpressure, workspace presence, ten-browser verification and
single-instance deployment requirements.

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

Chat mentions use the `mentions` column in `chat_messages` and the
`chat_mention_notifications` table, added automatically at startup. A chat
write and its notifications commit atomically; client IDs make send retries
idempotent. Edits notify newly mentioned members once per message and recipient.
Notifications for deleted messages, removed mentions, trashed documents, or
revoked memberships are excluded. Permanent document deletion cascades to chat
and its notifications.

`GET /api/docs/:id/chat/members` returns members' exact mention handles;
`GET /api/docs/:id/chat/messages/:mid` retrieves a mentioned message after
checking document access. The private inbox uses `/api/notifications` and
`/api/notifications/read`. Existing chat WebSocket events include mention IDs.
Usernames derive from member email prefixes, with unique suffixes on collision.
Discussion routes have been retired. Existing discussion tables and stored
comments in older databases remain intact; the migration does not drop them.

To apply it manually:

```bash
psql "$DATABASE_URL" -f db/schema.sql
```

Activity history uses `GET /api/docs/:id/activity?before=<activity-id>&limit=50`.
The endpoint returns `activity` with stable IDs and `hasMore`; its default page
size is 50 and its maximum is 100. The cursor is scoped to the document, and
pagination orders equal-time events by ID to avoid skipping or duplicating rows.
On each timeline read, calendar-day retention deletes previous-day activity for
that document except its three most recent older entries. Today's activity is
kept in full. The shared cutoff is midnight in India (UTC+05:30), independent
of server timezone, and the response includes its `dayStart` timestamp.
