/** Run against a local production build and a dedicated, disposable PostgreSQL database. */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { chromium, type BrowserContext, type Page } from "@playwright/test";
import * as Y from "yjs";
import { strFromU8, unzipSync } from "fflate";
import { CODE_FORMAT, codeEntries, codeText, summarizeCode } from "../../server/src/codeWorkspace";
import { documentDatabaseName } from "../src/lib/offlineDrafts";

const app = "http://localhost:4650";
const api = "http://localhost:4651";
const serverDir = resolve(process.cwd(), "../server");
const database = process.env.CODE_TEST_DATABASE_URL ?? "";
const output = resolve(process.env.CODE_TEST_EVIDENCE ?? ".cache/code-rename");
type Sql = { connect(): Promise<void>; end(): Promise<void>; query(sql: string, args?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> };
const loadServer = createRequire(resolve(serverDir, "package.json"));
const { Client } = loadServer("pg") as { Client: new (options: { connectionString: string }) => Sql };

type User = { context: BrowserContext; page: Page; email: string; id: string };
type Project = { id: string; title: string };
const password = randomBytes(20).toString("hex");
const secret = randomBytes(32).toString("hex");
const label = randomBytes(4).toString("hex");
let child: ChildProcess | undefined;

async function until(check: () => Promise<boolean>, name: string, limit = 25_000) {
  const started = Date.now();
  while (Date.now() - started < limit) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 120));
  }
  throw new Error("Timeout while checking " + name);
}
async function start() {
  child = spawn("bun", ["--no-env-file", "src/index.ts"], {
    cwd: serverDir,
    windowsHide: true,
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env, PORT: "4651", NODE_ENV: "development", DATABASE_URL: database,
      TEST_DATABASE_URL: "", PG_SESSION_URL: "", JWT_SECRET: secret, CLIENT_ORIGIN: app,
      AUTH_RATE_LIMIT_MAX: "1000", APP_URL: app, API_URL: api,
    },
  });
  await until(async () => {
    if (child?.exitCode != null || child?.signalCode != null) throw new Error("Audit backend exited");
    try { return (await fetch(api + "/health")).ok; } catch { return false; }
  }, "local backend start");
}
async function stop() {
  if (!child || child.exitCode != null || child.signalCode != null) return;
  const processExited = new Promise((done) => child!.once("exit", done));
  child.kill();
  await processExited;
}

async function post(context: BrowserContext, path: string, data: unknown) {
  const res = await context.request.post(app + path, { data, headers: { Origin: app } });
  assert.equal(res.status(), 200, path + " status " + res.status());
  return res.json();
}
async function open(user: User, project: Project) {
  await user.page.goto(app + "/app", { waitUntil: "domcontentloaded" });
  await user.page.getByRole("heading", { name: project.title, exact: true }).click();
}
const row = (page: Page, path: string, kind = "file") =>
  page.locator('[data-path="' + path + '"][data-kind="' + kind + '"]');
const editor = (page: Page) => page.locator(".cm-content");
const editorText = (page: Page) => editor(page).evaluate((element) => {
  // CodeMirror renders remote cursor labels inside the content DOM.
  const content = element as HTMLElement & { cmTile?: { root: { view: { state: { doc: { toString(): string } } } } } };
  return content.cmTile?.root.view.state.doc.toString();
});
async function synced(page: Page) {
  await page.getByTitle("Synced", { exact: true }).waitFor({ timeout: 30_000 });
}
async function select(page: Page, path: string) {
  await row(page, path).click();
  await editor(page).waitFor();
}
async function rename(page: Page, from: string, to: string, kind = "file") {
  const file = row(page, from, kind);
  await file.hover();
  await file.getByTitle("Rename", { exact: true }).click();
  const input = page.getByPlaceholder("file name (e.g. main.c)");
  await input.fill(to);
  await input.press("Enter");
}
async function disconnect(user: User, offline: boolean) {
  await user.context.setOffline(offline);
  await user.page.evaluate((event) => window.dispatchEvent(new Event(event)), offline ? "offline" : "online");
}
async function type(page: Page, marker: string) {
  await editor(page).press("End");
  await page.keyboard.insertText(marker);
}
async function selected(page: Page, path: string, id: string) {
  await page.locator('[role="tab"][aria-selected="true"][title="' + path + '"]').waitFor();
  assert.equal(await row(page, path).getAttribute("data-file-id"), id);
}
async function stored(db: Sql, project: Project, path: string, id: string, markers: string[]) {
  let evidence: { bytes: number; fileId: string; path: string; markers: string[] } | undefined;
  await until(async () => {
    const { rows: [r] } = await db.query("SELECT document_state,content_text FROM documents WHERE id=$1", [project.id]);
    assert.ok(r?.document_state instanceof Uint8Array);
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, r.document_state);
      const file = codeEntries(doc).find((entry) => entry.path === path && entry.kind === "text");
      if (file?.id !== id || !markers.every((marker) => codeText(doc, id).toString().includes(marker))) return false;
      assert.ok(String(r.content_text).includes(path));
      for (const marker of markers) assert.ok(String(r.content_text).includes(marker));
      assert.equal(codeEntries(doc).filter((entry) => entry.id === id).length, 1);
      evidence = { bytes: r.document_state.length, fileId: id, path, markers };
      return true;
    } finally { doc.destroy(); }
  }, "durable PostgreSQL state for " + path);
  return evidence;
}

async function main() {
  const target = new URL(database);
  assert.equal(target.protocol, "postgresql:");
  assert.equal(target.hostname, "127.0.0.1");
  assert.match(target.pathname, /^\/coherence_phase02_[a-z0-9_]+$/);
  await mkdir(output, { recursive: true });
  const db = new Client({ connectionString: database });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH ||
    ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync) });
  const users: User[] = [];
  const pageErrors: string[] = [];
  const checks: { name: string; passed: boolean }[] = [];
  let connected = false;
  async function check(name: string, run: () => Promise<unknown>) {
    try {
      const evidence = await run();
      checks.push({ name, passed: true });
      console.log("PASS " + name + (evidence ? " " + JSON.stringify(evidence) : ""));
    } catch (error) {
      checks.push({ name, passed: false });
      console.error("FAIL " + name, error);
    }
  }
  async function shot(page: Page, name: string) {
    await page.screenshot({ path: resolve(output, name + ".png"), animations: "disabled" });
  }
  async function project(title: string, members: User[], legacy = false): Promise<Project> {
    const { doc } = await post(users[0].context, "/api/docs", {
      title: title + " " + label, category: "code", workspace: "", clientInitialized: legacy,
    }) as { doc: Project };
    if (legacy) {
      const old = new Y.Doc();
      try {
        const { rows: [r] } = await db.query("SELECT document_state FROM documents WHERE id=$1", [doc.id]);
        assert.ok(r.document_state instanceof Uint8Array);
        Y.applyUpdate(old, r.document_state);
        old.getMap("files").set("README.md", new Y.Text("Legacy README"));
        old.getMap("files").set("project/lib/main.ts", new Y.Text("Legacy nested file"));
        old.getMap("folders").set("project/empty", true);
        const binary = Buffer.from(Y.encodeStateAsUpdate(old));
        await db.query("UPDATE documents SET document_state=$1,content_text=$2,word_count=$3 WHERE id=$4",
          [binary, summarizeCode(old).text, 2, doc.id]);
        await db.query("INSERT INTO snapshots(id,doc_id,name,title,text,document_state,created_by,created_at) " +
          "SELECT $1,id,$2,title,content_text,$3,owner_id,$4 FROM documents WHERE id=$5",
          ["legacy-" + label, "Legacy before migration", binary, Date.now(), doc.id]);
      } finally { old.destroy(); }
    }
    for (const user of members) {
      await post(users[0].context, "/api/docs/" + doc.id + "/collaborators", { email: user.email, role: "editor" });
    }
    return doc;
  }
  try {
    await db.connect();
    connected = true;
    await start();
    assert.ok((await fetch(app + "/login")).ok, "start the local production client on port 4650");
    for (let index = 0; index < 10; index++) {
      const context = await browser.newContext({ viewport: { width: 1536, height: 960 }, serviceWorkers: "block" });
      const email = "phase02-" + label + "-" + index + "@example.test";
      const { user } = await post(context, "/api/auth/signup", { email, name: "Phase 02 Editor " + index, password });
      const page = await context.newPage();
      page.setDefaultTimeout(14_000);
      page.on("pageerror", (error) => pageErrors.push(error.message));
      users.push({ context, page, email, id: user.id });
    }
    const [a, b] = users;
    const doc = await project("Legacy rename verification", [b], true);
    let legacyId = "";
    await check("legacy IndexedDB draft and exact two-browser reproduction", async () => {
      await Promise.all([open(a, doc), open(b, doc)]);
      await Promise.all([synced(a.page), synced(b.page)]);
      await Promise.all([select(a.page, "README.md"), select(b.page, "README.md")]);
      legacyId = (await row(b.page, "README.md").getAttribute("data-file-id")) ?? "";
      assert.equal(legacyId, "legacy:text:README.md");
      await disconnect(b, true);
      await type(b.page, "ConcurrentRenameMarker");
      assert.ok((await editor(b.page).innerText()).includes("ConcurrentRenameMarker"));
      const cached = await b.page.evaluate(async (name) => (await indexedDB.databases()).some((item) => item.name === name), documentDatabaseName(b.id, doc.id));
      assert.ok(cached);
      await shot(b.page, "legacy-offline-draft");
      await rename(a.page, "README.md", "RENAMED.md");
      await synced(a.page);
      await disconnect(b, false);
      await selected(b.page, "RENAMED.md", legacyId);
      await synced(b.page);
      assert.ok((await editor(b.page).innerText()).includes("ConcurrentRenameMarker"));
      await shot(b.page, "legacy-rename-reconnect");
      return stored(db, doc, "RENAMED.md", legacyId, ["ConcurrentRenameMarker"]);
    });
    await check("nested folder rename while a nested file is edited offline", async () => {
      await Promise.all([select(a.page, "project/lib/main.ts"), select(b.page, "project/lib/main.ts")]);
      const id = (await row(b.page, "project/lib/main.ts").getAttribute("data-file-id"))!;
      await disconnect(b, true);
      await type(b.page, "NestedOfflineEdit");
      await rename(a.page, "project", "moved", "folder");
      await disconnect(b, false);
      await selected(b.page, "moved/lib/main.ts", id);
      await synced(b.page);
      await row(b.page, "moved/empty", "folder").waitFor();
      await shot(b.page, "nested-rename-reconnect");
      return stored(db, doc, "moved/lib/main.ts", id, ["NestedOfflineEdit"]);
    });
    await check("versioned and historical snapshot restore keep logical file IDs", async () => {
      await post(a.context, "/api/docs/" + doc.id + "/snapshots", { name: "After migration" });
      const { rows } = await db.query("SELECT id,name FROM snapshots WHERE doc_id=$1", [doc.id]);
      const restore = (name: string) => post(a.context,
        "/api/docs/" + doc.id + "/snapshots/" + rows.find((item) => item.name === name)!.id + "/restore", {});
      await restore("Legacy before migration");
      await stored(db, doc, "README.md", legacyId, ["Legacy README"]);
      await restore("After migration");
      await stored(db, doc, "RENAMED.md", legacyId, ["ConcurrentRenameMarker"]);
    });
    await check("old structural IndexedDB draft is recoverable and never displays Synced", async () => {
      const name = "local-only.c";
      const { rows: [record] } = await db.query("SELECT document_state FROM documents WHERE id=$1", [doc.id]);
      assert.ok(record.document_state instanceof Uint8Array);
      const old = new Y.Doc();
      try {
        Y.applyUpdate(old, record.document_state);
        const baseline = Y.encodeStateVector(old);
        old.getMap("files").set(name, new Y.Text("RecoverableLocalMarker"));
        const bytes = Array.from(Y.encodeStateAsUpdate(old, baseline));
        await b.page.goto(app + "/login", { waitUntil: "domcontentloaded" });
        await b.page.evaluate(({ name, bytes }) => new Promise<void>((done, fail) => {
          const request = indexedDB.open(name);
          request.onerror = () => fail(request.error);
          request.onsuccess = () => {
            const cache = request.result;
            const tx = cache.transaction("updates", "readwrite");
            tx.objectStore("updates").add(Uint8Array.from(bytes));
            tx.oncomplete = () => { cache.close(); done(); };
            tx.onerror = () => { cache.close(); fail(tx.error); };
          };
        }), { name: documentDatabaseName(b.id, doc.id), bytes });
      } finally { old.destroy(); }
      await open(b, doc);
      await b.page.getByTitle("Code sync blocked", { exact: true }).waitFor();
      await select(b.page, name);
      assert.ok((await editor(b.page).innerText()).includes("RecoverableLocalMarker"));
      assert.equal(await b.page.getByTitle("Synced", { exact: true }).count(), 0);
      assert.ok(!(await db.query("SELECT content_text FROM documents WHERE id=$1", [doc.id])).rows[0].content_text
        ?.toString().includes("RecoverableLocalMarker"));
      await b.page.getByTitle("Export", { exact: true }).click();
      const [download] = await Promise.all([
        b.page.waitForEvent("download"),
        b.page.getByRole("menuitem", { name: "Download project (.zip)" }).click(),
      ]);
      const archive = unzipSync(await readFile(await download.path()));
      assert.equal(strFromU8(archive[name]), "RecoverableLocalMarker");
      await shot(b.page, "legacy-recovery");
    });
    const live = await project("Ten-browser code workspace", users.slice(1));
    let id = "";
    await check("ten independent editors type during rename and converge in PostgreSQL", async () => {
      // Groups of two avoid cold navigation contention while retaining ten simultaneous editing sockets.
      for (let i = 0; i < users.length; i += 2) await Promise.all(users.slice(i, i + 2).map((user) => open(user, live)));
      await Promise.all(users.map(({ page }) => synced(page)));
      await Promise.all(users.map(({ page }) => select(page, "README.md")));
      id = (await row(a.page, "README.md").getAttribute("data-file-id"))!;
      const markers = users.map((_, n) => "Editor" + n + "Marker");
      await Promise.all([
        rename(a.page, "README.md", "TEAM.md"),
        ...users.slice(1).map(({ page }, index) => type(page, markers[index + 1])),
      ]);
      await selected(a.page, "TEAM.md", id);
      await type(a.page, markers[0]);
      await Promise.all(users.map(async ({ page }) => {
        await selected(page, "TEAM.md", id);
        await synced(page);
      }));
      await until(async () => {
        const contents = await Promise.all(users.map(({ page }) => editorText(page)));
        return contents.every((text) => text === contents[0] && markers.every((marker) => text?.includes(marker)));
      }, "all ten CodeMirror documents converge");
      await shot(a.page, "ten-collaborators");
      return stored(db, live, "TEAM.md", id, markers);
    });
    await check("same-user tab stays on the file when another tab moves it", async () => {
      const extra = await a.context.newPage();
      try {
        await open({ ...a, page: extra }, live);
        await synced(extra);
        await select(extra, "TEAM.md");
        await Promise.all([rename(a.page, "TEAM.md", "src/TEAM.md"), type(extra, "SecondTabEdit")]);
        await selected(extra, "src/TEAM.md", id);
        await synced(extra);
        return stored(db, live, "src/TEAM.md", id, ["SecondTabEdit"]);
      } finally { await extra.close(); }
    });
    await check("backend restart merges unsynchronized code edits at the moved path", async () => {
      await stop();
      await until(async () => (await b.page.getByTitle("Synced", { exact: true }).count()) === 0, "socket disconnect");
      await type(b.page, "RestartOfflineEdit");
      assert.ok((await editor(b.page).innerText()).includes("RestartOfflineEdit"));
      await start();
      await selected(b.page, "src/TEAM.md", id);
      await synced(b.page);
      return stored(db, live, "src/TEAM.md", id, ["SecondTabEdit", "RestartOfflineEdit"]);
    });
    await check("client confirms the backend advertises the same code format", async () => {
      const ticket = await post(a.context, "/api/ws-ticket", { docId: live.id });
      assert.equal(ticket.codeFormat, CODE_FORMAT);
    });
    await check("no uncaught browser errors", async () => { assert.deepEqual(pageErrors, []); });
  } finally {
    await stop();
    await browser.close();
    if (connected) await db.end();
    console.log(JSON.stringify({ passed: checks.filter((c) => c.passed).length, failed: checks.filter((c) => !c.passed).length }));
  }
  if (checks.some(({ passed }) => !passed)) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
