import type { ServerWebSocket } from "bun";
import { randomUUID } from "node:crypto";
import { AWARENESS_MAX_BYTES, sanitizeCommandAwareness, takeAwarenessToken, type AwarenessBudget } from "./awareness";
import {
  AUTHORITY_REQUEST_BYTES, clearVerifiedHeads, commandCheckpoint, commandSocketAccess, CommandAuthorityError,
  openCommandPresence, submitCommand, type IssuedSession,
} from "./commandAuthority";
import { onCommandEvent } from "./commandEvents";
import { onSessionInvalidated, sessionFresh } from "./session";
import { evictAuthorityReplay } from "./authorityCompiler";
import type { ConnData } from "./sync";

export type ServerSocketData = ConnData & { commandSession?: IssuedSession; commandGeneration?: string };
type Socket = ServerWebSocket<ServerSocketData>;
type Checkpoint = Awaited<ReturnType<typeof commandCheckpoint>>;
type Fence = Pick<Checkpoint, "format" | "generation" | "revision" | "digest">;
type Presence = ReturnType<typeof sanitizeCommandAwareness>;
type PresenceView = Awaited<ReturnType<typeof openCommandPresence>>;
type Room = {
  peers: Set<Peer>;
  latest?: Fence;
  checkpoint?: { fence: Fence; bytes: Uint8Array };
  presence?: Promise<PresenceView>;
};
type Peer = {
  id: string;
  ws: Socket;
  room: Room;
  session: IssuedSession;
  fence?: Fence;
  awareness: Presence;
  awarenessVersion: number;
  awarenessBudget?: AwarenessBudget;
  commandBudget?: AwarenessBudget;
  syncing?: Promise<void>;
  probing?: Promise<void>;
  dirty: boolean;
  metadataDirty?: boolean;
  inFlight?: string;
  expiry: ReturnType<typeof setTimeout>;
  sequence: number;
};
const rooms = new Map<string, Room>();
const peers = new Map<Socket, Peer>();
let presenceViewsBuilt = 0;
let repeatedPresence = 0;
let coalescedRetries = 0;
export function commandSocketDiagnostics() {
  return { rooms: rooms.size, peers: peers.size,
    checkpointBytes: [...rooms.values()].reduce((sum, room) => sum + (room.checkpoint?.bytes.length ?? 0), 0),
    presenceViews: [...rooms.values()].filter(room => room.presence).length,
    presenceViewsBuilt, repeatedPresence, coalescedRetries };
}
type RunMutation = <T>(work: () => Promise<T>) => Promise<T>;

const current = (p: Peer) => peers.get(p.ws) === p && sessionFresh(p.session);
const wireFence = ({ format, generation, revision, digest }: Fence) => ({ format, generation, revision, digest });
const identity = (p: Peer) => ({ id: p.ws.data.userId, name: p.ws.data.userName, avatar: p.ws.data.userAvatar });

function clearView(room: Room) {
  if (room.presence) void room.presence.then(view => view.close(), () => {});
  room.presence = undefined;
}

function keepCheckpoint(room: Room, fence: Fence, bytes: Uint8Array, delta?: Uint8Array) {
  const previous = room.checkpoint?.fence;
  if (previous?.digest === fence.digest) {
    room.checkpoint!.fence = fence;
    return;
  }
  if (room.presence && delta && previous?.generation === fence.generation && previous.revision + 1 === fence.revision) {
    const advancing = room.presence.then(view => {
      try { view.advance(delta); return view; }
      catch (error) { view.close(); throw error; }
    });
    room.presence = advancing;
    void advancing.catch(() => { if (room.presence === advancing) room.presence = undefined; });
  } else clearView(room);
  room.checkpoint = { fence, bytes };
}

const encodeFrame = (message: object) => JSON.stringify(message).slice(0, -1);
function sendEncoded(p: Peer, payload: string) {
  if (!current(p)) { close(p, 4401, "Session ended"); return; }
  if (p.ws.send(payload + ',"seq":' + ++p.sequence + "}") <= 0) close(p, 1013, "Reconnect for the latest checkpoint");
}

function send(p: Peer, message: object) {
  sendEncoded(p, encodeFrame(message));
}

function announce(p: Peer) {
  const generation = p.fence?.generation;
  if (!generation) return;
  const frame = encodeFrame({ type: "presence", participant: p.id, generation, value: p.awareness });
  for (const recipient of p.room.peers) {
    if (recipient !== p && recipient.fence?.generation === generation) sendEncoded(recipient, frame);
  }
}

function close(p: Peer, code: number, reason: string) {
  if (peers.get(p.ws) !== p) return;
  closeCommandSocket(p.ws);
  p.ws.close(code, reason);
}

function unavailable(p: Peer, error: unknown) {
  if (error instanceof CommandAuthorityError && [401, 403, 404].includes(error.status)) close(p, 4403, "Access ended");
  else close(p, 1013, "Retry checkpoint with backoff");
}

export function closeCommandSocket(ws: Socket) {
  const p = peers.get(ws);
  if (!p) return;
  peers.delete(ws);
  clearTimeout(p.expiry);
  p.room.peers.delete(p);
  if (p.awareness) {
    p.awareness = null;
    announce(p);
  }
  if (!p.room.peers.size) {
    clearView(p.room);
    rooms.delete(ws.data.docId);
    clearVerifiedHeads(ws.data.docId);
    void evictAuthorityReplay(ws.data.docId);
  }
}

function snapshot(p: Peer) {
  if (!current(p)) return Promise.resolve();
  if (p.syncing) return p.syncing;
  p.syncing = (async () => {
    do {
      p.dirty = false;
      p.metadataDirty = false;
      const checkpoint = await commandCheckpoint(p.ws.data.docId, p.session);
      if (!current(p)) return;
      const latest = p.room.latest;
      if (p.metadataDirty || (p.dirty && latest &&
          (latest.generation !== checkpoint.generation || latest.revision > checkpoint.revision))) continue;
      p.dirty = false;
      if (!p.fence && p.ws.data.commandGeneration !== checkpoint.generation) {
        close(p, 4409, "Generation changed during connection setup");
        return;
      }
      if (p.fence?.generation !== checkpoint.generation) {
        p.awareness = sanitizeCommandAwareness({}, identity(p), () => false);
      }
      p.ws.data.role = checkpoint.role;
      p.fence = wireFence(checkpoint);
      keepCheckpoint(p.room, p.fence, Buffer.from(checkpoint.update, "base64"));
      send(p, { type: "checkpoint", ...checkpoint });
      send(p, { type: "roster", participant: p.id, generation: checkpoint.generation,
        members: [...p.room.peers].filter(member => member !== p && member.fence?.generation === checkpoint.generation)
          .map(member => ({ participant: member.id, value: member.awareness })) });
      announce(p);
    } while (p.dirty && current(p));
  })().catch(error => unavailable(p, error)).finally(() => { p.syncing = undefined; });
  return p.syncing;
}

export async function openCommandSocket(ws: Socket) {
  const session = ws.data.commandSession!;
  const room = rooms.get(ws.data.docId) ?? { peers: new Set<Peer>() };
  if (room.peers.size >= 128) { ws.close(1013, "Document connection limit"); return; }
  rooms.set(ws.data.docId, room);
  const expiry = setTimeout(() => {
    const p = peers.get(ws);
    if (p) close(p, 4401, "Session ended");
  }, Math.max(0, session.expiresAt - Date.now()));
  expiry.unref();
  const p: Peer = { id: randomUUID(), ws, room, session, awareness: null, awarenessVersion: 0,
    dirty: false, sequence: 0, expiry };
  peers.set(ws, p);
  room.peers.add(p);
  await snapshot(p);
}

async function presence(p: Peer, generation: unknown, value: unknown) {
  if (!p.fence || p.syncing || generation !== p.fence.generation) return;
  const checkpoint = p.room.checkpoint;
  if (value !== null && (!checkpoint || checkpoint.fence.generation !== generation)) return;
  const version = ++p.awarenessVersion;
  const hasSelection = value !== null && typeof value === "object" &&
    "selection" in value && value.selection != null && !("away" in value && value.away === true);
  let view: PresenceView | undefined;
  if (hasSelection && checkpoint) {
    if (!p.room.presence) {
      const opening = openCommandPresence(checkpoint.bytes);
      p.room.presence = opening;
      void opening.catch(() => { if (p.room.presence === opening) p.room.presence = undefined; });
      presenceViewsBuilt++;
    }
    view = await p.room.presence;
    if (!current(p) || version !== p.awarenessVersion || checkpoint !== p.room.checkpoint ||
        p.fence?.generation !== generation || p.syncing) return;
  }
  const next = sanitizeCommandAwareness(value, identity(p), point => view?.resolve(point) ?? false);
  if (next && p.ws.data.role === "viewer") next.typing = false;
  if (JSON.stringify(next) === JSON.stringify(p.awareness)) {
    repeatedPresence++;
    return;
  }
  p.awareness = next;
  announce(p);
}

export function commandSocketMessage(ws: Socket, data: string | ArrayBuffer | Uint8Array, run: RunMutation) {
  const p = peers.get(ws);
  if (!p) return;
  if (!current(p)) { close(p, 4401, "Session ended"); return; }
  if (typeof data !== "string") { close(p, 1003, "Use authenticated JSON commands"); return; }
  const bytes = Buffer.byteLength(data);
  if (bytes > AUTHORITY_REQUEST_BYTES) { close(p, 1009, "Command frame is too large"); return; }
  let message: { type?: unknown; generation?: unknown; value?: unknown; request?: unknown };
  try {
    message = JSON.parse(data);
    if (!message || typeof message !== "object" || Array.isArray(message)) throw new Error();
  } catch { close(p, 1007, "Invalid command JSON"); return; }
  if (message.type === "awareness") {
    const { budget, accepted } = takeAwarenessToken(p.awarenessBudget);
    p.awarenessBudget = budget;
    if (bytes > AWARENESS_MAX_BYTES) { close(p, 1009, "Awareness frame is too large"); return; }
    if (accepted) return presence(p, message.generation, message.value).catch(() => {
      if (current(p)) send(p, { type: "notice", code: "invalid-awareness" });
    });
    return;
  }
  const { budget, accepted } = takeAwarenessToken(p.commandBudget);
  p.commandBudget = budget;
  if (!accepted) { close(p, 1008, "Command rate exceeded"); return; }
  if (message.type === "sync") return snapshot(p);
  if (message.type === "probe") {
    if (p.syncing) return p.syncing;
    const checking = p.fence;
    return p.probing ??= commandSocketAccess(p.ws.data.docId, p.session).then(head => {
      if (current(p) && !p.syncing && p.fence === checking) send(p, { type: "watermark", ...wireFence(head) });
    }).catch(error => unavailable(p, error)).finally(() => { p.probing = undefined; });
  }
  if (message.type !== "command") { close(p, 1007, "Unknown command message"); return; }
  // A retry can arrive while PostgreSQL still holds the prior request's slot.
  // After that work settles, the next retry goes through the durable receipt path.
  if (p.inFlight === data) { coalescedRetries++; return; }
  const rawId = (message.request as { id?: unknown } | null)?.id;
  const id = typeof rawId === "string" ? rawId.slice(0, 64) : null;
  if (p.inFlight) {
    send(p, { type: "retry", id, code: "authority-busy", retryAfterMs: 1000 });
    return;
  }
  p.inFlight = data;
  return (async () => {
    try {
      const accepted = await run(() => submitCommand(ws.data.docId, p.session, message.request));
      if (current(p)) send(p, { type: "receipt", ...accepted.reply, admissionMs: accepted.admissionMs,
        replayMs: accepted.replayMs, queueMs: accepted.queueMs, compileMs: accepted.compileMs });
    } catch (error) {
      if (!current(p)) return;
      if (error instanceof CommandAuthorityError) {
        if (error.status === 401 || error.status === 404) { close(p, 4403, "Access ended"); return; }
        if (error.retryAfterMs) send(p, { type: "retry", id, code: error.code, retryAfterMs: error.retryAfterMs });
        else send(p, { type: "rejected", id, code: error.code, message: error.message });
      } else {
        console.error("[command socket] command admission failed", error instanceof Error ? error.name : "Unknown error");
        send(p, { type: "retry", id, retryAfterMs: 1000 });
      }
    }
  })().finally(() => { p.inFlight = undefined; });
}

onCommandEvent(event => {
  if (event.kind === "access") {
    for (const p of peers.values()) if ((!event.docId || event.docId === p.ws.data.docId) &&
        (!event.userId || event.userId === p.session.userId)) close(p, 4403, "Access changed");
    return;
  }
  const room = rooms.get(event.docId);
  if (!room) return;
  room.latest = event.fence;
  if (event.kind === "revision" && room.checkpoint?.fence.generation === event.fence.generation &&
      room.checkpoint.fence.revision < event.fence.revision) {
    keepCheckpoint(room, event.fence, event.checkpoint, room.checkpoint.fence.digest === event.previousDigest ? event.delta : undefined);
  }
  const frame = event.kind === "revision" ? encodeFrame({ type: "revision", ...event.fence,
    previousDigest: event.previousDigest, update: Buffer.from(event.delta).toString("base64"), nextBase: event.nextBase }) : undefined;
  for (const p of room.peers) {
    if (p.syncing) {
      p.dirty = true;
      if (event.kind === "metadata") p.metadataDirty = true;
    } else if (!p.fence || event.kind !== "revision" || p.fence.generation !== event.fence.generation) {
      void snapshot(p);
    } else if (event.fence.revision > p.fence.revision) {
      if (p.fence.revision + 1 !== event.fence.revision || p.fence.digest !== event.previousDigest) void snapshot(p);
      else {
        p.fence = event.fence;
        sendEncoded(p, frame!);
      }
    }
  }
});

onSessionInvalidated(userId => {
  for (const p of peers.values()) if (p.session.userId === userId) close(p, 4401, "Session ended");
});

let sweeping = false;
export async function revalidateCommandSockets() {
  if (sweeping) return;
  sweeping = true;
  try {
    for (const p of peers.values()) {
      try {
        const head = await commandSocketAccess(p.ws.data.docId, p.session);
        if (!current(p)) continue;
        if (head.role !== p.ws.data.role) close(p, 4403, "Access changed");
        else if (head.generation !== p.fence?.generation || head.revision !== p.fence.revision || head.digest !== p.fence.digest) void snapshot(p);
      } catch (error) { unavailable(p, error); }
    }
  } finally { sweeping = false; }
}

export function closeCommandSockets() {
  for (const p of peers.values()) close(p, 1012, "Server restarting");
}
