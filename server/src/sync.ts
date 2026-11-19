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
import { SerialSaver } from "./saver";

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
export const MSG_CHAT = 2;
const MSG_ACK = 3;
const MSG_HEARTBEAT = 4;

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
  /** awareness client ids this connection controls */
  controlled: Set<number>;
  rejectedWrite?: boolean;
  closed?: boolean;
  ackPending?: boolean;
}
type Conn = ServerWebSocket<ConnData>;

interface StoredDoc {
  document_state: Uint8Array | null;
  category: string;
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
        if (c !== origin) safeSend(c, msg);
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
        WHERE id = $7`,
      [Buffer.from(s.state), s.text, s.words, s.title, JSON.stringify(s.tags), now(), this.id]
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

export async function getRoom(id: string): Promise<Room> {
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
        "SELECT document_state, category FROM documents WHERE id = $1",
        [id]
      );
      const room = new Room(id, row);
      rooms.set(id, room);
      return room;
    })();
    roomLoads.set(id, loading);
    void loading.then(() => roomLoads.delete(id), () => roomLoads.delete(id));
  }

  const room = await loading;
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
  const { text } = summarize(room.doc, room.category);
  const title = readTextField(room.doc.getMap("meta"), "title") || "Untitled Document";
  const state = Y.encodeStateAsUpdate(room.doc);
  if (room.conns.size === 0) scheduleClose(room);
  return { text, title, state };
}

/** Force-close sockets of a document (deleted / access revoked). */
export function kickUser(docId: string, userId?: string) {
  const room = rooms.get(docId);
  if (!room) return;
  for (const c of [...room.conns]) {
    if (!userId || c.data.userId === userId) c.close(4403, "access revoked");
  }
}

/** Close every live socket a user has (their session was revoked: logout, password change, ...). */
export function kickAllForUser(userId: string) {
  workspacePresence.remove(userId);
  for (const room of rooms.values()) {
    for (const c of [...room.conns]) {
      if (c.data.userId === userId) c.close(4401, "session ended");
    }
  }
}

/**
 * Re-check every live connection against the database: the user must still exist with the same
 * session version, still have access to the document, and the document must not be deleted.
 * Roles are refreshed. This closes the gap for changes made on another server instance or
 * missed by an immediate kick. Returns how many sockets were closed.
 */
export async function revalidateConnections(): Promise<number> {
  let closed = 0;
  for (const room of [...rooms.values()]) {
    const doc = await db.get<{ deleted_at: number | null }>("SELECT deleted_at FROM documents WHERE id = $1", [room.id]);
    for (const c of [...room.conns]) {
      let reason: string | null = null;
      const role = !doc || doc.deleted_at ? null : await roleFor(room.id, c.data.userId);
      if (!role) reason = "access revoked";
      else {
        const user = await getUser(c.data.userId);
        if (!user || user.token_version !== c.data.tokenVersion) reason = "session ended";
        else c.data.role = role;
      }
      if (reason) {
        c.close(reason === "session ended" ? 4401 : 4403, reason);
        closed++;
      }
    }
  }
  return closed;
}

/** Push a role change to live connections of a user. */
export function updateRole(docId: string, userId: string, role: Role) {
  const room = rooms.get(docId);
  if (!room) return;
  for (const c of room.conns) if (c.data.userId === userId) c.data.role = role;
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
  if (room.closeTimer) return;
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

function safeSend(c: Conn, msg: Uint8Array) {
  try {
    if (c.data.closed) return;
    if (c.getBufferedAmount?.() > 16 * 1024 * 1024 || c.sendBinary(msg) === 0) {
      c.close(1013, "Slow connection; reconnect to synchronize");
    }
  } catch {
    /* socket closing */
  }
}

export async function onOpen(ws: Conn) {
  const room = await getRoom(ws.data.docId);
  if (ws.data.closed) {
    if (!room.conns.size) scheduleClose(room);
    return;
  }
  room.conns.add(ws);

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
}

export function onMessage(ws: Conn, data: ArrayBuffer | Uint8Array | string) {
  if (typeof data === "string") return;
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
        encoding.writeVarUint(enc, ws.data.role === "viewer" && ws.data.rejectedWrite ? 0 : 1);
        safeSend(ws, encoding.toUint8Array(enc));
      }).catch(() => ws.close(1011, "Could not persist document"))
        .finally(() => { ws.data.ackPending = false; });
    } else if (type === MSG_AWARENESS) {
      const rawUpdate = decoding.readVarUint8Array(decoder);
      // A browser session controls exactly one Awareness ID. Never allow it to remove,
      // impersonate, or take ownership of a different tab's cursor.
      if (rawUpdate.byteLength > 64 * 1024) { ws.close(1009, "Awareness too large"); return; }
      const awarenessDecoder = decoding.createDecoder(rawUpdate);
      if (decoding.readVarUint(awarenessDecoder) !== 1) { ws.close(1008, "Invalid Awareness owner"); return; }
      const clientId = decoding.readVarUint(awarenessDecoder);
      const conflict = clientId === room.doc.clientID ||
        (ws.data.controlled.size > 0 && !ws.data.controlled.has(clientId)) ||
        [...room.conns].some((other) => other !== ws && other.data.controlled.has(clientId));
      if (conflict) { ws.close(1008, "Invalid Awareness owner"); return; }
      const sanitized = awarenessProtocol.modifyAwarenessUpdate(rawUpdate, (state) => {
        if (state && typeof state === "object") {
          const user = (state as Record<string, unknown>).user as Record<string, unknown> | undefined;
          return {
            ...state,
            user: {
              ...(user || {}),
              id: ws.data.userId,
              name: ws.data.userName || user?.name || "Anonymous",
            },
          };
        }
        return state;
      });
      awarenessProtocol.applyAwarenessUpdate(
        room.awareness,
        sanitized,
        ws
      );
    }
  } catch (err) {
    console.error("[sync] bad message", err);
  }
}

export function onClose(ws: Conn) {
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
  for (const room of rooms.values()) {
    for (const connection of [...room.conns]) connection.close(1012, "server restarting");
  }
}

/** Stop room timers after the final save; a retired Render instance keeps only its HTTP listener. */
export function disposeAllRooms() {
  for (const room of rooms.values()) {
    if (room.closeTimer) clearTimeout(room.closeTimer);
    room.dispose();
  }
  rooms.clear();
}
