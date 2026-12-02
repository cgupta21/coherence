import { describe, expect, test } from "bun:test";
import * as awareness from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import { getRoom, onClose, onMessage, onOpen } from "../src/sync";
import { WorkspacePresence } from "../src/workspacePresence";
import { handleApi } from "../src/api";
import { createToken } from "../src/auth";
import { db, now, uid } from "../src/db";

describe("workspace presence leases", () => {
  test("authenticated heartbeats are scoped to accessible document members and logout clears presence", async () => {
    async function user() {
      const id = uid();
      await db.run("INSERT INTO users (id, name, email, created_at) VALUES ($1, 'Presence test', $2, $3)", [id, `${id}@presence.test`, now()]);
      return { id, token: createToken(id, 0), email: `${id}@presence.test` };
    }
    async function request(path: string, token: string | null, method = "GET", body?: unknown) {
      const url = new URL(`http://localhost:4000${path}`);
      const response = await handleApi(new Request(url.toString(), { method,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(path === "/api/auth/logout" && token ? { Cookie: `coherence_token=${token}`, Origin: "http://localhost:3000" } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }), url);
      return { status: response.status, body: await response.json() as { doc: { id: string }; members: { userId: string }[] } };
    }
    const owner = await user(), editor = await user(), stranger = await user();
    const doc = await request("/api/docs", owner.token, "POST", { category: "doc" });
    const path = `/api/docs/${doc.body.doc.id}`;
    await request(path + "/collaborators", owner.token, "POST", { email: editor.email, role: "editor" });
    for (const account of [owner, editor, stranger]) await request("/api/presence", account.token, "POST", { tabId: "tab", away: false });
    expect((await request(path + "/presence", owner.token)).body.members.map((member) => member.userId).sort()).toEqual([owner.id, editor.id].sort());
    expect((await request(path + "/presence", stranger.token)).status).toBe(404);
    expect((await request("/api/presence", null, "POST", { tabId: "tab" })).status).toBe(401);
    await request("/api/auth/logout", editor.token, "POST");
    expect((await request(path + "/presence", owner.token)).body.members.map((member) => member.userId)).toEqual([owner.id]);
  });
  test("only recent heartbeats count; one active tab keeps a user present", () => {
    const presence = new WorkspacePresence(100);
    presence.touch("a", "tab1", true, 0);
    presence.touch("a", "tab2", false, 10);
    presence.touch("b", "tab3", true, 10);
    expect(presence.states(["a", "b", "unauthorized"], 50)).toEqual([
      { userId: "a", away: false }, { userId: "b", away: true },
    ]);
    presence.remove("a", "tab2");
    expect(presence.states(["a"], 50)).toEqual([{ userId: "a", away: true }]);
    expect(presence.states(["a", "b"], 111)).toEqual([]);
  });
  test("a user cannot create unbounded tabs; logout clears every tab", () => {
    const presence = new WorkspacePresence();
    for (let i = 0; i < 32; i++) expect(presence.touch("a", String(i), false)).toBe(true);
    expect(presence.touch("a", "overflow", false)).toBe(false);
    presence.remove("a");
    expect(presence.states(["a"])).toEqual([]);
  });
});

describe("Awareness ownership and socket lifecycle", () => {
  test("a missing database row cannot be acknowledged as durably saved", async () => {
    const room = await getRoom(uid());
    room.doc.getMap("meta").set("title", "Unsaved");
    await expect(room.whenDurable()).rejects.toThrow("disappeared");
    expect(room.dirty).toBe(true);
    // Recover the fixture's row, persist its retained state and let normal idle
    // cleanup retire the room rather than leave a dirty disposed room in the map.
    const owner = uid();
    await db.run("INSERT INTO users (id, name, email, created_at) VALUES ($1, 'Recovery', $2, $3)", [owner, `${owner}@presence.test`, now()]);
    await db.run(`INSERT INTO documents (id, owner_id, title, category, workspace, tags, document_state, content_text, word_count, created_at, updated_at)
      VALUES ($1, $2, 'Recovery', 'doc', '', '[]', NULL, '', 0, $3, $3)`, [room.id, owner, now()]);
    await room.persist();
    expect(room.dirty).toBe(false);
    onClose({ data: { docId: room.id, controlled: new Set<number>() } } as Parameters<typeof onClose>[0]);
  });
  async function fixture() {
    // A room without persisted changes is sufficient to exercise transport ownership.
    const id = crypto.randomUUID();
    for (const user of ["Alice", "Bob"]) {
      await db.run("INSERT INTO users (id, name, email, created_at) VALUES ($1, $1, $2, $3) ON CONFLICT DO NOTHING", [user, `${user}@hardening.test`, now()]);
    }
    await db.run("INSERT INTO documents (id, owner_id, title, category, created_at, updated_at) VALUES ($1, 'Alice', 'Lifecycle', 'note', $2, $2)", [id, now()]);
    await db.run("INSERT INTO document_collaborators (doc_id, user_id, role, created_at) VALUES ($1, 'Bob', 'editor', $2)", [id, now()]);
    const room = await getRoom(id);
    const make = (userId: string) => {
      const sent: Uint8Array[] = [];
      const closes: number[] = [];
      const socket = {
        data: { docId: id, userId, userName: userId, role: "owner", tokenVersion: 0, expiresAt: Date.now() + 60000, controlled: new Set<number>(), closed: false },
        sendBinary(message: Uint8Array) { sent.push(message); return message.length; },
        close(code: number) { closes.push(code); },
        getBufferedAmount() { return 0; },
      };
      return { socket: socket as unknown as Parameters<typeof onOpen>[0], sent, closes };
    };
    return { room, make };
  }
  function frame(state: awareness.Awareness, ids = [state.clientID]) {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, 1);
    encoding.writeVarUint8Array(enc, awareness.encodeAwarenessUpdate(state, ids));
    return encoding.toUint8Array(enc);
  }
  test("another connection cannot hijack or remove a collaborator's cursor", async () => {
    const { room, make } = await fixture();
    const a = make("Alice"), b = make("Bob");
    await onOpen(a.socket); await onOpen(b.socket);
    const doc = new Y.Doc();
    const state = new awareness.Awareness(doc);
    state.setLocalState({ user: { id: "spoof", name: "spoof" }, cursor: { anchor: 1, head: 1 } });
    onMessage(a.socket, frame(state));
    expect(room.awareness.getStates().get(doc.clientID)?.user.id).toBe("Alice");
    onMessage(b.socket, frame(state));
    expect(b.closes).toContain(1008);
    expect(room.awareness.getStates().get(doc.clientID)?.user.id).toBe("Alice");
    state.setLocalState(null);
    onMessage(b.socket, frame(state));
    expect(room.awareness.getStates().has(doc.clientID)).toBe(true);
    onClose(a.socket); onClose(b.socket);
    expect(room.awareness.getStates().size).toBe(0);
    state.destroy(); doc.destroy();
  });
  test("a socket closed during async setup cannot become a ghost participant", async () => {
    const { room, make } = await fixture();
    const a = make("Alice");
    const opening = onOpen(a.socket);
    onClose(a.socket);
    await opening;
    expect(room.conns.has(a.socket)).toBe(false);
    expect(a.sent).toHaveLength(0);
  });
  test("dropped sends and excessive backpressure close the socket for resynchronization", async () => {
    const { make } = await fixture();
    const a = make("Alice");
    a.socket.getBufferedAmount = () => 17 * 1024 * 1024;
    await onOpen(a.socket);
    expect(a.closes).toContain(1013);
    onClose(a.socket);
    const b = make("Bob");
    b.socket.sendBinary = () => 0;
    await onOpen(b.socket);
    expect(b.closes).toContain(1013);
    onClose(b.socket);
  });
});
