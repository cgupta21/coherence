import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";
import { RichFixtureAuthority, type Fence } from "../sc04/authority";
import { serveRichFixtureAuthority } from "../sc04/authority-fixture";

const fence = ({ generation, revision, digest }: Fence) => ({ generation, revision, digest });

test("a synthetic Quick Note can explicitly refresh a restored generation and continue editing", async t => {
  const bundle = await promisify(execFile)("bun", [
    "build", "test/prototypes/sc04/authority-browser.ts", "--target=browser",
    "--banner=var process={env:{NODE_ENV:'production',NEXT_PUBLIC_API_URL:'',NEXT_PUBLIC_WS_URL:''}};",
  ], { encoding: "buffer", maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  const directory = mkdtempSync(join(tmpdir(), "coherence-sc04e-ui-"));
  const authority = new RichFixtureAuthority(join(directory, "history.sqlite"), {
    category: "note", writers: ["writer"],
    slices: { root: [{ id: "original", type: "paragraph", slices: [{ source: "a", start: null, end: null }] }],
      content: { a: "Saved" } },
  });
  const server = await serveRichFixtureAuthority(authority, "synthetic-owner", new Map([["synthetic-writer", "writer"]]), bundle.stdout);
  const executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find(existsSync);
  t.after(async () => {
    await server.close();
    authority.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    rmSync(directory, { recursive: true, force: true });
  });
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.addInitScript(() => {
    Object.assign(window, { sc04bAuthority: {
      category: "note", writer: "writer", capability: "synthetic-writer", fixture: "SC04B-SC04E-history",
    } });
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("websocket", () => errors.push("Unexpected raw sync socket"));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(server.url + "/app");
  await expect(page.getByRole("status")).toHaveText("Synced");
  const snapshot = authority.captureSnapshot(fence(authority.view("writer")), "Saved checkpoint");
  const enter = async (text: string) => {
    await page.locator(".tiptap p").click();
    await page.keyboard.press("End");
    const [response] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/submit"), { timeout: 6000 }),
      page.keyboard.insertText(text),
    ]);
    assert.ok(response.ok(), await response.text());
    await expect(page.getByRole("status")).toHaveText("Synced");
  };
  await enter(" later");
  await expect(page.locator(".tiptap")).toHaveText("Saved later");
  const edited = authority.view("writer");
  authority.acknowledge("writer", fence(edited), 0, edited.revision);
  const response = await fetch(server.url + "/snapshots/restore", { method: "POST",
    headers: { Authorization: "Bearer synthetic-owner", "Content-Type": "application/json" },
    body: JSON.stringify({ id: snapshot.id, base: fence(edited) }),
  });
  assert.ok(response.ok, await response.text());
  await expect(page.locator(".tiptap")).toHaveText("Saved later");
  const attached = page.waitForResponse(response => response.url().endsWith("/attach"));
  await page.getByRole("button", { name: "Refresh checkpoint" }).click();
  assert.ok((await attached).ok());
  await expect(page.getByRole("status")).toHaveText("Synced");
  await expect(page.locator(".tiptap")).toHaveText("Saved");
  await enter("!");
  await page.reload();
  await expect(page.getByRole("status")).toHaveText("Synced");
  await expect(page.locator(".tiptap")).toHaveText("Saved!");
  assert.equal(authority.projectedDocument("writer").summary.text, "Saved!");
  assert.deepEqual(errors, []);
});
