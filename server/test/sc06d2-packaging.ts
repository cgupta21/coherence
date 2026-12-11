import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import pg from "pg";
import { loadAuthorityCompiler } from "../src/authorityCompiler";
import { captureChild, stopChild, testFetch, waitForExit, waitForHealth } from "./process-helper";

const url = new URL(process.env.TEST_DATABASE_URL ?? "");
if (process.env.NODE_ENV !== "test" || process.env.DATABASE_URL || url.protocol !== "postgresql:" ||
    url.hostname !== "127.0.0.1" || url.username !== "sc06c" || url.pathname !== "/coherence_sc06d2_package") {
  throw new Error("Use the dedicated local SC-06D.2 packaging database");
}
const source = resolve(import.meta.dir, "..");
const root = mkdtempSync(join(tmpdir(), "coherence-sc06d2-package-"));
const origin = "https://sc06d2-client.invalid";
const service = "sc06d2-" + randomBytes(6).toString("hex");
const secret = randomBytes(32).toString("hex");
const password = randomBytes(20).toString("hex");
const observer = new pg.Client({ connectionString: url.href });
const lock = new pg.Client({ connectionString: url.href });
const doc = "/api/docs/package-note";
const authority = doc + "/authority";
const children: ReturnType<typeof Bun.spawn>[] = [];
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
type Fence = { format: string; generation: string; revision: number; digest: string };
type Instance = Awaited<ReturnType<typeof launch>>;
type ClientEnvelope = { clientId: string; pending: ({ id: string; writerId: string; base: Fence } & Record<string, unknown>) | null; count: number };

async function device(action: string, values = {}) {
  const child = Bun.spawn([process.execPath, "--no-env-file", "test/sc06d2-outbox-fixture.ts", root], {
    cwd: resolve(source, "../client"), stdin: new Blob([JSON.stringify({ action, ...values })]), stdout: "pipe", stderr: "pipe",
  });
  const logs = captureChild(child);
  assert.equal(await waitForExit(child, "client outbox"), 0, logs.stderr);
  return JSON.parse(logs.stdout) as ClientEnvelope;
}

async function launch(mode: "test" | "production") {
  const port = await new Promise<number>((accept, reject) => {
    const probe = createServer().on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      assert.ok(address && typeof address === "object");
      probe.close(() => accept(address.port));
    });
  });
  const child = Bun.spawn([process.execPath, "--no-env-file", "--preload", "./fixture-signals.ts", "src/index.ts"], {
    cwd: root, stdout: "pipe", stderr: "pipe", ipc() {},
    env: { ...process.env, NODE_ENV: mode, BUN_TEST: "", PORT: String(port), CLIENT_ORIGIN: origin, JWT_SECRET: secret,
      DATABASE_URL: mode === "production" ? url.href : "", TEST_DATABASE_URL: mode === "test" ? url.href : "",
      PG_SESSION_URL: url.href, PGSSL: "false", PGLITE_DATA_DIR: "", SINGLE_INSTANCE_LOCK: "on", RENDER_SERVICE_ID: service,
      COHERENCE_EXPERIMENTAL_AUTHORITY: "1", COHERENCE_EXPERIMENTAL_MIGRATION: "1" },
  });
  children.push(child);
  captureChild(child);
  return { child, port };
}

async function healthy(mode: "test" | "production") {
  const instance = await launch(mode);
  await waitForHealth(instance.child, instance.port);
  return instance;
}

function call(instance: Instance, path: string, cookie = "", body?: unknown, method = body === undefined ? "GET" : "POST") {
  return testFetch("http://127.0.0.1:" + instance.port + path, { method, headers: {
    Origin: origin, Cookie: cookie, "Content-Type": "application/json",
  }, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function ok<T>(response: Response): Promise<T> {
  assert.equal(response.status, 200, new URL(response.url).pathname);
  return response.json() as Promise<T>;
}

async function login(instance: Instance, user: string) {
  const response = await call(instance, "/api/auth/login", "", { email: user + "@example.test", password });
  assert.equal(response.status, 200);
  const cookie = response.headers.get("Set-Cookie")?.split(";")[0];
  assert.ok(cookie);
  return cookie;
}

async function stop(instance: Instance) {
  instance.child.send("fixture:terminate");
  assert.equal(await waitForExit(instance.child, "graceful stop"), 0);
  assert.match(captureChild(instance.child).stdout, /Changes saved; database lock released/);
}

async function seed() {
  const compiler = await loadAuthorityCompiler() as { seedAnchoredCheckpoint(root: object[], content: object): Uint8Array };
  const update = Buffer.from(compiler.seedAnchoredCheckpoint([
    { id: "body", type: "paragraph", slices: [{ source: "body", start: null, end: null }] },
  ], { body: "Alpha" }));
  const hash = await Bun.password.hash(password);
  for (const id of ["owner", "editor", "member"]) {
    await observer.query("INSERT INTO users(id,name,email,password_hash,created_at) VALUES($1,$1,$2,$3,0)", [id, id + "@example.test", hash]);
  }
  await observer.query(`INSERT INTO documents(id,owner_id,category,title,content_format,document_state,content_text,created_at,updated_at)
    VALUES('package-note','owner','note','Package note','anchored-slices/1',$1,'Alpha',0,0)`, [update]);
  await observer.query(`INSERT INTO document_command_heads(doc_id,generation,revision,digest,base_digest,base_state)
    VALUES('package-note','package-generation',0,$1,$1,$2)`, [sha(update), update]);
  await observer.query("INSERT INTO documents(id,owner_id,title,created_at,updated_at) VALUES('legacy','owner','Legacy',0,0)");
  await observer.query(`INSERT INTO document_collaborators(doc_id,user_id,role,created_at)
    VALUES('package-note','editor','editor',0),('package-note','member','editor',0)`);
}

async function persisted() {
  const { rows: [row] } = await observer.query(`SELECT d.content_format,d.content_text,h.generation,h.revision,h.digest,
    encode(sha256(d.document_state),'hex') AS actual,
    (SELECT count(*)::int FROM document_command_receipts WHERE doc_id=d.id) AS receipts,
    (SELECT count(*)::int FROM document_command_entries WHERE doc_id=d.id) AS journal,
    (SELECT count(*)::int FROM document_offline_authorship WHERE doc_id=d.id) AS authored
    FROM documents d JOIN document_command_heads h ON h.doc_id=d.id WHERE d.id='package-note'`);
  assert.equal(row.actual, row.digest);
  return row;
}

try {
  // Only the backend release and installed backend dependencies enter this tree.
  for (const name of ["src", "db", "scripts", "packaged", "node_modules", "package.json", "bun.lock", "authority-release.json"]) {
    cpSync(join(source, name), join(root, name), { recursive: true, dereference: true });
  }
  // Exercise the ordinary shutdown handler on Windows as well as POSIX. A serving
  // process that attempts compiler bundling fails the fixture immediately.
  writeFileSync(join(root, "fixture-signals.ts"), `Bun.build = () => { throw new Error("Build invoked while serving") };
process.on("message", m => { if (m === "fixture:terminate") process.emit("SIGTERM", "SIGTERM") });`);
  const build = Bun.spawn([process.execPath, "--no-env-file", "run", "build"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const buildLog = captureChild(build);
  assert.equal(await waitForExit(build, "server-only build"), 0, buildLog.stderr);
  assert.match(buildLog.stdout, /Verified authority ABI 1/);
  const releasePath = join(root, "authority-release.json"), original = readFileSync(releasePath, "utf8");
  const release = JSON.parse(original);
  const artifact = join(root, "packaged", "anchored-authority-" + release.sha256 + ".mjs");
  const bytes = readFileSync(artifact);
  rmSync(artifact);
  const production = await healthy("production");
  await observer.connect();
  await lock.connect();
  await seed();
  const owner = await login(production, "owner");
  assert.equal((await call(production, authority, owner)).status, 404);
  assert.equal((await call(production, "/api/ws-ticket", owner, { docId: "legacy" })).status, 200);
  const rejectStartup = async (message: RegExp) => {
    const { child } = await launch("test");
    assert.notEqual(await waitForExit(child, "invalid candidate"), 0);
    assert.match(captureChild(child).stderr, message);
    assert.doesNotMatch(captureChild(child).stdout, /Coherence server listening|\[db\] using PostgreSQL/);
    assert.equal(await (await call(production, "/health")).text(), "ok");
  };
  await rejectStartup(/ENOENT/);
  const damaged = Buffer.from(bytes);
  damaged[damaged.length - 1] ^= 1;
  writeFileSync(artifact, damaged);
  await rejectStartup(/integrity check failed/);
  writeFileSync(artifact, bytes);
  for (const incompatible of [{ abi: 2 }, { yjs: "0.0.0" }, { bun: "0.0.0" }]) {
    writeFileSync(releasePath, JSON.stringify({ ...release, ...incompatible }));
    await rejectStartup(/Incompatible authority package/);
  }
  // Model two correctly hashed but incompatible builds in the disposable release.
  const valid = "./anchored-authority-" + release.sha256 + ".mjs";
  for (const change of ["export const authorityAbi = 0", "export class authorityDoc {}"]) {
    const module = Buffer.from("export * from " + JSON.stringify(valid) + ";\n" + change + "\n");
    const hash = sha(module);
    writeFileSync(join(root, "packaged", "anchored-authority-" + hash + ".mjs"), module);
    writeFileSync(releasePath, JSON.stringify({ ...release, sha256: hash, bytes: module.length }));
    await rejectStartup(/compiler exports or Yjs runtime/);
  }
  writeFileSync(releasePath, original);
  console.log("Server-only build, missing/corrupt module, runtime metadata, exported ABI and Yjs constructor checks passed");

  const active = await healthy("test");
  assert.equal(await (await call(production, "/health")).text(), "retired");
  await stop(production);
  const { format, generation, revision, digest, update } = await ok<Fence & {update: string}>(await call(active, authority, owner));
  const base = { format, generation, revision, digest };
  async function writer(cookie: string, clientId: string) {
    return ok<{writerId: string; actor: number}>(await call(active, authority + "/writers", cookie, { base, clientId }));
  }
  const deviceFile = join(root, "device-outbox.json");
  writeFileSync(deviceFile, JSON.stringify({ version: 1, clientId: "owner-client", lastOrdinal: 0 }));
  const registration = await writer(owner, (await device("read")).clientId);
  for (const id of ["editor", "member"]) await writer(await login(active, id), id + "-client");
  const authored = await device("stage", { base, update, writer: { id: registration.writerId, actor: registration.actor } });
  assert.ok(authored.pending);
  assert.equal(authored.count, 1);
  const body = authored.pending;
  const saved = readFileSync(deviceFile);
  const before = await persisted();
  await lock.query("BEGIN");
  await lock.query("SELECT id FROM documents WHERE id='package-note' FOR UPDATE");
  const blocker = (await lock.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  const inFlight = call(active, authority + "/commands", owner, body).then(r => r.status, () => 0);
  const deadline = Date.now() + 5000;
  while (!(await observer.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
    AND $1 = ANY(pg_blocking_pids(pid))`, [blocker])).rowCount) {
    assert.ok(Date.now() < deadline, "command must be waiting in PostgreSQL");
    await Bun.sleep(20);
  }
  const lost = await observer.query(`SELECT pg_terminate_backend(pid) AS stopped FROM pg_stat_activity
    WHERE datname=current_database() AND application_name=$1`, ["coherence:" + service]);
  assert.deepEqual(lost.rows, [{ stopped: true }]);
  assert.equal(await waitForExit(active.child, "lost database ownership"), 1);
  assert.match(captureChild(active.child).stderr, /lock was lost/);
  assert.notEqual(await inFlight, 200);
  await lock.query("ROLLBACK");
  assert.deepEqual(await persisted(), before);
  assert.deepEqual(readFileSync(deviceFile), saved);
  assert.deepEqual(await device("read"), authored);

  const recovered = await healthy("test");
  const submit = async (to: Instance) => ok<{receipt: Fence & {id: string}; duplicate: boolean}>(
    await call(to, authority + "/commands", owner, (await device("read")).pending));
  const accepted = await submit(recovered);
  assert.equal(accepted.duplicate, false);
  assert.equal(accepted.receipt.id, body.id);
  const after = await persisted();
  assert.equal(after.content_text, "Saved Alpha");
  assert.deepEqual([after.revision, after.receipts, after.journal, after.authored], [1, 1, 1, 1]);
  assert.equal(accepted.receipt.digest, after.actual);
  const rollback = await healthy("production");
  assert.equal(await (await call(recovered, "/health")).text(), "retired");
  await stop(recovered);
  assert.equal((await call(rollback, authority, owner)).status, 404);
  const detail = await ok<{doc:{contentFormat:string;content:string;experimentalAuthority?:boolean}}>(await call(rollback, doc, owner));
  assert.equal(detail.doc.contentFormat, format);
  assert.equal(detail.doc.content, after.content_text);
  assert.equal(detail.doc.experimentalAuthority, undefined);
  assert.equal((await call(rollback, "/api/ws-ticket", owner, { docId: "package-note" })).status, 409);
  await ok(await call(rollback, doc + "/collaborators", owner, { email: "editor@example.test", role: "viewer" }));
  await ok(await call(rollback, doc + "/collaborators/member", owner, undefined, "DELETE"));
  assert.deepEqual((await observer.query("SELECT user_id FROM document_command_writers WHERE doc_id='package-note'")).rows, [{ user_id: "owner" }]);
  assert.deepEqual(await persisted(), after);
  await stop(rollback);
  const forward = await healthy("test");
  assert.deepEqual(await submit(forward), { receipt: accepted.receipt, duplicate: true });
  assert.deepEqual(await persisted(), after);
  assert.deepEqual(readFileSync(deviceFile), saved);
  assert.deepEqual(await device("ack", { id: accepted.receipt.id }), { clientId: authored.clientId, pending: null, count: 0 });
  await stop(forward);
  assert.equal((await observer.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1",
    ["coherence:" + service])).rowCount, 0);
  console.log("PASS graceful handoffs, lock loss during pending admission, restart, gated membership cleanup and exact duplicate receipt", after.actual);
} finally {
  await lock.end().catch(() => {});
  await Promise.all(children.map(child => stopChild(child)));
  await observer.end().catch(() => {});
  assert.equal(dirname(root), resolve(tmpdir()));
  if (existsSync(root)) rmSync(root, { recursive: true, force: true });
}
