import { describe, expect, test } from "bun:test";
import { handleApi } from "../src/api";
import { createToken } from "../src/auth";
import { db, now, uid } from "../src/db";
import { getRoom, onClose, onMessage, onOpen } from "../src/sync";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import * as protocol from "y-protocols/sync";

interface DocumentInfo { id: string; role: string; collaboratorCount: number }
async function user() {
  const id = uid();
  const email = `${id}@sharing-test.dev`;
  await db.run("INSERT INTO users (id, name, email, created_at) VALUES ($1, 'Sharing test', $2, $3)", [id, email, now()]);
  return { id, email, token: createToken(id, 0) };
}
async function request<T = { ok: boolean }>(path: string, token: string, method = "GET", body?: unknown) {
  const url = new URL(`http://localhost:4000${path}`);
  const response = await handleApi(new Request(url.toString(), {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), url);
  return { status: response.status, data: await response.json() as T };
}

describe("Document sharing metadata", () => {
  for (const category of ["doc", "note", "sheet", "slides", "code"]) {
    test(`${category}: only the owner can change roles and active sockets enforce both transitions`, async () => {
      const owner = await user(), member = await user(), stranger = await user();
      const created = await request<{ doc: DocumentInfo }>("/api/docs", owner.token, "POST", { category });
      expect(created.status).toBe(200);
      const id = created.data.doc.id;
      const path = `/api/docs/${id}/collaborators`;
      const setRole = (role: string, token = owner.token, email = member.email) =>
        request(path, token, "POST", { email, role });
      expect((await setRole("editor")).status).toBe(200);
      const sent: Uint8Array[] = [];
      const closed: number[] = [];
      const socket = {
        data: { docId: id, userId: member.id, userName: "Member", role: "editor",
          tokenVersion: 0, expiresAt: Date.now() + 60_000, controlled: new Set<number>() },
        sendBinary(message: Uint8Array) { sent.push(message); return message.length; },
        close(code: number) { closed.push(code); },
        getBufferedAmount() { return 0; },
      } as unknown as Parameters<typeof onOpen>[0];
      const latestRole = () => sent.flatMap(message => {
        const decoder = decoding.createDecoder(message);
        return decoding.readVarUint(decoder) === 5 ? [decoding.readVarString(decoder)] : [];
      }).at(-1);
      const write = (text: string) => {
        const replica = new Y.Doc();
        Y.applyUpdate(replica, Y.encodeStateAsUpdate(room.doc));
        replica.getMap("meta").set("title", text);
        const frame = encoding.createEncoder();
        encoding.writeVarUint(frame, 0);
        protocol.writeUpdate(frame, Y.encodeStateAsUpdate(replica, Y.encodeStateVector(room.doc)));
        onMessage(socket, encoding.toUint8Array(frame));
        replica.destroy();
      };
      const room = await getRoom(id);
      try {
        await onOpen(socket);
        expect(latestRole()).toBe("editor");
        expect((await setRole("viewer", member.token)).status).toBe(403);
        expect((await setRole("viewer", stranger.token)).status).toBe(403);
        expect((await setRole("viewer", owner.token, owner.email)).status).toBe(400);
        expect(socket.data.role).toBe("editor");
        write("Accepted before downgrade");
        expect(room.doc.getMap("meta").get("title")).toBe("Accepted before downgrade");
        expect((await setRole("viewer")).status).toBe(200);
        expect(socket.data.role).toBe("viewer");
        expect(latestRole()).toBe("viewer");
        const before = Y.encodeStateAsUpdate(room.doc);
        write("Rejected viewer edit");
        expect(Y.encodeStateAsUpdate(room.doc)).toEqual(before);
        expect((await setRole("editor", member.token)).status).toBe(403);
        expect((await setRole("editor")).status).toBe(200);
        expect(socket.data.role).toBe("editor");
        expect(latestRole()).toBe("editor");
        write("Accepted after upgrade");
        expect(room.doc.getMap("meta").get("title")).toBe("Accepted after upgrade");
        expect(closed).toEqual([]);
        expect(await db.query("SELECT role FROM document_collaborators WHERE doc_id = $1", [id])).toEqual([{ role: "editor" }]);
      } finally {
        await room.persist();
        onClose(socket);
      }
    });
  }

  test("collaborator lists return saved avatars for the owner and offline members", async () => {
    const owner = await user();
    const editor = await user();
    const stranger = await user();
    await request("/api/me", owner.token, "PATCH", { avatar: "/avatars/pixel-cat.svg" });
    await request("/api/me", editor.token, "PATCH", { avatar: "/avatars/code-fox.svg" });
    const created = await request<{ doc: DocumentInfo }>("/api/docs", owner.token, "POST", { category: "doc" });
    const path = `/api/docs/${created.data.doc.id}/collaborators`;
    await request(path, owner.token, "POST", { email: editor.email, role: "editor" });
    type Members = { collaborators: { userId: string; avatar: string | null; role: string }[] };
    const members = await request<Members>(path, editor.token);
    expect(members.status).toBe(200);
    expect(members.data.collaborators).toMatchObject([
      { userId: owner.id, role: "owner", avatar: "/avatars/pixel-cat.svg" },
      { userId: editor.id, role: "editor", avatar: "/avatars/code-fox.svg" },
    ]);
    // Profile changes must be reflected in subsequent lists, even without a live socket.
    await request("/api/me", editor.token, "PATCH", { avatar: null });
    expect((await request<Members>(path, owner.token)).data.collaborators[1].avatar).toBeNull();
    expect((await request(path, stranger.token)).status).toBe(404);
  });

  test("list and document endpoints distinguish personal and shared documents as access changes", async () => {
    const owner = await user();
    const editor = await user();
    const viewer = await user();
    const created = await request<{ doc: DocumentInfo }>("/api/docs", owner.token, "POST", { title: "Shared draft", category: "doc" });
    const id = created.data.doc.id;
    expect(created.status).toBe(200);
    expect(created.data.doc.collaboratorCount).toBe(0);
    const personal = await request<{ doc: DocumentInfo }>("/api/docs", owner.token, "POST", { title: "Personal draft", category: "note" });
    const list = async (token: string) => (await request<{ docs: DocumentInfo[] }>("/api/docs", token)).data.docs;
    const get = async () => (await request<{ doc: DocumentInfo }>(`/api/docs/${id}`, owner.token)).data.doc;

    expect((await request(`/api/docs/${id}/collaborators`, owner.token, "POST", { email: editor.email, role: "editor" })).status).toBe(200);
    expect((await get()).collaboratorCount).toBe(1);
    expect((await list(owner.token)).find((doc) => doc.id === id)?.collaboratorCount).toBe(1);
    expect((await list(owner.token)).find((doc) => doc.id === personal.data.doc.id)?.collaboratorCount).toBe(0);
    expect((await list(editor.token)).find((doc) => doc.id === id)).toMatchObject({ role: "editor", collaboratorCount: 1 });
    // Access counts include offline collaborators and viewers; no live sockets are connected.
    await request(`/api/docs/${id}/collaborators`, owner.token, "POST", { email: viewer.email, role: "viewer" });
    expect((await get()).collaboratorCount).toBe(2);
    expect((await list(viewer.token)).find((doc) => doc.id === id)).toMatchObject({ role: "viewer", collaboratorCount: 2 });
    await request(`/api/docs/${id}/collaborators`, owner.token, "POST", { email: editor.email, role: "viewer" });
    expect((await get()).collaboratorCount).toBe(2); // Updating a role doesn't add a person.
    await request(`/api/docs/${id}/collaborators/${editor.id}`, owner.token, "DELETE");
    expect((await get()).collaboratorCount).toBe(1);
    expect((await list(editor.token)).some((doc) => doc.id === id)).toBe(false);
    await request(`/api/docs/${id}/collaborators/${viewer.id}`, owner.token, "DELETE");
    expect((await get()).collaboratorCount).toBe(0);
    expect((await list(owner.token)).find((doc) => doc.id === id)?.collaboratorCount).toBe(0);
  });

  test("trash preserves sharing metadata and strangers cannot read it", async () => {
    const owner = await user();
    const viewer = await user();
    const stranger = await user();
    const created = await request<{ doc: DocumentInfo }>("/api/docs", owner.token, "POST", { category: "sheet" });
    const id = created.data.doc.id;
    await request(`/api/docs/${id}/collaborators`, owner.token, "POST", { email: viewer.email, role: "viewer" });
    expect((await request(`/api/docs/${id}`, stranger.token)).status).toBe(404);
    expect((await request<{ docs: DocumentInfo[] }>("/api/docs", stranger.token)).data.docs).toEqual([]);
    await request(`/api/docs/${id}`, owner.token, "DELETE");
    expect((await request<{ docs: DocumentInfo[] }>("/api/docs?trash=1", owner.token)).data.docs.find((doc) => doc.id === id)?.collaboratorCount).toBe(1);
    expect((await request<{ doc: DocumentInfo }>(`/api/docs/${id}/restore`, owner.token, "POST")).data.doc.collaboratorCount).toBe(1);
  });
});
