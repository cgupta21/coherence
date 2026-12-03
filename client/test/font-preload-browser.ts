/** Local Chromium profiling of current fonts with both preloads or Inter only. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { TestProcess, portAvailable } from "./process-support";

async function main() {
  const origin = "http://localhost:4650";
  const out = resolve(process.env.PERF_OUTPUT || "../.cache/phase04d/font-preload");
  mkdirSync(out, { recursive: true });
  await portAvailable(4650);
  const front = new TestProcess("Font benchmark frontend", process.execPath,
    ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "4650"],
    { cwd: process.cwd(), env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
  try {
    await front.ready(origin + "/login", "Ready in");
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH ||
      ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync) });
    try {
      const samples = [];
      for (let run = 0; run < 5; run++) {
        for (const mode of run % 2 ? ["inter-only", "both"] : ["both", "inter-only"]) {
          const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
          try {
            const page = await context.newPage();
            const cdp = await context.newCDPSession(page);
            await cdp.send("Network.enable");
            await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 200_000, uploadThroughput: 93_750, connectionType: "cellular3g" });
            let removed = 0;
            await page.route(origin + "/", async route => {
              const response = await route.fetch(), headers = response.headers();
              let html = await response.text();
              if (mode === "inter-only") {
                html = html.replace(/<link\b[^>]*>/gi, tag => {
                  if (/rel="preload"/i.test(tag) && /Sora[^" ]*\.woff2/i.test(tag)) { removed++; return ""; }
                  return tag;
                });
                if (headers.link) {
                  headers.link = headers.link.split(/,\s*(?=<)/).filter(link => {
                    if (/Sora[^>]*\.woff2/i.test(link) && /\brel=preload\b/i.test(link)) { removed++; return false; }
                    return true;
                  }).join(", ");
                }
              }
              await route.fulfill({ response, headers, body: html });
            });
            await page.addInitScript(() => {
              const metrics = { lcp: 0, cls: 0 };
              Object.assign(window, { fontPerfMetrics: metrics });
              new PerformanceObserver(list => { for (const entry of list.getEntries()) metrics.lcp = entry.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
              new PerformanceObserver(list => { for (const entry of list.getEntries()) { const shift = entry as PerformanceEntry & { hadRecentInput: boolean; value: number }; if (!shift.hadRecentInput) metrics.cls += shift.value; } }).observe({ type: "layout-shift", buffered: true });
            });
            await page.goto(origin + "/");
            const cold = await page.evaluate(async () => {
              await document.fonts.ready;
              const fontsReadyMs = performance.now();
              await new Promise(resolve => setTimeout(resolve, 300));
              const fonts = performance.getEntriesByType("resource").filter(entry => /\.woff2$/.test(entry.name)) as PerformanceResourceTiming[];
              const state = window as Window & { fontPerfMetrics?: { lcp: number; cls: number } };
              return { fontsReadyMs, fontTransferBytes: fonts.reduce((sum, font) => sum + font.transferSize, 0), fontResponses: fonts.map(font => ({ transferBytes: font.transferSize, encodedBytes: font.encodedBodySize, endMs: font.responseEnd })), fcpMs: performance.getEntriesByName("first-contentful-paint")[0]?.startTime, ...state.fontPerfMetrics };
            });
            if (mode === "inter-only") assert.ok(removed > 0, "The fixture must remove a Sora preload hint");
            else assert.equal(removed, 0);
            assert.equal(cold.fontResponses.length, 2, "Both font faces are used by the landing page");
            // A separate un-intercepted page measures normal warm caching below.
            samples.push({ run: run + 1, mode, removed, cold });
          } finally { await context.close(); }
        }
      }
      const warmContext = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
      const warmPage = await warmContext.newPage();
      await warmPage.goto(origin + "/"); await warmPage.evaluate(() => document.fonts.ready);
      await warmPage.reload();
      const warm = await warmPage.evaluate(async () => {
        await document.fonts.ready;
        const entries = performance.getEntriesByType("resource").filter(entry => /\.woff2$/.test(entry.name)) as PerformanceResourceTiming[];
        return { fontsReadyMs: performance.now(), fontTransferBytes: entries.reduce((total, entry) => total + entry.transferSize, 0), fontRequests: entries.length };
      });
      await warmContext.close();
      writeFileSync(resolve(out, "evidence.json"), JSON.stringify({ browser: browser.version(), latencyMs: 150, downloadBytesPerSecond: 200000, uploadBytesPerSecond: 93750, viewport: [390, 844], samples, warm }, null, 2));
      console.log("PASS five paired cold font preload comparisons and warm reload");
    } finally { await browser.close(); }
  } finally { await front.stop(); }
}

void main().catch(error => { console.error(String(error)); process.exitCode = 1; });
