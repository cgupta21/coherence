import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { workspacePresence } from "./workspacePresence";
import type { ServerWebSocket } from "bun";
import { db, now } from "./db";
import { getUser, roleFor, type Role } from "./auth";
import { FRAGMENT, markdownToFragment } from "./richText";
import { readTextField, replaceContent, seed, summarize } from "./kinds";
import { CODE_FORMAT_CLOSE } from "./codeWorkspace";
import { compatibleCodeUpdate } from "./codeWorkspaceSync";
import { SerialSaver } from "./saver";
import { onSessionInvalidated, sessionFresh } from "./session";
import { AWARENESS_MAX_BYTES, sanitizeAwareness, takeAwarenessToken, type AwarenessBudget } from "./awareness";
import { shutdown } from "./shutdown";
import { MAX_SYNC_FRAME_BYTES } from "./syncLimits";
import { LEGACY_DOCUMENT_FORMAT, LEGACY_MIGRATED_CLOSE } from "./documentFormat";
import { CommandAuthorityError } from "./commandAuthority";

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
export const MSG_CHAT = 2;
const MSG_ACK = 3;
const MSG_HEARTBEAT = 4;
const MSG_ROLE = 5;

export interface ChatBroadcastEvent {
  type: "message" | "edit" | "delete";
  message?: {
    id: string;
    docId: string;
    userId: string;
    userName: string;
    text: string;
    createdAt: number;
    editedAt?: number | null;
    deletedAt?: number | null;
    mentions?: string[];
  };
  messageId?: string;
  docId?: string;
  deletedAt?: number;
}

export interface ConnData {
  docId: string;
  userId: string;
  userName: string;
  role: Role;
  /** the session version this socket authenticated with (a mismatch later means the session was revoked) */
  tokenVersion: number;
  /** Absolute deadline from the verified issuing JWT, in epoch milliseconds. */
  expiresAt: number;
  expiryTimer?: ReturnType<typeof setTimeout>;
  authorizationRevision?: number;
  opening?: boolean;
  pendingMessages?: Uint8Array[];
  pendingBytes?: number;
  /** awareness client ids this connection controls */
  controlled: Set<number>;
  awarenessId?: number;
  awarenessBudget?: AwarenessBudget;
  userAvatar?: string | null;
  rejectedWrite?: boolean;
  closed?: boolean;
  ackPending?: boolean;
  codeHandshake?: { supported: boolean; ready: boolean; stateVector?: Uint8Array };
}
type Conn = ServerWebSocket<ConnData>;
// Includes connections still waiting for asynchronous admission, not only room members.
const connections = new Set<Conn>();

function endConnection(c: Conn, code: number, reason: string) {
  if (c.data.closed) return;
  onClose(c); // Disable processing/delivery synchronously, before the close event arrives.
  c.close(code, reason);
}

function freshConnection(c: Conn) {
  if (c.data.closed) return false;
  if (deletingAccount?.userId === c.data.userId || deletingAccount?.documents.has(c.data.docId)) {
    endConnection(c, 1012, "account deletion in progress");
    return false;
  }
  if (sessionFresh(c.data)) return true;
  endConnection(c, 4401, "session expired");
  return false;
}

function armExpiry(c: Conn) {
  if (!freshConnection(c)) return;
  // A week-long session exceeds some timer implementations' range; cap each leg.
  c.data.expiryTimer = setTimeout(() => {
    c.data.expiryTimer = undefined;
    armExpiry(c);
  }, Math.min(c.data.expiresAt - Date.now(), 2_147_483_647));
  c.data.expiryTimer.unref?.();
}

onSessionInvalidated(kickAllForUser);

interface StoredDoc {
  document_state: Uint8Array | null;
  category: string;
  content_format: string;
  content_text: string;
  title: string;
  tags: string;
}

class Room {
  doc = new Y.Doc();
  awareness: awarenessProtocol.Awareness;
  conns = new Set<Conn>();
  private saver: SerialSaver<RoomSnapshot>;
  private lastActivity = new Map<string, number>();
  closeTimer: ReturnType<typeof setTimeout> | null = null;
  category: string;

  constructor(public id: string, row: StoredDoc | null) {
    this.category = row?.category ?? "doc";
    if (row?.document_state) Y.applyUpdate(this.doc, row.document_state);
    else if (row && (row.category === "doc" || row.category === "note")) {
      this.doc.getMap("meta").set("title", row.title);
      this.doc.getMap("meta").set("tags", JSON.parse(row.tags));
      if (row.content_text) markdownToFragment(row.content_text, this.doc.getXmlFragment(FRAGMENT));
    }
    this.saver = new SerialSaver<RoomSnapshot>({
      snapshot: () => this.snapshot(),
      write: (snap) => this.write(snap),
      delayMs: 800,
      retryMs: 2000,
      onError: (err) => console.error(`[sync] saving document ${this.id} failed (will retry):`, err),
    });
    if (this.migrateLegacyText()) this.saver.markDirty(); // a migrated document must be written back

    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.awareness.setLocalState(null); // server is not a participant

    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.writeUpdate(enc, update);
      const msg = encoding.toUint8Array(enc);
      for (const c of this.conns) {
        if (c !== origin && c.data.codeHandshake?.ready !== false) safeSend(c, msg);
      }
      this.saver.markDirty();
      const conn = origin as Conn | undefined;
      if (conn && typeof conn === "object" && "data" in conn) {
        void this.logEdit(conn.data.userId, conn.data.userName).catch((error) => {
          console.error(`[sync] activity logging for ${this.id} failed:`, error);
        });
      }
    });

    this.awareness.on(
      "update",
      (
        { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown
      ) => {
        const changed = added.concat(updated, removed);
        const conn = origin as Conn | null;
        if (conn && typeof conn === "object" && "data" in conn) {
          added.concat(updated).forEach((id) => conn.data.controlled.add(id));
          removed.forEach((id) => conn.data.controlled.delete(id));
        }
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_AWARENESS);
        encoding.writeVarUint8Array(
          enc,
          awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed)
        );
        const msg = encoding.toUint8Array(enc);
        for (const c of this.conns) safeSend(c, msg);
      }
    );
  }

  /** Older versions kept plain Markdown in a Y.Text "content"; move it into the rich-text structure once. */
  private migrateLegacyText(): boolean {
    const legacy = this.doc.getText("content");
    const frag = this.doc.getXmlFragment(FRAGMENT);
    if (legacy.length === 0 || frag.length > 0) return false;
    const md = legacy.toString();
    this.doc.transact(() => {
      markdownToFragment(md, frag);
      legacy.delete(0, legacy.length);
    }, "migration");
    return true;
  }

  private async logEdit(userId: string, userName: string) {
    const t = now();
    const last = this.lastActivity.get(userId) ?? 0;
    if (t - last < 2 * 60_000) return; // at most one "edited" entry per 2 minutes
    this.lastActivity.set(userId, t);
    await db.run(
      "INSERT INTO activity (doc_id, user_id, action, created_at) VALUES ($1, $2, $3, $4)",
      [this.id, userId, `${userName} edited`, t]
    );
  }

  /** Capture everything that gets written, synchronously (called at the start of each write). */
  private snapshot(): RoomSnapshot {
    const { text, count } = summarize(this.doc, this.category);
    const meta = this.doc.getMap("meta");
    const title = readTextField(meta, "title").slice(0, 300) || "Untitled Document";
    const rawTags = meta.get("tags");
    const tags = Array.isArray(rawTags)
      ? rawTags.filter((t): t is string => typeof t === "string").slice(0, 30)
      : [];
    return { state: Y.encodeStateAsUpdate(this.doc), text, words: count, title, tags };
  }

  private async write(s: RoomSnapshot) {
    const affected = await db.run(
      `UPDATE documents
          SET document_state = $1, content_text = $2, word_count = $3,
              title = $4, tags = $5, updated_at = $6
        WHERE id = $7 AND content_format = $8`,
      [Buffer.from(s.state), s.text, s.words, s.title, JSON.stringify(s.tags), now(), this.id, LEGACY_DOCUMENT_FORMAT]
    );
    if (affected !== 1) throw new Error("Document disappeared before persistence");
  }

  /** True when there are edits that have not been written yet. */
  get dirty() {
    return this.saver.dirty;
  }

  /**
   * Write the document now. Writes for one document are serialised and always carry the newest
   * state, so overlapping calls can never let an older snapshot overwrite a newer one.
   * Rejects if the database write fails (the room stays dirty and is retried automatically).
   */
  persist(): Promise<void> {
    return this.saver.flush();
  }

  whenDurable(): Promise<void> {
    return this.saver.whenDurable();
  }

  get pendingFences() { return this.saver.pendingFences; }

  forgetActivity(userId: string) { this.lastActivity.delete(userId); }

  /** Fire-and-forget persist that never produces an unhandled rejection. */
  persistQuietly() {
    this.persist().catch(() => {
      /* logged by the saver, retried automatically */
    });
  }

  /** Release memory. Only call after a successful persist(). */
  dispose() {
    this.saver.close();
    this.awareness.destroy();
    this.doc.destroy();
  }
}

interface RoomSnapshot {
  state: Uint8Array;
  text: string;
  words: number;
  title: string;
  tags: string[];
}

const rooms = new Map<string, Room>();
const roomLoads = new Map<string, Promise<Room>>();
const migrating = new Set<string>();

function requireLegacyRoomAvailable(id: string) {
  if (migrating.has(id)) throw new CommandAuthorityError(409, "migration-in-progress", "Legacy writes are temporarily paused");
}

/** Freeze admission synchronously, then flush every already applied edit. */
export async function withLegacyMigrationFence<T>(id: string, convert: () => Promise<{ result: T; migrated: boolean }>) {
  requireLegacyRoomAvailable(id);
  migrating.add(id);
  try {
    await roomLoads.get(id)?.catch(() => {});
    await rooms.get(id)?.persist();
    const { result, migrated } = await convert();
    if (migrated) {
      for (const conn of connections) {
        if (conn.data.docId === id) endConnection(conn, LEGACY_MIGRATED_CLOSE, "Legacy draft requires reconciliation");
      }
      const room = rooms.get(id);
      if (room?.closeTimer) clearTimeout(room.closeTimer);
      rooms.delete(id);
      room?.dispose();
    }
    return result;
  } finally { migrating.delete(id); }
}

let deletingAccount: { userId: string; documents: Set<string> } | undefined;

/** Temporarily stop affected socket traffic while the database transaction runs. */
export function fenceAccountSockets(userId: string, ids: string[]) {
  deletingAccount = { userId, documents: new Set(ids) };
  return async (committed: boolean) => {
    try {
      if (!committed) return;
      kickAllForUser(userId);
      for (const room of rooms.values()) room.forgetActivity(userId);
      for (const id of ids) {
        kickUser(id);
        await roomLoads.get(id)?.catch(() => {});
        const room = rooms.get(id);
        if (room?.closeTimer) clearTimeout(room.closeTimer);
        room?.dispose();
        rooms.delete(id);
      }
    } finally { deletingAccount = undefined; }
  };
}

export async function getRoom(id: string): Promise<Room> {
  requireLegacyRoomAvailable(id);
  const existing = rooms.get(id);
  if (existing) {
    if (existing.closeTimer) {
      clearTimeout(existing.closeTimer);
      existing.closeTimer = null;
    }
    return existing;
  }

  let loading = roomLoads.get(id);
  if (!loading) {
    loading = (async () => {
      const row = await db.get<StoredDoc>(
        "SELECT document_state, category, content_format, content_text, title, tags FROM documents WHERE id = $1",
        [id]
      );
      if (!row) throw new CommandAuthorityError(404, "document-not-found", "Document not found");
      if (row.content_format !== LEGACY_DOCUMENT_FORMAT) {
        throw new CommandAuthorityError(409, "legacy-migrated", "Command documents cannot open a legacy room");
      }
      const room = new Room(id, row);
      rooms.set(id, room);
      return room;
    })();
    roomLoads.set(id, loading);
    void loading.then(() => roomLoads.delete(id), () => roomLoads.delete(id));
  }

  const room = await loading;
  requireLegacyRoomAvailable(id);
  if (room.closeTimer) {
    clearTimeout(room.closeTimer);
    room.closeTimer = null;
  }
  return room;
}

/** Build a brand-new document's CRDT state (used by REST create). `markdown` is converted to rich text. */
export function initialDoc(title: string, markdown: string, tags: string[], category = "doc", initializeContent = true) {
  const doc = new Y.Doc();
  doc.transact(() => {
    doc.getMap("meta").set("title", title);
    doc.getMap("meta").set("tags", tags);
    if (markdown) markdownToFragment(markdown, doc.getXmlFragment(FRAGMENT));
    if (initializeContent) seed(doc, category);
  });
  const state = Y.encodeStateAsUpdate(doc);
  const { text, count } = summarize(doc, category);
  doc.destroy();
  return { state, text, count };
}

/**
 * Apply a snapshot to the live document as a *new* CRDT update (history is not rewound),
 * so every connected client converges on the restored content.
 */
export async function applySnapshot(
  docId: string,
  snap: { title: string; text: string; document_state: Uint8Array | null }
) {
  const room = await getRoom(docId);
  requireLegacyRoomAvailable(docId);
  room.doc.transact(() => {
    if (snap.document_state) {
      const old = new Y.Doc();
      Y.applyUpdate(old, snap.document_state);
      replaceContent(room.doc, old, room.category);
      old.destroy();
    } else {
      // snapshot made before rich text existed: rebuild from its Markdown text
      const frag = room.doc.getXmlFragment(FRAGMENT);
      frag.delete(0, frag.length);
      markdownToFragment(snap.text, frag);
    }
    const meta = room.doc.getMap("meta");
    const title = meta.get("title");
    if (title && typeof title === "object" && "sharedText" in title && typeof title.sharedText === "string") {
      const text = room.doc.getText(title.sharedText);
      text.delete(0, text.length);
      text.insert(0, snap.title);
    } else meta.set("title", snap.title);
  }, "restore");
  await room.persist();
  if (room.conns.size === 0) scheduleClose(room);
}

/** Read the live (possibly not yet persisted) text, title and full CRDT state of a document. */
export async function liveState(docId: string) {
  const room = await getRoom(docId);
  requireLegacyRoomAvailable(docId);
  const { text } = summarize(room.doc, room.category);
  const title = readTextField(room.doc.getMap("meta"), "title") || "Untitled Document";
  const state = Y.encodeStateAsUpdate(room.doc);
  if (room.conns.size === 0) scheduleClose(room);
  return { text, title, state };
}

/** Force-close sockets of a document (deleted / access revoked). */
export function kickUser(docId: string, userId?: string) {
  const room = rooms.get(docId);
  for (const c of new Set([...connections, ...(room?.conns ?? [])])) {
    if (c.data.docId !== docId) continue;
    if (!userId || c.data.userId === userId) endConnection(c, 4403, "access revoked");
  }
}

/** Close every live socket a user has (their session was revoked: logout, password change, ...). */
export function kickAllForUser(userId: string) {
  workspacePresence.remove(userId);
  const all = new Set([...connections, ...[...rooms.values()].flatMap(room => [...room.conns])]);
  for (const c of all) if (c.data.userId === userId) endConnection(c, 4401, "session ended");
}

/**
 * Re-check every live connection against the database: the user must still exist with the same
 * session version, still have access to the document, and the document must not be deleted.
 * Roles are refreshed. This closes the gap for changes made on another server instance or
 * missed by an immediate kick. Returns how many sockets were closed.
 */
let revalidation: Promise<number> | null = null;
let authorizationUnavailable = false;
const sweepStats = { sweeps: 0, coalesced: 0, queries: 0, failures: 0, overruns: 0, lastMs: 0 };
/** Internal aggregate diagnostics only; no public route, content or identifiers. */
export function synchronizationDiagnostics() {
  return { rooms: rooms.size, loadingRooms: roomLoads.size, connections: connections.size,
    pendingFences: [...rooms.values()].reduce((n, room) => n + room.pendingFences, 0),
    dirtyRooms: [...rooms.values()].filter(room => room.dirty).length,
    revalidation: { ...sweepStats, running: revalidation !== null, unavailable: authorizationUnavailable } };
}
export function revalidateConnections(): Promise<number> {
  if (revalidation) { sweepStats.coalesced++; return revalidation; }
  if (shutdown.reason) return Promise.resolve(0);
  revalidation = sweepConnections().finally(() => { revalidation = null; });
  return revalidation;
}

async function sweepConnections(): Promise<number> {
  const started = performance.now();
  sweepStats.sweeps++;
  let closed = 0;
  let timedOut = false;
  const close = (c: Conn, code: number, reason: string) => { if (!c.data.closed) { endConnection(c, code, reason); closed++; } };
  const timeout = setTimeout(() => {
    timedOut = authorizationUnavailable = true;
    sweepStats.overruns++;
    for (const c of [...connections]) close(c, 1011, "Authorization unavailable");
    // A driver/embedded read that ignores its own deadline cannot leave an
    // immortal coalescing guard. Retire fail-closed; the normal drain retains
    // ownership while accepted writes are flushed, with its existing hard limit.
    console.error("[ws] authorization sweep exceeded 10000ms; retiring instance");
    shutdown.request("authorization-timeout");
  }, 10_000);
  timeout.unref?.();
  try {
    const pairs = new Map<string, { doc: string; user: string; sockets: { c: Conn; revision: number | undefined }[] }>();
    for (const room of rooms.values()) for (const c of [...room.conns]) {
      if (c.data.opening || !freshConnection(c)) continue; // admission has its own fresh checks
      const key = JSON.stringify([c.data.docId, c.data.userId]);
      const pair = pairs.get(key) ?? { doc: c.data.docId, user: c.data.userId, sockets: [] };
      pair.sockets.push({ c, revision: c.data.authorizationRevision }); pairs.set(key, pair);
    }
    const entries = [...pairs.values()];
    for (let i = 0; i < entries.length && !timedOut; i += 128) {
      const batch = entries.slice(i, i + 128);
      try {
        sweepStats.queries++;
        const rows = await db.query<{ doc_id: string; user_id: string; document_id: string | null; deleted_at: number | null; content_format: string | null; token_version: number | null; role: Role | null }>(
          `/* authorization sweep */ SELECT p.doc_id,p.user_id,d.id AS document_id,d.deleted_at,d.content_format,u.token_version,
             CASE WHEN d.owner_id=p.user_id THEN 'owner' ELSE c.role END AS role
           FROM unnest($1::text[],$2::text[]) AS p(doc_id,user_id)
           LEFT JOIN documents d ON d.id=p.doc_id
           LEFT JOIN users u ON u.id=p.user_id
           LEFT JOIN document_collaborators c ON c.doc_id=p.doc_id AND c.user_id=p.user_id`,
          [batch.map(p => p.doc), batch.map(p => p.user)], { timeoutMs: 5000 });
        if (timedOut) break;
        const byPair = new Map(rows.map(row => [JSON.stringify([row.doc_id, row.user_id]), row]));
        for (const pair of batch) for (const { c, revision } of pair.sockets) {
          if (!freshConnection(c)) continue;
          const row = byPair.get(JSON.stringify([pair.doc, pair.user]));
          if (!row?.document_id || row.deleted_at || !row.role || row.content_format !== LEGACY_DOCUMENT_FORMAT) close(c, 4403, "access revoked");
          else if (row.token_version === null || row.token_version !== c.data.tokenVersion) close(c, 4401, "session ended");
          else if (revision === c.data.authorizationRevision && c.data.role !== row.role) {
            c.data.role = row.role;
            sendRole(c);
          }
        }
      } catch {
        sweepStats.failures++;
        for (const pair of batch) for (const { c } of pair.sockets) close(c, 1011, "Authorization unavailable");
      }
    }
  } finally { clearTimeout(timeout); authorizationUnavailable = timedOut; sweepStats.lastMs = performance.now() - started; }
  return closed;
}

function sendRole(c: Conn) {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MSG_ROLE);
  encoding.writeVarString(enc, c.data.role);
  safeSend(c, encoding.toUint8Array(enc));
}

/** Push a role change to live connections of a user. */
export function updateRole(docId: string, userId: string, role: Role) {
  const room = rooms.get(docId);
  for (const c of new Set([...connections, ...(room?.conns ?? [])])) {
    if (c.data.docId === docId && c.data.userId === userId) {
      c.data.authorizationRevision = (c.data.authorizationRevision ?? 0) + 1;
      c.data.role = role;
      sendRole(c);
    }
  }
}

/** Broadcast a chat event to all connected users in a document room. */
export function broadcastChat(docId: string, event: ChatBroadcastEvent) {
  const room = rooms.get(docId);
  if (!room) return;
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MSG_CHAT);
  encoding.writeVarString(enc, JSON.stringify(event));
  const msg = encoding.toUint8Array(enc);
  for (const c of room.conns) safeSend(c, msg);
}

const CLOSE_AFTER_MS = 30_000;
const CLOSE_RETRY_MS = 5_000;

function scheduleClose(room: Room, delay = CLOSE_AFTER_MS) {
  if (room.closeTimer || rooms.get(room.id) !== room) return;
  room.closeTimer = setTimeout(async () => {
    room.closeTimer = null;
    if (room.conns.size > 0) return; // someone rejoined
    try {
      await room.persist();
    } catch {
      // The write failed: keep the room (and its unsaved edits) in memory and try again shortly.
      scheduleClose(room, CLOSE_RETRY_MS);
      return;
    }
    // Re-check after the await: a client may have joined, or edited, while we were writing.
    if (room.conns.size > 0 || room.dirty || rooms.get(room.id) !== room) {
      if (room.conns.size === 0) scheduleClose(room, CLOSE_RETRY_MS);
      return;
    }
    rooms.delete(room.id);
    room.dispose();
  }, delay);
}

/** An HTTP upgrade may be rejected after loading; retire that idle room normally. */
export function releaseIdleRoom(docId: string) {
  const room = rooms.get(docId);
  if (room && room.conns.size === 0) scheduleClose(room);
}

function safeSend(c: Conn, msg: Uint8Array) {
  try {
    if (!freshConnection(c)) return;
    if (msg.byteLength > MAX_SYNC_FRAME_BYTES) { endConnection(c, 1009, "Synchronization message exceeds limit"); return; }
    if (c.getBufferedAmount?.() > MAX_SYNC_FRAME_BYTES || c.sendBinary(msg) === 0) {
      c.close(1013, "Slow connection; reconnect to synchronize");
    }
  } catch {
    /* socket closing */
  }
}

export async function onOpen(ws: Conn) {
  ws.data.opening = true;
  connections.add(ws);
  if (authorizationUnavailable) { endConnection(ws, 1011, "Authorization unavailable"); return; }
  armExpiry(ws);
  if (!freshConnection(ws)) return;
  if (migrating.has(ws.data.docId)) { endConnection(ws, 1013, "Migration in progress"); return; }
  let room: Room;
  try { room = await getRoom(ws.data.docId); }
  catch (error) {
    if (error instanceof CommandAuthorityError && error.code === "migration-in-progress") {
      endConnection(ws, 1013, "Migration in progress");
      return;
    }
    if (error instanceof CommandAuthorityError && error.code === "legacy-migrated") {
      endConnection(ws, LEGACY_MIGRATED_CLOSE, "Legacy draft requires reconciliation");
      return;
    }
    throw error;
  }
  try {
    const revision = ws.data.authorizationRevision;
    const user = await getUser(ws.data.userId);
    const role = await roleFor(ws.data.docId, ws.data.userId);
    const doc = await db.get<{ deleted_at: number | null; content_format: string }>(
      "SELECT deleted_at, content_format FROM documents WHERE id = $1", [ws.data.docId]);
    if (!freshConnection(ws)) { if (!room.conns.size) scheduleClose(room); return; }
    if (!user || user.token_version !== ws.data.tokenVersion) endConnection(ws, 4401, "session ended");
    else if (!role || !doc || doc.deleted_at) endConnection(ws, 4403, "access revoked");
    else if (doc.content_format !== LEGACY_DOCUMENT_FORMAT) endConnection(ws, LEGACY_MIGRATED_CLOSE, "Legacy draft requires reconciliation");
    else {
      ws.data.userName = user.name;
      ws.data.userAvatar = user.avatar;
      if (revision === ws.data.authorizationRevision) ws.data.role = role;
    }
  } catch { endConnection(ws, 1011, "Authorization unavailable"); }
  if (migrating.has(ws.data.docId)) { endConnection(ws, 1013, "Migration in progress"); return; }
  if (!freshConnection(ws)) {
    if (!room.conns.size) scheduleClose(room);
    return;
  }
  room.conns.add(ws);
  ws.data.opening = false;

  sendRole(ws);
  // Server -> client: sync step 1 so the client replies with what we are missing
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MSG_SYNC);
  syncProtocol.writeSyncStep1(enc, room.doc);
  safeSend(ws, encoding.toUint8Array(enc));

  const states = room.awareness.getStates();
  if (states.size > 0) {
    const e2 = encoding.createEncoder();
    encoding.writeVarUint(e2, MSG_AWARENESS);
    encoding.writeVarUint8Array(
      e2,
      awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(states.keys()))
    );
    safeSend(ws, encoding.toUint8Array(e2));
  }
  // Browser sync frames may arrive while admission queries are still awaiting the DB.
  // Process them only after admission succeeds, under the current deadline and role.
  const pending = ws.data.pendingMessages ?? [];
  ws.data.pendingMessages = undefined;
  ws.data.pendingBytes = 0;
  for (const frame of pending) onMessage(ws, frame);
}

export function onMessage(ws: Conn, data: ArrayBuffer | Uint8Array | string) {
  // Synchronous acceptance boundary: once applied, an edit persists even if the deadline
  // passes during the asynchronous saver. Every later frame and send checks again.
  if (!freshConnection(ws)) return;
  if (migrating.has(ws.data.docId)) { endConnection(ws, 1013, "Migration in progress"); return; }
  if (typeof data === "string") return;
  if (data.byteLength > MAX_SYNC_FRAME_BYTES) { endConnection(ws, 1009, "Synchronization message exceeds limit"); return; }
  if (ws.data.opening) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const size = (ws.data.pendingBytes ?? 0) + bytes.byteLength;
    if (bytes.byteLength > 16 * 1024 * 1024 || size > 32 * 1024 * 1024 || (ws.data.pendingMessages?.length ?? 0) >= 64) {
      endConnection(ws, 1009, "Admission buffer exceeded"); return;
    }
    (ws.data.pendingMessages ??= []).push(bytes.slice());
    ws.data.pendingBytes = size;
    return;
  }
  const room = rooms.get(ws.data.docId);
  if (!room || ws.data.closed || !room.conns.has(ws)) return;
  try {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    // Reject oversized WebSocket messages (defense in depth beyond Bun's maxPayloadLength)
    if (bytes.byteLength > 16 * 1024 * 1024) {
      console.error("[sync] message too large", bytes.byteLength);
      return;
    }
    const decoder = decoding.createDecoder(bytes);
    const type = decoding.readVarUint(decoder);

    if (type === MSG_HEARTBEAT) {
      safeSend(ws, new Uint8Array([MSG_HEARTBEAT]));
    } else if (type === MSG_SYNC) {
      const syncType = decoding.peekVarUint(decoder);
      const code = ws.data.codeHandshake;
      if (code) {
        decoding.readVarUint(decoder);
        const payload = decoding.readVarUint8Array(decoder);
        if (syncType === syncProtocol.messageYjsSyncStep1) {
          // The initial server state must not overwrite an incompatible local draft before
          // the server has had a chance to reject that draft in the other handshake direction.
          code.stateVector = payload;
        } else if (syncType === syncProtocol.messageYjsSyncStep2 || syncType === syncProtocol.messageYjsUpdate) {
          // The browser's step 2 includes any earlier local writes from this connection.
          if (!code.ready && syncType === syncProtocol.messageYjsUpdate) return;
          if (!compatibleCodeUpdate(room.doc, payload)) {
            ws.close(CODE_FORMAT_CLOSE, "Code draft needs manual recovery");
            return;
          }
          if (ws.data.role === "viewer") {
            if (!Y.snapshotContainsUpdate(Y.snapshot(room.doc), payload)) ws.data.rejectedWrite = true;
          } else {
            Y.applyUpdate(room.doc, payload, ws);
          }
          if (syncType === syncProtocol.messageYjsSyncStep2) code.ready = true;
        } else {
          ws.close(CODE_FORMAT_CLOSE, "Unsupported code update");
          return;
        }
        if (code.ready && code.stateVector) {
          const enc = encoding.createEncoder();
          encoding.writeVarUint(enc, MSG_SYNC);
          syncProtocol.writeSyncStep2(enc, room.doc, code.stateVector);
          code.stateVector = undefined;
          safeSend(ws, encoding.toUint8Array(enc));
        }
        return;
      }
      // Viewers may *ask* for state (step 1) but never write (step 2 / update).
      if (ws.data.role === "viewer" && syncType !== syncProtocol.messageYjsSyncStep1) {
        decoding.readVarUint(decoder);
        const update = decoding.readVarUint8Array(decoder);
        // Cached state is harmless, but unsent edits after a downgrade must not be acknowledged.
        if (!Y.snapshotContainsUpdate(Y.snapshot(room.doc), update)) ws.data.rejectedWrite = true;
        return;
      }
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.readSyncMessage(decoder, enc, room.doc, ws);
      if (encoding.length(enc) > 1) safeSend(ws, encoding.toUint8Array(enc));
    } else if (type === MSG_ACK) {
      if (ws.data.codeHandshake?.ready === false) return;
      const sequence = decoding.readVarUint(decoder);
      if (ws.data.ackPending) return; // one persistence fence per connection
      ws.data.ackPending = true;
      // WebSocket frames are ordered: all edits before this fence have been applied.
      // Do not tell the browser it is saved until the database write also succeeds.
      void room.whenDurable().then(() => {
        if (!room.conns.has(ws)) return;
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_ACK);
        encoding.writeVarUint(enc, sequence);
        encoding.writeVarUint(enc, ws.data.rejectedWrite ? 0 : 1);
        safeSend(ws, encoding.toUint8Array(enc));
      }).catch(() => ws.close(1011, "Could not persist document"))
        .finally(() => { ws.data.ackPending = false; });
    } else if (type === MSG_AWARENESS) {
      const rate = takeAwarenessToken(ws.data.awarenessBudget);
      ws.data.awarenessBudget = rate.budget;
      // Drop only excess ephemeral frames. Document updates and ACKs keep flowing.
      if (!rate.accepted) return;
      try {
      const rawUpdate = decoding.readVarUint8Array(decoder);
      // Include length decoding in the guarded path: truncated envelopes must not
      // escape into the generic message logger or bypass the Awareness budget.
      if (rawUpdate.byteLength > AWARENESS_MAX_BYTES) { endConnection(ws, 1009, "Awareness too large"); return; }
      // A browser session controls exactly one Awareness ID for its lifetime.
      const awarenessDecoder = decoding.createDecoder(rawUpdate);
      if (decoding.readVarUint(awarenessDecoder) !== 1) { endConnection(ws, 1008, "Invalid Awareness owner"); return; }
      const clientId = decoding.readVarUint(awarenessDecoder);
      const clock = decoding.readVarUint(awarenessDecoder);
      if (!Number.isSafeInteger(clientId) || clientId < 0 || !Number.isSafeInteger(clock) || clock < 0) throw new Error("Invalid Awareness clock");
      const conflict = clientId === room.doc.clientID ||
        (ws.data.awarenessId !== undefined && ws.data.awarenessId !== clientId) ||
        (ws.data.controlled.size > 0 && !ws.data.controlled.has(clientId)) ||
        [...room.conns].some((other) => other !== ws && (other.data.awarenessId === clientId || other.data.controlled.has(clientId)));
      if (conflict) { endConnection(ws, 1008, "Invalid Awareness owner"); return; }
      const parsed = JSON.parse(decoding.readVarString(awarenessDecoder));
      if (decoding.hasContent(awarenessDecoder) || decoding.hasContent(decoder)) throw new Error("Trailing Awareness data");
      const state = sanitizeAwareness(parsed, { doc: room.doc, category: room.category, userId: ws.data.userId, userName: ws.data.userName, avatar: ws.data.userAvatar });
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 1); encoding.writeVarUint(enc, clientId); encoding.writeVarUint(enc, clock); encoding.writeVarString(enc, JSON.stringify(state));
      ws.data.awarenessId = clientId;
      awarenessProtocol.applyAwarenessUpdate(
        room.awareness,
        encoding.toUint8Array(enc),
        ws
      );
      } catch { endConnection(ws, 1008, "Invalid Awareness state"); }
    }
  } catch (err) {
    console.error("[sync] bad message", err);
    if (ws.data.codeHandshake) ws.close(CODE_FORMAT_CLOSE, "Could not apply code update");
  }
}

export function onClose(ws: Conn) {
  if (ws.data.closed) return;
  if (ws.data.expiryTimer) clearTimeout(ws.data.expiryTimer);
  ws.data.expiryTimer = undefined;
  connections.delete(ws);
  ws.data.opening = false;
  ws.data.pendingMessages = undefined;
  ws.data.pendingBytes = 0;
  ws.data.closed = true;
  const room = rooms.get(ws.data.docId);
  if (!room) return;
  room.conns.delete(ws);
  const toRemove: number[] = [];
  for (const id of ws.data.controlled) {
    let stillControlled = false;
    for (const other of room.conns) {
      if (other.data.controlled.has(id)) {
        stillControlled = true;
        break;
      }
    }
    if (!stillControlled) toRemove.push(id);
  }
  if (toRemove.length > 0) {
    awarenessProtocol.removeAwarenessStates(room.awareness, toRemove, null);
  }
  room.persistQuietly();
  if (room.conns.size === 0) scheduleClose(room);
}

/**
 * Write every open document (used on shutdown). Resolves with the ids whose write failed so the
 * caller can report data that could not be saved instead of exiting silently.
 */
export async function flushAll(timeoutMs = 10_000): Promise<string[]> {
  const failed: string[] = [];
  const all = Promise.all(
    [...rooms.values()].map((room) =>
      room.persist().catch(() => {
        failed.push(room.id);
      })
    )
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    all.then(() => false),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), timeoutMs);
    }),
  ]);
  if (timer) clearTimeout(timer);
  if (timedOut) failed.push(...[...rooms.values()].filter((r) => r.dirty).map((r) => r.id));
  return [...new Set(failed)];
}

/** Drain live editors before saving and releasing the process's database lock. */
export function closeAllConnections() {
  for (const connection of [...connections]) endConnection(connection, 1012, "server restarting");
}

/** Stop room timers after the final save; a retired Render instance keeps only its HTTP listener. */
export function disposeAllRooms() {
  closeAllConnections();
  for (const room of rooms.values()) {
    if (room.closeTimer) clearTimeout(room.closeTimer);
    room.dispose();
  }
  rooms.clear();
}
