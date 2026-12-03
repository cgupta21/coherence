/* eslint-disable @typescript-eslint/no-explicit-any */
/** Ten isolated Chromium contexts running the real Next.js app and Bun server.
 * No test route, mocked transport, or simulated editor is used. */
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import * as Y from "yjs";
import * as decoding from "lib0/decoding";
import { documentDatabaseName } from "../src/lib/offlineDrafts";
import { portAvailable, redact, TestProcess } from "./process-support";

const APP = "http://localhost:4630";
const API = "http://localhost:4631";
const clientDir = fileURLToPath(new URL("..", import.meta.url));
const serverDir = fileURLToPath(new URL("../../server", import.meta.url));
const dataDir = mkdtempSync(join(tmpdir(), "coherence-browser-"));
const secret = randomBytes(32).toString("hex");
const children: TestProcess[] = [];
const started = Date.now();
const output = resolve(process.env.BROWSER_TEST_OUTPUT || join(clientDir, "../.cache/test-output", `collaboration-${Date.now()}-${process.pid}`));
mkdirSync(output, { recursive: true });
writeFileSync(join(output, "source.json"), JSON.stringify({ sourceSha256: createHash("sha256").update(readFileSync(fileURLToPath(import.meta.url))).digest("hex"), runtime: process.version, wireEncoding: "lossless base64", polling: "compact Yjs clocks followed by exact full-model equality" }, null, 2));
const checkpoints: { name: string; seconds: number }[] = [];
const events: unknown[] = [];
const pages: Page[] = [];
const secrets = [secret, "Password123!"];
let expectedDowntime = false;
let backendEpoch = 0;
let testDocId: string | undefined;
let finalShared: string | undefined;
let activeBrowser: Browser | undefined;
const pass = (name: string) => { assert.ok(!checkpoints.some(check => check.name === name), "checkpoint executes once"); checkpoints.push({ name, seconds: (Date.now() - started) / 1000 }); console.log(`PASS: ${name}`); };
function watch(page: Page) {
  const requestStarts = new WeakMap<object, { requestStartedMs: number; requestStartedDuringDowntime: boolean; requestBackendEpoch: number }>();
  page.on("request", request => requestStarts.set(request, {
    requestStartedMs: Date.now() - started,
    requestStartedDuringDowntime: expectedDowntime,
    requestBackendEpoch: backendEpoch,
  }));
  page.on("console", message => { if (message.type() === "error" || message.type() === "warning") events.push({ type: "console", kind: message.type(), text: redact(message.text(), secrets), expectedDowntime }); });
  page.on("pageerror", error => events.push({ type: "pageerror", text: redact(error.message, secrets) }));
  page.on("requestfailed", request => events.push({ type: "requestfailed", url: redact(request.url(), secrets), error: request.failure()?.errorText, expectedDowntime, backendEpoch, observedMs: Date.now() - started, ...requestStarts.get(request) }));
  page.on("response", response => { if (response.status() >= 400) events.push({ type: "http", url: redact(response.url(), secrets), status: response.status(), expectedDowntime, backendEpoch, observedMs: Date.now() - started, ...requestStarts.get(response.request()) }); });
  page.on("websocket", socket => { const url = redact(socket.url(), secrets); events.push({ type: "websocket-open", url }); socket.on("close", () => events.push({ type: "websocket-close", url, expectedDowntime })); socket.on("socketerror", error => events.push({ type: "websocket-error", url, error: redact(error, secrets), expectedDowntime })); });
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn: () => Promise<boolean>, label: string, timeout = 30_000) {
  const start = Date.now();
  while (!await fn()) {
    children.forEach(child => child.check());
    if (Date.now() - start > timeout) throw new Error(`Timed out: ${label}`);
    await sleep(100);
  }
}
function backend() {
  backendEpoch++;
  const child = new TestProcess("Bun backend", "bun", ["--no-env-file", "src/index.ts"], { cwd: serverDir, env: {
    ...process.env, NODE_ENV: "test", DATABASE_URL: "", TEST_DATABASE_URL: "", PGLITE_DATA_DIR: dataDir,
    JWT_SECRET: secret, PORT: "4631", CLIENT_ORIGIN: APP, AUTH_RATE_LIMIT_MAX: "1000",
  } }, secrets);
  children.push(child);
  return child;
}
async function ready(url: string) {
  const owner = url.startsWith(API) ? children.at(-1)! : children.find(child => child.name === "Next development frontend")!;
  await owner.ready(url, url.startsWith(API) ? "Coherence server listening" : "Ready in");
}
async function post(context: BrowserContext, path: string, body: unknown) {
  const response = await context.request.post(API + path, { data: body, headers: { Origin: APP } });
  assert.ok(response.ok(), `${path}: ${response.status()} ${await response.text()}`);
  return response.json();
}
async function editor(page: Page, action: string, args: any = null): Promise<any> {
  return page.locator(".tiptap").evaluate((dom: any, { action, args }) => {
    const e = dom.editor;
    const p = e.extensionManager.extensions.find((x: any) => x.name === "collaborationCaret").options.provider;
    if (action === "trace") {
      p.inputTrace = [{ initial: true, className: dom.className, whiteSpace: getComputedStyle(dom).whiteSpace, tail: e.getText().slice(-30).split("").map((c: string) => c.charCodeAt(0)) }];
      e.on("transaction", ({ transaction: tr }: any) => { if (tr.docChanged && p.inputTrace.length < 150) p.inputTrace.push({ steps: tr.steps.map((s: any) => ({ type: s.constructor.name, from: s.from, to: s.to, slice: s.slice?.content.size })), length: tr.doc.content.size, origin: Object.keys(tr.meta), tail: tr.doc.textContent.slice(-30).split("").map((c: string) => c.charCodeAt(0)) }); });
      return p.inputTrace[0];
    }
    if (action === "inputTrace") return p.inputTrace;
    if (action === "text") return e.getText();
    if (action === "diagnostic") return { text: e.getText(), json: e.getJSON(), shared: p.doc.getXmlFragment("default").toString(), status: p.status, synced: p.synced, pendingLocal: p.pendingLocal, ws: p.ws?.readyState, revision: p.revision, acknowledged: p.awaitingAck, remoteHolds: p.remoteHolds, deferred: p.deferredRemote.length, composing: e.view.composing, focus: e.view.hasFocus(), selection: { from: e.state.selection.from, to: e.state.selection.to }, vector: [...p.doc.store.clients.entries()].map(([id, structs]: any) => [id, structs.at(-1).id.clock + structs.at(-1).length]) };
    if (action === "json") return e.getJSON();
    if (action === "status") return p.status;
    if (action === "vector") return [...p.doc.store.clients.entries()].map(([id, structs]: any) => {
      const last = structs[structs.length - 1];
      return [id, last.id.clock + last.length];
    }).sort((a: number[], b: number[]) => a[0] - b[0]);
    if (action === "peers") return [...p.awareness.getStates().values()];
    if (action === "select") return e.commands.setTextSelection(args);
    if (action === "insert") return e.commands.insertContentAt(args.position, args.text);
    if (action === "large") return e.commands.insertContentAt(1, { type: "paragraph", content: [
      { type: "text", text: "Large shared document. ".repeat(2048) }, { type: "hardBreak" },
    ] });
    if (action === "offline") return p.setForcedOffline(args);
    if (action === "format") return e.chain().setTextSelection(args).toggleBold().run();
    if (action === "italic") return e.chain().setTextSelection(args).toggleItalic().run();
    if (action === "blocks") return e.commands.insertContent([
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Shared heading" }] },
      { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Shared list" }] }] }] },
    ]);
    if (action === "update") { p.ws.send(new Uint8Array(args)); return; }
    if (action === "away") { p.awareness.setLocalStateField("away", args); return; }
    throw new Error(action);
  }, { action, args });
}
async function synced(pages: Page[]) {
  await until(async () => (await Promise.all(pages.map((page) => editor(page, "status")))).every((s) => s === "synced"), "durable sync");
}
async function converge(pages: Page[]) {
  await synced(pages);
  // Poll compact CRDT clocks rather than repeatedly transferring ten 40k+ JSON
  // documents over CDP. Once clocks settle, retain the exact full-model assertion.
  await until(async () => { const vectors = await Promise.all(pages.map(page => editor(page, "vector"))); return vectors.every(vector => JSON.stringify(vector) === JSON.stringify(vectors[0])); }, "all actual Yjs clocks converge");
  const values = await Promise.all(pages.map(page => editor(page, "json")));
  for (const value of values) assert.deepEqual(value, values[0], "all rendered rich documents converge");
}
async function open(page: Page, title: string) {
  await page.goto(APP + "/app", { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: title, exact: true }).click();
  await page.locator('.tiptap[contenteditable="true"]').waitFor();
  await synced([page]);
}
async function main() {
  await portAvailable(4630); await portAvailable(4631);
  let server = backend();
  await ready(API + "/health");
  const next = new TestProcess("Next development frontend", process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", "4630"], {
    cwd: clientDir, env: { ...process.env, NEXT_PUBLIC_API_URL: "", API_PROXY_TARGET: API,
      NEXT_PUBLIC_WS_URL: "ws://localhost:4631/ws", NEXT_TELEMETRY_DISABLED: "1" },
  }, secrets);
  children.push(next);
  await ready(APP + "/login");
  const executable = process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find(existsSync);
  const browser = await chromium.launch({ headless: true, ...(executable ? { executablePath: executable } : {}) });
  activeBrowser = browser;
  const contexts: BrowserContext[] = [];
  const accounts: string[] = [];
  const errors: string[] = [];
  try {
    for (let i = 0; i < 10; i++) {
      const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, serviceWorkers: "block" });
      contexts.push(context);
      // Observe actual wire updates to reconstruct each browser's Y.Doc independently.
      // Raw JavaScript avoids tsx injecting its Node-only __name helper into the page.
      await context.addInitScript({ content: `(() => {
        window.__frames = JSON.parse(sessionStorage.getItem("collab-wire") || "[]");
        const encode = (bytes) => { let binary = ""; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(binary); };
        const Native = window.WebSocket;
        window.WebSocket = class extends Native {
          constructor(url, protocols) {
            super(url, protocols);
            this.docId = new URL(String(url)).searchParams.get("doc") || "";
            this.addEventListener("message", (event) => {
              if (this.docId && event.data instanceof ArrayBuffer) window.__frames.push({ docId: this.docId, data: encode(new Uint8Array(event.data)) });
            });
          }
          send(data) {
            if (this.docId && data instanceof Uint8Array) window.__frames.push({ docId: this.docId, data: encode(data) });
            super.send(data);
          }
        };
      })();` });
      const { user } = await post(context, "/api/auth/signup", { name: `Browser User ${i}`, email: `browser${i}@collab.test`, password: "Password123!" });
      accounts.push(user.id);
      const page = await context.newPage();
      watch(page);
      page.on("pageerror", (error) => errors.push(error.message));
      pages.push(page);
    }
    const { doc } = await post(contexts[0], "/api/docs", { title: "Ten browser collaboration", category: "doc", workspace: "" });
    testDocId = doc.id;
    const other = await post(contexts[0], "/api/docs", { title: "Switch isolation", category: "doc", workspace: "" });
    for (let i = 1; i < 10; i++) await post(contexts[0], `/api/docs/${doc.id}/collaborators`, { email: `browser${i}@collab.test`, role: "editor" });
    // Compile and hydrate the real development route once before concurrent editors.
    await open(pages[0], doc.title);
    for (let i = 1; i < pages.length; i += 3) await Promise.all(pages.slice(i, i + 3).map(page => open(page, doc.title)));
    await until(async () => (await Promise.all(pages.map((page) => editor(page, "peers")))).every((peers) => peers.length === 10), "ten live Awareness sessions");
    const colors = (await editor(pages[0], "peers")).map((peer: any) => peer.user.color);
    assert.equal(new Set(colors).size, 10, "ten collaborators have distinct cursor colors");
    pass("ten isolated authenticated browser sessions with live presence");

    // A rich paragraph represents a line break with hardBreak. A literal LF in a
    // text node is normalized by native DOM input, replacing the entire suffix
    // concurrently in every editor and amplifying the artificial fixture.
    await editor(pages[0], "large");
    await converge(pages);
    assert.ok((await editor(pages[9], "text")).length >= 40_000);
    pass("larger document synchronizes across all ten browser editors");

    await editor(pages[0], "insert", { position: 1, text: "BASE shared line" });
    await converge(pages);
    await Promise.all(pages.map((page) => editor(page, "select", 6)));
    writeFileSync(join(output, "input-before.json"), JSON.stringify(await Promise.all(pages.map(page => editor(page, "trace"))), null, 2));
    const symbols = pages.map((_, i) => String.fromCharCode(0x2460 + i));
    await Promise.all(pages.map((page, i) => page.locator(".tiptap").pressSequentially(symbols[i].repeat(12), { delay: 15 })));
    await converge(pages);
    const concurrent = await editor(pages[0], "text");
    writeFileSync(join(output, "input-transactions.json"), JSON.stringify(await Promise.all(pages.map(page => editor(page, "inputTrace"))), null, 2));
    assert.equal(concurrent.split("Large shared document. ").length - 1, 2048, "native input preserves the large document without amplification");
    // At one insertion point character streams can interleave. Check every user's
    // actual keystrokes rather than assuming each word remains one contiguous run.
    for (let i = 0; i < 10; i++) assert.equal(concurrent.split(symbols[i]).length - 1, 12, `user ${i}'s keystrokes survive: ${concurrent}`);
    await Promise.all(pages.map((page, i) => editor(page, "insert", { position: 6, text: `[user${i}]` })));
    await converge(pages);
    for (let i = 0; i < 10; i++) assert.ok((await editor(pages[0], "text")).includes(`[user${i}]`));
    pass("ten browsers type on the same line without lost text");

    await editor(pages[0], "select", { from: 1, to: 4 });
    await until(async () => (await editor(pages[1], "peers")).some((peer: any) => peer.cursor?.anchor && peer.cursor?.head), "live relative cursor and selection");
    assert.ok(await pages[1].locator(".collaboration-carets__caret").count() > 0, "real caret decorations render");
    await editor(pages[2], "insert", { position: 1, text: "near cursor " });
    await converge(pages);
    pass("live cursor and selection survive nearby edits");

    await Promise.all([editor(pages[0], "offline", true), editor(pages[1], "offline", true)]);
    await editor(pages[0], "select", { from: 1, to: 5 });
    await editor(pages[1], "select", { from: 2, to: 5 });
    await Promise.all([pages[0].locator(".tiptap").press("Backspace"), pages[1].locator(".tiptap").press("Backspace")]);
    await Promise.all([editor(pages[0], "format", { from: 1, to: 6 }), editor(pages[1], "italic", { from: 7, to: 12 })]);
    await Promise.all([editor(pages[0], "offline", false), editor(pages[1], "offline", false)]);
    await converge(pages);
    const formatted = JSON.stringify(await editor(pages[0], "json"));
    assert.ok(formatted.includes('"bold"') && formatted.includes('"italic"'));
    await editor(pages[2], "blocks");
    await converge(pages);
    assert.ok(JSON.stringify(await editor(pages[9], "json")).includes('"bulletList"'));
    pass("concurrent deletions, formatting and block changes converge");

    // Drop one browser's actual network; all other editors continue working.
    await contexts[9].setOffline(true);
    await pages[9].evaluate(() => window.dispatchEvent(new Event("offline")));
    await editor(pages[9], "insert", { position: 1, text: "[offline-refresh]" });
    await editor(pages[0], "insert", { position: 1, text: "[online-meanwhile]" });
    await converge(pages.slice(0, 9));
    await pages[9].evaluate(() => sessionStorage.setItem("collab-wire", JSON.stringify((window as any).__frames)));
    const offlineFrames = await pages[9].evaluate(() => (window as any).__frames);
    await pages[9].evaluate((name) => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(name);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const transaction = db.transaction("updates", "readonly");
        transaction.oncomplete = () => { db.close(); resolve(); };
        transaction.onerror = () => reject(transaction.error);
      };
    }), documentDatabaseName(accounts[9], doc.id));
    // Re-enable HTTP for navigation while dropping sockets; IndexedDB must restore the draft.
    await contexts[9].setOffline(false);
    await pages[9].routeWebSocket("**/ws?**", (socket) => socket.close());
    await pages[9].reload({ waitUntil: "domcontentloaded" });
    await pages[9].locator(".tiptap").waitFor();
    assert.ok((await editor(pages[9], "text")).includes("[offline-refresh]"));
    await pages[9].unrouteAll({ behavior: "wait" });
    // routeWebSocket is context-lifetime, so a new page in the same context restores the cache.
    const recoveredPage = await contexts[9].newPage();
    watch(recoveredPage);
    recoveredPage.on("pageerror", (error) => errors.push(error.message));
    await pages[9].close();
    pages[9] = recoveredPage;
    await open(recoveredPage, doc.title);
    await recoveredPage.evaluate((history) => { (window as any).__frames.unshift(...history); }, offlineFrames);
    await converge(pages);
    const recovered = await editor(pages[0], "text");
    assert.ok(recovered.includes("[offline-refresh]") && recovered.includes("[online-meanwhile]"));
    pass("network loss, IndexedDB refresh recovery and offline merge");

    // Duplicate and reverse-order wire updates exercise the real protocol and server.
    const frames = await pages[0].evaluate(() => (window as any).__frames);
    const updates = frames.filter((frame: any) => {
      const decoder = decoding.createDecoder(Buffer.from(frame.data, "base64"));
      return frame.docId === doc.id && decoding.readVarUint(decoder) === 0 && decoding.readVarUint(decoder) !== 0;
    }).slice(-10).reverse();
    const before = await editor(pages[0], "json");
    // Render convergence does not imply this sender currently has an open transport.
    await synced(pages);
    for (const frame of updates) { const bytes = Array.from(Buffer.from(frame.data, "base64")); await editor(pages[0], "update", bytes); await editor(pages[0], "update", bytes); }
    await converge(pages);
    assert.deepEqual(await editor(pages[0], "json"), before);
    pass("duplicate and out-of-order updates are idempotent");

    // Same-user second tab has its own cursor; closing it leaves the original present.
    const tab = await contexts[0].newPage();
    watch(tab);
    await open(tab, doc.title);
    await until(async () => (await editor(pages[1], "peers")).length === 11, "same user second tab");
    await tab.close();
    await until(async () => (await editor(pages[1], "peers")).length === 10, "closed tab cursor removed");
    await editor(pages[3], "away", true);
    await until(async () => (await editor(pages[0], "peers")).some((peer: any) => peer.away), "away presence");
    pass("multiple tabs, disconnect cleanup and away presence");

    await pages[0].getByRole("heading", { name: other.doc.title, exact: true }).click();
    await synced([pages[0]]);
    await editor(pages[0], "insert", { position: 1, text: "Other document only" });
    await synced([pages[0]]);
    assert.ok(!(await editor(pages[1], "text")).includes("Other document only"));
    await pages[0].getByRole("heading", { name: doc.title, exact: true }).click();
    await converge(pages);
    pass("switching documents cleans subscriptions and isolates content");

    const stranger = await browser.newContext();
    await post(stranger, "/api/auth/signup", { name: "Stranger", email: "stranger@collab.test", password: "Password123!" });
    assert.equal((await stranger.request.post(API + "/api/ws-ticket", { data: { docId: doc.id }, headers: { Origin: APP } })).status(), 403);
    assert.equal((await stranger.request.get(API + `/api/docs/${doc.id}/presence`)).status(), 404);
    await stranger.close();
    pass("unauthorized document and presence access blocked");

    await Promise.all(pages.map(async (page, i) => {
      for (let j = 0; j < 30; j++) await editor(page, "insert", { position: 1, text: `<${i}:${j}>` });
    }));
    await converge(pages);
    const rapid = await editor(pages[0], "text");
    for (let i = 0; i < 10; i++) for (let j = 0; j < 30; j++) assert.ok(rapid.includes(`<${i}:${j}>`));
    pass("300 rapid edits with simultaneous durable persistence; no updates lost");

    // All edits were durably acknowledged before abruptly terminating the process.
    const persisted = await editor(pages[0], "json");
    expectedDowntime = true;
    await server.stop();
    await Promise.all(pages.map((page, i) => editor(page, "insert", { position: 1, text: `[restart${i}]` })));
    server = backend();
    await ready(API + "/health");
    expectedDowntime = false;
    await converge(pages);
    const afterRestart = await editor(pages[0], "text");
    for (let i = 0; i < 10; i++) assert.ok(afterRestart.includes(`[restart${i}]`));
    assert.ok(afterRestart.includes("[offline-refresh]"));
    assert.ok(JSON.stringify(await editor(pages[0], "json")).includes("Shared heading"));
    assert.notDeepEqual(await editor(pages[0], "json"), persisted);
    pass("backend restart restores durable state and merges edits during downtime");

    await until(async () => { const current = await Promise.all(pages.map(page => editor(page, "vector"))); return current.every(vector => JSON.stringify(vector) === JSON.stringify(current[0])); }, "actual Yjs clock convergence");
    const vectors = await Promise.all(pages.map((page) => editor(page, "vector")));
    for (const vector of vectors) assert.deepEqual(vector, vectors[0], "actual browser CRDT clocks converge before the final state probe");
    // Ask the real server for a complete step2 once, for verification only. This
    // also covers cached structs which did not need to travel on the latest socket.
    await Promise.all(pages.map(async (page) => {
      const start = await page.evaluate(() => (window as any).__frames.length);
      await editor(page, "update", [0, 0, 1, 0]); // sync step1 with an empty state vector
      await until(async () => page.evaluate((start) => (window as any).__frames.slice(start).some((frame: any) => { const bytes = atob(frame.data); return bytes.charCodeAt(0) === 0 && bytes.charCodeAt(1) === 1; }), start), "full-state probe");
    }));
    await converge(pages);
    // Rebuild Yjs states from each actual browser's incoming/outgoing updates.
    const docs = await Promise.all(pages.map(async (page) => {
      const frames: { docId: string; data: string }[] = await page.evaluate(() => (window as any).__frames);
      const state = new Y.Doc();
      for (const frame of frames) {
        if (frame.docId !== doc.id) continue;
        const decoder = decoding.createDecoder(Buffer.from(frame.data, "base64"));
        if (decoding.readVarUint(decoder) !== 0 || decoding.readVarUint(decoder) === 0) continue;
        Y.applyUpdate(state, decoding.readVarUint8Array(decoder));
      }
      return state;
    }));
    for (const state of docs) {
      assert.deepEqual(Y.encodeStateVector(state), Y.encodeStateVector(docs[0]));
      assert.deepEqual(Y.encodeStateAsUpdate(state), Y.encodeStateAsUpdate(docs[0]));
    }
    const finalStateSha256 = createHash("sha256").update(Y.encodeStateAsUpdate(docs[0])).digest("hex");
    docs.forEach((state) => state.destroy());
    assert.deepEqual(errors, [], "no browser application exceptions");
    finalShared = (await editor(pages[0], "diagnostic")).shared;
    writeFileSync(join(output, "result.json"), JSON.stringify({ complete: true, checkpoints, elapsedSeconds: (Date.now() - started) / 1000, finalVector: vectors[0], finalStateEquality: true, finalStateSha256, postgres: "Stock lane uses disposable PGlite; run the separate security PostgreSQL scenario.", events }, null, 2));
    console.log("ALL REAL BROWSER COLLABORATION CHECKS PASSED");
  } catch (error) {
    writeFileSync(join(output, "input-transactions.json"), JSON.stringify(await Promise.all(pages.map(page => editor(page, "inputTrace").catch(() => null))), null, 2));
    writeFileSync(join(output, "assets.json"), JSON.stringify(await Promise.all(pages.map(page => page.evaluate(() => [...document.scripts].map(script => script.src)).catch(() => []))), null, 2));
    const editorStates = await Promise.all(pages.map(async page => { try { return await editor(page, "diagnostic"); } catch (failure) { return { error: String(failure) }; } }));
    writeFileSync(join(output, "editor-states.json"), JSON.stringify(editorStates, null, 2));
    for (let i = 0; i < pages.length; i++) if (!pages[i].isClosed()) await pages[i].screenshot({ path: join(output, `failure-${i}.png`) }).catch(() => {});
    const readiness = await Promise.all(pages.map(async page => { try { return { url: redact(page.url(), secrets), editor: await page.locator(".tiptap").count(), status: await page.getByTitle("Synced", { exact: true }).count() }; } catch { return { closed: true }; } }));
    writeFileSync(join(output, "failure.json"), JSON.stringify({ error: redact(String(error), secrets), checkpoints, nextCheckpoint: checkpoints.length + 1, elapsedSeconds: (Date.now() - started) / 1000, readiness, events }, null, 2));
    throw error;
  } finally {
    await browser.close();
  }
}
let cleanupPromise: Promise<void> | undefined;
const cleanupOnce = () => cleanupPromise ??= cleanup();
let fatalHandling = false;
const fatal = (error: unknown) => {
  if (fatalHandling) return; // already failing; do not interrupt bounded cleanup
  fatalHandling = true;
  process.exitCode = 1;
  writeFileSync(join(output, "fatal.json"), JSON.stringify({ error: redact(error instanceof Error ? error.stack || error.message : String(error), secrets), checkpoints, elapsedSeconds: (Date.now() - started) / 1000, processes: children.map(child => child.diagnostic()) }, null, 2));
  void (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([activeBrowser?.close(), new Promise(resolve => { timer = setTimeout(resolve, 2000); })]); } catch { /* broken browser transport; owned processes still must stop */ }
    finally { if (timer) clearTimeout(timer); }
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([cleanupOnce(), new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error("fatal cleanup deadline")), 15_000); })]); }
    finally { if (deadline) clearTimeout(deadline); process.exit(1); }
  })();
};
process.on("uncaughtException", fatal);
process.on("unhandledRejection", fatal);
main().catch(error => {
  if (!existsSync(join(output, "failure.json"))) writeFileSync(join(output, "failure.json"), JSON.stringify({ stage: "startup or launch", error: redact(String(error), secrets), checkpoints, elapsedSeconds: (Date.now() - started) / 1000, events }, null, 2));
  console.error(redact(String(error), secrets)); process.exitCode = 1;
}).finally(cleanupOnce);
async function cleanup() {
  const cleanup = await Promise.allSettled(children.map(child => child.stop()));
  writeFileSync(join(output, "processes.json"), JSON.stringify(children.map(child => child.diagnostic()), null, 2));
  const failures = cleanup.filter(result => result.status === "rejected");
  if (failures.length) { console.error("Process cleanup failed", failures); process.exitCode = 1; }
  if (testDocId && !failures.length) {
    // Read only after the owned server releases its files. This is the fresh test
    // directory, never a developer/production database. Preserve SQL evidence even
    // on a browser failure, then remove the disposable directory below.
    const load = createRequire(join(serverDir, "package.json"));
    const { PGlite } = load("@electric-sql/pglite");
    const database = new PGlite(dataDir);
    try {
      const { rows: [row] } = await database.query("SELECT document_state,content_text FROM documents WHERE id=$1", [testDocId]);
      const persisted = new Y.Doc(); Y.applyUpdate(persisted, row.document_state);
      const shared = persisted.getXmlFragment("default").toString();
      const evidence = { bytes: row.document_state.length, unicodeCounts: Array.from({ length: 10 }, (_, i) => ({ symbol: String.fromCharCode(0x2460 + i), count: shared.split(String.fromCharCode(0x2460 + i)).length - 1 })), sharedSha256: createHash("sha256").update(shared).digest("hex"), clientMatches: finalShared === undefined ? null : shared === finalShared, restartMarkers: Array.from({ length: 10 }, (_, i) => ({ marker: `[restart${i}]`, present: String(row.content_text).includes(`[restart${i}]`) })) };
      writeFileSync(join(output, "database.json"), JSON.stringify(evidence, null, 2));
      if (finalShared !== undefined) { assert.equal(shared, finalShared, "independently decoded persisted state matches the final clients"); assert.ok(evidence.restartMarkers.every(marker => marker.present), "all ten restart edits are persisted"); }
      persisted.destroy();
    } catch (error) { writeFileSync(join(output, "database-error.json"), JSON.stringify({ error: redact(String(error), secrets) })); process.exitCode = 1; }
    finally { await database.close(); }
  }
  const actual = realpathSync(dataDir), parent = realpathSync(tmpdir());
  if (dirname(actual) !== parent || !basename(actual).startsWith("coherence-browser-")) throw new Error("Refusing unexpected temporary-directory cleanup target");
  rmSync(actual, { recursive: true, force: true });
  writeFileSync(join(output, "cleanup.json"), JSON.stringify({ temporaryDatabaseRemoved: !existsSync(actual), processCleanupFailures: failures.length }, null, 2));
}
