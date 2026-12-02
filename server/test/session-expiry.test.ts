import { describe, expect, spyOn, test } from "bun:test";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import * as sync from "y-protocols/sync";
import * as awareness from "y-protocols/awareness";
import { createToken, rotateTokenVersion, verifyToken } from "../src/auth";
import { handleApi } from "../src/api";
import { db, uid } from "../src/db";
import { sessionFresh } from "../src/session";
import { createWsTicket, consumeWsTicket } from "../src/ticket";
import { broadcastChat, getRoom, onOpen, onMessage, onClose, revalidateConnections, updateRole, type ConnData } from "../src/sync";

const frame = (type: number, write: (enc: encoding.Encoder) => void) => {
  const enc = encoding.createEncoder(); encoding.writeVarUint(enc, type); write(enc); return encoding.toUint8Array(enc);
};
async function request(path: string, token: string, body?: unknown) {
  const url = new URL("http://localhost:3000" + path);
  return handleApi(new Request(url.toString(), { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), url);
}
async function fixture() {
  const userId = uid();
  await db.run("INSERT INTO users (id,name,email,created_at) VALUES ($1,'Synthetic',$2,$3)", [userId, `${userId}@expiry.test`, Date.now()]);
  const token = createToken(userId, 0);
  const response = await request("/api/docs", token, { title: "Expiry", category: "note" });
  const { doc } = await response.json() as any;
  const sent: Uint8Array[] = [], closes: number[] = [];
  const data: ConnData = { userId, userName: "Synthetic", docId: doc.id, role: "owner", tokenVersion: 0, expiresAt: Date.now()+60_000, controlled: new Set() };
  const socket = { data, sendBinary: (message: Uint8Array) => { sent.push(message); return message.length; }, close: (code: number) => closes.push(code), getBufferedAmount: () => 0 } as unknown as Parameters<typeof onOpen>[0];
  return { socket, sent, closes, token, userId, docId: doc.id as string };
}

describe("verified issuing-session deadlines", () => {
  test("deadline uses an exclusive boundary, with no database dependency", () => {
    expect(sessionFresh({ expiresAt: 100 }, 99)).toBe(true);
    expect(sessionFresh({ expiresAt: 100 }, 100)).toBe(false);
    expect(sessionFresh({ expiresAt: Infinity }, 100)).toBe(false);
    expect(verifyToken(createToken("synthetic", 0, -1)).userId).toBeNull();
  });
  test("expired JWT is refused by REST and chat never enters storage", async () => {
    const f = await fixture();
    const expired = createToken(f.userId, 0, -1);
    expect((await request("/api/me", expired)).status).toBe(401);
    expect((await request(`/api/docs/${f.docId}/chat`, expired, { text: "rejected" })).status).toBe(401);
    expect(await db.get("SELECT id FROM chat_messages WHERE doc_id=$1", [f.docId])).toBeNull();
  });
  test("ticket retains issuing generation/deadline and cannot survive the deadline", () => {
    const session = { userId: uid(), tokenVersion: 7, expiresAt: Date.now()+10_000 };
    expect(consumeWsTicket(createWsTicket(session, "doc"), "doc")).toEqual(session);
    const expired = { ...session, expiresAt: Date.now() };
    expect(consumeWsTicket(createWsTicket(expired, "doc"), "doc")).toBeNull();
    expect(consumeWsTicket(createWsTicket(session, "doc", -1), "doc")).toBeNull();
    const mismatch = createWsTicket(session, "doc");
    expect(consumeWsTicket(mismatch, "other")).toBeNull();
    expect(consumeWsTicket(mismatch, "doc")).toBeNull();
  });
  test("an unused ticket is destroyed by session-generation rotation", async () => {
    const f = await fixture();
    const ticket = createWsTicket({ userId: f.userId, tokenVersion: 0, expiresAt: Date.now()+60_000 }, f.docId);
    await rotateTokenVersion(f.userId);
    expect(consumeWsTicket(ticket, f.docId)).toBeNull();
    expect((await request("/api/me", f.token)).status).toBe(401);
  });
  test("effective ticket validity ends exactly at the earlier of its TTL and session deadline", () => {
    const realNow = Date.now;
    let clock = realNow();
    Date.now = () => clock;
    try {
      const session = { userId: "synthetic", tokenVersion: 3, expiresAt: clock + 1000 };
      const ticket = createWsTicket(session, "doc", 60_000);
      const short = createWsTicket(session, "doc", 100);
      clock += 100;
      expect(consumeWsTicket(short,"doc")).toBeNull();
      clock = session.expiresAt;
      expect(consumeWsTicket(ticket,"doc")).toBeNull();
      const token = createToken("synthetic", 0, 1);
      clock = Math.floor(clock/1000)*1000+1000;
      expect(verifyToken(token).userId).toBeNull();
    } finally { Date.now = realNow; }
  });
  for (const mode of ["expiry", "invalidation"] as const) {
    test(`${mode} during asynchronous room loading prevents room admission`, async () => {
      const f = await fixture();
      let release!: () => void, entered!: () => void;
      const waiting = new Promise<void>(resolve => { entered = resolve; });
      const gate = new Promise<void>(resolve => { release = resolve; });
      const original = db.get.bind(db);
      const mock = spyOn(db, "get").mockImplementation(async (sql, args) => {
        const row = await original(sql, args);
        if (sql.startsWith("SELECT document_state, category") && args?.[0] === f.docId) { entered(); await gate; }
        return row;
      });
      try {
        const opening = onOpen(f.socket);
        await waiting;
        onMessage(f.socket, frame(0,enc=>sync.writeSyncStep1(enc,new Y.Doc())));
        expect(f.socket.data.pendingMessages).toHaveLength(1);
        if (mode === "expiry") f.socket.data.expiresAt = Date.now();
        else await rotateTokenVersion(f.userId);
        release(); await opening;
        expect((await getRoom(f.docId)).conns.has(f.socket)).toBe(false);
        expect(f.sent).toHaveLength(0);
        expect(f.closes).toContain(4401);
        expect(f.socket.data.expiryTimer).toBeUndefined();
        expect(f.socket.data.pendingMessages).toBeUndefined();
      } finally { release(); mock.mockRestore(); onClose(f.socket); }
    });
  }
  test("initial client sync frames wait for asynchronous admission and are replayed after authorization", async () => {
    const f=await fixture();
    const opening=onOpen(f.socket);
    const local=new Y.Doc();
    onMessage(f.socket,frame(0,enc=>sync.writeSyncStep1(enc,local)));
    expect(f.socket.data.pendingMessages).toHaveLength(1);
    expect(f.sent).toHaveLength(0);
    await opening;
    const replies=f.sent.filter(bytes=>bytes[0]===0).map(bytes=>{const d=decoding.createDecoder(bytes);decoding.readVarUint(d);return decoding.readVarUint(d);});
    expect(replies).toEqual([0,1]);
    expect(f.socket.data.pendingMessages).toBeUndefined();
    onClose(f.socket);local.destroy();
  });
  test("admission buffering is bounded and closing clears both queue and timer", async () => {
    const f=await fixture();const opening=onOpen(f.socket);
    onMessage(f.socket,new Uint8Array(16*1024*1024+1));
    await opening;
    expect(f.closes).toEqual([1009]);
    expect(f.socket.data.pendingMessages).toBeUndefined();
    expect(f.socket.data.expiryTimer).toBeUndefined();
    expect((await getRoom(f.docId)).conns.has(f.socket)).toBe(false);
  });
  test("accepted pre-expiry edit persists after deadline; all later frames and broadcasts stop", async () => {
    const f = await fixture(); await onOpen(f.socket);
    const room = await getRoom(f.docId);
    const local = new Y.Doc();
    Y.applyUpdate(local, Y.encodeStateAsUpdate(room.doc));
    local.getMap("meta").set("title", "ACCEPTED_PRE_EXPIRY");
    onMessage(f.socket, frame(0, enc => sync.writeUpdate(enc, Y.encodeStateAsUpdate(local))));
    expect(room.doc.getMap("meta").get("title")).toBe("ACCEPTED_PRE_EXPIRY");
    // An accepted edit's durable fence is still waiting when the session ends.
    onMessage(f.socket, frame(3, enc => encoding.writeVarUint(enc, 101)));
    f.socket.data.expiresAt = Date.now();
    f.sent.length = 0;
    local.getMap("meta").set("title", "REJECTED_POST_EXPIRY");
    onMessage(f.socket, frame(0, enc => sync.writeUpdate(enc, Y.encodeStateAsUpdate(local))));
    const presence = new awareness.Awareness(local); presence.setLocalState({ user: { id: "spoof" } });
    onMessage(f.socket, frame(1, enc => encoding.writeVarUint8Array(enc, awareness.encodeAwarenessUpdate(presence, [local.clientID]))));
    onMessage(f.socket, frame(3, enc => encoding.writeVarUint(enc, 102)));
    broadcastChat(f.docId, { type: "message", messageId: "protected" });
    room.doc.getMap("meta").set("other", "protected broadcast");
    await room.persist();
    const stored = await db.get<{ document_state: Uint8Array }>("SELECT document_state FROM documents WHERE id=$1", [f.docId]);
    const decoded = new Y.Doc(); Y.applyUpdate(decoded, stored!.document_state);
    expect(decoded.getMap("meta").get("title")).toBe("ACCEPTED_PRE_EXPIRY");
    expect(room.awareness.getStates().has(local.clientID)).toBe(false);
    expect(f.sent).toHaveLength(0); // No data or successful ACK after expiry.
    expect(f.closes).toEqual([4401]);
    expect(f.socket.data.expiryTimer).toBeUndefined();
    decoded.destroy(); presence.destroy(); local.destroy(); onClose(f.socket);
  });
  test("real deadline timer closes an idle socket without a database sweep", async () => {
    const f = await fixture();
    f.socket.data.expiresAt = Date.now()+150;
    await onOpen(f.socket);
    const deadline = Date.now()+2000;
    while (!f.closes.length && Date.now()<deadline) await Bun.sleep(10);
    expect(f.closes).toEqual([4401]);
    expect(f.socket.data.closed).toBe(true);
    expect(f.socket.data.expiryTimer).toBeUndefined();
  });
  test("failed authorization sweep fails closed and concurrent sweeps share one operation", async () => {
    const f = await fixture(); await onOpen(f.socket);
    const original = db.get.bind(db);
    const mock = spyOn(db, "get").mockImplementation(async (sql, args) => {
      if (sql === "SELECT deleted_at FROM documents WHERE id = $1" && args?.[0] === f.docId) throw new Error("synthetic outage");
      return original(sql, args);
    });
    try {
      const sweep = revalidateConnections();
      expect(revalidateConnections()).toBe(sweep);
      await sweep;
      expect(f.closes).toEqual([1011]);
      expect(f.socket.data.closed).toBe(true);
    } finally { mock.mockRestore(); onClose(f.socket); }
  });
  test("a delayed authorization sweep cannot overwrite an immediate viewer downgrade", async () => {
    const f = await fixture(); await onOpen(f.socket);
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(r=>{release=r;});
    const waiting = new Promise<void>(r=>{entered=r;});
    const original = db.get.bind(db);
    const mock = spyOn(db,"get").mockImplementation(async (sql,args)=>{
      const row = await original(sql,args);
      if (sql.startsWith("SELECT id,name,email") && args?.[0] === f.userId) { entered(); await gate; }
      return row;
    });
    try {
      const sweeping = revalidateConnections(); await waiting;
      updateRole(f.docId,f.userId,"viewer");release();await sweeping;
      expect(f.socket.data.role).toBe("viewer");
      const room=await getRoom(f.docId), local=new Y.Doc();Y.applyUpdate(local,Y.encodeStateAsUpdate(room.doc));
      local.getMap("meta").set("title","REJECTED_VIEWER_WRITE");
      onMessage(f.socket,frame(0,enc=>sync.writeUpdate(enc,Y.encodeStateAsUpdate(local))));
      expect(room.doc.getMap("meta").get("title")).toBe("Expiry");
      updateRole(f.docId,f.userId,"editor");
      onMessage(f.socket,frame(3,enc=>encoding.writeVarUint(enc,1)));
      await room.whenDurable();await Bun.sleep(0);
      const acks=f.sent.filter(bytes=>bytes[0]===3);
      expect(acks).toHaveLength(1);
      const decoder=decoding.createDecoder(acks[0]);decoding.readVarUint(decoder);decoding.readVarUint(decoder);
      expect(decoding.readVarUint(decoder)).toBe(0);
      local.destroy();
    } finally {release();mock.mockRestore();onClose(f.socket);}
  });
});
