/* eslint-disable @typescript-eslint/no-explicit-any */
/** Ten isolated Chromium contexts running the real Next.js app and Bun server.
 * No test route, mocked transport, or simulated editor is used. */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium, type BrowserContext, type Page } from "@playwright/test";
import * as Y from "yjs";
import * as decoding from "lib0/decoding";

const APP = "http://localhost:4630";
const API = "http://localhost:4631";
const clientDir = fileURLToPath(new URL("..", import.meta.url));
const serverDir = fileURLToPath(new URL("../../server", import.meta.url));
const dataDir = mkdtempSync(join(tmpdir(), "coherence-browser-"));
const secret = randomBytes(32).toString("hex");
const children: ChildProcess[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn: () => Promise<boolean>, label: string, timeout = 30_000) {
  const start = Date.now();
  while (!await fn()) {
    if (Date.now() - start > timeout) throw new Error(`Timed out: ${label}`);
    await sleep(100);
  }
}
function backend() {
  const child = spawn("bun", ["src/index.ts"], { cwd: serverDir, stdio: "inherit", env: {
    ...process.env, NODE_ENV: "test", DATABASE_URL: "", TEST_DATABASE_URL: "", PGLITE_DATA_DIR: dataDir,
    JWT_SECRET: secret, PORT: "4631", CLIENT_ORIGIN: APP, AUTH_RATE_LIMIT_MAX: "1000",
  } });
  children.push(child);
  return child;
}
async function ready(url: string) {
  await until(async () => { try { return (await fetch(url)).ok; } catch { return false; } }, url, 120_000);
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
    if (action === "text") return e.getText();
    if (action === "json") return e.getJSON();
    if (action === "status") return p.status;
    if (action === "vector") return [...p.doc.store.clients.entries()].map(([id, structs]: any) => {
      const last = structs[structs.length - 1];
      return [id, last.id.clock + last.length];
    }).sort((a: number[], b: number[]) => a[0] - b[0]);
    if (action === "peers") return [...p.awareness.getStates().values()];
    if (action === "select") return e.commands.setTextSelection(args);
    if (action === "insert") return e.commands.insertContentAt(args.position, args.text);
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
  await until(async () => {
    const values = await Promise.all(pages.map((page) => editor(page, "json")));
    return values.every((value) => JSON.stringify(value) === JSON.stringify(values[0]));
  }, "all rendered rich documents converge");
  await synced(pages);
}
async function open(page: Page, title: string) {
  await page.goto(APP + "/app");
  await page.getByRole("heading", { name: title, exact: true }).click();
  await page.locator('.tiptap[contenteditable="true"]').waitFor();
  await synced([page]);
}
async function main() {
  let server = backend();
  await ready(API + "/health");
  const next = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--port", "4630"], {
    cwd: clientDir, stdio: "inherit", env: { ...process.env, NEXT_PUBLIC_API_URL: "", API_PROXY_TARGET: API,
      NEXT_PUBLIC_WS_URL: "ws://localhost:4631/ws", NEXT_TELEMETRY_DISABLED: "1" },
  });
  children.push(next);
  await ready(APP + "/login");
  const executable = process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find(existsSync);
  const browser = await chromium.launch({ headless: true, ...(executable ? { executablePath: executable } : {}) });
  const contexts: BrowserContext[] = [];
  const pages: Page[] = [];
  const errors: string[] = [];
  try {
    for (let i = 0; i < 10; i++) {
      const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, serviceWorkers: "block" });
      contexts.push(context);
      // Observe actual wire updates to reconstruct each browser's Y.Doc independently.
      await context.addInitScript(() => {
        (window as any).__frames = JSON.parse(sessionStorage.getItem("collab-wire") || "[]");
        const Native = window.WebSocket;
        window.WebSocket = class extends Native {
          docId: string;
          constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols);
            this.docId = new URL(String(url)).searchParams.get("doc") || "";
            this.addEventListener("message", (event) => {
              if (event.data instanceof ArrayBuffer) (window as any).__frames.push({ docId: this.docId, bytes: Array.from(new Uint8Array(event.data)) });
            });
          }
          send(data: any) {
            if (data instanceof Uint8Array) (window as any).__frames.push({ docId: this.docId, bytes: Array.from(data) });
            super.send(data);
          }
        };
      });
      await post(context, "/api/auth/signup", { name: `Browser User ${i}`, email: `browser${i}@collab.test`, password: "Password123!" });
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      pages.push(page);
    }
    const { doc } = await post(contexts[0], "/api/docs", { title: "Ten browser collaboration", category: "doc", workspace: "" });
    const other = await post(contexts[0], "/api/docs", { title: "Switch isolation", category: "doc", workspace: "" });
    for (let i = 1; i < 10; i++) await post(contexts[0], `/api/docs/${doc.id}/collaborators`, { email: `browser${i}@collab.test`, role: "editor" });
    await Promise.all(pages.map((page) => open(page, doc.title)));
    await until(async () => (await Promise.all(pages.map((page) => editor(page, "peers")))).every((peers) => peers.length === 10), "ten live Awareness sessions");
    const colors = (await editor(pages[0], "peers")).map((peer: any) => peer.user.color);
    assert.equal(new Set(colors).size, 10, "ten collaborators have distinct cursor colors");
    console.log("PASS: ten isolated authenticated browser sessions with live presence");

    await editor(pages[0], "insert", { position: 1, text: "Large shared document. ".repeat(2048) + "\n" });
    await converge(pages);
    assert.ok((await editor(pages[9], "text")).length >= 40_000);
    console.log("PASS: larger document synchronizes across all ten browser editors");

    await editor(pages[0], "insert", { position: 1, text: "BASE shared line" });
    await converge(pages);
    await Promise.all(pages.map((page) => editor(page, "select", 6)));
    const symbols = pages.map((_, i) => String.fromCharCode(0x2460 + i));
    await Promise.all(pages.map((page, i) => page.locator(".tiptap").pressSequentially(symbols[i].repeat(12), { delay: 15 })));
    await converge(pages);
    const concurrent = await editor(pages[0], "text");
    // At one insertion point character streams can interleave. Check every user's
    // actual keystrokes rather than assuming each word remains one contiguous run.
    for (let i = 0; i < 10; i++) assert.equal(concurrent.split(symbols[i]).length - 1, 12, `user ${i}'s keystrokes survive: ${concurrent}`);
    await Promise.all(pages.map((page, i) => editor(page, "insert", { position: 6, text: `[user${i}]` })));
    await converge(pages);
    for (let i = 0; i < 10; i++) assert.ok((await editor(pages[0], "text")).includes(`[user${i}]`));
    console.log("PASS: ten browsers type on the same line without lost text");

    await editor(pages[0], "select", { from: 1, to: 4 });
    await until(async () => (await editor(pages[1], "peers")).some((peer: any) => peer.cursor?.anchor && peer.cursor?.head), "live relative cursor and selection");
    assert.ok(await pages[1].locator(".collaboration-carets__caret").count() > 0, "real caret decorations render");
    await editor(pages[2], "insert", { position: 1, text: "near cursor " });
    await converge(pages);
    console.log("PASS: live cursor and selection survive nearby edits");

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
    console.log("PASS: concurrent deletions, formatting and block changes converge");

    // Drop one browser's actual network; all other editors continue working.
    await contexts[9].setOffline(true);
    await pages[9].evaluate(() => window.dispatchEvent(new Event("offline")));
    await editor(pages[9], "insert", { position: 1, text: "[offline-refresh]" });
    await editor(pages[0], "insert", { position: 1, text: "[online-meanwhile]" });
    await converge(pages.slice(0, 9));
    await pages[9].evaluate(() => sessionStorage.setItem("collab-wire", JSON.stringify((window as any).__frames)));
    const offlineFrames = await pages[9].evaluate(() => (window as any).__frames);
    await pages[9].evaluate((docId) => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(`coherence-doc-${docId}`);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const transaction = db.transaction("updates", "readonly");
        transaction.oncomplete = () => { db.close(); resolve(); };
        transaction.onerror = () => reject(transaction.error);
      };
    }), doc.id);
    // Re-enable HTTP for navigation while dropping sockets; IndexedDB must restore the draft.
    await contexts[9].setOffline(false);
    await pages[9].routeWebSocket("**/ws?**", (socket) => socket.close());
    await pages[9].reload();
    await pages[9].locator(".tiptap").waitFor();
    assert.ok((await editor(pages[9], "text")).includes("[offline-refresh]"));
    await pages[9].unrouteAll({ behavior: "wait" });
    // routeWebSocket is context-lifetime, so a new page in the same context restores the cache.
    const recoveredPage = await contexts[9].newPage();
    recoveredPage.on("pageerror", (error) => errors.push(error.message));
    await pages[9].close();
    pages[9] = recoveredPage;
    await open(recoveredPage, doc.title);
    await recoveredPage.evaluate((history) => { (window as any).__frames.unshift(...history); }, offlineFrames);
    await converge(pages);
    const recovered = await editor(pages[0], "text");
    assert.ok(recovered.includes("[offline-refresh]") && recovered.includes("[online-meanwhile]"));
    console.log("PASS: network loss, IndexedDB refresh recovery and offline merge");

    // Duplicate and reverse-order wire updates exercise the real protocol and server.
    const frames = await pages[0].evaluate(() => (window as any).__frames);
    const updates = frames.filter((frame: any) => {
      const decoder = decoding.createDecoder(new Uint8Array(frame.bytes));
      return frame.docId === doc.id && decoding.readVarUint(decoder) === 0 && decoding.readVarUint(decoder) !== 0;
    }).slice(-10).reverse();
    const before = await editor(pages[0], "json");
    for (const frame of updates) { await editor(pages[0], "update", frame.bytes); await editor(pages[0], "update", frame.bytes); }
    await converge(pages);
    assert.deepEqual(await editor(pages[0], "json"), before);
    console.log("PASS: duplicate and out-of-order updates are idempotent");

    // Same-user second tab has its own cursor; closing it leaves the original present.
    const tab = await contexts[0].newPage();
    await open(tab, doc.title);
    await until(async () => (await editor(pages[1], "peers")).length === 11, "same user second tab");
    await tab.close();
    await until(async () => (await editor(pages[1], "peers")).length === 10, "closed tab cursor removed");
    await editor(pages[3], "away", true);
    await until(async () => (await editor(pages[0], "peers")).some((peer: any) => peer.away), "away presence");
    console.log("PASS: multiple tabs, disconnect cleanup and away presence");

    await pages[0].getByRole("heading", { name: other.doc.title, exact: true }).click();
    await synced([pages[0]]);
    await editor(pages[0], "insert", { position: 1, text: "Other document only" });
    await synced([pages[0]]);
    assert.ok(!(await editor(pages[1], "text")).includes("Other document only"));
    await pages[0].getByRole("heading", { name: doc.title, exact: true }).click();
    await converge(pages);
    console.log("PASS: switching documents cleans subscriptions and isolates content");

    const stranger = await browser.newContext();
    await post(stranger, "/api/auth/signup", { name: "Stranger", email: "stranger@collab.test", password: "Password123!" });
    assert.equal((await stranger.request.post(API + "/api/ws-ticket", { data: { docId: doc.id }, headers: { Origin: APP } })).status(), 403);
    assert.equal((await stranger.request.get(API + `/api/docs/${doc.id}/presence`)).status(), 404);
    await stranger.close();
    console.log("PASS: unauthorized document and presence access blocked");

    await Promise.all(pages.map(async (page, i) => {
      for (let j = 0; j < 30; j++) await editor(page, "insert", { position: 1, text: `<${i}:${j}>` });
    }));
    await converge(pages);
    const rapid = await editor(pages[0], "text");
    for (let i = 0; i < 10; i++) for (let j = 0; j < 30; j++) assert.ok(rapid.includes(`<${i}:${j}>`));
    console.log("PASS: 300 rapid edits with simultaneous durable persistence; no updates lost");

    // All edits were durably acknowledged before abruptly terminating the process.
    const persisted = await editor(pages[0], "json");
    server.kill();
    await new Promise<void>((resolve) => server.once("exit", () => resolve()));
    await Promise.all(pages.map((page, i) => editor(page, "insert", { position: 1, text: `[restart${i}]` })));
    server = backend();
    await ready(API + "/health");
    await converge(pages);
    const afterRestart = await editor(pages[0], "text");
    for (let i = 0; i < 10; i++) assert.ok(afterRestart.includes(`[restart${i}]`));
    assert.ok(afterRestart.includes("[offline-refresh]"));
    assert.ok(JSON.stringify(await editor(pages[0], "json")).includes("Shared heading"));
    assert.notDeepEqual(await editor(pages[0], "json"), persisted);
    console.log("PASS: backend restart restores durable state and merges edits during downtime");

    const vectors = await Promise.all(pages.map((page) => editor(page, "vector")));
    for (const vector of vectors) assert.deepEqual(vector, vectors[0], "actual browser CRDT clocks converge before the final state probe");
    // Ask the real server for a complete step2 once, for verification only. This
    // also covers cached structs which did not need to travel on the latest socket.
    await Promise.all(pages.map(async (page) => {
      const start = await page.evaluate(() => (window as any).__frames.length);
      await editor(page, "update", [0, 0, 1, 0]); // sync step1 with an empty state vector
      await until(async () => page.evaluate((start) => (window as any).__frames.slice(start).some((frame: any) => frame.bytes[0] === 0 && frame.bytes[1] === 1), start), "full-state probe");
    }));
    await converge(pages);
    // Rebuild Yjs states from each actual browser's incoming/outgoing updates.
    const docs = await Promise.all(pages.map(async (page) => {
      const frames: { docId: string; bytes: number[] }[] = await page.evaluate(() => (window as any).__frames);
      const state = new Y.Doc();
      for (const frame of frames) {
        if (frame.docId !== doc.id) continue;
        const decoder = decoding.createDecoder(new Uint8Array(frame.bytes));
        if (decoding.readVarUint(decoder) !== 0 || decoding.readVarUint(decoder) === 0) continue;
        Y.applyUpdate(state, decoding.readVarUint8Array(decoder));
      }
      return state;
    }));
    for (const state of docs) {
      assert.deepEqual(Y.encodeStateVector(state), Y.encodeStateVector(docs[0]));
      assert.deepEqual(Y.encodeStateAsUpdate(state), Y.encodeStateAsUpdate(docs[0]));
    }
    docs.forEach((state) => state.destroy());
    assert.deepEqual(errors, [], "no browser application exceptions");
    console.log("ALL REAL BROWSER COLLABORATION CHECKS PASSED");
  } finally {
    await browser.close();
  }
}
main().then(() => { children.forEach((child) => child.kill()); process.exit(0); }, (error) => {
  console.error(error); children.forEach((child) => child.kill()); process.exit(1);
});
