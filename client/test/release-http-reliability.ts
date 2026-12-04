/** Production Next rewrite qualification against one disposable PostgreSQL database. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { expect, firefox, webkit } from "@playwright/test";
import { TestProcess, portAvailable } from "./process-support";

const app = "http://localhost:4650", api = "http://localhost:4651";
const database = new URL(process.env.RELEASE_TEST_DATABASE_URL || "");
assert.equal(database.protocol, "postgresql:");
assert.equal(database.hostname, "127.0.0.1");
assert.match(database.pathname, /^\/coherence_phase05_[a-z0-9_]+$/);
const output = resolve(process.env.RELEASE_TEST_OUTPUT || "../.cache/phase05/http");
const backendDir = resolve(process.env.RELEASE_TEST_SERVER_DIR || "../server");
const secret = randomBytes(32).toString("hex"), password = randomBytes(24).toString("hex");
const children: TestProcess[] = [];
let cookie = "";
let sequence = 0;
let secureCookieIssued = false;

function backend(epoch: number) {
  const processFixture = new TestProcess(`Release backend ${epoch}`, "bun", ["--no-env-file", "src/index.ts"], {
    cwd: backendDir,
    env: { ...process.env, NODE_ENV: "production", DATABASE_URL: database.toString(), TEST_DATABASE_URL: "", PG_SESSION_URL: "", PGSSL: "false", RENDER_SERVICE_ID: "", SINGLE_INSTANCE_LOCK: "true", JWT_SECRET: secret, CLIENT_ORIGIN: app, PORT: "4651" },
  }, [secret, password]);
  children.push(processFixture);
  return processFixture;
}

async function post(route: string, body: object) {
  const response = await fetch(app + route, { method: "POST", headers: { Origin: app, "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  assert.equal(response.status, 200, route);
  const sessionHeader = response.headers.getSetCookie()[0];
  if (sessionHeader) {
    cookie = sessionHeader.split(";")[0];
    secureCookieIssued = /(?:^|;\s*)Secure(?:;|$)/i.test(sessionHeader);
  }
  return response.json();
}

async function observe(origin: string, route: string, category: string, epoch: number, stage: string) {
  const request = `phase05-${++sequence}`, start = performance.now();
  try {
    const response = await fetch(origin + route, { headers: { Cookie: cookie, Origin: app, "X-Request-Id": request }, signal: AbortSignal.timeout(10000) });
    const contentType = response.headers.get("content-type")?.split(";")[0] || null;
    const payload = contentType === "application/json" ? await response.json() : await response.text();
    const key = category === "activity" ? "activity" : category === "collaborators" ? "collaborators" : category;
    return { request, category, stage, epoch, transport: origin === app ? "rewrite" : "direct", status: response.status, contentType, expectedPayload: !!payload && Array.isArray(payload[key]), elapsedMs: performance.now() - start };
  } catch (error) {
    return { request, category, stage, epoch, transport: origin === app ? "rewrite" : "direct", status: null, errorType: error instanceof Error ? error.name : "unknown", expectedPayload: false, elapsedMs: performance.now() - start };
  }
}

async function main() {
  await portAvailable(4650); await portAvailable(4651); await mkdir(output, { recursive: true });
  const records: Awaited<ReturnType<typeof observe>>[] = [];
  const engines: { engine: string; version?: string; result: "passed" | "limited" | "unavailable" | "failed"; reason?: string; loginStatus?: number; sessionStatus?: number; sessionCookieStored?: boolean; sessionCookieSecure?: boolean; sessionCookieSent?: boolean; diagnostics?: unknown }[] = [];
  try {
    let back = backend(1);
    await back.ready(api + "/health", "Coherence server listening");
    const front = new TestProcess("Release production frontend", process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "4650"], {
      cwd: process.cwd(), env: { ...process.env, API_PROXY_TARGET: api, NEXT_TELEMETRY_DISABLED: "1" },
    });
    children.push(front);
    await front.ready(app + "/login", "Ready in");
    const shell = await fetch(app + "/login");
    assert.match(shell.headers.get("content-security-policy") || "", /script-src 'self' 'sha256-/);
    await post("/api/auth/signup", { name: "Release fixture", email: "release-http@example.test", password });
    assert.match(cookie, /^coherence_token=/);
    assert.equal(secureCookieIssued, true, "Signup must issue a Secure session cookie");
    const { doc } = await post("/api/docs", { title: "Release HTTP fixture", category: "doc", workspace: "" });
    const routes = [["docs", "/api/docs"], ["workspaces", "/api/workspaces"], ["activity", `/api/docs/${doc.id}/activity`], ["collaborators", `/api/docs/${doc.id}/collaborators`]];
    async function waves(epoch: number, count: number) {
      for (let i = 0; i < count; i++) {
        records.push(...await Promise.all([app, api].flatMap(origin => routes.map(([name, route]) => observe(origin, route, name, epoch, "ready")))));
      }
    }
    await waves(1, 32);
    await back.stop();
    records.push(...await Promise.all([app, api].flatMap(origin => routes.map(([name, route]) => observe(origin, route, name, 1, "backend-offline")))));
    back = backend(2);
    await back.ready(api + "/health", "Coherence server listening");
    await waves(2, 32);
    const steady = records.filter(row => row.stage === "ready");
    assert.equal(steady.length, 512);
    assert.deepEqual(steady.filter(row => row.status !== 200 || !row.expectedPayload), []);
    const down = records.filter(row => row.stage === "backend-offline");
    assert.ok(down.every(row => row.status === null || row.status >= 500));
    console.log(`PASS ${steady.length} ready requests and ${down.length} deliberate downtime observations`);
    for (const engine of [firefox, webkit]) {
      if (!existsSync(engine.executablePath())) { engines.push({ engine: engine.name(), result: "unavailable", reason: "Matching Playwright executable is not installed" }); continue; }
      let browser;
      const diagnostics = { errors: [] as string[], responses: [] as { path: string; status: number }[], failed: [] as string[], violations: [] as string[] };
      try {
        browser = await engine.launch();
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        page.on("pageerror", error => diagnostics.errors.push(error.name + ": " + error.message.split("\n")[0].slice(0, 180)));
        page.on("response", item => diagnostics.responses.push({ path: new URL(item.url()).pathname, status: item.status() }));
        page.on("requestfailed", item => diagnostics.failed.push(new URL(item.url()).pathname));
        await page.exposeBinding("recordReleaseCsp", (_, directive: string) => diagnostics.violations.push(directive));
        await page.addInitScript(() => {
          const trace = window as Window & { recordReleaseCsp?: (directive: string) => void };
          document.addEventListener("securitypolicyviolation", event => trace.recordReleaseCsp?.(event.effectiveDirective));
        });
        const response = await page.goto(`${app}/login`);
        assert.equal(response?.status(), 200);
        // An SSR input can be visible before React attaches the controlled form.
        const toggle = page.getByRole("button", { name: "Show password", exact: true });
        await expect.poll(async () => {
          if (await toggle.isVisible()) await toggle.click();
          return page.getByRole("button", { name: "Hide password", exact: true }).isVisible();
        }, { timeout: 5000 }).toBe(true);
        await page.getByRole("button", { name: "Hide password", exact: true }).click();
        const field = page.getByLabel("Work Email (required)", { exact: true });
        await field.fill("release-http@example.test");
        await page.getByLabel("Password (required)", { exact: true }).fill(password);
        let loginSeen = false;
        const loginResponse = page.waitForResponse(item => {
          const isLogin = new URL(item.url()).pathname === "/api/auth/login" && item.request().method() === "POST";
          if (isLogin) loginSeen = true;
          return isLogin;
        });
        const sessionResponse = page.waitForResponse(item => loginSeen && new URL(item.url()).pathname === "/api/me");
        await page.getByRole("button", { name: "Sign In to Workspace", exact: true }).click();
        const login = await loginResponse;
        const loginStatus = login.status();
        assert.equal(loginStatus, 200, "Backend login response");
        const session = await sessionResponse;
        const sessionStatus = session.status();
        const storedCookie = (await page.context().cookies(app)).find(item => item.name === "coherence_token");
        const sessionCookieStored = Boolean(storedCookie);
        const sessionCookieSecure = storedCookie?.secure;
        const sessionCookieSent = /(?:^|;\s*)coherence_token=/.test((await session.request().allHeaders()).cookie || "");
        const observation = { engine: engine.name(), version: browser.version(), loginStatus, sessionStatus, sessionCookieStored, sessionCookieSecure, sessionCookieSent };
        if (engine === webkit && sessionStatus === 401 && !sessionCookieSent) {
          assert.deepEqual(diagnostics.errors, []);
          assert.deepEqual(diagnostics.violations, []);
          engines.push({ ...observation, result: "limited", reason: "The loopback HTTP session request returned 401 and reported no session cookie. Verify cookies and workspace access over hosted HTTPS." });
          continue;
        }
        assert.equal(sessionStatus, 200, "Post-login session confirmation");
        await page.waitForURL(`${app}/app`);
        await page.getByRole("heading", { name: "Release HTTP fixture", exact: true }).waitFor();
        await page.evaluate(async () => { await document.fonts.ready; });
        assert.deepEqual(diagnostics.errors, []);
        assert.deepEqual(diagnostics.violations, []);
        engines.push({ ...observation, result: "passed" });
      } catch (error) {
        engines.push({ engine: engine.name(), version: browser?.version(), result: "failed", reason: error instanceof Error ? error.name : "unknown", diagnostics });
        throw error;
      } finally { await browser?.close(); }
    }
  } finally {
    for (const child of children.reverse()) await child.stop();
    await writeFile(resolve(output, "evidence.json"), JSON.stringify({ records, engines, processes: children.map(child => ({ name: child.name, expectedExit: child.expectedExit, exit: child.exit, resetLines: child.stderr.split("\n").filter(line => line.includes("ECONNRESET")).length, refuseLines: child.stderr.split("\n").filter(line => line.includes("ECONNREFUSED")).length })) }, null, 2));
  }
}

void main().catch(error => { console.error(String(error).replaceAll(secret, "[redacted]").replaceAll(password, "[redacted]")); process.exitCode = 1; });
