import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, expect, type BrowserContext } from "@playwright/test";
import { TestProcess, portAvailable } from "./process-support";

// Run against an isolated, enforcing Next production build. No credentials or backend.
async function check() {
  const directory = resolve(process.env.SC06D2_CLIENT_DIR || ".");
  const proof = JSON.parse(readFileSync(join(directory, "security/.generated/csp-verification.json"), "utf8"));
  assert.equal(proof.state, "verified");
  assert.equal(proof.mode, "enforce");
  const port = 24786, url = "http://127.0.0.1:" + port + "/login";
  await portAvailable(port);
  const profile = mkdtempSync(join(tmpdir(), "coherence-sc06d2-shell-"));
  const front = new TestProcess("packaged Next", process.execPath,
    ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: directory, env: { ...process.env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" } });
  let context: BrowserContext | undefined;
  try {
    await front.ready(url, "Ready in", 30000);
    context = await chromium.launchPersistentContext(profile, { headless: true });
    const warm = await context.newPage();
    await warm.goto(url);
    await warm.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith("/sw.js"));
    const warmCdp = await context.newCDPSession(warm);
    await warmCdp.send("Network.enable");
    await warmCdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await warm.reload();
    await warm.getByRole("button", { name: "Show password" }).click();
    await expect(warm.locator("#login-password")).toHaveAttribute("type", "text");
    const required = await warm.evaluate(() => Array.from(document.scripts)
      .filter(script => script.src && !script.noModule).map(script => script.src));
    assert.ok(required.length);
    await expect.poll(() => warm.evaluate(async scripts => {
      const missing = await Promise.all(scripts.map(async path => await caches.match(path) ? null : new URL(path).pathname));
      return missing.filter(Boolean);
    }, required)).toEqual([]);
    await context.close();
    context = undefined;
    await front.stop();

    context = await chromium.launchPersistentContext(profile, { headless: true, offline: true });
    const cold = await context.newPage();
    const cdp = await context.newCDPSession(cold);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    const response = await cold.goto(url);
    assert.equal(response?.status(), 200);
    assert.ok(response.fromServiceWorker());
    assert.equal((await response.allHeaders())["content-security-policy"], proof.headers.csp);
    await cold.getByRole("button", { name: "Show password" }).click();
    await expect(cold.locator("#login-password")).toHaveAttribute("type", "text");
    const paths = await cold.evaluate(async () => (await Promise.all((await caches.keys()).map(async name =>
      (await (await caches.open(name)).keys()).map(key => new URL(key.url).pathname)))).flat());
    assert.ok(paths.includes("/login") && paths.includes("/app"));
    assert.ok(paths.every(path => !/^\/api(?:\/|$)/i.test(path)));
    console.log("PASS cold public login from installed service worker with origin stopped and HTTP cache disabled",
      { buildId: proof.buildId, cachedEntries: paths.length, privateApiEntries: 0 });
  } finally {
    try { await context?.close(); } finally {
      await front.stop();
      assert.equal(dirname(profile), resolve(tmpdir()));
      rmSync(profile, { recursive: true, force: true });
    }
  }
}
void check().catch(error => { console.error(error); process.exitCode = 1; });
