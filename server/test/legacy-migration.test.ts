import { expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import * as sync from "y-protocols/sync";
import { captureChild, stopChild, testFetch, waitForExit, waitForHealth } from "./process-helper";
import { legacyCheckpoint } from "../src/legacyCheckpoint";
import { fragmentText } from "../src/richText";
import { loadAuthorityCompiler } from "../src/authorityCompiler";

type Fence = { format: string; generation: string; revision: number; digest: string };
type Checkpoint = Fence & { update: string; role: string };
type Archive = { digest: string; update: string | null; text: string; format: string };
type Projection = { content: unknown; summary: { text: string }; sourceFormat?: string };
type DatabaseState = { docs: { id: string; state: string | null; format: string; digest: string; text: string;
  original_state: string | null; original_text: string | null; generation: string | null }[];
  snapshots: { id: string; format: string; state: string | null }[]; counts: { migrations: number; retired: number; owners: number } };
const fence = ({ format, generation, revision, digest }: Fence) => ({ format, generation, revision, digest });
const byId = (state: DatabaseState, id: string) => state.docs.find(doc => doc.id === "sc05d-" + id)!;
const decode = (value: string) => Buffer.from(value, "base64");
const sha = (state: Uint8Array | string) => createHash("sha256").update(state).digest("hex");
const listenOn = () => new Promise<number>((accept, reject) => {
  const server = createServer().once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    server.close(error => error || !address || typeof address === "string" ?
      reject(error ?? new Error("No fixture port")) : accept(address.port));
  });
});
async function until(predicate: () => boolean, description: string) {
  const deadline = performance.now() + 5000;
  while (!predicate()) {
    if (performance.now() > deadline) throw new Error(description);
    await Bun.sleep(20);
  }
}
function packet(write: (builder: encoding.Encoder) => void) {
  const builder = encoding.createEncoder();
  encoding.writeVarUint(builder, 0);
  write(builder);
  return encoding.toUint8Array(builder);
}

async function restartDisposablePostgres(url: URL, cwd: string) {
  const controller = process.env.SC05D_PG_CTL;
  const configured = process.env.SC05D_PG_DATA;
  if (!controller && !configured) return;
  if (!controller || !configured) throw new Error("The disposable PostgreSQL restart needs its controller and data directory");
  const suffix = url.pathname.slice("/coherence_sc05d_".length);
  const expected = realpathSync(resolve(cwd, "..", ".sc05d-pg-" + suffix, "data"));
  const path = realpathSync(configured);
  const [, runningPath, , runningPort] = readFileSync(join(path, "postmaster.pid"), "utf8").split(/\r?\n/);
  if (path !== expected || realpathSync(runningPath) !== expected || runningPort !== url.port) {
    throw new Error("Refusing to restart PostgreSQL outside the disposable migration fixture");
  }
  // A restarted Windows postmaster can inherit anonymous pipe handles. Use
  // the scratch log for the database and avoid piping the controller.
  const child = Bun.spawn([controller, "-D", path, "-l", join(dirname(path), "postgres.log"), "-m", "fast", "-w", "-t", "12", "restart"],
    { stdout: "ignore", stderr: "ignore" });
  try {
    if (await waitForExit(child, "disposable PostgreSQL restart", 18_000) !== 0) throw new Error("Disposable PostgreSQL restart failed");
  } finally { await stopChild(child); }
  console.info("Disposable PostgreSQL restarted before inspecting the interrupted migration");
}

async function qualify(native?: string) {
  if (native) {
    const url = new URL(native);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || !/^\/coherence_sc05d_[a-z0-9_]+$/.test(url.pathname)) {
      throw new Error("Expected a disposable loopback PostgreSQL fixture");
    }
  }
  const data = mkdtempSync(join(tmpdir(), "coherence-sc05d-"));
  const cwd = resolve(import.meta.dir, "..");
  const port = await listenOn();
  const origin = "http://localhost:" + port;
  const env = { ...process.env, NODE_ENV: "test", DATABASE_URL: "", TEST_DATABASE_URL: native ?? "", PGLITE_DATA_DIR: data,
    CLIENT_ORIGIN: origin, JWT_SECRET: randomBytes(32).toString("hex"), SINGLE_INSTANCE_LOCK: "on", PG_SESSION_URL: "",
    COHERENCE_EXPERIMENTAL_AUTHORITY: "1", COHERENCE_EXPERIMENTAL_MIGRATION: "1", PORT: String(port) };
  const doc = (id: string) => "/api/docs/sc05d-" + id;
  const authority = (id: string) => doc(id) + "/authority";
  let server: ReturnType<typeof Bun.spawn> | undefined;
  const sockets = new Set<WebSocket>(), clients = new Set<Y.Doc>();
  const fixture = async (action: string) => {
    const child = Bun.spawn([process.execPath, "test/migration-fixture.ts", action], { cwd, env, stdout: "pipe", stderr: "pipe" });
    const logs = captureChild(child);
    if (await waitForExit(child, "migration fixture " + action) !== 0) throw new Error(logs.stderr);
    const state = logs.stdout.split(/\r?\n/).find(line => line.startsWith("{"));
    if (action === "inspect" && !state) throw new Error("Missing inspection result");
    return state ? JSON.parse(state) as DatabaseState : undefined;
  };
  const start = async (enabled = true) => {
    server = Bun.spawn([process.execPath, "src/index.ts"], { cwd, env: { ...env, COHERENCE_EXPERIMENTAL_MIGRATION: enabled ? "1" : "" },
      stdout: "pipe", stderr: "pipe" });
    await waitForHealth(server, port);
  };
  const call = (route: string, cookie?: string, body?: object, method = body ? "POST" : "GET") =>
    testFetch(origin + route, { method, headers: { Origin: origin, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
  async function json<T>(response: Response, status = 200): Promise<T> {
    const body = await response.text();
    if (response.status !== status) throw new Error("Expected " + status + ", got " + response.status + " " + body);
    return JSON.parse(body);
  }
  async function login(user: string) {
    const response = await call("/api/auth/login", undefined, { email: user + "@example.test", password: "synthetic-migration-pass" });
    await json(response);
    return response.headers.get("set-cookie")!.split(";")[0];
  }
  const ticket = (cookie: string, name: string) => call("/api/ws-ticket", cookie, { docId: "sc05d-" + name });
  function legacySocket(name: string, issued: string) {
    const url = origin.replace(/^http/, "ws") + "/ws?doc=sc05d-" + name + "&ticket=" + issued;
    const ws = new WebSocket(url, { headers: { Origin: origin } });
    ws.binaryType = "arraybuffer";
    sockets.add(ws);
    return ws;
  }
  async function peer(cookie: string, name: string) {
    const { ticket: issued } = await json<{ ticket: string }>(await ticket(cookie, name));
    const ws = legacySocket(name, issued);
    const y = new Y.Doc();
    clients.add(y);
    let received = false;
    const closed = new Promise<number>(accept => ws.addEventListener("close", event => accept(event.code), { once: true }));
    ws.addEventListener("open", () => ws.send(packet(builder => sync.writeSyncStep1(builder, y))));
    ws.addEventListener("message", event => {
      const decoder = decoding.createDecoder(new Uint8Array(event.data as ArrayBuffer));
      if (decoding.readVarUint(decoder) !== 0) return;
      const reply = encoding.createEncoder();
      const type = sync.readSyncMessage(decoder, reply, y, ws);
      if (type === sync.messageYjsSyncStep2) received = true;
    });
    await until(() => received, "Legacy peer did not synchronize");
    return { ws, y, closed };
  }

  try {
    await fixture("seed");
    const baseline = (await fixture("inspect"))!;
    await start(false);
    const [owner, editor, viewer, outsider] = await Promise.all(["owner", "editor", "viewer", "outsider"].map(login));
    const migration = (name: string, cookie: string, requestId: string) => call(authority(name) + "/migrate", cookie, { requestId });
    await json(await migration("doc-rich", owner, "disabled"), 404);
    await json(await ticket(owner, "doc-rich"));
    await stopChild(server);
    await start();
    await json(await migration("doc-rich", viewer, "viewer"), 403);
    await json(await migration("doc-rich", editor, "editor"), 403);
    await json(await migration("doc-rich", outsider, "outsider"), 404);
    await json(await migration("note-bad", owner, "unsupported"), 409);
    expect((await json<{ code: string }>(await migration("doc-foreign", owner, "foreign-image"), 409)).code).toBe("media-not-in-document");
    await json(await migration("note-foreign", owner, "foreign-note-image"), 409);
    const note = await json<Fence>(await migration("note-markdown", owner, "markdown-note"));
    await json(await migration("doc-markdown", owner, "markdown-doc"));
    const noteArchive = await json<Archive>(await call(authority("note-markdown") + "/migration", owner));
    expect(noteArchive.format).toBe("legacy-markdown");
    expect(noteArchive.update).toBeNull();
    expect(noteArchive.text).toBe(byId(baseline, "note-markdown").text);
    expect(noteArchive.digest).toBe(sha(noteArchive.text));
    await json(await migration("note-rich", owner, "rollback-note"), 500);
    await json(await ticket(owner, "note-rich"));
    await stopChild(server);
    const failed = (await fixture("inspect"))!;
    expect(byId(failed, "note-rich")).toEqual(byId(baseline, "note-rich"));
    expect(byId(failed, "note-bad")).toEqual(byId(baseline, "note-bad"));
    expect(byId(failed, "doc-foreign")).toEqual(byId(baseline, "doc-foreign"));
    await fixture("allow-retry");
    const interrupted = Bun.spawn([process.execPath, "test/migration-fixture.ts", "interrupt"],
      { cwd, env, stdout: "pipe", stderr: "pipe" });
    const interruption = captureChild(interrupted);
    try {
      await until(() => interruption.stdout.includes("Migration checkpoint staged before commit") || interrupted.exitCode !== null,
        "The migration did not reach its uncommitted checkpoint");
      expect(interruption.stdout).toContain("Migration checkpoint staged before commit");
      interrupted.kill("SIGKILL");
      expect(await waitForExit(interrupted, "interrupted migration")).not.toBe(0);
    } finally { await stopChild(interrupted); }
    if (native) await restartDisposablePostgres(new URL(native), cwd);
    const afterInterruption = (await fixture("inspect"))!;
    expect(byId(afterInterruption, "note-crash")).toEqual(byId(baseline, "note-crash"));
    expect(afterInterruption.counts.migrations).toBe(failed.counts.migrations);
    await start();
    await json(await migration("note-crash", owner, "interrupt"));
    await json(await migration("note-rich", owner, "rollback-note"));
    expect(fence(await json<Checkpoint>(await call(authority("note-markdown"), editor)))).toEqual(fence(note));
    const author = await peer(editor, "doc-rich"), observer = await peer(viewer, "doc-rich");
    const { ticket: oldTicket } = await json<{ ticket: string }>(await ticket(editor, "doc-rich"));
    const type = (y: Y.Doc) => (y.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
    const vector = Y.encodeStateVector(author.y);
    type(author.y).insert(0, "Admitted ");
    // Observe the broadcast without awaiting a durability ACK, then migrate.
    author.ws.send(packet(builder => sync.writeUpdate(builder, Y.encodeStateAsUpdate(author.y, vector))));
    await until(() => type(observer.y).toString().includes("Admitted"), "Observer never saw the concurrent legacy edit");
    const responses = await Promise.all([migration("doc-rich", owner, "rich"), migration("doc-rich", owner, "rich")]);
    expect(responses.some(response => response.status === 200)).toBe(true);
    expect(responses.every(response => [200, 409].includes(response.status))).toBe(true);
    for (const response of responses) await response.text();
    const originalReceipt = await json<Fence & { duplicate: boolean }>(await migration("doc-rich", owner, "rich"));
    expect(originalReceipt.duplicate).toBe(true);
    expect(await author.closed).toBe(4409);
    expect(await observer.closed).toBe(4409);
    await json(await call(authority("doc-rich") + "/migration", editor), 403);
    const original = await json<Archive>(await call(authority("doc-rich") + "/migration", owner));
    expect(original.digest).toBe(sha(decode(original.update!)));
    expect(original.text).toContain("Admitted First bold paragraph.");
    const offlineVector = Y.encodeStateVector(author.y);
    type(author.y).insert(0, "OFFLINE ");
    expect(Y.encodeStateAsUpdate(author.y, offlineVector).length).toBeGreaterThan(2);
    expect(type(author.y).toString()).toContain("OFFLINE ");
    expect((await json<{ code: string }>(await ticket(editor, "doc-rich"), 409)).code).toBe("legacy-migrated");
    const staleSocket = legacySocket("doc-rich", oldTicket);
    let upgraded = false, done = false;
    staleSocket.addEventListener("open", () => { upgraded = true; });
    staleSocket.addEventListener("close", () => { done = true; });
    await until(() => done, "Stale legacy socket did not close");
    expect(upgraded).toBe(false);
    const { readMigrationContent, authorityDoc } = await loadAuthorityCompiler() as {
      readMigrationContent(bytes: Uint8Array, category: string, format: string): Projection;
      authorityDoc: typeof Y.Doc;
    };
    expect(authorityDoc).toBe(Y.Doc);
    const load = (cookie = owner) => call(authority("doc-rich"), cookie).then(json<Checkpoint>);
    const current = await load();
    expect(fence(current)).toEqual(fence(originalReceipt));
    expect(sha(decode(current.update))).toBe(current.digest);
    expect(readMigrationContent(decode(current.update), "doc", "anchored-slices").content)
      .toEqual(readMigrationContent(decode(original.update!), "doc", "legacy-fragment").content);
    const media = "/api/media/31b44031-7c07-4716-a21e-74b426634ac1";
    const asset = await call(media, viewer);
    expect(asset.status).toBe(200);
    expect(Buffer.from(await asset.arrayBuffer())).toEqual(Buffer.from([42]));
    expect((await call(media, outsider)).status).toBe(404);
    const snap = (id: string) => doc("doc-rich") + "/snapshots/" + id;
    const snapshots = await json<{ snapshots: { id: string; format: string }[] }>(await call(doc("doc-rich") + "/snapshots", viewer));
    expect(snapshots.snapshots.map(snapshot => [snapshot.id, snapshot.format]).sort()).toEqual([
      ["binary", "legacy-yjs"], ["markdown", "legacy-markdown"], ["unsafe", "legacy-markdown"],
    ]);
    const binary = await json<Projection>(await call(snap("binary"), viewer));
    const markdown = await json<Projection>(await call(snap("markdown"), viewer));
    expect(binary.sourceFormat).toBe("legacy-yjs");
    expect(markdown.sourceFormat).toBe("legacy-markdown");
    await json(await call(snap("unsafe"), owner), 409);
    await json(await call(snap("binary"), outsider), 404);
    await json(await call(snap("binary") + "/restore", editor, { base: fence(current) }), 403);
    const saved = await json<{ id: string }>(await call(doc("doc-rich") + "/snapshots", owner, { name: "Anchored capture" }));
    const writer = await json<{ writerId: string }>(await call(authority("doc-rich") + "/writers", editor, { base: fence(current), clientId: "editor" }));
    await json(await call(authority("doc-rich") + "/commands", editor, {
      writerId: writer.writerId, base: fence(current), id: "raw-legacy",
      command: { kind: "steps", update: original.update },
    }), 400);
    expect(fence(await load())).toEqual(fence(current));
    const result = await json<{ receipt: Fence }>(await call(authority("doc-rich") + "/commands", editor, {
      writerId: writer.writerId, base: fence(current), id: "after-migration",
      command: { kind: "steps", steps: [{ stepType: "replace", from: 1, to: 1, slice: { content: [{ type: "text", text: "Newer " }] } }] },
    }));
    const badRestore = await json<{ code: string }>(await call(snap("binary") + "/restore", owner, { base: fence(current), revokeOutstanding: true }), 409);
    expect(badRestore.code).toBe("stale-revision");
    const base = fence(result.receipt);
    expect((await json<{ code: string }>(await call(snap("markdown") + "/restore", owner, { base }), 409)).code).toBe("frontier-incomplete");
    const restored = await json<Fence & { backupId: string }>(await call(snap("markdown") + "/restore", owner, { base, revokeOutstanding: true }));
    expect(restored.generation).not.toBe(base.generation);
    const backup = await json<Projection>(await call(snap(restored.backupId), owner));
    expect(backup.summary.text).toContain("Newer Admitted");
    expect(readMigrationContent(decode((await load()).update), "doc", "anchored-slices").content).toEqual(markdown.content);
    const restoredBinary = await json<Fence>(await call(snap("binary") + "/restore", owner, { base: fence(restored) }));
    expect(readMigrationContent(decode((await load()).update), "doc", "anchored-slices").content).toEqual(binary.content);
    const restoredAnchored = await json<Fence>(await call(snap(saved.id) + "/restore", owner, { base: fence(restoredBinary) }));
    expect(readMigrationContent(decode((await load()).update), "doc", "anchored-slices").content)
      .toEqual(readMigrationContent(decode(current.update), "doc", "anchored-slices").content);
    expect(fence(await json<Fence>(await migration("doc-rich", owner, "rich")))).toEqual(fence(originalReceipt));
    expect(fence(await load())).toEqual(fence(restoredAnchored));
    const history = authority("doc-rich") + "/history";
    const listed = await json<{ generations: { generation: string; reason: string }[]; usage: { retainedBytes: number } }>(await call(history, editor));
    expect(listed.generations).toHaveLength(3);
    expect(listed.usage.retainedBytes).toBeGreaterThan(0);
    expect(listed.generations.every(item => item.reason === "restore")).toBe(true);
    const preview = await json<Projection>(await call(history + "/" + originalReceipt.generation, viewer));
    expect(preview.content).toEqual(backup.content);
    await json(await call(history + "/" + originalReceipt.generation + "/restore", editor, { base: fence(restoredAnchored) }), 403);

    await stopChild(server);
    const persisted = (await fixture("inspect"))!;
    expect(persisted.snapshots.filter(row => ["binary", "markdown", "unsafe"].includes(row.id))).toEqual(baseline.snapshots);
    const stored = byId(persisted, "doc-rich");
    expect(sha(decode(stored.state!))).toBe(restoredAnchored.digest);
    expect(readMigrationContent(decode(stored.state!), "doc", "anchored-slices").content)
      .toEqual(readMigrationContent(decode(original.update!), "doc", "legacy-fragment").content);
    expect(stored.original_state?.replace(/\s/g, "") ?? null).toBe(original.update);
    expect(stored).toMatchObject({ title: "Original title", workspace: "migration-fixture", tags: '["legacy","keep"]', collaborators: 2, created_at: 1 });
    await start(false);
    expect((await json<Projection>(await call(snap(restored.backupId), owner))).content).toEqual(backup.content);
    expect((await json<{ code: string }>(await ticket(editor, "doc-rich"), 409)).code).toBe("legacy-migrated");
    await json(await migration("note-bad", owner, "disabled-after-migration"), 404);
    expect(fence(await load())).toEqual(fence(restoredAnchored));
    await json(await call(doc("doc-rich"), owner, undefined, "DELETE"));
    await json(await call(doc("doc-rich") + "/permanent", owner, undefined, "DELETE"));
    await json(await call(authority("doc-rich") + "/migration", owner), 404);
    await json(await call(authority("doc-rich"), owner), 404);
    const email = "owner@example.test";
    const confirmation = await json<{ challenge: string }>(await call("/api/me/delete-account/challenge", owner, { email }));
    await json(await call("/api/me/delete-account", owner, { ...confirmation, email, confirmation: "DELETE" }));
    await stopChild(server);
    const erased = (await fixture("inspect"))!;
    expect(erased.counts).toEqual({ migrations: 0, retired: 2, owners: 0 });
    expect(erased.docs).toEqual([]);
    expect(erased.snapshots).toEqual([]);
  } finally {
    for (const socket of sockets) socket.close();
    for (const y of clients) y.destroy();
    await stopChild(server);
    expect(dirname(resolve(data))).toBe(resolve(tmpdir()));
    rmSync(data, { recursive: true, force: true });
  }
}

test("legacy source normalization preserves historical Y.Text and rejects mixed formats", () => {
  const legacy = new Y.Doc();
  const output = new Y.Doc();
  const detached = new Y.Doc();
  try {
    legacy.getText("content").insert(0, "One **bold** paragraph.");
    const original = Y.encodeStateAsUpdate(legacy);
    Y.applyUpdate(output, legacyCheckpoint(original, ""));
    expect(fragmentText(output.getXmlFragment("default"))).toBe("One bold paragraph.");
    expect(Y.encodeStateAsUpdate(legacy)).toEqual(original);
    legacy.getXmlFragment("default").insert(0, [new Y.XmlElement("paragraph")]);
    expect(() => legacyCheckpoint(Y.encodeStateAsUpdate(legacy), "")).toThrow("Ambiguous legacy Markdown source");
    detached.getMap("sc04d:isolated-layout").set("root", []);
    expect(() => legacyCheckpoint(Y.encodeStateAsUpdate(detached), "")).toThrow("Unexpected legacy shared type");
    expect(() => legacyCheckpoint(null, "4. Starts at four")).toThrow("numbering would change");
    expect(() => legacyCheckpoint(null, "    Indented code")).toThrow("outside the historical rich-text dialect");
  } finally { legacy.destroy(); output.destroy(); detached.destroy(); }
});

test("legacy source normalization accepts a redundant first-open title and rejects divergent content", () => {
  const doc = new Y.Doc();
  try {
    const title = "Untitled Document";
    doc.getMap("meta").set("title", title);
    const dormant = doc.getText('coherence:text:["meta","title"]');
    dormant.insert(0, title);
    const original = Y.encodeStateAsUpdate(doc);
    expect(legacyCheckpoint(original, "")).toEqual(original);
    dormant.format(0, 1, { bold: true });
    expect(() => legacyCheckpoint(Y.encodeStateAsUpdate(doc), "")).toThrow("Unexpected legacy shared type");
    dormant.format(0, 1, { bold: null });
    dormant.insert(dormant.length, " peer edit");
    expect(() => legacyCheckpoint(Y.encodeStateAsUpdate(doc), "")).toThrow("Unexpected legacy shared type");
  } finally { doc.destroy(); }
});

test("PGlite legacy migration, write fences, restoration and deletion", () => qualify(), 75_000);
const postgres = process.env.SC05D_PG_TEST_URL?.trim();
test.skipIf(!postgres)("native PostgreSQL legacy migration, write fences, restoration and deletion", () => qualify(postgres), 75_000);
