-- =====================================================================
--  Coherence - PostgreSQL schema
--  Aligned with the project ER diagram:
--    users, documents, snapshots, activity,
--    document_collaborators (collaborates_on), favorites,
--    plus supporting tables for workspaces, media, OAuth and chat.
--  All *_at columns store Unix epoch milliseconds (BIGINT) so the
--  browser receives plain numbers, exactly as the API expects.
-- =====================================================================

CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  email          TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL DEFAULT '',
  avatar         TEXT,
  provider       TEXT NOT NULL DEFAULT 'local',
  bio            TEXT NOT NULL DEFAULT '',
  organization   TEXT NOT NULL DEFAULT '',
  location       TEXT NOT NULL DEFAULT '',
  created_at     BIGINT NOT NULL,
  token_version  INTEGER NOT NULL DEFAULT 0
);

-- Profile pictures are independent of documents; one uploaded picture per user.
CREATE TABLE IF NOT EXISTS user_avatars (
  user_id  TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mime     TEXT NOT NULL,
  data     BYTEA NOT NULL,
  revision TEXT NOT NULL
);

-- Workspaces are folders in the sidebar (not part of the core ER diagram).
CREATE TABLE IF NOT EXISTS workspaces (
  id         TEXT PRIMARY KEY,
  owner_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  color      TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

-- documents -----------------------------------------------------------------
-- The ER attributes are id, title, created_at, updated_at and deleted_at.
-- Collaborators (document_collaborators) is the M:N relationship.
CREATE TABLE IF NOT EXISTS documents (
  id              TEXT PRIMARY KEY,
  owner_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title           TEXT NOT NULL DEFAULT 'Untitled Document',
  category        TEXT NOT NULL DEFAULT 'doc'
                    CHECK (category IN ('doc', 'note', 'code', 'slides', 'sheet')),
  workspace       TEXT NOT NULL DEFAULT '',
  tags            TEXT NOT NULL DEFAULT '[]',
  cover_image     TEXT,
  -- Yjs CRDT state (Binary). The column is called document_state to match
  -- the "document_state" attribute used for snapshots in the ER diagram.
  document_state  BYTEA,
  content_text    TEXT NOT NULL DEFAULT '',
  word_count      INTEGER NOT NULL DEFAULT 0,
  created_at      BIGINT NOT NULL,
  updated_at      BIGINT NOT NULL,
  deleted_at      BIGINT
);
CREATE INDEX IF NOT EXISTS idx_documents_owner   ON documents(owner_id);
CREATE INDEX IF NOT EXISTS idx_documents_updated ON documents(updated_at DESC);

-- document_collaborators (collaborates_on: M:N with attribute role) --------
CREATE TABLE IF NOT EXISTS document_collaborators (
  doc_id     TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
  created_at BIGINT NOT NULL,
  PRIMARY KEY (doc_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_collaborators_user ON document_collaborators(user_id);

-- favorites (M:N between users and documents) -------------------------------
CREATE TABLE IF NOT EXISTS favorites (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  doc_id     TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, doc_id)
);
CREATE INDEX IF NOT EXISTS idx_favorites_doc ON favorites(doc_id);

-- snapshots (version history) ----------------------------------------------
CREATE TABLE IF NOT EXISTS snapshots (
  id              TEXT PRIMARY KEY,
  doc_id          TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  title           TEXT NOT NULL,
  text            TEXT NOT NULL,
  document_state  BYTEA,
  created_by      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at      BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_snapshots_doc ON snapshots(doc_id, created_at DESC);

-- media (images, video, audio, PDF and any uploaded file) -------------------
CREATE TABLE IF NOT EXISTS media (
  id         TEXT PRIMARY KEY,
  doc_id     TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  data       BYTEA NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_doc ON media(doc_id);

-- activity (performs: user -> activity; logs: activity -> document) --------
CREATE TABLE IF NOT EXISTS activity (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_id     TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
  action     TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_doc ON activity(doc_id, created_at DESC);

-- per-document chat (all five document kinds) -------------------------------
CREATE TABLE IF NOT EXISTS chat_messages (
  id         TEXT PRIMARY KEY,
  doc_id     TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  edited_at  BIGINT,
  deleted_at BIGINT
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_doc_created
  ON chat_messages(doc_id, created_at, id);

CREATE TABLE IF NOT EXISTS chat_reads (
  doc_id       TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at BIGINT NOT NULL,
  PRIMARY KEY (doc_id, user_id)
);

-- Text discussions and mention inbox. Anchors are Yjs relative positions, so
-- comments follow their original text as collaborators edit the document.
CREATE TABLE IF NOT EXISTS discussion_threads (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  quote TEXT NOT NULL DEFAULT '',
  anchor JSONB,
  created_at BIGINT NOT NULL,
  resolved_at BIGINT,
  resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_discussions_doc ON discussion_threads(doc_id, created_at DESC, id);
CREATE TABLE IF NOT EXISTS discussion_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES discussion_threads(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  mentions JSONB NOT NULL DEFAULT '[]',
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_discussion_messages_thread ON discussion_messages(thread_id, created_at, id);
CREATE TABLE IF NOT EXISTS mention_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES discussion_threads(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES discussion_messages(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  read_at BIGINT
);
CREATE INDEX IF NOT EXISTS idx_mentions_user ON mention_notifications(user_id, created_at DESC);

-- OAuth account links --------------------------------------------------------
CREATE TABLE IF NOT EXISTS oauth_accounts (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider         TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  email            TEXT NOT NULL,
  created_at       BIGINT NOT NULL,
  UNIQUE (provider, provider_user_id)
);
CREATE INDEX IF NOT EXISTS idx_oauth_accounts_user  ON oauth_accounts(user_id);
CREATE INDEX IF NOT EXISTS idx_oauth_accounts_email ON oauth_accounts(email);

-- "shared_with_me" is a view derived from document_collaborators
-- (see the note on the ER diagram).
CREATE OR REPLACE VIEW shared_with_me AS
SELECT dc.user_id AS shared_with_user_id,
       dc.role    AS shared_role,
       d.*
FROM document_collaborators dc
JOIN documents d ON d.id = dc.doc_id
WHERE d.deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- Safety migrations for databases created by an earlier version of Coherence
-- (SQLite-era column names are handled by the application; these simply make
-- repeated deploys of this PostgreSQL schema idempotent).
-- ---------------------------------------------------------------------------
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'local';
ALTER TABLE documents ADD COLUMN IF NOT EXISTS document_state BYTEA;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS content_text TEXT NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN IF NOT EXISTS word_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE snapshots ADD COLUMN IF NOT EXISTS document_state BYTEA;
ALTER TABLE activity ADD COLUMN IF NOT EXISTS action TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;

-- Per-document media quota counter. Uploads reserve quota with ONE atomic statement
-- (UPDATE documents SET media_bytes = media_bytes + n WHERE ... <= quota, then INSERT INTO media) so
-- the database itself serialises concurrent uploads - across processes and server instances.
-- INVARIANT: media_bytes = SUM(media.size) for the document. Media rows are only inserted by that
-- statement and removed by ON DELETE CASCADE with their document; any future code that deletes a
-- media row must decrement the counter in the same transaction.
ALTER TABLE documents ADD COLUMN IF NOT EXISTS media_bytes BIGINT NOT NULL DEFAULT 0;
-- Reconcile (idempotent): fills the counter for databases created before it existed and repairs drift.
UPDATE documents d
   SET media_bytes = m.total
  FROM (SELECT doc_id, COALESCE(SUM(size), 0)::bigint AS total FROM media GROUP BY doc_id) m
 WHERE d.id = m.doc_id AND d.media_bytes <> m.total;
