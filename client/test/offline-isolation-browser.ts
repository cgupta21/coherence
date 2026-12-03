/** Production browser regression. Uses only a disposable loopback PostgreSQL database. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { chromium, type BrowserContext, type Page } from "@playwright/test";
import * as Y from "yjs";
import { documentDatabaseName } from "../src/lib/offlineDrafts";

const app = "http://localhost:4650";
const api = "http://localhost:4651";
const database = process.env.OFFLINE_TEST_DATABASE_URL ?? "";
const output = resolve(process.env.OFFLINE_TEST_EVIDENCE ?? ".cache/offline-security");
const serverDir = resolve("../server");
const loadServer = createRequire(resolve(serverDir, "package.json"));
type PgClient = { connect(): Promise<void>; end(): Promise<void>; query(sql: string, args: unknown[]): Promise<{ rows: Record<string, unknown>[] }> };
const { Client } = loadServer("pg") as { Client: new (options: { connectionString: string }) => PgClient };
const suffix = randomBytes(5).toString("hex");
const password = randomBytes(15).toString("hex");
const accountA = { name: "Offline Account A", email: "a-" + suffix + "@example.test", password };
const accountB = { name: "Offline Account B", email: "b-" + suffix + "@example.test", password };
const pause = (ms = 100) => new Promise((done) => setTimeout(done, ms));
const rich = (page: Page) => page.locator(".tiptap");
const synced = (page: Page) => page.getByTitle("Synced", { exact: true }).waitFor({ timeout: 30_000 });
const beforeFixture = "/offline-worker-fixture-" + suffix + ".js";
const directiveFixture = "/_next/static/chunks/offline-policy-probe.js";

async function waitFor(check: () => Promise<boolean>, name: string) {
  const deadline = Date.now() + 25_000;
  do {
    try { if (await check()) return; }
    catch (error) {
      if (!/Execution context was destroyed|Cannot find context/.test(String(error))) throw error;
    }
    await pause();
  } while (Date.now() < deadline);
  throw new Error("Timed out: " + name);
}

async function request(context: BrowserContext, path: string, data?: unknown) {
  const res = await context.request.fetch(app + path, { method: data ? "POST" : "GET", data, headers: { Origin: app } });
  assert.equal(res.status(), 200, path + " → " + res.status());
  return res.json();
}

async function open(page: Page, title: string) {
  if (!page.url().endsWith("/app")) await page.goto(app + "/app", { waitUntil: "commit" });
  await page.getByRole("heading", { name: title, exact: true }).click();
  await rich(page).waitFor();
}

async function login(page: Page, email: string) {
  await page.goto(app + "/login", { waitUntil: "domcontentloaded" });
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole("button", { name: "Sign In to Workspace" }).click();
  await page.waitForURL("**/app");
}

async function signOut(page: Page) {
  const consent = page.getByRole("button", { name: /I Accept/i });
  if (await consent.isVisible()) await consent.click();
  const menu = page.getByRole("button", { name: "Open workspace navigation" });
  if (await menu.isVisible()) await menu.click();
  await page.getByTitle(/^Sign out(?: of Coherence)?$/i).click();
  await page.waitForURL("**/login");
}

async function cacheInventory(page: Page) {
  return page.evaluate(async () => {
    const all: Record<string, string[]> = {};
    for (const key of await caches.keys()) {
      all[key] = (await (await caches.open(key)).keys()).map((r) => new URL(r.url).pathname);
    }
    return all;
  });
}

async function main() {
  const target = new URL(database);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.protocol, "postgresql:");
  assert.match(target.pathname, /^\/coherence_phase02b_[a-z0-9_]+$/);
  await mkdir(output, { recursive: true });
  const fixturePath = resolve("public", beforeFixture.slice(1));
  await writeFile(fixturePath, "self.addEventListener('install', () => self.skipWaiting());\nself.addEventListener('activate', e => e.waitUntil(self.clients.claim()));", { flag: "wx" });
  const server = spawn("bun", ["--no-env-file", "src/index.ts"], {
    cwd: serverDir, windowsHide: true, stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, NODE_ENV: "development", DATABASE_URL: database, PG_SESSION_URL: "",
      TEST_DATABASE_URL: "", JWT_SECRET: randomBytes(32).toString("hex"), CLIENT_ORIGIN: app,
      APP_URL: app, API_URL: api, PORT: "4651", AUTH_RATE_LIMIT_MAX: "1000" },
  });
  const frontend = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "4650"], {
    windowsHide: true, stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, API_PROXY_TARGET: api, NEXT_PUBLIC_WS_URL: "ws://localhost:4651/ws", NEXT_TELEMETRY_DISABLED: "1" },
  });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH ||
    ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync) });
  const profile = await browser.newContext({ serviceWorkers: "allow", viewport: { width: 1460, height: 900 } });
  const other = await browser.newContext({ serviceWorkers: "allow" });
  const page = await profile.newPage();
  const db = new Client({ connectionString: database });
  const passes: string[] = [];
  let dbOpen = false;
  const pass = (name: string, evidence?: unknown) => { passes.push(name); console.log("PASS " + name + (evidence ? " " + JSON.stringify(evidence) : "")); };
  try {
    await db.connect(); dbOpen = true;
    await waitFor(async () => {
      try { return (await fetch(api + "/health")).ok; } catch { return false; }
    }, "server");
    await waitFor(async () => {
      try { return (await fetch(app + beforeFixture)).ok; } catch { return false; }
    }, "production frontend and worker fixture");
    const { user: a } = await request(profile, "/api/auth/signup", accountA);
    const { user: b } = await request(other, "/api/auth/signup", accountB);
    const { doc: privateA } = await request(profile, "/api/docs", { category: "doc", title: "Private A " + suffix });
    const { doc: privateB } = await request(other, "/api/docs", { category: "doc", title: "Private B " + suffix });
    const { doc: share } = await request(profile, "/api/docs", { category: "doc", title: "Shared draft " + suffix });
    await request(profile, "/api/docs/" + share.id + "/collaborators", { email: accountB.email, role: "editor" });

    await page.addInitScript(() => {
      if (sessionStorage.getItem("phase02b-hold-worker") === "yes") {
        navigator.serviceWorker.register = (() => Promise.reject(new Error("waiting for fixture worker update"))) as typeof navigator.serviceWorker.register;
      }
    });
    await page.goto(app + "/favicon.svg");
    await page.evaluate(() => sessionStorage.setItem("phase02b-hold-worker", "yes"));
    await page.goto(app + "/");
    const second = await profile.newPage();
    await second.goto(app + "/favicon.svg");
    await second.evaluate(() => sessionStorage.setItem("phase02b-hold-worker", "yes"));
    await second.addInitScript(() => {
      if (sessionStorage.getItem("phase02b-hold-worker") === "yes") {
        navigator.serviceWorker.register = (() => Promise.reject(new Error("waiting for fixture worker update"))) as typeof navigator.serviceWorker.register;
      }
    });
    await second.goto(app + "/app");
    // Fetching /sw.js after these reloads activates the current worker. The old
    // fixture has no fetch handler and never serves the synthetic cache entry.
    await page.goto(app + "/favicon.svg");
    await page.evaluate(async ({ fixture, path }) => {
      const registration = await ServiceWorkerContainer.prototype.register.call(navigator.serviceWorker, fixture, { updateViaCache: "none" });
      for (let n = 0; !registration.active?.scriptURL.endsWith(fixture); n++) {
        if (n >= 200) throw new Error("Fixture worker did not activate");
        await new Promise((done) => setTimeout(done, 50));
      }
      await (await caches.open("coherence-pages-v2")).put(path, new Response("synthetic private entry"));
      await (await caches.open("coherence-shell-v3")).put("/app", new Response("obsolete permissive shell", {
        headers: { "Content-Type": "text/html", "Content-Security-Policy": "script-src 'self' 'unsafe-inline' 'unsafe-eval'" },
      }));
      await (await caches.open("unrelated-test-cache")).put("/unrelated-fixture", new Response("keep"));
      sessionStorage.removeItem("phase02b-hold-worker");
    }, { fixture: beforeFixture, path: "/api/docs/synthetic-obsolete" });
    await second.evaluate(() => sessionStorage.removeItem("phase02b-hold-worker"));
    await page.goto(app + "/app");
    await waitFor(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL.endsWith("/sw.js") ?? false), "worker upgrade");
    await waitFor(() => second.evaluate(() => navigator.serviceWorker.controller?.scriptURL.endsWith("/sw.js") ?? false), "second tab claimed");
    await waitFor(() => page.evaluate(async () => !(await caches.has("coherence-pages-v2"))), "legacy cache removed");
    let after: Record<string, string[]> = {};
    await waitFor(async () => {
      after = await cacheInventory(page);
      return !!after["coherence-shell-v6"];
    }, "post-upgrade cache inventory");
    assert.equal(after["coherence-pages-v2"], undefined);
    assert.deepEqual(after["unrelated-test-cache"], ["/unrelated-fixture"]);
    assert.equal(after["coherence-shell-v3"], undefined);
    assert.ok(after["coherence-shell-v6"]?.includes("/app"));
    let cachedPolicy: { marker?: string | null; csp?: string | null } = {};
    // Controller takeover deliberately reloads this tab. Retry only the read
    // interrupted by that navigation; the policy assertions below stay exact.
    await waitFor(async () => {
      cachedPolicy = await page.evaluate(async () => {
        const response = await (await caches.open("coherence-shell-v6")).match("/app");
        return { marker: response?.headers.get("X-Coherence-CSP"), csp: response?.headers.get("Content-Security-Policy") };
      });
      return true;
    }, "cached policy after worker takeover reload");
    assert.equal(cachedPolicy.marker, "2");
    assert.ok(cachedPolicy.csp?.includes("script-src-attr 'none'"));
    assert.ok(!cachedPolicy.csp?.includes("unsafe-eval"));
    assert.ok(!/script-src [^;]*unsafe-inline/.test(cachedPolicy.csp || ""));
    assert.ok(cachedPolicy.csp?.includes("'sha256-"));
    pass("legacy worker upgrade purges only obsolete caches and claims both open tabs", Object.keys(after).sort());

    const upload = await profile.request.post(app + "/api/docs/" + privateA.id + "/media", {
      data: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/aQAAAAASUVORK5CYII=", "base64"),
      headers: { Origin: app, "Content-Type": "image/png", "X-File-Name": "fixture.png" },
    });
    assert.equal(upload.status(), 200);
    const { media } = await upload.json();
    const privateMedia: string = media.url;
    await open(page, privateA.title);
    await synced(page);
    await rich(page).click();
    await page.keyboard.insertText("PrivateMarkerA");
    await synced(page);
    const protectedPaths = ["/api/me", "/api/docs/" + privateA.id, privateMedia, "/api/auth/google", "/api/auth/github"];
    const checked = await page.evaluate(async (paths) => Promise.all(paths.map(async (path) => {
      const response = await fetch(path, { redirect: "manual" });
      return { status: response.status, noStore: response.headers.get("Cache-Control")?.includes("no-store") ?? false };
    })), protectedPaths);
    assert.ok(checked.slice(0, 3).every((item) => item.status === 200 && item.noStore), JSON.stringify(checked));
    assert.ok(checked.slice(3).every((item) => item.status >= 400 && item.noStore));
    // Routing deliberately returns a synthetic noncacheable response for an approved asset URL.
    const noncacheable = ["private", "no-store"] as const;
    for (const directive of noncacheable) {
      const path = directiveFixture.replace(".js", "-" + directive + ".js");
      await profile.route(app + path, (route) => route.fulfill({
        contentType: "application/javascript", headers: { "Cache-Control": directive }, body: "",
      }));
      await page.addScriptTag({ url: app + path });
      await profile.unroute(app + path);
    }
    const current = await cacheInventory(page);
    assert.ok(current["coherence-assets-v3"]?.some((path) => path.endsWith(".js")));
    const cacheKeys = Object.values(current).flat();
    assert.ok(cacheKeys.every((path) => !path.startsWith("/api/") && !path.includes("offline-policy-probe")));
    pass("public shell and bundles stay cached while authenticated, media, OAuth and noncacheable responses stay out",
      { shell: current["coherence-shell-v6"], assetCount: current["coherence-assets-v3"].length, protected: checked, cachedPolicy });

    await open(page, share.title);
    await synced(page);
    await profile.setOffline(true);
    await page.evaluate(() => dispatchEvent(new Event("offline")));
    await rich(page).click();
    await page.keyboard.insertText("RetainedOfflineMarker");
    await page.waitForTimeout(350);
    await page.screenshot({ path: resolve(output, "account-a-offline.png") });
    await signOut(page);
    await profile.setOffline(false);
    await login(page, accountB.email);
    assert.equal(await page.getByRole("heading", { name: privateA.title, exact: true }).count(), 0);
    await page.getByRole("heading", { name: privateB.title, exact: true }).waitFor();
    assert.equal(await page.evaluate((path) => fetch(path).then((res) => res.status), privateMedia), 404);
    await open(page, share.title);
    await synced(page);
    assert.ok(!(await rich(page).innerText()).includes("RetainedOfflineMarker"));
    await profile.setOffline(true);
    await page.evaluate(() => dispatchEvent(new Event("offline")));
    const offline = await page.evaluate(async (paths) =>
      Promise.all(paths.map((path) => fetch(path).then((r) => r.status).catch(() => "offline"))),
    ["/api/docs/" + privateA.id, "/api/docs/synthetic-obsolete", privateMedia]);
    assert.deepEqual(offline, ["offline", "offline", "offline"]);
    const offlineResponse = await page.reload({ waitUntil: "domcontentloaded" });
    assert.equal(offlineResponse?.headers()["x-coherence-csp"], "2");
    assert.ok(!offlineResponse?.headers()["content-security-policy"]?.includes("unsafe-eval"));
    const offlineHandlerAllowed = await page.evaluate(() => {
      const button = document.createElement("button");
      button.setAttribute("onclick", "window.offlineHandlerProbe=true");
      document.body.append(button); button.click(); button.remove();
      return !!(window as unknown as { offlineHandlerProbe?: boolean }).offlineHandlerProbe;
    });
    assert.equal(offlineHandlerAllowed, false);
    await page.getByTestId("offline-session-banner").waitFor();
    await page.getByRole("heading", { name: share.title, exact: true }).click();
    await rich(page).waitFor();
    assert.ok(!(await rich(page).innerText()).includes("RetainedOfflineMarker"));
    const names = await page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name));
    assert.ok(names.includes(documentDatabaseName(a.id, share.id)));
    assert.ok(names.includes(documentDatabaseName(b.id, share.id)));
    await page.screenshot({ path: resolve(output, "account-b-shared-offline.png") });
    pass("same browser profile isolates A and B drafts and offline private requests", { twoAccountDraftDatabases: true, offline });

    await signOut(page);
    await profile.setOffline(false);
    await login(page, accountA.email);
    await open(page, share.title);
    await synced(page);
    assert.match(await rich(page).innerText(), /RetainedOfflineMarker/);
    await waitFor(async () => {
      const { rows: [row] } = await db.query("SELECT document_state, content_text FROM documents WHERE id=$1", [share.id]);
      if (!String(row.content_text).includes("RetainedOfflineMarker") || !(row.document_state instanceof Uint8Array)) return false;
      const doc = new Y.Doc();
      try { Y.applyUpdate(doc, row.document_state); return doc.getXmlFragment("default").toString().includes("RetainedOfflineMarker"); }
      finally { doc.destroy(); }
    }, "persisted A draft");
    pass("original account recovers the offline draft and PostgreSQL persists the marker");

    await request(other, "/api/auth/login", accountB);
    const editor = await other.newPage();
    await open(editor, share.title);
    await synced(editor);
    await other.setOffline(true);
    await editor.evaluate(() => dispatchEvent(new Event("offline")));
    await rich(editor).click();
    await editor.keyboard.insertText("RevokedOfflineMarker");
    const removed = await profile.request.delete(app + "/api/docs/" + share.id + "/collaborators/" + b.id, { headers: { Origin: app } });
    assert.equal(removed.status(), 200);
    assert.match(await rich(editor).innerText(), /RevokedOfflineMarker/);
    await other.setOffline(false);
    await editor.evaluate(() => dispatchEvent(new Event("online")));
    assert.equal(await editor.evaluate((id) => fetch("/api/docs/" + id).then((r) => r.status), share.id), 404);
    await editor.reload({ waitUntil: "domcontentloaded" });
    await editor.getByRole("heading", { name: privateB.title, exact: true }).waitFor();
    assert.equal(await editor.getByRole("heading", { name: share.title, exact: true }).count(), 0);
    const { rows: [revoked] } = await db.query("SELECT content_text FROM documents WHERE id=$1", [share.id]);
    assert.ok(!String(revoked.content_text).includes("RevokedOfflineMarker"));
    pass("revocation blocks fresh reads and refuses offline edits on reconnect");

    const blockedDbName = documentDatabaseName(a.id, share.id);
    const blocker = await profile.newPage();
    await blocker.goto(app + "/favicon.svg");
    await blocker.evaluate((name) => new Promise<void>((done, fail) => {
      const request = indexedDB.open(name);
      request.onerror = () => fail(request.error);
      request.onsuccess = () => {
        const tab = window as Window & { retainedDraftConnection?: IDBDatabase };
        tab.retainedDraftConnection = request.result;
        request.result.onversionchange = () => {};
        done();
      };
    }), blockedDbName);
    await page.goto(app + "/profile");
    await page.getByRole("button", { name: "Clear local data" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Clear offline data" }).click();
    await page.getByText(/Cleanup is incomplete/).waitFor();
    assert.equal(await page.getByText(/Offline data cleared for this account/).count(), 0);
    await page.screenshot({ path: resolve(output, "blocked-clear.png") });
    await blocker.close();
    await page.getByRole("button", { name: "Clear local data" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Clear offline data" }).click();
    await page.getByText(/Offline data cleared for this account/).waitFor();
    const retained = await page.evaluate(async () => (await indexedDB.databases()).map((item) => item.name));
    assert.ok(!retained.includes(blockedDbName));
    assert.ok(retained.includes(documentDatabaseName(b.id, share.id)));
    await page.screenshot({ path: resolve(output, "completed-clear.png") });
    pass("explicit deletion reports blocked then confirmed success and preserves B storage");

    const categories = ["doc", "note", "code", "slides", "sheet"] as const;
    const testDocs = await Promise.all(categories.map(async (category) => {
      const { doc } = await request(profile, "/api/docs", { category, title: "Offline " + category + " " + suffix });
      return { category, id: doc.id as string, title: doc.title as string };
    }));
    await page.goto(app + "/app", { waitUntil: "commit" });
    for (const doc of testDocs) {
      await page.getByRole("heading", { name: doc.title, exact: true }).click();
      await synced(page);
      await profile.setOffline(true);
      try {
        await page.evaluate(() => dispatchEvent(new Event("offline")));
        const marker = "OfflineEdit" + doc.category;
        if (doc.category === "sheet") {
          await page.getByRole("grid", { name: "Spreadsheet grid" }).focus();
          await page.keyboard.press("a");
          const cell = page.getByRole("textbox", { name: "Editing A1" });
          await cell.fill(marker);
          await cell.press("Enter");
        } else if (doc.category === "slides") {
          await page.getByRole("button", { name: "Add text box" }).click();
          const box = page.getByRole("textbox", { name: "Edit text" });
          await box.fill(marker);
          await box.press("Escape");
        } else {
          await page.locator(doc.category === "code" ? ".cm-content" : ".tiptap").click();
          await page.keyboard.insertText(marker);
        }
      } finally {
        await profile.setOffline(false);
        await page.evaluate(() => dispatchEvent(new Event("online")));
      }
      await synced(page);
      await waitFor(async () => {
        const { rows: [r] } = await db.query("SELECT content_text,octet_length(document_state) AS bytes FROM documents WHERE id=$1", [doc.id]);
        return Number(r.bytes) > 0 && String(r.content_text).includes("OfflineEdit" + doc.category);
      }, "offline edit persisted for " + doc.category);
    }
    pass("all five editors persist edits made after a network disconnect", categories);
  } catch (error) {
    await page.screenshot({ path: resolve(output, "verification-failure.png") }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    if (dbOpen) await db.end();
    for (const proc of [server, frontend]) {
      if (proc.exitCode !== null || proc.signalCode !== null) continue;
      const exit = new Promise((done) => proc.once("exit", done));
      proc.kill();
      await exit;
    }
    await unlink(fixturePath);
    console.log("Completed browser checkpoints: " + passes.length);
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
