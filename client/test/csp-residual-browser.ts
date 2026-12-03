/* eslint-disable @typescript-eslint/no-explicit-any */
/** Anonymous route inventory, report-only inline evaluation and real production controls. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { get } from "node:http";
import { chromium, expect } from "@playwright/test";
import { TestProcess, portAvailable, redact } from "./process-support";
import { inventoryBuild, inventoryHtml, sha256 } from "./csp-inventory";
import { negativePolicies } from "./csp-negative-browser";

const app = "http://localhost:4650", api = "http://localhost:4651";
const mode = process.env.CSP_TEST_MODE || "final", directory = resolve(process.env.CSP_TEST_CLIENT_DIR || ".");
const output = resolve(process.env.CSP_TEST_OUTPUT!), database = process.env.CSP_TEST_DATABASE_URL || "";
const target = new URL(database);
assert.equal(target.hostname, "127.0.0.1"); assert.match(target.pathname, /^\/coherence_phase03b1_/);
assert.ok(["baseline", "candidate", "hash-report", "final"].includes(mode));
const password = randomBytes(20).toString("hex"), secret = randomBytes(32).toString("hex");
const children: TestProcess[] = [], evidence: any = { mode, violations: [], captures: [], responseInventories: [], errors: [] };
mkdirSync(output, { recursive: true });

async function main() {
  await portAvailable(4650); await portAvailable(4651);
  const backend = new TestProcess("CSP backend", "bun", ["--no-env-file", "src/index.ts"], { cwd: resolve("../server"), env: { ...process.env, NODE_ENV: "development", DATABASE_URL: database, TEST_DATABASE_URL: "", PG_SESSION_URL: "", JWT_SECRET: secret, PORT: "4651", CLIENT_ORIGIN: app, AUTH_RATE_LIMIT_MAX: "1000" } }, [password, secret]);
  children.push(backend); await backend.ready(api + "/health", "Coherence server listening");
  const frontendStart = performance.now();
  const front = new TestProcess("CSP frontend", process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "4650"], { cwd: directory, env: { ...process.env, API_PROXY_TARGET: api, NEXT_TELEMETRY_DISABLED: "1" } }, [password, secret]);
  children.push(front); await front.ready(app + "/login", "Ready in");
  evidence.frontendReadyMs = performance.now() - frontendStart;
  evidence.rawHeaderCounts = await new Promise((done, reject) => get(app + "/login", response => {
    const names = response.rawHeaders.filter((_, index) => index % 2 === 0).map(name => name.toLowerCase());
    response.resume(); response.on("end", () => done({ enforcing: names.filter(name => name === "content-security-policy").length, reporting: names.filter(name => name === "content-security-policy-report-only").length }));
  }).on("error", reject));
  assert.equal(evidence.rawHeaderCounts.enforcing, 1);
  const build = inventoryBuild(resolve(directory, ".next")); evidence.build = build;
  const browserStart = performance.now();
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync) });
  evidence.browserLaunchMs = performance.now() - browserStart;
  try {
    evidence.browser = browser.version();
    // Candidate headers are observed from the real build. Diagnostic HTML is never an offline shell.
    const context = await browser.newContext({ serviceWorkers: "block", reducedMotion: "reduce" });
    await context.exposeBinding("recordCspEvent", (_, event) => evidence.violations.push(event));
    await context.addInitScript(() => document.addEventListener("securitypolicyviolation", e => {
      const category = e.blockedURI.startsWith("http") ? (new URL(e.blockedURI).origin === location.origin ? "same-origin resource" : "external resource") : e.blockedURI;
      void (window as any).recordCspEvent({ route: location.pathname, directive: e.effectiveDirective, category, disposition: e.disposition, legitimate: !location.search.includes("csp-rollout-probe") });
    }));
    const page = await context.newPage();
    page.on("pageerror", error => evidence.errors.push(redact(error.message, [password, secret])));
    async function capture(name: string) {
      await page.evaluate(() => document.fonts.ready);
      const snapshot = await page.evaluate(() => { const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined; return { styles: [...document.querySelectorAll("style")].map(style => ({ text: style.textContent || "", rules: [...(style.sheet?.cssRules || [])].map(rule => rule.cssText).join("\n") })), styleAttributes: document.querySelectorAll("[style]").length, scripts: document.querySelectorAll("script:not([src])").length, bodyFont: getComputedStyle(document.body).fontFamily, navigationEntries: performance.getEntriesByType("navigation").length, navigationTiming: navigation ? { responseEnd: navigation.responseEnd, domInteractive: navigation.domInteractive, loadEventEnd: navigation.loadEventEnd, transferSize: navigation.transferSize, decodedBodySize: navigation.decodedBodySize } : null }; });
      evidence.captures.push({ name, ...snapshot, styles: snapshot.styles.map(style => ({ textHash: sha256(style.text), textBytes: Buffer.byteLength(style.text), cssomHash: sha256(style.rules), cssomBytes: Buffer.byteLength(style.rules) })) });
    }
    const routes = new Set(["/", "/login", "/signup", "/profile", "/app", "/privacy-policy", "/terms-of-service", "/cookie-policy", "/_not-found", "/_global-error", "/missing-csp-fixture", ...build.routes.map(route => route.route)]);
    for (const route of routes) {
      const samples = [];
      for (let i = 0; i < 2; i++) {
        const response = await fetch(app + route, { headers: { Cookie: "" } });
        const html = await response.text();
        samples.push({ status: response.status, inventory: inventoryHtml(html) });
        if (i === 0) evidence.responseInventories.push({ route, status: response.status, csp: response.headers.get("content-security-policy"), reportOnly: response.headers.get("content-security-policy-report-only"), publicShell: response.headers.get("x-coherence-public-shell"), cspBytes: Buffer.byteLength(response.headers.get("content-security-policy") || ""), textualResponseHeaderBytes: [...response.headers].reduce((sum, [name, value]) => sum + Buffer.byteLength(name + ": " + value + "\r\n"), 0), ...inventoryHtml(html) });
      }
      const record = evidence.responseInventories.at(-1); record.deterministicAcrossTwoRequests = JSON.stringify(samples[0]) === JSON.stringify(samples[1]);
      await page.goto(app + route); await page.waitForTimeout(150); await capture(route);
    }
    const header = evidence.responseInventories.find((entry: any) => entry.route === "/login");
    assert.ok(header.csp.includes("script-src-attr 'none'")); assert.ok(!header.csp.includes("unsafe-eval"));
    if (mode === "candidate") {
      assert.ok(header.reportOnly?.includes("style-src-elem 'self'")); assert.ok(header.reportOnly?.includes("style-src-attr 'none'"));
      assert.ok(!/script-src [^;]*unsafe-inline/.test(header.reportOnly));
    } else if (mode === "hash-report") { assert.ok(header.reportOnly?.includes("'sha256-")); assert.ok(!/script-src [^;]*unsafe-inline/.test(header.reportOnly)); }
    else assert.equal(header.reportOnly, null);
    // Test the public Link before authentication redirects /login to the workspace.
    await page.goto(app + "/login"); const before = await page.evaluate(() => performance.timeOrigin);
    await page.locator('a[href="/signup"]').first().click(); await page.waitForURL(app + "/signup");
    assert.equal(await page.evaluate(() => performance.timeOrigin), before); await capture("client-navigation-signup");
    async function post(path: string, data: any) { const response = await context.request.post(app + path, { headers: { Origin: app }, data }); assert.equal(response.status(), 200, path); return response.json(); }
    await post("/api/auth/signup", { name: "CSP fixture", email: "csp-" + randomBytes(5).toString("hex") + "@example.test", password });
    const docs = [];
    for (const category of ["doc", "note", "code", "sheet", "slides"]) docs.push((await post("/api/docs", { title: "CSP " + category, category, workspace: "" })).doc);
    for (const doc of docs) {
      await page.goto(app + "/app");
      const consent = page.getByRole("button", { name: /I Accept/ }); if (await consent.isVisible()) await consent.click();
      await page.getByRole("heading", { name: doc.title, exact: true }).click(); await page.getByTitle("Synced", { exact: true }).waitFor();
      if (["doc", "note"].includes(doc.category)) { await page.locator(".tiptap").click(); await page.keyboard.insertText("CSP harmless editor marker"); }
      if (doc.category === "code") { await page.locator(".cm-content").click(); await page.keyboard.insertText("// CSP harmless editor marker"); }
      if (doc.category === "sheet") { const bar = page.getByRole("textbox", { name: "Formula bar", exact: true }); await bar.fill("=1+2"); await bar.press("Enter"); }
      if (doc.category === "slides") { await page.getByRole("button", { name: "Add text box", exact: true }).click(); const text = page.getByRole("textbox", { name: "Edit text", exact: true }); await text.fill("CSP harmless editor marker"); await text.press("Escape"); }
      await page.getByTitle("Synced", { exact: true }).waitFor(); await capture(doc.category);
      if (["doc", "slides"].includes(doc.category)) {
        await page.evaluate(() => {
          const original = Node.prototype.appendChild, state = window as any;
          state.cspPrintCount = 0; state.restoreCspPrint = () => { Node.prototype.appendChild = original; };
          Node.prototype.appendChild = function <T extends Node>(child: T): T {
            const result = original.call(this, child) as T;
            if (child instanceof HTMLIFrameElement) {
              const onload = child.onload;
              child.onload = function (event) { if (child.contentWindow) child.contentWindow.print = () => { state.cspPrintCount++; }; onload?.call(child, event); };
            }
            return result;
          };
        });
        await page.getByTitle("Export", { exact: true }).click();
        await page.getByRole("menuitem", { name: doc.category === "doc" ? "PDF (print)" : "PDF (print slides)", exact: true }).click();
        await expect.poll(() => page.evaluate(() => (window as any).cspPrintCount)).toBe(1);
        await page.evaluate(() => (window as any).restoreCspPrint());
        await capture(doc.category + "-print-frame");
      }
    }
    await page.goto(app + "/profile");
    for (const theme of ["Light", "Dark"]) { const control = page.getByRole("button", { name: theme + " theme", exact: true }); await control.click(); await expect(control).toHaveAttribute("aria-pressed", "true"); await capture("theme-" + theme.toLowerCase()); }
    assert.deepEqual(evidence.errors, []);
    evidence.legitimateViolations = evidence.violations.slice();
    assert.equal(evidence.legitimateViolations.filter((event: any) => event.disposition === "enforce").length, 0);
    if (mode === "candidate") for (const directive of ["script-src-elem", "style-src-elem", "style-src-attr"]) assert.ok(evidence.legitimateViolations.some((event: any) => event.directive === directive && event.disposition === "report"), directive);
    else assert.deepEqual(evidence.legitimateViolations, []);
    if (mode === "hash-report") {
      const probe = await context.newPage();
      await probe.route("**/terms-of-service?csp-rollout-probe=1", async route => {
        const response = await route.fetch(); const html = await response.text();
        await route.fulfill({ response, body: html.replace("</head>", "<script>window.unauthorizedRolloutRan=true</script></head>") });
      });
      await probe.goto(app + "/terms-of-service?csp-rollout-probe=1"); await probe.waitForTimeout(300);
      assert.equal(await probe.evaluate(() => !!(window as any).unauthorizedRolloutRan), true);
      assert.ok(evidence.violations.some((event: any) => !event.legitimate && event.directive === "script-src-elem" && event.disposition === "report"));
      evidence.reportOnlyProbe = { unauthorizedScriptRanUnderBaseline: true, candidateReportedViolation: true };
      await probe.close();
    }
    await context.close();
    const probes = await browser.newContext({ serviceWorkers: "block" });
    evidence.negativeTests = await negativePolicies(probes, app, header.csp); await probes.close();
    console.log("PASS " + mode + " CSP routes, five editors, report-only inventory and negative fixtures");
  } finally { await browser.close(); }
  if (mode === "baseline" || mode === "final") {
    await front.stop();
    const development = new TestProcess("CSP development header", process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", "4650"], { cwd: directory, env: { ...process.env, API_PROXY_TARGET: api, NEXT_TELEMETRY_DISABLED: "1" } });
    children.push(development); await development.ready(app + "/login", "Ready in");
    const response = await fetch(app + "/login"); evidence.developmentCsp = response.headers.get("content-security-policy"); assert.ok(evidence.developmentCsp.includes("unsafe-eval"));
  }
  writeFileSync(resolve(output, "evidence.json"), JSON.stringify(evidence, null, 2));
}
void main().catch(error => { evidence.failure = redact(String(error), [password, secret]); writeFileSync(resolve(output, "failure.json"), JSON.stringify(evidence, null, 2)); console.error(evidence.failure); process.exitCode = 1; }).finally(async () => { for (const child of children.reverse()) await child.stop(); });
