/* eslint-disable @typescript-eslint/no-explicit-any */
/** Real Phase 03A.1 v5 -> v6 worker upgrade, two tabs, cold draft recovery and SQL proof. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, expect, type Page } from "@playwright/test";
import * as Y from "yjs";
import { TestProcess, portAvailable, redact } from "./process-support";

const app = "http://localhost:4650", api = "http://localhost:4651", database = process.env.CSP_TEST_DATABASE_URL || "";
const url = new URL(database); assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/coherence_phase03b1_/);
const baseline = resolve(process.env.CSP_BASELINE_CLIENT_DIR!), candidate = resolve(process.env.CSP_TEST_CLIENT_DIR || "."), output = resolve(process.env.CSP_TEST_OUTPUT!);
const secret = randomBytes(32).toString("hex"), password = randomBytes(20).toString("hex"), children: TestProcess[] = [];
const { Client } = createRequire(resolve("../server/package.json"))("pg");
const evidence: any = { checks: [], errors: [] }; mkdirSync(output, { recursive: true });
const pause = (ms = 100) => new Promise(resolve => setTimeout(resolve, ms));
async function append(page: Page, marker: string) { await page.locator(".tiptap").click(); await page.keyboard.insertText(marker); }
async function main() {
  await portAvailable(4650); await portAvailable(4651);
  async function backend() {
    const child = new TestProcess("CSP upgrade backend", "bun", ["--no-env-file", "src/index.ts"], { cwd: resolve("../server"), env: { ...process.env, NODE_ENV: "development", DATABASE_URL: database, TEST_DATABASE_URL: "", PG_SESSION_URL: "", JWT_SECRET: secret, PORT: "4651", CLIENT_ORIGIN: app, AUTH_RATE_LIMIT_MAX: "1000" } }, [secret, password]);
    children.push(child); await child.ready(api + "/health", "Coherence server listening"); return child;
  }
  async function frontend(directory: string) {
    const child = new TestProcess("CSP upgrade frontend", process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "4650"], { cwd: directory, env: { ...process.env, API_PROXY_TARGET: api, NEXT_TELEMETRY_DISABLED: "1" } });
    children.push(child); await child.ready(app + "/login", "Ready in"); return child;
  }
  let back = await backend(), front = await frontend(baseline);
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync) });
  const db = new Client({ connectionString: database }); await db.connect();
  try {
    const context = await browser.newContext(), first = await context.newPage(), second = await context.newPage();
    await context.addInitScript(() => {
      (window as any).upgradeViolations = [];
      document.addEventListener("securitypolicyviolation", e => (window as any).upgradeViolations.push({ directive: e.effectiveDirective, disposition: e.disposition }));
    });
    async function post(path: string, data: any) { const response = await context.request.post(app + path, { headers: { Origin: app }, data }); assert.equal(response.status(), 200, path); return response.json(); }
    await post("/api/auth/signup", { name: "CSP upgrade fixture", email: "csp-upgrade@example.test", password });
    const { doc } = await post("/api/docs", { title: "CSP upgrade draft", category: "doc", workspace: "" });
    async function open(page: Page) {
      await page.goto(app + "/app"); const consent = page.getByRole("button", { name: /I Accept/ }); if (await consent.isVisible()) await consent.click();
      await page.getByRole("heading", { name: doc.title, exact: true }).click(); await page.locator(".tiptap").waitFor();
    }
    for (const page of [first, second]) { await open(page); await page.getByTitle("Synced", { exact: true }).waitFor(); }
    await expect.poll(() => first.evaluate(async () => !!navigator.serviceWorker.controller && await caches.has("coherence-shell-v5")), { timeout: 30000 }).toBe(true);
    const beforeNames = await first.evaluate(async () => (await indexedDB.databases()).map(database => database.name));
    await context.setOffline(true);
    await append(first, " CSPUpgradeFirstUnsyncedMarker "); await append(second, " CSPUpgradeSecondUnsyncedMarker "); await pause(500);
    await back.stop(); await front.stop(); front = await frontend(candidate); await context.setOffline(false);
    await first.evaluate(async () => { const registration = await navigator.serviceWorker.getRegistration(); await registration!.update(); }).catch(error => { if (!String(error).includes("Execution context was destroyed")) throw error; });
    async function current(page: Page) {
      try { return await page.evaluate(async () => !!navigator.serviceWorker.controller && await caches.has("coherence-shell-v6") && !await caches.has("coherence-shell-v5")); }
      catch (error) { if (String(error).includes("Execution context was destroyed")) return false; throw error; }
    }
    for (const page of [first, second]) await expect.poll(() => current(page), { timeout: 30000 }).toBe(true);
    for (const page of [first, second]) { await page.getByRole("heading", { name: doc.title, exact: true }).click(); await expect(page.locator(".tiptap")).toContainText("CSPUpgradeFirstUnsyncedMarker"); await expect(page.locator(".tiptap")).toContainText("CSPUpgradeSecondUnsyncedMarker"); }
    evidence.checks.push("Real v5-to-v6 installation/activation retires v5, claims both open tabs and preserves both unsynchronized draft markers");
    const policy = (await fetch(app + "/app")).headers.get("content-security-policy");
    evidence.cachedShell = await first.evaluate(async () => {
      const shell = await (await caches.open("coherence-shell-v6")).match("/app");
      return { csp: shell!.headers.get("content-security-policy"), reportOnly: shell!.headers.get("content-security-policy-report-only"), publicShellMarker: shell!.headers.get("x-coherence-public-shell"), policyMarker: shell!.headers.get("x-coherence-csp"), status: shell!.status };
    });
    assert.equal(evidence.cachedShell.csp, policy); assert.equal(evidence.cachedShell.reportOnly, null); assert.equal(evidence.cachedShell.publicShellMarker, "1"); assert.equal(evidence.cachedShell.policyMarker, "2");
    await first.evaluate(() => document.fonts.ready); await context.setOffline(true); await first.close();
    const cold = await context.newPage(), cdp = await context.newCDPSession(cold); await cdp.send("Network.enable"); await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await open(cold); for (const marker of ["CSPUpgradeFirstUnsyncedMarker", "CSPUpgradeSecondUnsyncedMarker"]) await expect(cold.locator(".tiptap")).toContainText(marker);
    await cold.evaluate(() => document.fonts.ready);
    const stored = await cold.evaluate(async () => {
      const names = (await indexedDB.databases()).map(database => database.name), paths: string[] = [];
      for (const key of await caches.keys()) for (const request of await (await caches.open(key)).keys()) paths.push(new URL(request.url).pathname);
      return { names, paths, fontsLoaded: [...document.fonts].filter(font => font.status === "loaded").length, violations: (window as any).upgradeViolations };
    });
    assert.ok(beforeNames.every(name => stored.names.includes(name))); assert.ok(stored.fontsLoaded >= 2); assert.ok(stored.paths.every(path => !/^\/api(?:\/|$)/i.test(path))); assert.deepEqual(stored.violations, []);
    evidence.coldOffline = { databaseCountBefore: beforeNames.length, databaseCountAfter: stored.names.length, fontsLoaded: stored.fontsLoaded, privateApiCacheEntries: 0, violations: stored.violations };
    evidence.checks.push("Cold reload with HTTP cache disabled retains drafts, executes the matching shell, loads local fonts and contains no private API cache entries");
    // Model a lost/expired browser credential without deleting account storage.
    await context.clearCookies(); await context.setOffline(false); back = await backend();
    await cold.goto(app + "/login"); await cold.getByLabel("Work Email (required)", { exact: true }).fill("csp-upgrade@example.test");
    await cold.getByLabel("Password (required)", { exact: true }).fill(password); await cold.getByRole("button", { name: "Sign In to Workspace", exact: true }).click();
    await cold.waitForURL(app + "/app"); await open(cold); await cold.getByTitle("Synced", { exact: true }).waitFor({ timeout: 30000 });
    await expect.poll(async () => {
      const { rows: [row] } = await db.query("SELECT document_state,content_text FROM documents WHERE id=$1", [doc.id]);
      if (!row?.document_state) return false;
      const state = new Y.Doc(); try { Y.applyUpdate(state, row.document_state); const decoded = state.getXmlFragment("default").toString(); return ["CSPUpgradeFirstUnsyncedMarker", "CSPUpgradeSecondUnsyncedMarker"].every(marker => decoded.includes(marker) && row.content_text.includes(marker)); } finally { state.destroy(); }
    }, { timeout: 30000 }).toBe(true);
    evidence.checks.push("Native same-account sign-in after credential loss reconnects and independently decodes both markers from PostgreSQL Yjs state and searchable preview");
    await cold.goto(app + "/profile");
    const signedOut = cold.waitForResponse(response => new URL(response.url()).pathname === "/api/auth/logout" && response.status() === 200);
    await cold.getByRole("button", { name: "Sign out", exact: true }).click(); await signedOut;
    const response = await context.request.post(app + "/api/auth/signup", { headers: { Origin: app }, data: { name: "Other CSP account", email: "other-csp@example.test", password } }); assert.equal(response.status(), 200);
    await cold.setViewportSize({ width: 390, height: 900 }); await cold.goto(app + "/app"); await expect(cold.getByRole("button", { name: "Open workspace navigation", exact: true })).toBeVisible();
    assert.equal(await cold.getByRole("heading", { name: doc.title, exact: true }).count(), 0);
    const denied = await context.request.get(app + "/api/docs/" + doc.id); assert.ok([403, 404].includes(denied.status()));
    assert.equal(await cold.evaluate(async () => caches.has("coherence-shell-v6")), true);
    evidence.checks.push("Account switching in the same browser storage retains the public shell and denies the original account document in both UI and API");
    await context.close(); evidence.browser = browser.version();
    console.log("PASS real CSP worker upgrade, two-tab cold recovery and PostgreSQL persistence");
    writeFileSync(resolve(output, "evidence.json"), JSON.stringify(evidence, null, 2));
  } finally { await browser.close(); await db.end(); }
}
void main().catch(error => { evidence.failure = redact(String(error), [password, secret]); writeFileSync(resolve(output, "failure.json"), JSON.stringify(evidence, null, 2)); console.error(evidence.failure); process.exitCode = 1; }).finally(async () => { for (const child of children.reverse()) await child.stop(); });
