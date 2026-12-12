import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { db, now, uid, type Queryable } from "./db";
import type { Role } from "./auth";
import { sessionFresh, type Session } from "./session";
import { COMMAND_DOCUMENT_FORMAT, LEGACY_DOCUMENT_FORMAT, LEGACY_MARKDOWN_FORMAT } from "./documentFormat";
import { experimentalAuthorityEnabled, experimentalMigrationEnabled } from "./authorityPreview";
import { onCommandEvent, publishCommandEvent, type CommandEvent } from "./commandEvents";
import { guardEnabled } from "./instanceLock";
import { legacyCheckpoint } from "./legacyCheckpoint";
import { evictAuthorityReplay, loadAuthorityCompiler } from "./authorityCompiler";

type Query = Parameters<Parameters<Queryable["transaction"]>[0]>[0];
export type IssuedSession = Session & { credentialBinding: string };
type Fence = { format: typeof COMMAND_DOCUMENT_FORMAT; generation: string; revision: number; digest: string };
type EditorEdit = { kind: "steps"; steps: unknown[] } | { kind: "undo" | "redo" };
type OfflineCommand = { kind: "offline"; ordinal: number; parent: string | null; edit: EditorEdit };
type Command = EditorEdit | { kind: "intent"; steps: unknown[] } | OfflineCommand;
type Entry = { actor: number; revision: number; action: unknown };
type StoredEntry = Omit<Entry, "action"> & { action: string };
type Journal = { entries: Entry[]; rows: StoredEntry[]; bytes: number };
type StoredDocument = { owner_id: string; category: string; deleted_at: number | null; content_format: string; document_state: Uint8Array | null };
type Head = { generation: string; revision: number; digest: string; base_digest: string; base_state: Uint8Array };
type VerifiedHead = { head: Head; update: Uint8Array; encoded?: string; journal?: Journal };
type Writer = { user_id: string; token_version: number; binding: string; generation: string; actor: number;
  acknowledged_revision: number | null; acknowledged_digest: string | null };
type SealReason = "capacity" | "owner" | "restore" | "trash";
type Result = { rejection: string; conflict?: boolean; offlineAuthored?: boolean; historyEmpty?: boolean } | {
  update: Uint8Array; delta: Uint8Array; journal: unknown; replayMs: number; text: string; wordCount: number; references: string[];
};
type Compiler = { validateAnchoredCheckpoint(update: Uint8Array): boolean;
  commandHistoryEligibility(actions: string[]): { undo: boolean; redo: boolean }; admitAnchoredCommand(input: {
  generation: string; base: Uint8Array; entries: Entry[]; headDigest: string; next: Entry;
  author?: { revision: number; digest: string };
  offlineHistory?: OfflineCommand[];
  cacheId?: string;
}): Result; openAnchoredPresence(update: Uint8Array): PresenceView };
type PresenceView = { advance(delta: Uint8Array): void; resolve(point: { source: string; cut: unknown }): boolean; close(): void };

export const AUTHORITY_REQUEST_BYTES = 64 * 1024;
const CHECKPOINT_BYTES = 1024 * 1024;
const ARCHIVE_BYTES = 8 * 1024 * 1024;
const ENTRY_RETAINED_OVERHEAD = 128;
const AUTHORSHIP_RETAINED_OVERHEAD = 384;
const RECEIPT_RETAINED_OVERHEAD = 384;
const COMMANDS_PER_GENERATION = 128;
const MAX_ACTIVE_WRITERS = 64;
const OFFLINE_DEPTH = 32;
const MAX_COMMAND_JSON_DEPTH = 128;
const key = /^[a-zA-Z0-9_-]{1,64}$/;
const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const fence = (value: Pick<Head, "generation" | "revision" | "digest">): Fence => ({
  format: COMMAND_DOCUMENT_FORMAT, generation: value.generation, revision: value.revision, digest: value.digest,
});

export class CommandAuthorityError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfterMs?: number) { super(message); }
}
function fail(status: number, code: string, message: string): never {
  throw new CommandAuthorityError(status, code, message);
}

function object(value: unknown, fields: readonly string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(400, "invalid-command", "Expected a command object");
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(field => !fields.includes(field))) fail(400, "invalid-command", "Unexpected command field");
  return record;
}

function id(value: unknown) {
  if (typeof value !== "string" || !key.test(value)) fail(400, "invalid-command", "Invalid command identifier");
  return value;
}

function readFence(value: unknown): Fence {
  const record = object(value, ["format", "generation", "revision", "digest"]);
  if (record.format !== COMMAND_DOCUMENT_FORMAT || typeof record.revision !== "number" ||
      !Number.isSafeInteger(record.revision) || record.revision < 0 ||
      typeof record.digest !== "string" || !/^[0-9a-f]{64}$/.test(record.digest)) {
    fail(400, "invalid-fence", "Expected a format, generation, revision and checkpoint digest");
  }
  return { format: record.format, generation: id(record.generation), revision: record.revision, digest: record.digest };
}

function parseCommand(value: unknown): Command {
  const record = object(value, ["kind", "steps", "ordinal", "parent", "edit"]);
  if (record.kind === "offline") {
    object(value, ["kind", "ordinal", "parent", "edit"]);
    if (typeof record.ordinal !== "number" || !Number.isInteger(record.ordinal) || record.ordinal < 1 || record.ordinal >= 4096) {
      fail(400, "invalid-command", "Invalid offline ordinal");
    }
    const edit = readStepCommand(record.edit);
    return { kind: "offline", ordinal: record.ordinal, parent: record.parent === null ? null : id(record.parent), edit };
  }
  const direct = object(value, ["kind", "steps"]);
  if (direct.kind === "intent" && Array.isArray(direct.steps) && direct.steps.length && direct.steps.length <= 32) {
    return { kind: "intent", steps: direct.steps };
  }
  return readStepCommand(value);
}

function readStepCommand(value: unknown): EditorEdit {
  const record = object(value, ["kind", "steps"]);
  if (record.kind === "steps" && Array.isArray(record.steps) && record.steps.length && record.steps.length <= 32) {
    return { kind: record.kind, steps: record.steps };
  }
  if ((record.kind === "undo" || record.kind === "redo") && !Object.hasOwn(record, "steps")) return { kind: record.kind };
  fail(400, "invalid-command", "Expected one bounded step batch, undo or redo");
}

function checkCommandDepth(value: unknown, depth = 0) {
  if (depth > MAX_COMMAND_JSON_DEPTH) fail(400, "invalid-command", "Command nesting exceeds the supported depth");
  if (value && typeof value === "object") {
    for (const child of Array.isArray(value) ? value : Object.values(value)) checkCommandDepth(child, depth + 1);
  }
}

const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) =>
  item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : item);

function requireHead(head: Head, supplied: Fence) {
  if (head.generation !== supplied.generation) fail(409, "generation-mismatch", "The generation is closed. Retain the command for recovery.");
  if (head.revision !== supplied.revision || head.digest !== supplied.digest) {
    fail(409, "stale-revision", "The checkpoint has changed. Review the command against the new checkpoint.");
  }
}

function requireFresh(session: IssuedSession) {
  if (!sessionFresh(session)) fail(401, "session-ended", "Please sign in again");
}

async function scoped(query: Query, docId: string, session: IssuedSession, write: boolean, allowTrash = false, includeState = true) {
  // Token rotation, account deletion and membership changes either precede
  // admission or wait for the locks held by this transaction.
  const [account] = await query<{ token_version: number }>("SELECT token_version FROM users WHERE id = $1 FOR SHARE", [session.userId]);
  if (!account || account.token_version !== session.tokenVersion) fail(401, "session-ended", "Please sign in again");
  requireFresh(session);
  const [document] = await query<StoredDocument>(`SELECT owner_id, category, deleted_at, content_format,
    ${includeState ? "document_state" : "NULL AS document_state"}
    FROM documents WHERE id = $1 ${write ? "FOR UPDATE" : "FOR SHARE"}`, [docId]);
  if (!document || (!allowTrash && document.deleted_at !== null)) fail(404, "document-not-found", "Document not found");
  let role: Role | null = document.owner_id === session.userId ? "owner" : null;
  if (!role) {
    const [membership] = await query<{ role: Role }>(
      "SELECT role FROM document_collaborators WHERE doc_id = $1 AND user_id = $2 FOR SHARE", [docId, session.userId]);
    role = membership?.role ?? null;
  }
  if (!role) fail(404, "document-not-found", "Document not found");
  if (write && role === "viewer") fail(403, "read-only", "This document is read-only");
  requireFresh(session);
  return { document, role };
}

async function storedHead(query: Query, docId: string, document: StoredDocument) {
  const [head] = await query<Head>("SELECT generation, revision, digest, base_digest, base_state FROM document_command_heads WHERE doc_id = $1", [docId]);
  if (!head || !document.document_state || document.document_state.length > CHECKPOINT_BYTES ||
      head.base_state.length > CHECKPOINT_BYTES || sha(document.document_state) !== head.digest || sha(head.base_state) !== head.base_digest) {
    fail(409, "checkpoint-integrity", "The stored command checkpoint failed validation");
  }
  return { head, update: document.document_state };
}

const verifiedHeads = new Map<string, VerifiedHead>();
const headStats = { headReads: 0, liveHits: 0, baseHits: 0, journalReads: 0, journalHits: 0 };
const headBytes = ({ update, head, journal }: VerifiedHead) => 3 * update.length + head.base_state.length + 2 * (journal?.bytes ?? 0);

export function clearVerifiedHeads(docId?: string) {
  if (docId === undefined) verifiedHeads.clear();
  else verifiedHeads.delete(docId);
}

onCommandEvent(event => {
  if (event.kind === "access") {
    clearVerifiedHeads(event.docId);
    void evictAuthorityReplay(event.docId);
  }
});

function rememberHead(docId: string, value: VerifiedHead) {
  verifiedHeads.delete(docId);
  verifiedHeads.set(docId, value);
  let bytes = [...verifiedHeads.values()].reduce((sum, entry) => sum + headBytes(entry), 0);
  while (verifiedHeads.size > 4 || bytes > 6 * 1024 * 1024) {
    const oldest = verifiedHeads.keys().next().value!;
    bytes -= headBytes(verifiedHeads.get(oldest)!);
    verifiedHeads.delete(oldest);
  }
}

// The database verifies both persisted byte strings in the same MVCC snapshot.
// A cache hit can omit a payload only when its SHA-256 is still authoritative.
const checkedStateColumns = (live: string, base: string) => `
  (octet_length(d.document_state) <= ${CHECKPOINT_BYTES}
    AND encode(sha256(d.document_state), 'hex') = h.digest
    AND octet_length(h.base_state) <= ${CHECKPOINT_BYTES}
    AND encode(sha256(h.base_state), 'hex') = h.base_digest) AS consistent,
  CASE WHEN h.digest = ${live} THEN NULL ELSE d.document_state END AS live_state,
  CASE WHEN h.base_digest = ${base} THEN NULL ELSE h.base_state END AS base_state`;
type CheckedState = Omit<Head, "base_state"> & {
  consistent: boolean | null; live_state: Uint8Array | null; base_state: Uint8Array | null;
};

function verifiedHead(row: CheckedState | undefined, cached?: VerifiedHead): VerifiedHead {
  if (!row?.consistent) fail(409, "checkpoint-integrity", "The stored command checkpoint failed validation");
  const reusedLive = cached?.head.digest === row.digest ? cached : undefined;
  const update = row.live_state ?? reusedLive?.update;
  const base = row.base_state ?? (cached?.head.base_digest === row.base_digest ? cached?.head.base_state : undefined);
  if (!update || !base) fail(409, "checkpoint-integrity", "The stored command checkpoint failed validation");
  headStats.headReads++;
  if (row.live_state === null) headStats.liveHits++;
  if (row.base_state === null) headStats.baseHits++;
  return { head: { ...fence(row), base_digest: row.base_digest, base_state: base }, update, encoded: reusedLive?.encoded };
}

async function lockedVerifiedHead(query: Query, docId: string) {
  const cached = verifiedHeads.get(docId);
  const [row] = await query<CheckedState>(`/* scoped_command_head */
    SELECT h.generation, h.revision, h.digest, h.base_digest, ${checkedStateColumns("$2", "$3")}
    FROM documents d JOIN document_command_heads h ON h.doc_id = d.id WHERE d.id = $1`,
  [docId, cached?.head.digest ?? null, cached?.head.base_digest ?? null]);
  const saved = verifiedHead(row, cached);
  if (cached && cached.head.generation === saved.head.generation && cached.head.revision === saved.head.revision &&
      cached.head.digest === saved.head.digest && cached.head.base_digest === saved.head.base_digest) {
    saved.journal = cached.journal;
  }
  return saved;
}

function journalWitness(rows: StoredEntry[]) {
  const hash = createHash("sha256");
  for (const row of rows) hash.update(row.revision + ":" + row.actor + ":" + Buffer.byteLength(row.action) + ":").update(row.action);
  return hash.digest("hex");
}

async function readJournal(query: Query, docId: string, head: Head, cached?: Journal): Promise<Journal> {
  const witness = cached ? journalWitness(cached.rows) : null;
  // Hash the ordered, length-delimited raw journal in PostgreSQL before
  // reusing parsed entries. A modified, removed, or extra row forces replay.
  const [result] = await query<{ matches: boolean; payload: string | null }>(`
    WITH entries AS MATERIALIZED (
      SELECT revision, actor, action FROM document_command_entries WHERE doc_id = $1 AND generation = $2
    ), proof AS (
      SELECT $3::text IS NOT NULL AND $3 = encode(sha256(convert_to(COALESCE(
        string_agg(revision || ':' || actor || ':' || octet_length(convert_to(action, 'UTF8')) || ':' || action,
          '' ORDER BY revision), ''), 'UTF8')), 'hex') AS matches FROM entries
    )
    SELECT matches, CASE WHEN matches THEN NULL ELSE
      (SELECT json_agg(entries ORDER BY revision)::text FROM entries) END AS payload FROM proof`,
  [docId, head.generation, witness]);
  headStats.journalReads++;
  if (result.matches && cached) {
    headStats.journalHits++;
    return { entries: cached.entries.slice(), rows: cached.rows.slice(), bytes: cached.bytes };
  }
  const rows = JSON.parse(result.payload ?? "[]") as StoredEntry[];
  return { rows, entries: rows.map(row => ({ ...row, action: JSON.parse(row.action) })),
    bytes: rows.reduce((bytes, row) => bytes + Buffer.byteLength(row.action), 0) };
}

function requireCommandFormat(document: { content_format: string; category: string }) {
  if (document.content_format !== COMMAND_DOCUMENT_FORMAT || !["doc", "note"].includes(document.category)) {
    fail(409, "format-mismatch", "This document does not use the anchored command format");
  }
}

async function access(query: Query, docId: string, session: IssuedSession, write: boolean) {
  if (!experimentalAuthorityEnabled) fail(404, "authority-disabled", "Not found");
  const { document, role } = await scoped(query, docId, session, write);
  requireCommandFormat(document);
  return { role, ...await storedHead(query, docId, document) };
}

async function registered(query: Query, docId: string, writerId: string, session: IssuedSession) {
  const [writer] = await query<Writer>(`SELECT user_id, token_version, binding, generation, actor, acknowledged_revision, acknowledged_digest
    FROM document_command_writers WHERE doc_id = $1 AND id = $2`, [docId, writerId]);
  if (!writer || writer.user_id !== session.userId || writer.token_version !== session.tokenVersion ||
      writer.binding !== session.credentialBinding) fail(403, "writer-not-registered", "Register a writer for this document and session");
  return writer;
}

async function retainedHistoryBytes(query: Query, docId: string, liveBytes: number) {
  const [row] = await query<{ bytes: number }>(`SELECT
    OCTET_LENGTH(base_state) +
    COALESCE((SELECT SUM(OCTET_LENGTH(checkpoint) + OCTET_LENGTH(base_state) + 512) FROM document_command_archives WHERE doc_id = $1), 0) +
    COALESCE((SELECT SUM(OCTET_LENGTH(payload) + 128) FROM document_command_checkpoint_blobs WHERE doc_id = $1), 0) +
    COALESCE((SELECT SUM(OCTET_LENGTH(action) + ${ENTRY_RETAINED_OVERHEAD}) FROM document_command_entries WHERE doc_id = $1), 0) +
    COALESCE((SELECT SUM(OCTET_LENGTH(authored) + COALESCE(OCTET_LENGTH(rejection), 0) + ${AUTHORSHIP_RETAINED_OVERHEAD})
      FROM document_offline_authorship WHERE doc_id = $1), 0) +
    COALESCE((SELECT COALESCE(OCTET_LENGTH(original_state), 0) + OCTET_LENGTH(original_text) + OCTET_LENGTH(original_title) + 512
      FROM document_legacy_migrations WHERE doc_id = $1), 0) +
    COALESCE((SELECT SUM(COALESCE(OCTET_LENGTH(document_state), 0) + OCTET_LENGTH(text) + 512)
      FROM snapshots WHERE doc_id = $1 AND content_format = 'anchored-slices/1'), 0) +
    (SELECT COUNT(*) * ${RECEIPT_RETAINED_OVERHEAD} FROM document_command_receipts WHERE doc_id = $1) +
    (SELECT COUNT(*) * 512 FROM document_command_writers WHERE doc_id = $1) AS bytes
    FROM document_command_heads WHERE doc_id = $1`, [docId]);
  if (!row) fail(409, "checkpoint-integrity", "The document history head is unavailable");
  return row.bytes + liveBytes;
}

function checkArchiveBudget(bytes: number) {
  if (bytes > ARCHIVE_BYTES) {
    fail(413, "history-limit", "Retained history exceeds the archive budget of 8 MiB. Download any pending draft before continuing in a new document.");
  }
}

async function enforceArchiveBudget(query: Query, docId: string, liveBytes: number) {
  checkArchiveBudget(await retainedHistoryBytes(query, docId, liveBytes));
}

// Wire shape exchanged with the optional editor compiler. Keep client DOM
// modules out of the backend's TypeScript project.
type DocumentProjection = {
  format: string;
  category: "doc" | "note";
  title: string;
  content: unknown;
  summary: { text: string; count: number };
  media: { type: string; src: string; attrs: unknown }[];
};
type HistoryCompiler = {
  readMigrationContent(update: Uint8Array, category: "doc" | "note", format: "legacy-fragment" | "anchored-slices"): DocumentProjection;
  convertMigrationContent(projection: DocumentProjection, title: string, prefix: string, previous?: Uint8Array): Uint8Array;
};
const compiler = () => loadAuthorityCompiler().catch(() =>
  fail(503, "authority-unavailable", "The experimental command runtime is unavailable")) as Promise<Compiler & HistoryCompiler>;

type HistoricalContent = { document_state: Uint8Array | null; text: string; title: string; content_format: string | null };
function historyFormat(value: HistoricalContent) {
  return value.content_format ?? (value.document_state ? LEGACY_DOCUMENT_FORMAT : LEGACY_MARKDOWN_FORMAT);
}

async function readHistory(value: HistoricalContent, category: string) {
  if (category !== "doc" && category !== "note") fail(409, "format-mismatch", "Only Documents and Quick Notes can use this history");
  if ((value.document_state?.length ?? 0) + Buffer.byteLength(value.text) > ARCHIVE_BYTES / 2) {
    fail(413, "history-limit", "The original content exceeds the history size limit");
  }
  const format = historyFormat(value);
  const runtime = await compiler();
  try {
    if (format === COMMAND_DOCUMENT_FORMAT && value.document_state) {
      return { ...runtime.readMigrationContent(value.document_state, category, "anchored-slices"), title: value.title };
    }
    if ((format === LEGACY_MARKDOWN_FORMAT && value.document_state === null) ||
        (format === LEGACY_DOCUMENT_FORMAT && value.document_state)) {
      const normalized = legacyCheckpoint(value.document_state, value.text);
      return { ...runtime.readMigrationContent(normalized, category, "legacy-fragment"), title: value.title };
    }
    throw new Error("Storage format disagrees with snapshot content");
  } catch (error) {
    fail(409, "incompatible-history", error instanceof Error ? error.message.slice(0, 240) : "Unsupported document content");
  }
}

async function verifyHistoryMedia(query: Query, docId: string, content: DocumentProjection) {
  const assets = [...new Set(content.media.map(media => {
    if (!/^\/api\/media\/[0-9a-f-]{36}$/i.test(media.src)) fail(409, "unsupported-media", "Media requires a document-owned asset");
    return media.src.slice("/api/media/".length);
  }))];
  if (assets.length) {
    const matching = await query("SELECT id FROM media WHERE doc_id = $1 AND id = ANY($2::text[]) FOR SHARE", [docId, assets]);
    if (matching.length !== assets.length) fail(409, "media-not-in-document", "Every referenced asset must still belong to this document");
  }
}

function requireMigration() {
  if (!experimentalMigrationEnabled) fail(404, "migration-disabled", "Not found");
  if (!guardEnabled(process.env)) fail(503, "migration-lock-required", "Migration requires the single-writer database guard");
}

async function requireOwner(query: Query, docId: string, session: IssuedSession, write: boolean) {
  const access = await scoped(query, docId, session, write);
  if (access.role !== "owner") fail(403, "owner-only", "Only the document owner can perform this operation");
  return access.document;
}

export async function migrateLegacyDocument(
  docId: string, session: IssuedSession, body: unknown,
  withFence: <T>(id: string, convert: () => Promise<{ result: T; migrated: boolean }>) => Promise<T>,
) {
  requireMigration();
  const requestId = id(object(body, ["requestId"]).requestId);
  const candidate = await db.transaction(query => requireOwner(query, docId, session, false));
  if (candidate.category !== "doc" && candidate.category !== "note") {
    fail(409, "format-mismatch", "Only Documents and Quick Notes can be migrated");
  }
  return withFence(docId, () => db.transaction(async query => {
    const document = await requireOwner(query, docId, session, true);
    const [prior] = await query<{ request_id: string; generation: string; digest: string; original_digest: string }>(
      "SELECT request_id, generation, digest, original_digest FROM document_legacy_migrations WHERE doc_id = $1", [docId]);
    if (prior) {
      if (prior.request_id !== requestId) fail(409, "already-migrated", "This document was already migrated");
      return { migrated: false, result: { ...fence({ ...prior, revision: 0 }), originalDigest: prior.original_digest, duplicate: true } };
    }
    if (document.content_format !== LEGACY_DOCUMENT_FORMAT) fail(409, "format-mismatch", "Only a legacy document can be migrated");
    const [metadata] = await query<{ title: string; text: string }>("SELECT title, content_text AS text FROM documents WHERE id = $1", [docId]);
    const original = { ...metadata, document_state: document.document_state, content_format: null };
    const originalFormat = historyFormat(original);
    const originalDigest = sha(original.document_state ?? original.text);
    const projection = await readHistory(original, document.category);
    await verifyHistoryMedia(query, docId, projection);
    const generation = uid();
    const runtime = await compiler();
    let update: Uint8Array;
    try { update = runtime.convertMigrationContent(projection, original.title, generation); }
    catch (error) { fail(409, "incompatible-history", error instanceof Error ? error.message.slice(0, 240) : "Conversion failed"); }
    if (update.length > CHECKPOINT_BYTES) fail(413, "history-limit", "The converted checkpoint exceeds the size limit");
    requireFresh(session);
    const digest = sha(update);
    await query(`INSERT INTO document_legacy_migrations
      (doc_id, request_id, generation, digest, original_format, original_state, original_text, original_title, original_digest)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [docId, requestId, generation, digest, originalFormat, original.document_state, original.text, original.title, originalDigest]);
    await query(`INSERT INTO document_command_heads(doc_id, generation, revision, digest, base_digest, base_state)
      VALUES ($1, $2, 0, $3, $3, $4)`, [docId, generation, digest, update]);
    await query(`UPDATE documents SET content_format = $2, document_state = $3, content_text = $4, word_count = $5
      WHERE id = $1`, [docId, COMMAND_DOCUMENT_FORMAT, update, projection.summary.text, projection.summary.count]);
    await enforceArchiveBudget(query, docId, update.length);
    return { migrated: true, result: { ...fence({ generation, revision: 0, digest }), originalDigest, duplicate: false } };
  }));
}

export async function originalLegacyCheckpoint(docId: string, session: IssuedSession) {
  requireMigration();
  return db.transaction(async query => {
    await requireOwner(query, docId, session, false);
    const [original] = await query<{ original_state: Uint8Array | null; original_text: string; original_title: string;
      original_format: string; original_digest: string }>(`SELECT original_state, original_text, original_title, original_format, original_digest
      FROM document_legacy_migrations WHERE doc_id = $1`, [docId]);
    if (!original) fail(404, "migration-not-found", "No original checkpoint has been archived");
    if (sha(original.original_state ?? original.original_text) !== original.original_digest) {
      fail(409, "checkpoint-integrity", "The original checkpoint failed validation");
    }
    requireFresh(session);
    return { format: original.original_format, digest: original.original_digest, title: original.original_title,
      text: original.original_text, update: original.original_state && Buffer.from(original.original_state).toString("base64") };
  });
}

const checkedFormatDigests = new Set<string>();
async function requireAnchoredCheckpoint(update: Uint8Array, verifiedDigest?: string) {
  // The caller has checked the stored bytes against this digest under lock.
  // Format validation has no session- or document-specific inputs.
  if (verifiedDigest && checkedFormatDigests.has(verifiedDigest)) return;
  const runtime = await compiler();
  if (verifiedDigest && checkedFormatDigests.has(verifiedDigest)) return;
  if (!runtime.validateAnchoredCheckpoint(update)) {
    fail(409, "checkpoint-format", "The stored state is incompatible with the anchored command format");
  }
  if (verifiedDigest) {
    if (checkedFormatDigests.size >= 64) checkedFormatDigests.delete(checkedFormatDigests.values().next().value!);
    checkedFormatDigests.add(verifiedDigest);
  }
}

function busy(): never {
  throw new CommandAuthorityError(429, "authority-busy", "Editing is busy. Retry the same request.", 1000);
}

// A released slot passes directly to its oldest waiter, including between
// successive batches of a continuously busy document.
class WorkSlots {
  private readonly waiting: (() => void)[] = [];
  active = 0;
  peakWaiting = 0;
  get queued() { return this.waiting.length; }
  constructor(private readonly slots: number, private readonly limit: number) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active < this.slots) this.active++;
    else {
      if (this.queued >= this.limit) busy();
      await new Promise<void>(resolve => {
        this.waiting.push(resolve);
        this.peakWaiting = Math.max(this.peakWaiting, this.queued);
      });
    }
    try { return await work(); }
    finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}
const controlSlots = new WorkSlots(4, 32);
const writeSlots = new WorkSlots(4, 96);
const registrations = new Map<string, number>();
let registering = 0;

async function commandView(docId: string, session: IssuedSession, checkpoint: boolean, writerId?: string) {
  if (!experimentalAuthorityEnabled) fail(404, "authority-disabled", "Not found");
  return controlSlots.run(async () => {
    requireFresh(session);
    const cached = checkpoint ? verifiedHeads.get(docId) : undefined;
    const row = await db.get<CheckedState & { category: string; content_format: string; token_version: number;
      role: Role | null; name: string; avatar: string | null; title: string; tags: string;
      writer_generation?: string; history_actions?: string[] }>(`/* scoped_command_view */
      WITH scoped AS (
        SELECT u.token_version, u.name, u.avatar,
          CASE WHEN d.owner_id = u.id THEN 'owner' ELSE c.role END AS role,
          d.id AS doc_id, d.category, d.content_format
        FROM users u LEFT JOIN documents d ON d.id = $1 AND d.deleted_at IS NULL
        LEFT JOIN document_collaborators c ON c.doc_id = d.id AND c.user_id = u.id
        WHERE u.id = $2
      )
      SELECT scoped.*, h.generation, h.revision, h.digest
        ${checkpoint ? `, d.title, d.tags, h.base_digest, ${checkedStateColumns("$4", "$5")}` : ""}
        ${writerId ? `, w.generation AS writer_generation,
          CASE WHEN w.generation = h.generation AND w.acknowledged_revision IS NULL AND h.revision < ${COMMANDS_PER_GENERATION}
            THEN ARRAY(SELECT CASE WHEN e.action::jsonb->>'kind' = 'offline-resolved'
                THEN e.action::jsonb->>'edit' ELSE e.action::jsonb->>'kind' END
              FROM document_command_entries e
              WHERE e.doc_id = h.doc_id AND e.generation = h.generation AND e.actor = w.actor
              ORDER BY e.revision)
            ELSE ARRAY[]::text[] END AS history_actions` : ""}
      FROM scoped
      LEFT JOIN documents d ON d.id = scoped.doc_id AND scoped.token_version = $3 AND scoped.role IS NOT NULL
        AND scoped.content_format = '${COMMAND_DOCUMENT_FORMAT}' AND scoped.category IN ('doc', 'note')
      LEFT JOIN document_command_heads h ON h.doc_id = d.id
      ${writerId ? `LEFT JOIN document_command_writers w ON w.doc_id = d.id AND w.id = $4
        AND w.user_id = $2 AND w.token_version = $3 AND w.binding = $5` : ""}`,
    [docId, session.userId, session.tokenVersion,
      ...(checkpoint ? [cached?.head.digest ?? null, cached?.head.base_digest ?? null] :
        writerId ? [writerId, session.credentialBinding] : [])]);
    if (!row || row.token_version !== session.tokenVersion) fail(401, "session-ended", "Please sign in again");
    if (!row.role) fail(404, "document-not-found", "Document not found");
    requireCommandFormat(row);
    if (!row.generation) fail(409, "checkpoint-integrity", "The stored command checkpoint failed validation");
    requireFresh(session);
    return { row, role: row.role, saved: checkpoint ? verifiedHead(row, cached) : undefined };
  });
}

export async function commandCheckpoint(docId: string, session: IssuedSession) {
  const { row, role, saved } = await commandView(docId, session, true);
  const head = saved!;
  await requireAnchoredCheckpoint(head.update, row.digest);
  requireFresh(session);
  head.encoded ??= Buffer.from(head.update).toString("base64");
  // Admission installs its post-commit value. A delayed reader cannot replace it.
  const cached = verifiedHeads.get(docId);
  if (!cached) rememberHead(docId, head);
  else if (cached.head.digest === row.digest) cached.encoded = head.encoded;
  return { ...fence(row), role, update: head.encoded,
    metadata: { title: row.title, tags: JSON.parse(row.tags) as string[] } };
}

export async function updateCommandMetadata(docId: string, session: IssuedSession, body: unknown) {
  const { title, tags } = object(body, ["title", "tags"]);
  if ((title === undefined && tags === undefined) ||
      (title !== undefined && (typeof title !== "string" || title.length > 300)) ||
      (tags !== undefined && (!Array.isArray(tags) || tags.length > 30 ||
        tags.some(tag => typeof tag !== "string" || !tag.trim() || tag.length > 60)))) {
    fail(400, "invalid-metadata", "Enter a valid title or tags");
  }
  const result = await db.transaction(async query => {
    const { head } = await access(query, docId, session, true);
    requireFresh(session);
    const [updated] = await query<{ title: string; tags: string }>(`UPDATE documents
      SET title = COALESCE($2, title), tags = COALESCE($3, tags), updated_at = $4
      WHERE id = $1 RETURNING title, tags`, [docId, typeof title === "string" ? title.trim() || "Untitled Document" : null,
      Array.isArray(tags) ? JSON.stringify([...new Set(tags.map(tag => tag.trim()))]) : null, now()]);
    return { head: fence(head), title: updated.title, tags: JSON.parse(updated.tags) as string[] };
  });
  publishCommandEvent({ kind: "metadata", docId, fence: result.head });
  return { title: result.title, tags: result.tags };
}

export async function commandSocketAccess(docId: string, session: IssuedSession) {
  const { row, role } = await commandView(docId, session, false);
  return { role, ...fence(row), name: row.name, avatar: row.avatar };
}

export async function commandWriterHistory(docId: string, session: IssuedSession, writerId: string) {
  const { row, role } = await commandView(docId, session, false, id(writerId));
  if (role === "viewer") fail(403, "read-only", "This document is read-only");
  if (!row.writer_generation) fail(403, "writer-not-registered", "Register a writer for this document and session");
  const actions = row.history_actions!;
  const history = actions.length ? (await compiler()).commandHistoryEligibility(actions) :
    { undo: false, redo: false };
  requireFresh(session);
  return { base: fence(row), writerId, ...history };
}

export async function openCommandPresence(update: Uint8Array) {
  return (await compiler()).openAnchoredPresence(update);
}

export async function registerCommandWriter(docId: string, session: IssuedSession, body: unknown) {
  const value = object(body, ["base", "clientId"]);
  const base = readFence(value.base), clientId = id(value.clientId);
  if (!experimentalAuthorityEnabled) fail(404, "authority-disabled", "Not found");
  const waiting = registrations.get(docId) ?? 0;
  if (registering >= 32 || waiting >= 16) busy();
  registering++;
  registrations.set(docId, waiting + 1);
  return documentWriteTurn(docId, () => db.transaction(async query => {
    const { document } = await scoped(query, docId, session, true, false, false);
    requireCommandFormat(document);
    const { head, update } = await lockedVerifiedHead(query, docId);
    requireHead(head, base);
    await requireAnchoredCheckpoint(update, head.digest);
    const match = [docId, head.generation, session.userId, session.credentialBinding, clientId];
    const [prior] = await query<{ id: string; actor: number }>(`SELECT id, actor FROM document_command_writers
      WHERE doc_id = $1 AND generation = $2 AND user_id = $3 AND binding = $4 AND client_id = $5`, match);
    requireFresh(session);
    if (prior) return { writerId: prior.id, actor: prior.actor, base: fence(head) };
    const [count] = await query<{ count: number }>(
      "SELECT COUNT(*) AS count FROM document_command_writers WHERE doc_id = $1 AND generation = $2", [docId, head.generation]);
    if (count.count >= MAX_ACTIVE_WRITERS) fail(413, "writer-limit", "The generation has too many registered writers");
    const writerId = uid();
    requireFresh(session);
    const [registered] = await query<{ actor: number }>(`INSERT INTO document_command_writers(doc_id, generation, user_id, binding, client_id, token_version, id)
      VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING actor`, [...match, session.tokenVersion, writerId]);
    await enforceArchiveBudget(query, docId, update.length);
    return { writerId, actor: registered.actor, base: fence(head) };
  })).finally(() => {
    registering--;
    const remaining = registrations.get(docId)! - 1;
    if (remaining) registrations.set(docId, remaining);
    else registrations.delete(docId);
  });
}

// Yield the document between admission batches so that queued registrations
// can progress. The SQL transaction still owns cross-request write fencing.
const writeTurns = new Map<string, Promise<void>>();
async function documentWriteTurn<T>(docId: string, work: () => Promise<T>) {
  const previous = writeTurns.get(docId);
  let release!: () => void;
  const turn = new Promise<void>(resolve => { release = resolve; });
  writeTurns.set(docId, turn);
  try {
    await previous;
    return await writeSlots.run(work);
  } finally {
    release();
    if (writeTurns.get(docId) === turn) writeTurns.delete(docId);
  }
}

// PostgreSQL owns the document fence. Collecting bounded bursts here keeps
// queued writes off the pool and shares one verified head and one commit.
const BATCH_COMMANDS = process.env.NODE_ENV === "test" && process.env.SC06D1_SINGLE_ADMISSION === "1" ? 1 : 8;
const BATCH_BYTES = 256 * 1024;
const BATCH_WINDOW_MS = 12;
const BATCH_COMPILE_MS = 150;
type ParsedCommand = { base: Fence; writerId: string; requestId: string; action: Command; fingerprint: string };
type RevisionEvent = Extract<CommandEvent, { kind: "revision" }>;
type Accepted = {
  reply: { receipt: Fence & { id: string }; duplicate: boolean; nextBase?: Fence };
  admissionMs: number; replayMs: number; queueMs: number; compileMs: number;
};
type Staged =
  | { error: CommandAuthorityError }
  | { receipt: Accepted["reply"]["receipt"]; duplicate: boolean; event?: RevisionEvent; replayMs?: number; compileMs?: number };
type Job = {
  session: IssuedSession; command: ParsedCommand; bytes: number; started: number;
  resolve(value: Accepted): void; reject(error: unknown): void;
};
type AdmissionQueue = { writers: Map<string, Job[]>; size: number };
const commandQueues = new Map<string, AdmissionQueue>();
const accountJobs = new Map<string, number>();
const admissionStats = { queued: 0, peakQueued: 0, peakDocumentQueue: 0, transactions: 0, failed: 0,
  admitted: 0, maxBatch: 0, grouped: 0, peakBatchBytes: 0, queuedBytes: 0, peakQueuedBytes: 0, backpressure: 0 };
export const commandAdmissionDiagnostics = () => ({
  ...admissionStats, ...headStats, documents: commandQueues.size, cachedHeads: verifiedHeads.size,
  controlReads: controlSlots.active, controlWaiters: controlSlots.queued, peakControlWaiters: controlSlots.peakWaiting,
  writeTurns: writeTurns.size, activeWrites: writeSlots.active, waitingWrites: writeSlots.queued, registering,
});

export async function submitCommand(docId: string, session: IssuedSession, body: unknown): Promise<Accepted> {
  const started = performance.now();
  const value = object(body, ["base", "writerId", "id", "command"]);
  const base = readFence(value.base), writerId = id(value.writerId), requestId = id(value.id);
  if (!experimentalAuthorityEnabled) fail(404, "authority-disabled", "Not found");
  requireFresh(session);
  const queue = commandQueues.get(docId);
  const accountCount = accountJobs.get(session.userId) ?? 0;
  const writerKey = JSON.stringify([session.userId, writerId]);
  const lane = queue?.writers.get(writerKey);
  if (admissionStats.queued >= 64 || (queue?.size ?? 0) >= 16 || accountCount >= 8 || (lane?.length ?? 0) >= 2) {
    admissionStats.backpressure++;
    busy();
  }
  const action = parseCommand(value.command);
  checkCommandDepth(action);
  const payload = canonical({ base, writerId, id: requestId, command: action });
  const bytes = Buffer.byteLength(payload);
  if (bytes > AUTHORITY_REQUEST_BYTES) fail(413, "request-limit", "The command exceeds the payload limit");
  if (admissionStats.queuedBytes + bytes > 2 * 1024 * 1024) {
    admissionStats.backpressure++;
    busy();
  }
  return new Promise((resolve, reject) => {
    const active = queue ?? { writers: new Map<string, Job[]>(), size: 0 };
    if (!queue) {
      commandQueues.set(docId, active);
      setTimeout(() => { void drainCommands(docId, active); }, BATCH_COMMANDS > 1 ? BATCH_WINDOW_MS : 0);
    }
    const jobs = lane ?? [];
    if (!lane) active.writers.set(writerKey, jobs);
    jobs.push({ session, command: { base, writerId, requestId, action, fingerprint: sha(payload) }, bytes, started, resolve, reject });
    active.size++;
    accountJobs.set(session.userId, accountCount + 1);
    admissionStats.queued++;
    admissionStats.queuedBytes += bytes;
    admissionStats.peakQueuedBytes = Math.max(admissionStats.peakQueuedBytes, admissionStats.queuedBytes);
    admissionStats.peakQueued = Math.max(admissionStats.peakQueued, admissionStats.queued);
    admissionStats.peakDocumentQueue = Math.max(admissionStats.peakDocumentQueue, active.size);
  });
}

async function drainCommands(docId: string, queue: AdmissionQueue) {
  while (queue.size) {
    const jobs: Job[] = [], keys: string[] = [];
    let bytes = 0;
    // Each writer gets one turn before another gets a second. Rotate only
    // processed lanes: the compiler can stop early at a seal or time limit.
    batch: for (let pass = 0; jobs.length < queue.size; pass++) {
      for (const [key, lane] of queue.writers) {
        const job = lane[pass];
        if (!job) continue;
        if (jobs.length === BATCH_COMMANDS || bytes + job.bytes > BATCH_BYTES) break batch;
        jobs.push(job);
        keys.push(key);
        bytes += job.bytes;
      }
    }
    const processed = await deliverCommands(docId, jobs);
    for (let index = 0; index < processed; index++) {
      const key = keys[index], lane = queue.writers.get(key)!;
      const job = lane.shift()!;
      queue.writers.delete(key);
      if (lane.length) queue.writers.set(key, lane);
      const account = job.session.userId, remaining = accountJobs.get(account)! - 1;
      if (remaining) accountJobs.set(account, remaining);
      else accountJobs.delete(account);
      admissionStats.queuedBytes -= job.bytes;
    }
    queue.size -= processed;
    admissionStats.queued -= processed;
  }
  commandQueues.delete(docId);
}

async function deliverCommands(docId: string, jobs: Job[]): Promise<number> {
  let started = 0;
  try {
    const { staged, nextBase } = await documentWriteTurn(docId, async () => {
      started = performance.now();
      admissionStats.transactions++;
      const result = await db.transaction(query => admitBatch(query, docId, jobs));
      const { state, nextBase } = result;
      if (state) rememberHead(docId, nextBase
        ? { head: { ...nextBase, base_digest: nextBase.digest, base_state: state.update }, update: state.update }
        : { head: state.head, update: state.update, encoded: state.encoded,
          journal: state.journal?.bytes && state.journal.bytes > 256 * 1024 ? undefined : state.journal });
      return result;
    });
    const commits = staged.filter(outcome => "receipt" in outcome && !outcome.duplicate).length;
    admissionStats.admitted += commits;
    admissionStats.maxBatch = Math.max(admissionStats.maxBatch, commits);
    if (commits > 1) admissionStats.grouped += commits;
    admissionStats.peakBatchBytes = Math.max(admissionStats.peakBatchBytes,
      jobs.slice(0, staged.length).reduce((bytes, job) => bytes + job.bytes, 0));
    for (const outcome of staged) if ("event" in outcome && outcome.event) publishCommandEvent(outcome.event);
    if (nextBase) publishCommandEvent({ kind: "generation", docId, fence: nextBase });
    const settled = performance.now();
    for (const [index, outcome] of staged.entries()) {
      const job = jobs[index];
      if ("error" in outcome) job.reject(outcome.error);
      else job.resolve({ reply: { receipt: outcome.receipt, duplicate: outcome.duplicate,
        ...(outcome.event?.nextBase ? { nextBase: outcome.event.nextBase } : {}) },
        admissionMs: settled - job.started, replayMs: outcome.replayMs ?? 0,
        queueMs: started - job.started, compileMs: outcome.compileMs ?? 0 });
    }
    return staged.length;
  } catch (error) {
    admissionStats.failed++;
    await evictAuthorityReplay(docId);
    // The closing edit also pays for its successor and archive. If that
    // extra charge fails, let earlier edits commit at their own fences.
    if (jobs.length > 1 && error instanceof CommandAuthorityError && error.code === "history-limit") {
      for (const job of jobs) await deliverCommands(docId, [job]);
    } else for (const job of jobs) job.reject(error);
    return jobs.length;
  }
}

type AdmissionState = VerifiedHead & {
  journalChecked?: boolean; retained?: number;
  projection?: { text: string; wordCount: number };
  last?: RevisionEvent;
  close?: boolean;
};
type PriorCommand = Writer & { receipt_generation: string | null; receipt_revision: number | null; receipt_digest: string | null;
  receipt_fingerprint: string | null; offline_fingerprint: string | null; rejection: string | null; ordinal_used: boolean };

async function admitBatch(query: Query, docId: string, jobs: Job[]) {
  // Match the account → document → membership lock order of scoped writes.
  const users = [...new Set(jobs.map(job => job.session.userId))];
  const accounts = new Map((await query<{ id: string; token_version: number }>(
    "SELECT id, token_version FROM users WHERE id = ANY($1::text[]) ORDER BY id FOR SHARE", [users],
  )).map(row => [row.id, row.token_version]));
  const [document] = await query<Omit<StoredDocument, "document_state">>(`SELECT owner_id, category, deleted_at, content_format
    FROM documents WHERE id = $1 FOR UPDATE`, [docId]);
  const members = new Map(document && users.some(user => user !== document.owner_id) ?
    (await query<{ user_id: string; role: Role }>(`SELECT user_id, role FROM document_collaborators
      WHERE doc_id = $1 AND user_id = ANY($2::text[]) ORDER BY user_id FOR SHARE`, [docId, users])).map(row => [row.user_id, row.role]) : []);
  const staged: Staged[] = [];
  let state: AdmissionState | undefined;
  let compileMs = 0;
  for (const { session, command } of jobs) {
    try {
      if (accounts.get(session.userId) !== session.tokenVersion) fail(401, "session-ended", "Please sign in again");
      requireFresh(session);
      const role = document?.owner_id === session.userId ? "owner" : members.get(session.userId);
      if (!document || document.deleted_at !== null || !role) fail(404, "document-not-found", "Document not found");
      if (role === "viewer") fail(403, "read-only", "This document is read-only");
      requireCommandFormat(document);
      state ??= await lockedVerifiedHead(query, docId);
      const outcome = await stageCommand(query, docId, state, session, command);
      staged.push(outcome);
      if ("receipt" in outcome) compileMs += outcome.compileMs ?? 0;
    } catch (error) {
      if (!(error instanceof CommandAuthorityError)) throw error;
      staged.push({ error });
    }
    if (state?.close || (staged.length >= 3 && compileMs >= BATCH_COMPILE_MS)) break;
  }
  if (state?.projection) {
    const changed = await query<{ id: string }>(`UPDATE documents
      SET document_state = $2, content_text = $3, word_count = $4, updated_at = $5
      WHERE id = $1 AND content_format = $6 AND deleted_at IS NULL RETURNING id`,
    [docId, state.update, state.projection.text, state.projection.wordCount, now(), COMMAND_DOCUMENT_FORMAT]);
    if (!changed.length) fail(409, "document-fenced", "The document changed before admission");
  }
  let nextBase: Fence | undefined;
  if (state?.close) {
    nextBase = await rollover(query, docId, state.head, state.update, "capacity");
    if (state.last) state.last.nextBase = nextBase;
  } else if (state?.last) {
    await query("UPDATE document_command_heads SET revision = $2, digest = $3 WHERE doc_id = $1",
      [docId, state.head.revision, state.head.digest]);
  }
  return { staged, nextBase, state };
}

async function stageCommand(query: Query, docId: string, state: AdmissionState, session: IssuedSession, command: ParsedCommand): Promise<Staged> {
  const { head, update } = state;
  const { base, writerId, requestId, action, fingerprint } = command;
  const offline = action.kind === "offline" ? action : undefined;
  const [writer] = await query<PriorCommand>(`SELECT w.user_id, w.token_version, w.binding, w.generation, w.actor,
    w.acknowledged_revision, r.fingerprint AS receipt_fingerprint, r.generation AS receipt_generation,
    r.revision AS receipt_revision, r.digest AS receipt_digest, o.fingerprint AS offline_fingerprint, o.rejection,
    EXISTS(SELECT 1 FROM document_offline_authorship WHERE doc_id = $1 AND writer_id = $2 AND ordinal = $4) AS ordinal_used
    FROM document_command_writers w
    LEFT JOIN document_command_receipts r ON r.doc_id = w.doc_id AND r.writer_id = w.id AND r.request_id = $3
    LEFT JOIN document_offline_authorship o ON o.doc_id = w.doc_id AND o.writer_id = w.id AND o.request_id = $3
    WHERE w.doc_id = $1 AND w.id = $2`, [docId, writerId, requestId, offline?.ordinal ?? null]);
  if (!writer || writer.user_id !== session.userId || writer.token_version !== session.tokenVersion ||
      writer.binding !== session.credentialBinding) fail(403, "writer-not-registered", "Register a writer for this document and session");
  requireFresh(session);
  if (writer.receipt_fingerprint) {
    if (writer.receipt_fingerprint !== fingerprint) fail(409, "request-collision", "The request ID has already been used");
    const previous = fence({ generation: writer.receipt_generation!, revision: writer.receipt_revision!, digest: writer.receipt_digest! });
    return { receipt: { id: requestId, ...previous }, duplicate: true };
  }
  if (writer.offline_fingerprint) {
    if (writer.offline_fingerprint !== fingerprint) fail(409, "request-collision", "The request ID has already been used");
    if (writer.rejection) fail(409, "offline-conflict", writer.rejection);
    fail(409, "checkpoint-integrity", "An accepted offline command is missing its receipt");
  }
  if (writer.ordinal_used) fail(409, "request-collision", "The offline ordinal has already been used");
  const staleIntent = action.kind !== "steps" && base.generation === head.generation && base.revision < head.revision;
  if (!staleIntent) requireHead(head, base);
  if (writer.generation !== head.generation) fail(409, "generation-mismatch", "Register a writer for the current generation");
  if (writer.acknowledged_revision !== null) fail(409, "undo-horizon", "This writer closed its generation");
  if (head.revision >= COMMANDS_PER_GENERATION) {
    // Heads written by an older backend may already sit at the cap.
    await requireAnchoredCheckpoint(update, head.digest);
    state.close = true;
    fail(409, "generation-mismatch", "The full generation closed. Synchronize before submitting fresh edits.");
  }
  const ancestors: OfflineCommand[] = [];
  if (offline?.parent) {
    const rows = await query<{ request_id: string; authored: string }>(`SELECT request_id, authored
      FROM document_offline_authorship WHERE doc_id = $1 AND writer_id = $2 AND base_revision = $3 AND base_digest = $4
        AND ordinal >= $5 AND ordinal < $6 ORDER BY ordinal DESC`,
    [docId, writerId, base.revision, base.digest, offline.ordinal - OFFLINE_DEPTH, offline.ordinal]);
    let parent = offline.parent;
    for (const row of rows) {
      const original = JSON.parse(row.authored) as OfflineCommand;
      if (row.request_id !== parent || original.ordinal !== offline.ordinal - ancestors.length - 1) break;
      ancestors.push(original);
      if (original.parent === null) break;
      parent = original.parent;
    }
    if (ancestors.at(-1)?.parent !== null || ancestors.length >= OFFLINE_DEPTH) {
      fail(409, "offline-predecessor", "The original offline command chain is unavailable");
    }
    ancestors.reverse();
  }
  const authored = offline && canonical(offline);
  const authoredBytes = authored ? Buffer.byteLength(authored) + AUTHORSHIP_RETAINED_OVERHEAD : 0;
  const recordOffline = async (reason: string | null) => {
    if (!offline) return;
    await query(`INSERT INTO document_offline_authorship
      (doc_id, writer_id, request_id, ordinal, base_revision, base_digest, fingerprint, authored, rejection)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [docId, writerId, requestId, offline.ordinal, base.revision, base.digest, fingerprint, authored, reason]);
  };
  const rejectOffline = async (reason: string): Promise<Staged> => {
    requireFresh(session);
    state.retained ??= await retainedHistoryBytes(query, docId, 0);
    const retained = state.retained + authoredBytes + Buffer.byteLength(reason);
    checkArchiveBudget(retained + update.length);
    await recordOffline(reason);
    state.retained = retained;
    return { error: new CommandAuthorityError(409, "offline-conflict", reason) };
  };
  if (!state.journalChecked) {
    state.journal = await readJournal(query, docId, head, state.journal);
    state.journalChecked = true;
  }
  const history = state.journal!;
  const revision = head.revision + 1;
  const runtime = await compiler();
  const compileStarted = performance.now();
  const result = runtime.admitAnchoredCommand({ cacheId: docId, generation: head.generation, base: head.base_state,
    headDigest: head.digest, entries: history.entries,
    ...(staleIntent || offline ? { author: { revision: base.revision, digest: base.digest } } : {}),
    ...(offline ? { offlineHistory: ancestors } : {}),
    next: { actor: writer.actor, revision, action } });
  const compileMs = performance.now() - compileStarted;
  if ("rejection" in result) {
    if (result.offlineAuthored) return rejectOffline(result.rejection.slice(0, 512));
    if (result.historyEmpty) fail(result.conflict ? 409 : 400, "history-empty", result.rejection);
    fail(result.conflict ? 409 : 400, result.conflict ? "intent-conflict" : "invalid-command", result.rejection);
  }
  if (result.update.length > CHECKPOINT_BYTES) fail(413, "history-limit", "The retained checkpoint exceeds the size limit of 1 MiB. Download your pending draft before continuing in a new document.");
  const assets = result.references.map(reference => reference.slice("/api/media/".length));
  if (assets.length) {
    const found = await query<{ id: string }>("SELECT id FROM media WHERE doc_id = $1 AND id = ANY($2::text[]) FOR SHARE", [docId, assets]);
    if (found.length !== assets.length) {
      if (offline) return rejectOffline("Media must already belong to this document");
      fail(403, "media-not-in-document", "Media must already belong to this document");
    }
  }
  const journal = canonical(result.journal);
  const closing = revision === COMMANDS_PER_GENERATION;
  state.retained ??= await retainedHistoryBytes(query, docId, 0);
  const retained = state.retained + Buffer.byteLength(journal) + ENTRY_RETAINED_OVERHEAD + RECEIPT_RETAINED_OVERHEAD + authoredBytes;
  if (!closing) checkArchiveBudget(retained + result.update.length);
  requireFresh(session);
  const next = { generation: head.generation, revision, digest: sha(result.update) };
  await query(`WITH journal AS (
    INSERT INTO document_command_entries(doc_id, generation, revision, actor, action) VALUES ($1, $2, $3, $4, $5)
  )
  INSERT INTO document_command_receipts(doc_id, writer_id, request_id, fingerprint, generation, revision, digest)
    VALUES ($1, $6, $7, $8, $2, $3, $9)`,
  [docId, next.generation, revision, writer.actor, journal, writerId, requestId, fingerprint, next.digest]);
  await recordOffline(null);
  history.rows.push({ actor: writer.actor, revision, action: journal });
  history.entries.push({ actor: writer.actor, revision, action: JSON.parse(journal) });
  history.bytes += Buffer.byteLength(journal);
  const event: RevisionEvent = { kind: "revision", docId, fence: fence(next), previousDigest: head.digest,
    delta: result.delta, checkpoint: result.update };
  state.retained = retained;
  state.head = { ...head, ...next };
  state.update = result.update;
  state.encoded = undefined;
  state.projection = result;
  state.last = event;
  state.close = closing;
  return { receipt: { id: requestId, ...event.fence }, duplicate: false, event, replayMs: result.replayMs, compileMs };
}

export async function acknowledgeCommandWriter(docId: string, session: IssuedSession, body: unknown) {
  const value = object(body, ["base", "writerId", "pending", "undoThrough"]);
  const base = readFence(value.base), writerId = id(value.writerId);
  if (value.pending !== 0 || value.undoThrough !== base.revision) fail(400, "invalid-frontier", "Drain pending edits and close the undo horizon");
  return db.transaction(async query => {
    const { head } = await access(query, docId, session, true);
    requireHead(head, base);
    const writer = await registered(query, docId, writerId, session);
    if (writer.generation !== head.generation) fail(409, "generation-mismatch", "Register a writer for the current generation");
    requireFresh(session);
    await query(`UPDATE document_command_writers SET acknowledged_revision = $3, acknowledged_digest = $4, acknowledged_at = $5
      WHERE doc_id = $1 AND id = $2`, [docId, writerId, head.revision, head.digest, now()]);
    return fence(head);
  });
}

function checkedCheckpoint(update: Uint8Array, digest: string) {
  if (!update.length || update.length > CHECKPOINT_BYTES || sha(update) !== digest) {
    fail(409, "checkpoint-integrity", "The checkpoint failed archive validation");
  }
  return update;
}

function decodeArchivedBlob(payload: Uint8Array | null, size: number | null, digest: string) {
  let update: Uint8Array;
  try {
    if (!payload || !size || size > CHECKPOINT_BYTES) throw new Error();
    update = inflateRawSync(payload, { maxOutputLength: size });
    if (update.length !== size) throw new Error();
  } catch { fail(409, "checkpoint-integrity", "The compressed archive failed validation"); }
  return checkedCheckpoint(update, digest);
}

async function retainCheckpoint(query: Query, docId: string, digest: string, update: Uint8Array) {
  checkedCheckpoint(update, digest);
  const [retained] = await query<{ size_bytes: number; payload: Uint8Array }>(
    "SELECT size_bytes, payload FROM document_command_checkpoint_blobs WHERE doc_id = $1 AND digest = $2", [docId, digest]);
  if (retained) {
    decodeArchivedBlob(retained.payload, retained.size_bytes, digest);
    return;
  }
  await query(`INSERT INTO document_command_checkpoint_blobs(doc_id, digest, size_bytes, payload)
    VALUES ($1, $2, $3, $4)`, [docId, digest, update.length, deflateRawSync(update, { level: 3 })]);
}

async function rollover(query: Query, docId: string, head: Head, update: Uint8Array, reason: SealReason, replacement = update) {
  const next = { generation: uid(), revision: 0, digest: replacement === update ? head.digest : sha(replacement) };
  await retainCheckpoint(query, docId, head.digest, update);
  if (head.base_digest !== head.digest) await retainCheckpoint(query, docId, head.base_digest, head.base_state);
  await query(`INSERT INTO document_command_archives(doc_id, generation, revision, digest, checkpoint, base_digest, base_state)
    VALUES ($1, $2, $3, $4, $5, $6, $5)`,
  [docId, head.generation, head.revision, head.digest, Buffer.alloc(0), head.base_digest]);
  await query(`INSERT INTO document_command_seals(doc_id, generation, successor, reason, sealed_at, title, checkpoint_digest,
    base_digest, registered_writers, acknowledged_writers)
    SELECT d.id, $2, $3, $4, $5, d.title, $6, $7, COUNT(w.actor)::integer,
      COUNT(w.actor) FILTER (WHERE w.acknowledged_revision = $8 AND COALESCE(w.acknowledged_digest, $6) = $6)::integer
    FROM documents d LEFT JOIN document_command_writers w ON w.doc_id = d.id AND w.generation = $2
    WHERE d.id = $1 GROUP BY d.id, d.title`,
  [docId, head.generation, next.generation, reason, now(), head.digest, head.base_digest, head.revision]);
  await query(`UPDATE document_command_heads SET generation = $2, revision = 0, digest = $4, base_digest = $4, base_state = $3 WHERE doc_id = $1`,
    [docId, next.generation, replacement, next.digest]);
  await enforceArchiveBudget(query, docId, replacement.length);
  return fence(next);
}

function readFrontier(body: unknown) {
  const value = object(body, ["base", "revokeOutstanding"]);
  if (value.revokeOutstanding !== undefined && typeof value.revokeOutstanding !== "boolean") {
    fail(400, "invalid-frontier", "Expected an explicit revocation decision");
  }
  return { base: readFence(value.base), revoke: value.revokeOutstanding === true };
}

async function requireFrontier(query: Query, docId: string, head: Head, base: Fence, revoke: boolean) {
  requireHead(head, base);
  if (revoke) return;
  const [outstanding] = await query<{ count: number }>(`SELECT COUNT(*) AS count FROM document_command_writers
    WHERE doc_id = $1 AND generation = $2 AND (acknowledged_revision IS DISTINCT FROM $3 OR
      COALESCE(acknowledged_digest, $4) <> $4)`, [docId, head.generation, head.revision, head.digest]);
  if (outstanding.count) fail(409, "frontier-incomplete", "Registered writers must acknowledge or be revoked");
}

export async function sealCommandGeneration(docId: string, session: IssuedSession, body: unknown) {
  const { base, revoke } = readFrontier(body);
  const next = await db.transaction(async query => {
    const { head, update, role } = await access(query, docId, session, true);
    if (role !== "owner") fail(403, "owner-only", "Only the owner can close a generation");
    await requireFrontier(query, docId, head, base, revoke);
    await requireAnchoredCheckpoint(update);
    requireFresh(session);
    return rollover(query, docId, head, update, "owner");
  });
  publishCommandEvent({ kind: "generation", docId, fence: next });
  return next;
}

async function scopedSnapshot(query: Query, docId: string, snapshotId: string) {
  const [snapshot] = await query<HistoricalContent & { name: string }>(`SELECT title, text, document_state, content_format, name
    FROM snapshots WHERE doc_id = $1 AND id = $2 FOR SHARE`, [docId, snapshotId]);
  if (!snapshot) fail(404, "snapshot-not-found", "Saved version not found");
  return snapshot;
}

async function archivedContent(query: Query, docId: string, generation: string) {
  const [row] = await query<{ checkpoint: Uint8Array; base_state: Uint8Array; digest: string; base_digest: string;
    checkpoint_digest: string | null; retained_base_digest: string | null; final_payload: Uint8Array | null;
    final_size: number | null; base_payload: Uint8Array | null; base_size: number | null; title: string }>(`
    SELECT a.checkpoint, a.base_state, a.digest, a.base_digest, s.checkpoint_digest, s.base_digest AS retained_base_digest,
      terminal.payload AS final_payload, terminal.size_bytes AS final_size,
      origin.payload AS base_payload, origin.size_bytes AS base_size, COALESCE(s.title, d.title) AS title
    FROM document_command_archives a JOIN documents d ON d.id = a.doc_id
    LEFT JOIN document_command_seals s ON s.doc_id = a.doc_id AND s.generation = a.generation
    LEFT JOIN document_command_checkpoint_blobs terminal ON terminal.doc_id = a.doc_id AND terminal.digest = s.checkpoint_digest
    LEFT JOIN document_command_checkpoint_blobs origin ON origin.doc_id = a.doc_id AND origin.digest = s.base_digest
    WHERE a.doc_id = $1 AND a.generation = $2`, [docId, generation]);
  if (!row) fail(404, "archive-not-found", "Archived generation not found");
  let update: Uint8Array;
  if (row.checkpoint_digest === null) {
    checkedCheckpoint(row.base_state, row.base_digest);
    update = checkedCheckpoint(row.checkpoint, row.digest);
  } else {
    if (row.checkpoint_digest !== row.digest || row.retained_base_digest !== row.base_digest) {
      fail(409, "checkpoint-integrity", "The archive references the wrong checkpoint");
    }
    decodeArchivedBlob(row.base_payload, row.base_size, row.base_digest);
    update = decodeArchivedBlob(row.final_payload, row.final_size, row.digest);
  }
  return { title: row.title, text: "", document_state: update, content_format: COMMAND_DOCUMENT_FORMAT, name: generation };
}

export async function commandHistory(docId: string, session: IssuedSession, offset = 0) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > Math.ceil(ARCHIVE_BYTES / 512)) {
    fail(400, "invalid-history-page", "Invalid history page offset");
  }
  const pageSize = 100;
  return db.transaction(async query => {
    const { head, update } = await access(query, docId, session, false);
    const generations = await query<{ generation: string; revision: number; digest: string; base_digest: string;
      reason: SealReason | null; successor: string | null; sealed_at: number | null; registered_writers: number | null;
      acknowledged_writers: number | null }>(`SELECT a.generation, a.revision, a.digest, a.base_digest,
      s.reason, s.successor, s.sealed_at, s.registered_writers, s.acknowledged_writers
      FROM document_command_archives a LEFT JOIN document_command_seals s ON s.doc_id = a.doc_id AND s.generation = a.generation
      WHERE a.doc_id = $1 ORDER BY s.sealed_at DESC NULLS LAST, a.generation LIMIT $2 OFFSET $3`, [docId, pageSize + 1, offset]);
    requireFresh(session);
    return { current: fence(head), commandLimit: COMMANDS_PER_GENERATION,
      checkpointBytes: CHECKPOINT_BYTES, retainedBytes: ARCHIVE_BYTES, generations: generations.slice(0, pageSize),
      nextOffset: generations.length > pageSize ? offset + pageSize : null,
      usage: { checkpointBytes: update.length, retainedBytes: await retainedHistoryBytes(query, docId, update.length) } };
  });
}

export async function readCommandArchive(docId: string, generation: string, session: IssuedSession) {
  return db.transaction(async query => {
    await access(query, docId, session, false);
    const [document] = await query<{ category: string }>("SELECT category FROM documents WHERE id = $1", [docId]);
    const snapshot = await archivedContent(query, docId, id(generation));
    const projection = await readHistory(snapshot, document.category);
    await verifyHistoryMedia(query, docId, projection);
    requireFresh(session);
    return projection;
  });
}

export async function historySnapshot(docId: string, snapshotId: string, session: IssuedSession) {
  if (!experimentalAuthorityEnabled) fail(404, "authority-disabled", "Not found");
  return db.transaction(async query => {
    const { document } = await scoped(query, docId, session, false, false, false);
    const snapshot = await scopedSnapshot(query, docId, snapshotId);
    if (document.content_format !== COMMAND_DOCUMENT_FORMAT || historyFormat(snapshot) !== COMMAND_DOCUMENT_FORMAT) {
      requireMigration();
    }
    const projection = await readHistory(snapshot, document.category);
    await verifyHistoryMedia(query, docId, projection);
    requireFresh(session);
    return { ...projection, name: snapshot.name, sourceFormat: historyFormat(snapshot) };
  });
}

async function writeCommandSnapshot(query: Query, docId: string, userId: string, name: string, update: Uint8Array) {
  const sid = uid();
  await query(`INSERT INTO snapshots (id, doc_id, name, title, text, document_state, created_by, created_at, content_format)
    SELECT $2, id, $3, title, content_text, $4, $5, $6, $7 FROM documents WHERE id = $1`,
  [docId, sid, name, update, userId, now(), COMMAND_DOCUMENT_FORMAT]);
  return sid;
}

export async function captureCommandSnapshot(docId: string, session: IssuedSession, name: string) {
  return db.transaction(async query => {
    const { role, update } = await access(query, docId, session, true);
    if (role !== "owner") fail(403, "owner-only", "Only the owner can save versions");
    await requireAnchoredCheckpoint(update);
    requireFresh(session);
    const id = await writeCommandSnapshot(query, docId, session.userId, name, update);
    await enforceArchiveBudget(query, docId, update.length);
    return id;
  });
}

async function restoreCommandHistory(docId: string, session: IssuedSession, body: unknown,
  source: (query: Query) => Promise<HistoricalContent & { name: string }>) {
  const { base, revoke } = readFrontier(body);
  const result = await db.transaction(async query => {
    const { role, head, update } = await access(query, docId, session, true);
    if (role !== "owner") fail(403, "owner-only", "Only the owner can restore versions");
    await requireFrontier(query, docId, head, base, revoke);
    const [document] = await query<{ category: string }>("SELECT category FROM documents WHERE id = $1", [docId]);
    const snapshot = await source(query);
    const projection = await readHistory(snapshot, document.category);
    await verifyHistoryMedia(query, docId, projection);
    const runtime = await compiler();
    let replacement: Uint8Array;
    try { replacement = runtime.convertMigrationContent(projection, snapshot.title, uid(), update); }
    catch (error) { fail(409, "incompatible-history", error instanceof Error ? error.message.slice(0, 240) : "Restore failed"); }
    if (replacement.length > CHECKPOINT_BYTES) fail(413, "history-limit", "The restored checkpoint exceeds the size limit");
    const backupId = await writeCommandSnapshot(query, docId, session.userId, `Backup before restoring "${snapshot.name}"`, update);
    requireFresh(session);
    const next = await rollover(query, docId, head, update, "restore", replacement);
    await query(`UPDATE documents SET title = $2, document_state = $3, content_text = $4, word_count = $5, updated_at = $6 WHERE id = $1`,
      [docId, snapshot.title, replacement, projection.summary.text, projection.summary.count, now()]);
    return { ...next, backupId, ok: true };
  });
  publishCommandEvent({ kind: "generation", docId, fence: result });
  return result;
}

export function restoreCommandSnapshot(docId: string, snapshotId: string, session: IssuedSession, body: unknown) {
  return restoreCommandHistory(docId, session, body, async query => {
    const snapshot = await scopedSnapshot(query, docId, snapshotId);
    if (historyFormat(snapshot) !== COMMAND_DOCUMENT_FORMAT) requireMigration();
    return snapshot;
  });
}

export function restoreCommandArchive(docId: string, generation: string, session: IssuedSession, body: unknown) {
  return restoreCommandHistory(docId, session, body, query => archivedContent(query, docId, id(generation)));
}

/** A Trash restore never reopens a generation that previously accepted writes. */
export async function restoreTrashedDocument(docId: string, session: IssuedSession) {
  const next = await db.transaction(async query => {
    const { document, role } = await scoped(query, docId, session, true, true);
    if (role !== "owner") fail(403, "owner-only", "Only the owner can restore a document");
    let newHead: Fence | undefined;
    if (document.content_format === COMMAND_DOCUMENT_FORMAT && document.deleted_at !== null) {
      const { head, update } = await storedHead(query, docId, document);
      newHead = await rollover(query, docId, head, update, "trash");
    }
    await query("UPDATE documents SET deleted_at = NULL WHERE id = $1", [docId]);
    return newHead;
  });
  if (next) publishCommandEvent({ kind: "generation", docId, fence: next });
}

export async function trashCommandDocument(docId: string, session: IssuedSession) {
  return db.transaction(async query => {
    const { document, role } = await scoped(query, docId, session, true, true);
    if (role !== "owner" || document.content_format !== COMMAND_DOCUMENT_FORMAT) {
      fail(403, "owner-only", "Only the owner can delete a command document");
    }
    requireFresh(session);
    await query("UPDATE documents SET deleted_at = $1 WHERE id = $2 AND deleted_at IS NULL", [now(), docId]);
  });
}

/** Asset reservations do not change the CRDT checkpoint. They still recheck
 * the authenticated editor and the live document at the storage boundary. */
export async function writeCommandMedia<T>(docId: string, session: IssuedSession, persist: (query: Query) => Promise<T>) {
  if (!experimentalAuthorityEnabled) fail(404, "authority-disabled", "Not found");
  return db.transaction(async query => {
    const { document } = await scoped(query, docId, session, true);
    if (document.content_format !== COMMAND_DOCUMENT_FORMAT) fail(409, "format-mismatch", "The document format changed");
    requireFresh(session);
    return persist(query);
  });
}

export async function permanentlyDeleteDocument(docId: string, session: IssuedSession) {
  await db.transaction(async query => {
    const { document, role } = await scoped(query, docId, session, true, true);
    if (role !== "owner") fail(403, "owner-only", "Only the owner can delete a document");
    if (document.deleted_at === null) fail(400, "move-to-trash", "Move the document to Trash first");
    if (document.content_format !== LEGACY_DOCUMENT_FORMAT) {
      await query("INSERT INTO erased_document_ids(id) VALUES ($1) ON CONFLICT DO NOTHING", [docId]);
    }
    await query("DELETE FROM documents WHERE id = $1", [docId]);
  });
  clearVerifiedHeads(docId);
  await evictAuthorityReplay(docId);
}
