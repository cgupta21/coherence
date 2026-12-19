import { testFetch as fetch } from "./process-helper";
import { assertPortAvailable, stopChild, waitForHealth } from "./process-helper";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { fragmentText, markdownToFragment, plainFromMarkdown } from "../src/richText";
import { CODE_ASSETS, CODE_FORMAT, CODE_FORMAT_CLOSE, CODE_PATHS, CODE_REMOVED, codeAsset, codeEntries, codeText } from "../src/codeWorkspace";
import { openChatRelay } from "../../scripts/test-chat-relay";

const PORT = 4555;
const BASE = `http://localhost:${PORT}`;
const WS = `ws://localhost:${PORT}`;
let proc: ReturnType<typeof Bun.spawn>;

beforeAll(async () => {
  await assertPortAvailable(PORT);
  proc = Bun.spawn(["bun", "src/index.ts"], {
    cwd: import.meta.dir + "/..",
    env: {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: "",
      PGLITE_DATA_DIR: "memory://",
      PORT: String(PORT),
      JWT_SECRET: "test-secret",
      MAX_MEDIA_MB: "1",
      AUTH_RATE_LIMIT_MAX: "1000",
      DOC_CREATE_RATE_LIMIT_MAX: "1000",
      UPLOAD_RATE_LIMIT_MAX: "1000",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  await waitForHealth(proc, PORT);
});
afterAll(async () => { await stopChild(proc); });

const chatTabs = new Map<string, string>();
function chatTab(token: string) {
  const tab = chatTabs.get(token) ?? crypto.randomUUID();
  chatTabs.set(token, tab);
  return tab;
}
const api = async (path: string, token?: string, method = "GET", body?: unknown, tab?: string) => {
  const res = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(token && /\/chat(?:[/?]|$)/.test(path) ? { "X-Coherence-Chat-Session": tab ?? chatTab(token) } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const session = res.headers
    .getSetCookie()
    .find((h) => h.startsWith("coherence_token=") && !/Max-Age=0/i.test(h))
    ?.split(";")[0]
    .slice("coherence_token=".length);
  return { status: res.status, data: (await res.json()) as any, session };
};

const signup = async (name: string) => {
  const r = await api("/api/auth/signup", undefined, "POST", {
    name,
    email: `${name.toLowerCase()}@test.dev`,
    password: "password123",
  });
  expect(r.status).toBe(200);
  expect(r.data.token).toBeUndefined(); // the JWT is only ever in the HttpOnly cookie
  return r.session as string;
};

/** Minimal client mirroring what the browser provider does. */
class TestClient {
  doc = new Y.Doc();
  ws: WebSocket | null = null;
  synced = false;
  chatEvents: any[] = [];
  constructor(public docId: string, public token: string) {
    this.doc.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin === this) return;
      if (this.ws?.readyState === WebSocket.OPEN) {
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, 0);
        syncProtocol.writeUpdate(e, u);
        this.ws.send(encoding.toUint8Array(e));
      }
    });
  }
  get frag() {
    return this.doc.getXmlFragment("default");
  }
  /** what a user sees: block text joined by newlines */
  plain() {
    return fragmentText(this.frag);
  }
  /** append a paragraph, like typing a new line in the editor */
  type(text: string) {
    const p = new Y.XmlElement("paragraph");
    this.frag.insert(this.frag.length, [p]);
    const t = new Y.XmlText();
    p.insert(0, [t]);
    t.insert(0, text);
  }
  connect() {
    return new Promise<void>((resolve, reject) => {
      this.synced = false;
      const ws = new WebSocket(`${WS}/ws?doc=${this.docId}&codeFormat=${CODE_FORMAT}`, { headers: { Authorization: `Bearer ${this.token}` } } as any);
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      ws.onerror = () => reject(new Error("ws error"));
      ws.onclose = () => {
        if (!this.synced) reject(new Error("closed before sync"));
      };
      ws.onopen = () => {
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, 0);
        syncProtocol.writeSyncStep1(e, this.doc);
        ws.send(encoding.toUint8Array(e));
      };
      ws.onmessage = (ev) => {
        const d = decoding.createDecoder(new Uint8Array(ev.data as ArrayBuffer));
        const type = decoding.readVarUint(d);
        if (type === 2) {
          const str = decoding.readVarString(d);
          try {
            this.chatEvents.push(JSON.parse(str));
          } catch {}
          return;
        }
        if (type !== 0) return;
        const reply = encoding.createEncoder();
        encoding.writeVarUint(reply, 0);
        const t = syncProtocol.readSyncMessage(d, reply, this.doc, this);
        if (encoding.length(reply) > 1) ws.send(encoding.toUint8Array(reply));
        if (t === syncProtocol.messageYjsSyncStep2 && !this.synced) {
          this.synced = true;
          resolve();
        }
      };
    });
  }
  disconnect() {
    this.ws?.close();
    this.ws = null;
  }
}
const until = async (fn: () => boolean, ms = 3000) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error("timeout waiting for condition");
    await Bun.sleep(20);
  }
};

describe("coherence server", () => {
  let owner: string, editor: string, viewer: string, stranger: string, docId: string;

  test("auth + create + list", async () => {
    owner = await signup("Owner");
    editor = await signup("Editor");
    viewer = await signup("Viewer");
    stranger = await signup("Stranger");

    const dup = await api("/api/auth/signup", undefined, "POST", { name: "x", email: "owner@test.dev", password: "password123" });
    expect(dup.status).toBe(409);
    const badLogin = await api("/api/auth/login", undefined, "POST", { email: "owner@test.dev", password: "nope" });
    expect(badLogin.status).toBe(401);
    expect((await api("/api/docs")).status).toBe(401);

    const list = await api("/api/docs", owner);
    expect(list.data.docs.length).toBe(1); // seeded welcome doc

    const created = await api("/api/docs", owner, "POST", { title: "Spec", category: "doc", workspace: "My Workspace" });
    docId = created.data.doc.id;
    expect(created.data.doc.role).toBe("owner");

    expect((await api(`/api/docs/${docId}/collaborators`, owner, "POST", { email: "editor@test.dev", role: "editor" })).status).toBe(200);
    expect((await api(`/api/docs/${docId}/collaborators`, owner, "POST", { email: "viewer@test.dev", role: "viewer" })).status).toBe(200);
    expect((await api(`/api/docs/${docId}/collaborators`, editor, "POST", { email: "stranger@test.dev", role: "editor" })).status).toBe(403);
    expect((await api(`/api/docs/${docId}`, stranger)).status).toBe(404);
  });

  test("real-time sync between two clients", async () => {
    const a = new TestClient(docId, owner);
    const b = new TestClient(docId, editor);
    await Promise.all([a.connect(), b.connect()]);
    a.type("Hello");
    await until(() => b.plain() === "Hello");
    b.type("world");
    await until(() => a.plain() === "Hello\nworld");
    a.disconnect();
    b.disconnect();
  });

  test("offline edits from both sides merge without losing anything", async () => {
    const a = new TestClient(docId, owner);
    const b = new TestClient(docId, editor);
    await Promise.all([a.connect(), b.connect()]);
    const base = a.plain();

    a.disconnect();
    b.disconnect();
    a.type("[A-offline]");
    b.type("[B-offline]");
    a.doc.getMap("meta").set("title", "Title from A");

    await a.connect();
    await b.connect();
    await until(() => a.plain() === b.plain() && a.plain().includes("[B-offline]"));
    const merged = a.plain();
    expect(merged).toContain("[A-offline]");
    expect(merged).toContain(base);
    expect(merged).toContain("[B-offline]");
    await until(() => b.doc.getMap("meta").get("title") === "Title from A");
    a.disconnect();
    b.disconnect();
  });

  test("viewers cannot write; strangers cannot connect", async () => {
    const a = new TestClient(docId, owner);
    const v = new TestClient(docId, viewer);
    await Promise.all([a.connect(), v.connect()]);
    const before = a.plain();
    v.type("HACK");
    await Bun.sleep(300);
    expect(a.plain()).toBe(before);
    a.type("ok");
    await until(() => v.plain().includes("ok")); // viewers still *receive*
    expect(a.plain()).not.toContain("HACK");
    a.disconnect();
    v.disconnect();

    const s = new TestClient(docId, stranger);
    await expect(s.connect()).rejects.toThrow();
  });

  test("persistence: content reaches the database", async () => {
    await Bun.sleep(1200);
    const r = await api(`/api/docs/${docId}`, owner);
    expect(r.data.doc.content).toContain("[A-offline]");
    expect(r.data.doc.title).toBe("Title from A");
    expect(r.data.doc.wordCount).toBeGreaterThan(2);
  });

  test("snapshots: create, edit, restore converges all clients", async () => {
    const a = new TestClient(docId, owner);
    const b = new TestClient(docId, editor);
    await Promise.all([a.connect(), b.connect()]);

    const snapText = a.plain();
    expect((await api(`/api/docs/${docId}/snapshots`, owner, "POST", { name: "Checkpoint" })).status).toBe(200);
    expect((await api(`/api/docs/${docId}/snapshots`, editor, "POST", { name: "nope" })).status).toBe(403);

    a.type("TEXT AFTER SNAPSHOT");
    await until(() => b.plain().includes("TEXT AFTER SNAPSHOT"));

    const snaps = (await api(`/api/docs/${docId}/snapshots`, owner)).data.snapshots;
    expect(snaps.length).toBe(1);
    expect((await api(`/api/docs/${docId}/snapshots/${snaps[0].id}/restore`, editor, "POST")).status).toBe(403);
    expect((await api(`/api/docs/${docId}/snapshots/${snaps[0].id}/restore`, owner, "POST")).status).toBe(200);

    await until(() => a.plain() === snapText && b.plain() === snapText);
    // restore also keeps an automatic safety snapshot
    expect((await api(`/api/docs/${docId}/snapshots`, owner)).data.snapshots.length).toBe(2);
    a.disconnect();
    b.disconnect();
  });

  test("snapshot deletion is owner-only, scoped to its document, and leaves current content intact", async () => {
    const created = await api("/api/docs", owner, "POST", { category: "doc", workspace: "", title: "Deletion test" });
    const id = created.data.doc.id;
    expect((await api(`/api/docs/${id}/collaborators`, owner, "POST", { email: "editor@test.dev", role: "editor" })).status).toBe(200);
    expect((await api(`/api/docs/${id}/collaborators`, owner, "POST", { email: "viewer@test.dev", role: "viewer" })).status).toBe(200);
    await api(`/api/docs/${id}/snapshots`, owner, "POST", { name: "Keep this" });
    await api(`/api/docs/${id}/snapshots`, owner, "POST", { name: "Remove this" });
    const snaps = (await api(`/api/docs/${id}/snapshots`, owner)).data.snapshots;
    const target = snaps.find((s: any) => s.name === "Remove this");
    const before = (await api(`/api/docs/${id}`, owner)).data.doc;

    expect((await api(`/api/docs/${id}/snapshots/${target.id}`, undefined, "DELETE")).status).toBe(401);
    expect((await api(`/api/docs/${id}/snapshots/${target.id}`, editor, "DELETE")).status).toBe(403);
    expect((await api(`/api/docs/${id}/snapshots/${target.id}`, viewer, "DELETE")).status).toBe(403);
    expect((await api(`/api/docs/${id}/snapshots/${target.id}`, stranger, "DELETE")).status).toBe(403);
    // The owner also owns docId; a valid snapshot ID from another document must not be deleted.
    expect((await api(`/api/docs/${docId}/snapshots/${target.id}`, owner, "DELETE")).status).toBe(404);
    expect((await api(`/api/docs/${id}/snapshots`, owner)).data.snapshots.length).toBe(2);

    expect((await api(`/api/docs/${id}/snapshots/${target.id}`, owner, "DELETE")).status).toBe(200);
    const remaining = (await api(`/api/docs/${id}/snapshots`, owner)).data.snapshots;
    expect(remaining.map((s: any) => s.name)).toEqual(["Keep this"]);
    const after = (await api(`/api/docs/${id}`, owner)).data.doc;
    expect(after.content).toBe(before.content);
    expect(after.title).toBe(before.title);
    expect((await api(`/api/docs/${id}/snapshots/${target.id}`, owner, "DELETE")).status).toBe(404);
    expect((await api(`/api/docs/${id}/snapshots/${target.id}/restore`, owner, "POST")).status).toBe(404);
    expect((await api(`/api/docs/${id}/snapshots`, owner)).data.snapshots.length).toBe(1);
    const activity = (await api(`/api/docs/${id}/activity`, owner)).data.activity;
    expect(activity.some((a: any) => a.text.includes('deleted saved version "Remove this"'))).toBe(true);
  });

  test("welcome doc is seeded as rich text and searchable", async () => {
    const list = (await api("/api/docs", stranger)).data.docs;
    const welcome = list.find((d: any) => d.title === "Welcome to Coherence");
    expect(welcome.content).toContain("Try this");
    expect(welcome.content).toContain("real-time");
    expect(welcome.content).not.toContain("**"); // markup became real formatting, not literal characters
  });

  test("markdown -> rich text structure", () => {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment("default");
    doc.transact(() => markdownToFragment("## Head\n\nSome **bold** and *italic* text\n\n- [x] done\n- [ ] todo\n\n- a\n- b\n\n1. one\n\n> quote", frag));
    const names = frag.toArray().map((n: any) => n.nodeName);
    expect(names).toEqual(["heading", "paragraph", "taskList", "bulletList", "orderedList", "blockquote"]);
    expect((frag.get(0) as Y.XmlElement).getAttribute("level") as unknown).toBe(2);
    const para = (frag.get(1) as Y.XmlElement).get(0) as Y.XmlText;
    expect(para.toDelta()).toEqual([
      { insert: "Some " },
      { insert: "bold", attributes: { bold: {} } },
      { insert: " and " },
      { insert: "italic", attributes: { italic: {} } },
      { insert: " text" },
    ]);
    expect(plainFromMarkdown("# T\n\n- x\n- y")).toBe("T\nx\ny");
  });

  test("trash, restore, permanent delete", async () => {
    const t = (await api("/api/docs", owner, "POST", { title: "Temp", category: "note", workspace: "" })).data.doc.id;
    expect((await api(`/api/docs/${t}/permanent`, owner, "DELETE")).status).toBe(400); // must be trashed first
    expect((await api(`/api/docs/${t}`, owner, "DELETE")).status).toBe(200);
    expect((await api("/api/docs", owner)).data.docs.find((d: any) => d.id === t)).toBeUndefined();
    expect((await api("/api/docs?trash=1", owner)).data.docs.find((d: any) => d.id === t)).toBeDefined();
    expect((await api(`/api/docs/${t}/restore`, owner, "POST")).status).toBe(200);
    await api(`/api/docs/${t}`, owner, "DELETE");
    expect((await api(`/api/docs/${t}/permanent`, owner, "DELETE")).status).toBe(200);
    expect((await api(`/api/docs/${t}`, owner)).status).toBe(404);
  });

  test("revoking a collaborator closes their live connection", async () => {
    const b = new TestClient(docId, editor);
    await b.connect();
    let closed = false;
    b.ws!.addEventListener("close", () => (closed = true));
    const collabs = (await api(`/api/docs/${docId}/collaborators`, owner)).data.collaborators;
    const ed = collabs.find((c: any) => c.email === "editor@test.dev");
    await api(`/api/docs/${docId}/collaborators/${ed.userId}`, owner, "DELETE");
    await until(() => closed);
    expect((await api(`/api/docs/${docId}`, editor)).status).toBe(404);
  });

  test("idempotent create (offline queue retries)", async () => {
    const id = "offline-created-12345";
    const r1 = await api("/api/docs", owner, "POST", { id, title: "Offline doc", category: "doc", workspace: "" });
    const r2 = await api("/api/docs", owner, "POST", { id, title: "Offline doc", category: "doc", workspace: "" });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r2.data.doc.id).toBe(id);
    expect((await api("/api/docs", stranger, "POST", { id, title: "steal" })).status).toBe(409);
  });

  test("offline-created files are not replaced by an independent server starter", async () => {
    const created = await api("/api/docs", owner, "POST", {
      title: "Offline project", category: "code", workspace: "", clientInitialized: true,
    });
    expect(created.status).toBe(200);
    const client = new TestClient(created.data.doc.id, owner);
    const fileId = "text:offline-readme";
    client.doc.transact(() => {
      client.doc.getMap(CODE_PATHS).set(fileId, "README.md");
      codeText(client.doc, fileId).insert(0, "my offline text");
    });
    await client.connect();
    expect(codeEntries(client.doc).map(({ path }) => path)).toEqual(["README.md"]);
    expect(codeText(client.doc, fileId).toString()).toBe("my offline text");
    const peer = new TestClient(created.data.doc.id, owner);
    await peer.connect();
    await until(() => codeText(peer.doc, fileId).toString() === "my offline text");
    client.disconnect(); peer.disconnect();
  });
});

describe("code workspaces and presentations", () => {
  let coder: string, friend: string, codeId: string, slidesId: string;

  test("create code workspace: seeded README, searchable, file count", async () => {
    coder = await signup("Coder");
    friend = await signup("Friend");
    const created = await api("/api/docs", coder, "POST", { category: "code", workspace: "" });
    expect(created.status).toBe(200);
    codeId = created.data.doc.id;
    expect(created.data.doc.category).toBe("code");
    expect(created.data.doc.title).toBe("Untitled Code Workspace");
    expect(created.data.doc.wordCount).toBe(1); // 1 file
    expect(created.data.doc.content).toContain("README.md");
    await api(`/api/docs/${codeId}/collaborators`, coder, "POST", { email: "friend@test.dev", role: "editor" });
  });

  test("friends edit the same file concurrently (offline + online) and project persists", async () => {
    const a = new TestClient(codeId, coder);
    const b = new TestClient(codeId, friend);
    await Promise.all([a.connect(), b.connect()]);
    await until(() => [a, b].every(({ doc }) => codeEntries(doc).some(({ path }) => path === "README.md")));

    const fileId = "text:main";
    a.doc.transact(() => {
      a.doc.getMap(CODE_PATHS).set(fileId, "src/main.c");
      codeText(a.doc, fileId).insert(0, "int main(void) {\n  return 0;\n}\n");
    });
    await until(() => codeEntries(b.doc).some(({ id }) => id === fileId));

    b.disconnect();
    const bt = codeText(b.doc, fileId);
    const at = codeText(a.doc, fileId);
    bt.insert(0, "/* friend */\n");
    at.insert(at.length, "// coder\n");
    await b.connect();
    await until(() => at.toString() === bt.toString() && at.toString().includes("// coder"));
    expect(at.toString()).toContain("/* friend */");
    expect(at.toString()).toContain("int main");

    await Bun.sleep(1200);
    const got = (await api(`/api/docs/${codeId}`, coder)).data.doc;
    expect(got.content).toContain("src/main.c");
    expect(got.content).toContain("// coder");
    expect(got.wordCount).toBe(2);
    a.disconnect();
    b.disconnect();
  });

  test("code workspace snapshot restore brings deleted files back", async () => {
    const a = new TestClient(codeId, coder);
    await a.connect();
    const main = () => codeEntries(a.doc).find(({ path }) => path === "src/main.c");
    const id = main()!.id;
    expect((await api(`/api/docs/${codeId}/snapshots`, coder, "POST", { name: "has main.c" })).status).toBe(200);
    a.doc.getMap(CODE_REMOVED).set(id, true);
    expect(main()).toBeUndefined();
    const snaps = (await api(`/api/docs/${codeId}/snapshots`, coder)).data.snapshots;
    const target = snaps.find((s: any) => s.name === "has main.c");
    expect((await api(`/api/docs/${codeId}/snapshots/${target.id}/restore`, coder, "POST")).status).toBe(200);
    await until(() => main()?.id === id);
    expect(codeText(a.doc, id).toString()).toContain("int main");
    a.disconnect();
  });

  test("a code workspace cannot be turned into a document", async () => {
    const r = await api(`/api/docs/${codeId}`, coder, "PATCH", { category: "doc" });
    expect(r.data.doc.category).toBe("code");
  });

  test("old code clients receive the format close before any document frames", async () => {
    const ws = new WebSocket(`${WS}/ws?doc=${codeId}`, { headers: { Authorization: `Bearer ${coder}` } } as any);
    const frames: unknown[] = [];
    ws.onmessage = (event) => frames.push(event.data);
    const code = await new Promise<number>((resolve, reject) => {
      ws.onclose = (event) => resolve(event.code);
      ws.onerror = () => reject(new Error("upgrade failed"));
    });
    expect(code).toBe(CODE_FORMAT_CLOSE);
    expect(frames).toEqual([]);
  });

  test("an incompatible legacy draft is refused before it can merge or receive server state", async () => {
    const oldDraft = new TestClient(codeId, coder);
    oldDraft.doc.getMap("files").set("local-only.c", new Y.Text("recoverable draft"));
    await expect(oldDraft.connect()).rejects.toThrow("closed before sync");
    expect(oldDraft.synced).toBe(false);
    expect(oldDraft.doc.getMap("files").get("local-only.c")?.toString()).toBe("recoverable draft");
    expect(oldDraft.doc.getMap(CODE_PATHS).size).toBe(0);
    const reopened = new TestClient(codeId, coder);
    await reopened.connect();
    expect(codeEntries(reopened.doc).some(({ path }) => path === "local-only.c")).toBe(false);
    reopened.disconnect();
  });

  test("presentations: seeded title slide, edits persist, snapshot restore", async () => {
    const created = await api("/api/docs", coder, "POST", { category: "slides", workspace: "" });
    slidesId = created.data.doc.id;
    expect(created.data.doc.category).toBe("slides");
    expect(created.data.doc.wordCount).toBe(1); // 1 slide
    expect(created.data.doc.content).toContain("Presentation title");

    const a = new TestClient(slidesId, coder);
    await a.connect();
    const slides = a.doc.getArray("slides");
    await until(() => slides.length === 1);
    const first = slides.get(0) as Y.Map<any>;
    expect((first.get("elements") as Y.Array<any>).length).toBe(2);

    expect((await api(`/api/docs/${slidesId}/snapshots`, coder, "POST", { name: "one slide" })).status).toBe(200);
    a.doc.transact(() => {
      slides.push([
        new Y.Map<any>(Object.entries({ id: "s2", bg: "#000000", elements: Y.Array.from([new Y.Map<any>(Object.entries({ id: "x", type: "text", x: 0, y: 0, w: 100, h: 50, text: new Y.Text("Second slide body") }))]) })),
      ]);
    });
    await Bun.sleep(1200);
    const got = (await api(`/api/docs/${slidesId}`, coder)).data.doc;
    expect(got.wordCount).toBe(2);
    expect(got.content).toContain("Second slide body");

    const snap = (await api(`/api/docs/${slidesId}/snapshots`, coder)).data.snapshots.find((s: any) => s.name === "one slide");
    await api(`/api/docs/${slidesId}/snapshots/${snap.id}/restore`, coder, "POST");
    await until(() => slides.length === 1);
    expect((slides.get(0) as Y.Map<any>).get("id")).toBe("s1");
    a.disconnect();
  });

  test("viewers of a presentation cannot change slides", async () => {
    await api(`/api/docs/${slidesId}/collaborators`, coder, "POST", { email: "friend@test.dev", role: "viewer" });
    const a = new TestClient(slidesId, coder);
    const v = new TestClient(slidesId, friend);
    await Promise.all([a.connect(), v.connect()]);
    await until(() => v.doc.getArray("slides").length === 1);
    v.doc.getArray("slides").delete(0, 1);
    await Bun.sleep(300);
    expect(a.doc.getArray("slides").length).toBe(1);
    a.disconnect();
    v.disconnect();
  });
});

describe("media (images, video, audio, pdf, any file)", () => {
  let mia: string, ed: string, vic: string, zed: string, docId: string;
  const up = (token: string | undefined, id: string, bytes: Uint8Array | ArrayBuffer, name: string, type: string) =>
    fetch(`${BASE}/api/docs/${id}/media`, {
      method: "POST",
      headers: { "Content-Type": type, "X-File-Name": encodeURIComponent(name), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: bytes as never,
    });
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);

  test("owner and editor can upload, viewer and strangers cannot", async () => {
    mia = await signup("Mia");
    ed = await signup("Eddie");
    vic = await signup("Vicky");
    zed = await signup("Zed");
    docId = (await api("/api/docs", mia, "POST", { category: "doc", workspace: "" })).data.doc.id;
    await api(`/api/docs/${docId}/collaborators`, mia, "POST", { email: "eddie@test.dev", role: "editor" });
    await api(`/api/docs/${docId}/collaborators`, mia, "POST", { email: "vicky@test.dev", role: "viewer" });

    const r = await up(mia, docId, png, "logo ü.png", "image/png");
    expect(r.status).toBe(200);
    const body: any = await r.json();
    expect(body.media.name).toBe("logo ü.png");
    expect(body.media.size).toBe(png.length);
    expect(body.media.url).toBe(`/api/media/${body.media.id}`);

    expect((await up(ed, docId, png, "e.png", "image/png")).status).toBe(200);
    expect((await up(vic, docId, png, "v.png", "image/png")).status).toBe(403);
    expect((await up(zed, docId, png, "z.png", "image/png")).status).toBe(404);
    expect((await up(undefined, docId, png, "n.png", "image/png")).status).toBe(401);
    expect((await up(mia, docId, new Uint8Array(0), "empty", "image/png")).status).toBe(400);
  });

  test("download with a header or the session cookie, only for people with access; ?token= is refused", async () => {
    const up1: any = await (await up(mia, docId, png, "pic.png", "image/png")).json();
    const url = `${BASE}${up1.media.url}`;
    const a = await fetch(url, { headers: { Authorization: `Bearer ${mia}` } });
    expect(a.status).toBe(200);
    expect(a.headers.get("content-type")).toBe("image/png");
    expect(a.headers.get("content-disposition")).toContain("inline");
    expect(new Uint8Array(await a.arrayBuffer())).toEqual(png);
    const as = (t: string) => ({ headers: { Authorization: `Bearer ${t}` } });
    expect((await fetch(url, as(vic))).status).toBe(200); // viewers can see
    expect((await fetch(url, as(zed))).status).toBe(404); // strangers can't
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url, as("garbage"))).status).toBe(401);
    expect((await fetch(`${BASE}/api/media/does-not-exist`, as(mia))).status).toBe(404);
    // the browser path: the HttpOnly session cookie (what <img>/<video> send automatically)
    expect((await fetch(url, { headers: { Cookie: `coherence_token=${vic}` } })).status).toBe(200);
    // a JWT in the URL is no longer an accepted credential, valid or not
    expect((await fetch(`${url}?token=${mia}`)).status).toBe(401);
  });

  test("range requests work (needed for video/audio seeking)", async () => {
    const data = new Uint8Array(1000).map((_, i) => i % 251);
    const m: any = await (await up(mia, docId, data, "clip.mp4", "video/mp4")).json();
    const url = `${BASE}${m.media.url}`;
    const auth = { Authorization: `Bearer ${mia}` };
    const part = await fetch(url, { headers: { ...auth, Range: "bytes=10-19" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 10-19/1000");
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(data.slice(10, 20));
    const tail = await fetch(url, { headers: { ...auth, Range: "bytes=-5" } });
    expect(tail.status).toBe(206);
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(data.slice(995));
    const open = await fetch(url, { headers: { ...auth, Range: "bytes=990-" } });
    expect(open.headers.get("content-range")).toBe("bytes 990-999/1000");
    expect((await fetch(url, { headers: { ...auth, Range: "bytes=5000-6000" } })).status).toBe(416);
    expect((await fetch(url, { headers: { ...auth, "If-None-Match": `"${m.media.id}"` } })).status).toBe(304);
  });

  test("dangerous types are never shown inline; size limit enforced", async () => {
    const html: any = await (await up(mia, docId, new TextEncoder().encode("<script>alert(1)</script>"), "x.html", "text/html")).json();
    const r = await fetch(`${BASE}${html.media.url}`, { headers: { Authorization: `Bearer ${mia}` } });
    expect(r.headers.get("content-type")).toBe("application/octet-stream");
    expect(r.headers.get("content-disposition")).toContain("attachment");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    const svg: any = await (await up(mia, docId, new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"), "a.svg", "image/svg+xml")).json();
    const sr = await fetch(`${BASE}${svg.media.url}`, { headers: { Authorization: `Bearer ${mia}` } });
    expect(sr.headers.get("content-type")).toBe("image/svg+xml");
    expect(sr.headers.get("content-security-policy")).toContain("sandbox");

    const pdf: any = await (await up(mia, docId, new TextEncoder().encode("%PDF-1.4 fake"), "doc.pdf", "application/pdf")).json();
    const pr = await fetch(`${BASE}${pdf.media.url}`, { headers: { Authorization: `Bearer ${mia}` } });
    expect(pr.headers.get("content-type")).toBe("application/pdf");
    expect(pr.headers.get("content-security-policy")).toBeNull(); // must stay embeddable in the viewer

    const big = await up(mia, docId, new Uint8Array(2 * 1024 * 1024), "big.bin", "application/octet-stream");
    expect(big.status).toBe(413);
  });

  test("list, trash hides files, permanent delete removes them", async () => {
    const list = (await api(`/api/docs/${docId}/media`, mia)).data.media;
    expect(list.length).toBeGreaterThan(3);
    const m: any = await (await up(mia, docId, png, "gone.png", "image/png")).json();
    await api(`/api/docs/${docId}`, mia, "DELETE");
    expect((await fetch(`${BASE}${m.media.url}`, { headers: { Authorization: `Bearer ${mia}` } })).status).toBe(404);
    await api(`/api/docs/${docId}/restore`, mia, "POST");
    expect((await fetch(`${BASE}${m.media.url}`, { headers: { Authorization: `Bearer ${mia}` } })).status).toBe(200);
    await api(`/api/docs/${docId}`, mia, "DELETE");
    expect((await api(`/api/docs/${docId}/permanent`, mia, "DELETE")).status).toBe(200);
    expect((await fetch(`${BASE}${m.media.url}`, { headers: { Authorization: `Bearer ${mia}` } })).status).toBe(404);
  });

  test("code workspace assets are indexed and restored from snapshots", async () => {
    const id = (await api("/api/docs", mia, "POST", { category: "code", workspace: "" })).data.doc.id;
    const a = new TestClient(id, mia);
    await a.connect();
    const assetId = "asset:logo";
    a.doc.transact(() => {
      a.doc.getMap(CODE_PATHS).set(assetId, "img/logo.png");
      a.doc.getMap(CODE_ASSETS).set(assetId, { id: "m1", name: "logo.png", mime: "image/png", size: 12 });
    });
    await Bun.sleep(1200);
    const got = (await api(`/api/docs/${id}`, mia)).data.doc;
    expect(got.content).toContain("img/logo.png");
    expect(got.wordCount).toBe(2); // README.md + logo.png
    await api(`/api/docs/${id}/snapshots`, mia, "POST", { name: "with logo" });
    a.doc.getMap(CODE_REMOVED).set(assetId, true);
    expect(codeEntries(a.doc).some(({ id }) => id === assetId)).toBe(false);
    const snap = (await api(`/api/docs/${id}/snapshots`, mia)).data.snapshots[0];
    await api(`/api/docs/${id}/snapshots/${snap.id}/restore`, mia, "POST");
    await until(() => codeEntries(a.doc).some(({ id, path }) => id === assetId && path === "img/logo.png"));
    expect(codeAsset(a.doc, assetId)?.name).toBe("logo.png");
    a.disconnect();
  });
});

describe("spreadsheets", () => {
  test("seeded sheet, cells are indexed, snapshot restore, viewers read-only", async () => {
    const owner = await signup("Shelly");
    const friend = await signup("Sam");
    const created = await api("/api/docs", owner, "POST", { category: "sheet", workspace: "" });
    const id = created.data.doc.id;
    expect(created.data.doc.category).toBe("sheet");
    expect(created.data.doc.title).toBe("Untitled Spreadsheet");
    expect(created.data.doc.wordCount).toBe(0); // no cells yet
    await api(`/api/docs/${id}/collaborators`, owner, "POST", { email: "sam@test.dev", role: "viewer" });

    const a = new TestClient(id, owner);
    const v = new TestClient(id, friend);
    await Promise.all([a.connect(), v.connect()]);
    const sheets = a.doc.getArray("sheets");
    await until(() => sheets.length === 1 && v.doc.getArray("sheets").length === 1);
    const cells = (sheets.get(0) as Y.Map<any>).get("cells") as Y.Map<string>;
    a.doc.transact(() => {
      cells.set("A1", "Revenue");
      cells.set("B1", "=SUM(B2:B3)");
      cells.set("B2", "10");
    });
    await Bun.sleep(1200);
    const got = (await api(`/api/docs/${id}`, owner)).data.doc;
    expect(got.content).toContain("Sheet1: A1=Revenue");
    expect(got.content).toContain("B1==SUM(B2:B3)");
    expect(got.wordCount).toBe(3);

    await api(`/api/docs/${id}/snapshots`, owner, "POST", { name: "start" });
    a.doc.transact(() => cells.set("B2", "999"));
    const snap = (await api(`/api/docs/${id}/snapshots`, owner)).data.snapshots[0];
    await api(`/api/docs/${id}/snapshots/${snap.id}/restore`, owner, "POST");
    await until(() => (((a.doc.getArray("sheets").get(0) as Y.Map<any>).get("cells") as Y.Map<string>).get("B2")) === "10");

    // a viewer's edit never reaches the owner
    const vcells = (v.doc.getArray("sheets").get(0) as Y.Map<any>).get("cells") as Y.Map<string>;
    await until(() => vcells.get("B2") === "10");
    v.doc.transact(() => vcells.set("A1", "HACKED"));
    await Bun.sleep(300);
    const acells = (a.doc.getArray("sheets").get(0) as Y.Map<any>).get("cells") as Y.Map<string>;
    expect(acells.get("A1")).toBe("Revenue");
    a.disconnect();
    v.disconnect();
  });

  describe("per-document chat", () => {
    test("send/receive across 2 relays; viewer can chat; viewer cannot write Yjs but receives chat", async () => {
      const owner = await signup("ChatOwner1");
      const viewer = await signup("ChatViewer1");
      const doc = (await api("/api/docs", owner, "POST", { title: "Chat Doc 1", category: "doc" })).data.doc;
      await api(`/api/docs/${doc.id}/collaborators`, owner, "POST", { email: "chatviewer1@test.dev", role: "viewer" });

      const cOwner = new TestClient(doc.id, owner);
      const cViewer = new TestClient(doc.id, viewer);
      await Promise.all([cOwner.connect(), cViewer.connect()]);

      // Viewer cannot write Yjs updates
      cViewer.type("viewer trying to write");
      await Bun.sleep(200);
      expect(cOwner.plain()).toBe("");

      const ownerRelay = await openChatRelay(BASE, doc.id, owner, chatTab(owner));
      const viewerRelay = await openChatRelay(BASE, doc.id, viewer, chatTab(viewer));
      try {
        const send1 = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: "Hello from owner!" });
        expect(send1.status).toBe(200);
        expect(send1.data.message.text).toBe("Hello from owner!");
        await until(() => ownerRelay.events.length === 1 && viewerRelay.events.length === 1);
        expect(ownerRelay.events[0]).toEqual({ type: "message", message: send1.data.message });
        expect(viewerRelay.events[0]).toEqual(ownerRelay.events[0]);
        const send2 = await api(`/api/docs/${doc.id}/chat`, viewer, "POST", { text: "Hello from viewer!" });
        expect(send2.status).toBe(200);
        await until(() => ownerRelay.events.length === 2 && viewerRelay.events.length === 2);
        expect(ownerRelay.events[1]).toEqual({ type: "message", message: send2.data.message });
        expect(viewerRelay.events[1]).toEqual(ownerRelay.events[1]);
        expect(cOwner.chatEvents).toEqual([]);
        expect(cViewer.chatEvents).toEqual([]);
      } finally {
        await Promise.all([ownerRelay.close(), viewerRelay.close()]);
        cOwner.disconnect();
        cViewer.disconnect();
      }
    });

    test("stranger gets 403/404; removed collaborator is cut off live", async () => {
      const owner = await signup("ChatOwner2");
      const collab = await signup("ChatCollab2");
      const stranger = await signup("ChatStranger2");
      const doc = (await api("/api/docs", owner, "POST", { title: "Chat Doc 2", category: "doc" })).data.doc;
      await api(`/api/docs/${doc.id}/collaborators`, owner, "POST", { email: "chatcollab2@test.dev", role: "editor" });

      // Stranger cannot read or post chat
      const sGet = await api(`/api/docs/${doc.id}/chat`, stranger);
      expect([403, 404]).toContain(sGet.status);
      const sPost = await api(`/api/docs/${doc.id}/chat`, stranger, "POST", { text: "spam" });
      expect([403, 404]).toContain(sPost.status);

      // Collaborator connects
      const cCollab = new TestClient(doc.id, collab);
      await cCollab.connect();
      expect(cCollab.ws?.readyState).toBe(WebSocket.OPEN);

      // Owner removes collaborator
      let closed = false;
      cCollab.ws!.onclose = () => {
        closed = true;
      };
      const del = await api(`/api/docs/${doc.id}/collaborators/${(await api("/api/me", collab)).data.user.id}`, owner, "DELETE");
      expect(del.status).toBe(200);
      await until(() => closed);

      // Removed collaborator now gets 403/404 on chat REST
      const cPost = await api(`/api/docs/${doc.id}/chat`, collab, "POST", { text: "still here?" });
      expect([403, 404]).toContain(cPost.status);

      cCollab.disconnect();
    });

    test("idempotent POST (same client-generated id twice = one message)", async () => {
      const owner = await signup("ChatOwner3");
      const doc = (await api("/api/docs", owner, "POST", { title: "Chat Doc 3", category: "doc" })).data.doc;
      const msgId = "client-msg-12345";

      const r1 = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { id: msgId, text: "Idempotent message" });
      expect(r1.status).toBe(200);
      expect(r1.data.message.id).toBe(msgId);

      const r2 = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { id: msgId, text: "Idempotent message" });
      expect(r2.status).toBe(200);
      expect(r2.data.message.id).toBe(msgId);

      const list = await api(`/api/docs/${doc.id}/chat?known=${msgId}`, owner);
      expect(list.data.messages).toEqual([r1.data.message]);
      expect((await api(`/api/docs/${doc.id}/chat`, owner)).data.messages).toEqual([]);
    });

    test("length/empty/rate-limit errors", async () => {
      const owner = await signup("ChatOwner4");
      const doc = (await api("/api/docs", owner, "POST", { title: "Chat Doc 4", category: "doc" })).data.doc;

      // Empty string
      const rEmpty = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: "" });
      expect(rEmpty.status).toBe(400);

      // Whitespace only
      const rWhite = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: "   \n\t  " });
      expect(rWhite.status).toBe(400);

      // Too long (>2000 chars)
      const rLong = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: "a".repeat(2001) });
      expect(rLong.status).toBe(400);

      // Valid boundary (2000 chars)
      const rExact = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: "a".repeat(2000) });
      expect(rExact.status).toBe(200);

      // Rate limit test: 20 msgs in 10s
      const spammer = await signup("ChatSpammer");
      const docSpam = (await api("/api/docs", spammer, "POST", { title: "Spam Doc", category: "doc" })).data.doc;
      for (let i = 0; i < 20; i++) {
        const r = await api(`/api/docs/${docSpam.id}/chat`, spammer, "POST", { text: `msg ${i}` });
        expect(r.status).toBe(200);
      }
      const rBlocked = await api(`/api/docs/${docSpam.id}/chat`, spammer, "POST", { text: "one too many" });
      expect(rBlocked.status).toBe(429);
      expect(rBlocked.data.error).toContain("Too many messages");
    });

    test("edit/delete permissions (own vs owner vs other)", async () => {
      const owner = await signup("ChatOwner5");
      const editor = await signup("ChatEditor5");
      const viewer = await signup("ChatViewer5");
      const doc = (await api("/api/docs", owner, "POST", { title: "Chat Doc 5", category: "doc" })).data.doc;
      await api(`/api/docs/${doc.id}/collaborators`, owner, "POST", { email: "chateditor5@test.dev", role: "editor" });
      await api(`/api/docs/${doc.id}/collaborators`, owner, "POST", { email: "chatviewer5@test.dev", role: "viewer" });

      expect((await api(`/api/docs/${doc.id}/chat`, owner)).status).toBe(200);
      expect((await api(`/api/docs/${doc.id}/chat`, viewer)).status).toBe(200);

      const mEditor = (await api(`/api/docs/${doc.id}/chat`, editor, "POST", { text: "Editor's note" })).data.message;

      // Viewer cannot edit or delete editor's message
      const vEdit = await api(`/api/docs/${doc.id}/chat/${mEditor.id}`, viewer, "PATCH", { text: "hacked" });
      expect(vEdit.status).toBe(403);
      const vDel = await api(`/api/docs/${doc.id}/chat/${mEditor.id}`, viewer, "DELETE");
      expect(vDel.status).toBe(403);

      // Editor can edit own message
      const eEdit = await api(`/api/docs/${doc.id}/chat/${mEditor.id}`, editor, "PATCH", { text: "Editor's revised note" });
      expect(eEdit.status).toBe(200);
      expect(eEdit.data.message.text).toBe("Editor's revised note");
      expect(eEdit.data.message.editedAt).toBeDefined();

      // Owner can delete editor's message
      const oDel = await api(`/api/docs/${doc.id}/chat/${mEditor.id}`, owner, "DELETE");
      expect(oDel.status).toBe(200);

      // Verify soft deletion
      const list = await api(`/api/docs/${doc.id}/chat?known=${mEditor.id}`, viewer);
      const delMsg = list.data.messages.find((m: any) => m.id === mEditor.id);
      expect(delMsg).toBeDefined();
      expect(delMsg.text).toBe(""); // soft-deleted text is blanked
      expect(delMsg.deletedAt).toBeDefined();

      // Cannot edit a deleted message
      const eEditDeleted = await api(`/api/docs/${doc.id}/chat/${mEditor.id}`, editor, "PATCH", { text: "resurrect" });
      expect(eEditDeleted.status).toBe(400);
    });

    test("known messages and gap-fill after a cursor are limited to the current tab", async () => {
      const owner = await signup("ChatOwner6");
      const doc = (await api("/api/docs", owner, "POST", { title: "Chat Doc 6", category: "doc" })).data.doc;

      const sentIds: string[] = [];
      for (let i = 1; i <= 6; i++) {
        const r = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { id: `msg-${i}`, text: `Message ${i}` });
        sentIds.push(r.data.message.id);
      }

      // Requesting history without a known message or cursor is always empty.
      const p1 = await api(`/api/docs/${doc.id}/chat?limit=3`, owner);
      expect(p1.data.messages).toEqual([]);
      expect(p1.data.hasMore).toBe(false);

      // A legacy backward cursor cannot retrieve history.
      const p2 = await api(`/api/docs/${doc.id}/chat?before=msg-4&limit=3`, owner);
      expect(p2.data.messages).toEqual([]);
      expect(p2.data.hasMore).toBe(false);

      // Gap-fill after msg-4 (messages created after msg-4: 5, 6)
      const p3 = await api(`/api/docs/${doc.id}/chat?after=msg-4`, owner);
      expect(p3.data.messages.map((m: any) => m.id)).toEqual(["msg-5", "msg-6"]);
      expect(sentIds).toEqual(["msg-1", "msg-2", "msg-3", "msg-4", "msg-5", "msg-6"]);
      const fresh = crypto.randomUUID();
      expect((await api(`/api/docs/${doc.id}/chat?after=msg-4&known=msg-1`, owner, "GET", undefined, fresh)).data.messages).toEqual([]);
    });

    test("read endpoints have no durable unread count; live messages are available only to the established tab", async () => {
      const owner = await signup("ChatOwner7");
      const friend = await signup("ChatFriend7");
      const doc = (await api("/api/docs", owner, "POST", { title: "Chat Doc 7", category: "doc" })).data.doc;
      await api(`/api/docs/${doc.id}/collaborators`, owner, "POST", { email: "chatfriend7@test.dev", role: "editor" });
      expect((await api(`/api/docs/${doc.id}/chat`, friend)).status).toBe(200);

      // Owner sends 2 messages
      const first = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: "msg 1" });
      const second = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: "msg 2" });
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      const replay = await api(`/api/docs/${doc.id}/chat?known=${first.data.message.id},${second.data.message.id}`, friend);
      expect(replay.data.messages).toEqual([first.data.message, second.data.message]);

      // Browsers maintain their own unread state; the server does not persist it.
      const u1 = await api(`/api/docs/${doc.id}/chat/unread`, friend);
      expect(u1.data.unreadCount).toBe(0);

      // Friend marks as read
      const r = await api(`/api/docs/${doc.id}/chat/read`, friend, "POST");
      expect(r.data.unreadCount).toBe(0);

      // Friend unread count now 0
      const u2 = await api(`/api/docs/${doc.id}/chat/unread`, friend);
      expect(u2.data.unreadCount).toBe(0);

      // Friend's own messages don't count toward friend's unread
      const reply = await api(`/api/docs/${doc.id}/chat`, friend, "POST", { text: "msg 3" });
      expect(reply.status).toBe(200);
      const u3 = await api(`/api/docs/${doc.id}/chat/unread`, friend);
      expect(u3.data.unreadCount).toBe(0);

      // The owner's unread state is also local to the browser.
      const uOwner = await api(`/api/docs/${doc.id}/chat/unread`, owner);
      expect(uOwner.data.unreadCount).toBe(0);
      expect((await api(`/api/docs/${doc.id}/chat?after=${second.data.message.id}`, owner)).data.messages).toEqual([reply.data.message]);
    });

    test("trashed doc has no chat; permanent delete cascades", async () => {
      const owner = await signup("ChatOwner8");
      const doc = (await api("/api/docs", owner, "POST", { title: "Chat Doc 8", category: "doc" })).data.doc;
      const sent = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: "important chat" });
      expect(sent.status).toBe(200);

      // Move doc to trash (soft-delete)
      const trashRes = await api(`/api/docs/${doc.id}`, owner, "DELETE");
      expect(trashRes.status).toBe(200);

      // Chat endpoints return 404
      const getChat = await api(`/api/docs/${doc.id}/chat`, owner);
      expect(getChat.status).toBe(404);
      const postChat = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: "cannot post to trash" });
      expect(postChat.status).toBe(404);

      // Restore doc
      const restoreRes = await api(`/api/docs/${doc.id}/restore`, owner, "POST");
      expect(restoreRes.status).toBe(200);
      const getRestored = await api(`/api/docs/${doc.id}/chat?known=${sent.data.message.id}`, owner);
      expect(getRestored.status).toBe(200);
      expect(getRestored.data.messages).toEqual([sent.data.message]);

      // Permanent delete cascades
      await api(`/api/docs/${doc.id}`, owner, "DELETE"); // move to trash
      const delDoc = await api(`/api/docs/${doc.id}/permanent`, owner, "DELETE");
      expect(delDoc.status).toBe(200);

      const getPurged = await api(`/api/docs/${doc.id}/chat`, owner);
      expect([403, 404]).toContain(getPurged.status);
    });

    test("chat survives snapshot restore", async () => {
      const owner = await signup("ChatOwner9");
      const doc = (await api("/api/docs", owner, "POST", { title: "Chat Doc 9", category: "doc" })).data.doc;

      // Add chat message
      const before = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: "Chat message before snapshot" });
      expect(before.status).toBe(200);

      // Create snapshot
      await api(`/api/docs/${doc.id}/snapshots`, owner, "POST", { name: "snap1" });

      // Add another chat message
      const after = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: "Chat message after snapshot" });
      expect(after.status).toBe(200);

      // Restore snapshot
      const snap = (await api(`/api/docs/${doc.id}/snapshots`, owner)).data.snapshots[0];
      await api(`/api/docs/${doc.id}/snapshots/${snap.id}/restore`, owner, "POST");

      // Both chat messages still exist!
      const list = await api(`/api/docs/${doc.id}/chat?known=${before.data.message.id},${after.data.message.id}`, owner);
      expect(list.data.messages.length).toBe(2);
      expect(list.data.messages[0].text).toBe("Chat message before snapshot");
      expect(list.data.messages[1].text).toBe("Chat message after snapshot");
    });

    test("XSS-looking text is stored verbatim and returned as data", async () => {
      const owner = await signup("ChatOwner10");
      const doc = (await api("/api/docs", owner, "POST", { title: "Chat Doc 10", category: "doc" })).data.doc;
      const xss = '<script>alert("xss")</script><img src=x onerror=alert(1)>';

      const send = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: xss });
      expect(send.status).toBe(200);
      expect(send.data.message.text).toBe(xss);

      const list = await api(`/api/docs/${doc.id}/chat?known=${send.data.message.id}`, owner);
      expect(list.data.messages[0].text).toBe(xss);
    });

    test("chat relay messages are available to the established tab but not a fresh tab", async () => {
      const owner = await signup("ChatOwnerDB");
      const doc = (await api("/api/docs", owner, "POST", { title: "Chat Doc DB", category: "doc" })).data.doc;
      const first = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: "Session message 1" });
      const second = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: "Session message 2" });
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);

      const path = `/api/docs/${doc.id}/chat?known=${first.data.message.id},${second.data.message.id}`;
      const list = await api(path, owner);
      expect(list.status).toBe(200);
      expect(list.data.messages.map((m: any) => m.text)).toEqual([
        "Session message 1",
        "Session message 2",
      ]);
      const fresh = crypto.randomUUID();
      expect((await api(path, owner, "GET", undefined, fresh)).data.messages).toEqual([]);
      expect((await api(`/api/docs/${doc.id}/chat/messages/${first.data.message.id}`, owner, "GET", undefined, fresh)).status).toBe(404);
    });

    test("session cleanup: permanent delete removes the document and its chat", async () => {
      const owner = await signup("ChatOwnerClean");
      const doc = (await api("/api/docs", owner, "POST", { title: "Chat Doc Clean", category: "doc" })).data.doc;
      const sent = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { text: "Session message" });
      expect(sent.status).toBe(200);

      // Before delete: chat is accessible in ephemeral session
      const beforeDel = await api(`/api/docs/${doc.id}/chat?known=${sent.data.message.id}`, owner);
      expect(beforeDel.status).toBe(200);
      expect(beforeDel.data.messages.length).toBe(1);

      // Move to trash then permanently delete the document.
      await api(`/api/docs/${doc.id}`, owner, "DELETE");
      const delPerm = await api(`/api/docs/${doc.id}/permanent`, owner, "DELETE");
      expect(delPerm.status).toBe(200);

      // Chat endpoint returns 404
      const afterPurge = await api(`/api/docs/${doc.id}/chat?known=${sent.data.message.id}`, owner);
      expect([403, 404]).toContain(afterPurge.status);
    });

    test("reconnect returns every known message for a document within the relay buffer", async () => {
      const owner = await signup("ChatOwnerCap");
      const doc = (await api("/api/docs", owner, "POST", { title: "Chat Doc Cap", category: "doc" })).data.doc;

      // Send 20 messages (within rate limit)
      for (let i = 0; i < 20; i++) {
        const sent = await api(`/api/docs/${doc.id}/chat`, owner, "POST", { id: `cap-${i}`, text: `msg ${i}` });
        expect(sent.status).toBe(200);
      }

      const ids = Array.from({ length: 20 }, (_, i) => `cap-${i}`);
      const list = await api(`/api/docs/${doc.id}/chat?known=${ids.join(",")}`, owner);
      expect(list.data.messages.map((m: any) => m.id)).toEqual(ids);
      expect((await api(`/api/docs/${doc.id}/chat?known=${ids.join(",")}`, owner, "GET", undefined, crypto.randomUUID())).data.messages).toEqual([]);
    });
  });
});

