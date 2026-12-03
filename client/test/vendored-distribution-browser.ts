/** Checks the local Chromium control transport and inventories the built Office bundle. */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

async function main() {
  const build = resolve(process.env.VENDORED_BUILD_DIR ?? ".next");
  assert.ok(existsSync(resolve(build, "BUILD_ID")), "A production build is required");
  const chunks = resolve(build, "static/chunks");
  const js = readdirSync(chunks).filter(file => file.endsWith(".js"));
  const officeChunks = js.filter(file => {
    const source = readFileSync(resolve(chunks, file), "utf8");
    return source.includes("Namespace must be array-like") && source.includes("conditionalFormatting");
  });
  assert.ok(officeChunks.length > 0, "Expected ExcelJS browser distribution in the production chunks");

  const executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find(existsSync);
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage();
    await page.goto("chrome://version");
    const commandLine = await page.locator("#command_line").innerText();
    assert.match(commandLine, /(?:^|\s)--remote-debugging-pipe(?:\s|$)/);
    assert.doesNotMatch(commandLine, /(?:^|\s)--remote-debugging-(?:port|address)(?:[=\s]|$)/);
    await page.goto("about:blank");
    await page.setContent("<title>Local browser transport check</title>");
    assert.equal(await page.title(), "Local browser transport check");
    console.log(JSON.stringify({ officeChunks, chromium: browser.version(), browserControl: "pipe", remoteDebuggingPort: false }));
  } finally {
    await browser.close();
  }
}

void main().catch(error => { console.error(String(error)); process.exitCode = 1; });
