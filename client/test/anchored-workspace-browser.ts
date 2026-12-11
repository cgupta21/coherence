import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, expect, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { app, timeout, anchor, sync, content, position, edge, signup, create, migrate, invite, openWorkspace, redactWorkspace, withWorkspace } from "./workspace-browser-fixture";

const marked = (page: Page, type: string) => anchor(page).evaluate((node, name) => {
  const { state } = (node as HTMLElement & { editor: Editor }).editor;
  const text: string[] = [];
  state.doc.descendants(child => {
    if (child.isText && child.marks.some(mark => mark.type.name === name)) text.push(child.text!);
  });
  return text.join("");
}, type);
async function main() {
  await withWorkspace(async () => {
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
      "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    ].find(existsSync) });
    try {
      const contexts = await Promise.all([0, 1, 2].map(() =>
        browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" })));
      const [owner, peer, viewer] = contexts;
      const [, editorEmail, viewerEmail] = await Promise.all([signup(owner, "Owner"), signup(peer, "Editor"), signup(viewer, "Viewer")]);
      const [a, b, c] = await Promise.all(contexts.map(context => context.newPage()));
      const errors: string[] = [], apiTraffic: string[] = [], browserLogs: string[] = [];
      const rooms: { path: string; doc: string | null }[][] = [[], [], []];
      [a, b, c].forEach((page, index) => {
        page.on("pageerror", error => errors.push(redactWorkspace(error.message)));
        page.on("console", event => {
          if (event.type() === "error" || event.type() === "warning") browserLogs.push(redactWorkspace(event.text()));
        });
        page.on("request", request => {
          const url = new URL(request.url());
          if (url.pathname === "/api/docs" && request.method() === "POST") apiTraffic.push(`started POST ${url.origin}${url.pathname}`);
        });
        page.on("response", response => {
          const url = new URL(response.url());
          if (url.pathname.startsWith("/api/")) apiTraffic.push(`${response.status()} ${response.request().method()} ${url.origin}${url.pathname}`);
        });
        page.on("requestfailed", request => {
          const url = new URL(request.url());
          if (url.pathname.startsWith("/api/")) apiTraffic.push(`${request.failure()?.errorText} ${request.method()} ${url.origin}${url.pathname}`);
        });
        page.on("websocket", socket => {
          const url = new URL(socket.url());
          rooms[index].push({ path: url.pathname, doc: url.searchParams.get("doc") });
        });
      });
      await openWorkspace(a);
      await expect(a.getByRole("heading", { name: "Welcome to Coherence", exact: true })).toBeVisible({ timeout });
      const documentId = await create(a, "Document", "Untitled Document").catch(error => {
        console.error({ errors, apiTraffic, browserLogs });
        throw error;
      });
      const body = a.locator(".tiptap");
      await expect(body).toBeEditable({ timeout });
      await body.focus();
      await a.keyboard.insertText("Legacy seed");
      await migrate(a).catch(async error => {
        console.error({ errors, apiTraffic, browserLogs, rooms, notices: await a.getByRole("status").allTextContents(), alerts: await a.getByRole("alert").allTextContents() });
        throw error;
      });
      await expect.poll(() => content(a)).toBe("Legacy seed");
      console.info("PASS regular Document creation and migration with enforcing CSP");
      await a.getByRole("textbox", { name: "Document title" }).fill("Integrated document");
      await a.getByRole("textbox", { name: "Document title" }).press("Enter");
      await expect.poll(async () => (await (await owner.request.get(app + "/api/docs/" + documentId)).json()).doc.title).toBe("Integrated document");
      await invite(a, editorEmail, "editor");
      await invite(a, viewerEmail, "viewer");
      for (const page of [b, c]) {
        await openWorkspace(page);
        await page.getByRole("heading", { name: "Integrated document", exact: true }).click();
        await expect.poll(() => content(page), { timeout }).toBe("Legacy seed");
      }
      await expect(anchor(b)).toBeEditable();
      await expect(anchor(c)).not.toBeEditable();
      await expect(anchor(c)).toHaveAttribute("contenteditable", "false");
      await anchor(c).click();
      await c.keyboard.insertText("Viewer cannot write");
      assert.equal(await content(c), "Legacy seed");
      await expect(c.getByRole("button", { name: "Migrate editor" })).toHaveCount(0);
      await expect(a.getByText("3 Active", { exact: true })).toBeVisible({ timeout });
      await b.bringToFront();
      await anchor(b).locator("p").click();
      await b.keyboard.press("Control+End");
      await b.keyboard.press("Shift+ArrowLeft");
      await expect.poll(() => position(b)).toEqual({ anchor: "Legacy seed".length + 1, head: "Legacy seed".length });
      await expect(a.locator('.coh-remote-caret[data-direction="backward"]')).toContainText("Editor", { timeout });
      await expect(a.locator(".coh-remote-selection")).toBeVisible();
      await b.getByRole("button", { name: "Bold (Ctrl+B)", exact: true }).click();
      await expect.poll(() => marked(a, "bold"), { timeout }).toBe("d");
      await b.getByRole("button", { name: "Italic (Ctrl+I)", exact: true }).click();
      await expect.poll(() => marked(c, "italic"), { timeout }).toBe("d");
      await sync(b);
      await b.getByRole("button", { name: "Undo (Ctrl+Z)", exact: true }).click();
      await expect(anchor(a).locator("em")).toHaveCount(0, { timeout });
      await expect.poll(() => marked(a, "bold")).toBe("d");
      await sync(b);
      await b.getByRole("button", { name: "Redo (Ctrl+Y)", exact: true }).click();
      await expect.poll(() => marked(c, "italic"), { timeout }).toBe("d");
      await sync(b);
      console.info("PASS editor and viewer sharing, live presence, directional selection and formatting");

      await peer.setOffline(true);
      await expect(b.getByTitle("Offline — changes saved locally")).toBeVisible({ timeout });
      await edge(b, "Home");
      await b.keyboard.insertText("OFFLINE ");
      await expect(anchor(b)).toContainText("OFFLINE");
      await expect(b.getByRole("button", { name: "Download draft", exact: true })).toBeVisible();
      assert.doesNotMatch(await content(a), /OFFLINE/);
      await edge(a, "End");
      await a.keyboard.insertText(" ONLINE");
      await sync(a);
      await peer.setOffline(false);
      for (const page of [a, b, c]) await expect.poll(() => content(page), { timeout }).toBe("OFFLINE Legacy seed ONLINE");
      await sync(a);
      console.info("PASS offline editing, draft access and reconnect convergence");

      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aAm0AAAAASUVORK5CYII=", "base64");
      await edge(a, "End");
      const [upload] = await Promise.all([
        a.waitForResponse(reply => new URL(reply.url()).pathname.endsWith("/media") && reply.request().method() === "POST", { timeout }),
        a.locator('input[type="file"]').setInputFiles({ name: "fixture.png", mimeType: "image/png", buffer: png }),
      ]);
      assert.ok(upload.ok(), redactWorkspace(await upload.text()));
      await expect(anchor(b).locator('img[alt="fixture.png"]')).toBeVisible({ timeout }).catch(async error => {
        console.error({ a: await anchor(a).locator("img").count(), b: await anchor(b).locator("img").count(),
          notices: await a.getByRole("status").allTextContents(), alerts: await a.getByRole("alert").allTextContents(), errors });
        throw error;
      });
      await sync(a);
      const before = await content(a);
      await a.getByTitle("Version history").click();
      let history = a.getByRole("dialog", { name: "Version history" });
      await history.getByLabel("Version name").fill("Verified snapshot");
      await history.getByRole("button", { name: "Save version", exact: true }).click();
      await expect(history.getByText("Verified snapshot", { exact: true })).toBeVisible({ timeout });
      await history.getByRole("button", { name: "Close version history" }).click();
      await edge(a, "Home");
      await a.keyboard.insertText("NEWER ");
      await expect(anchor(b)).toContainText("NEWER", { timeout });
      await sync(a);
      await sync(b);
      await peer.setOffline(true);
      await expect(b.getByTitle("Offline — changes saved locally")).toBeVisible({ timeout });
      await edge(b, "Home");
      await b.keyboard.insertText("DISCONNECTED ");
      await expect.poll(() => content(b)).toContain("DISCONNECTED ");
      await a.getByTitle("Version history").click();
      history = a.getByRole("dialog", { name: "Version history" });
      await history.getByRole("button", { name: "Restore version: Verified snapshot" }).click();
      await a.getByRole("dialog", { name: "Restore this version?" }).getByRole("button", { name: "Restore version", exact: true }).click();
      await expect(history.getByRole("heading", { name: "Sealed generations" })).toBeVisible({ timeout });
      await peer.setOffline(false);
      await expect.poll(() => content(b), { timeout }).toBe(before);
      await expect(b.getByRole("button", { name: "Discard recovery draft" })).toBeVisible({ timeout });
      const [draft] = await Promise.all([
        b.waitForEvent("download"), b.getByRole("button", { name: "Download draft", exact: true }).click(),
      ]);
      assert.equal(draft.suggestedFilename(), "coherence-offline-draft.json");
      await b.getByRole("button", { name: "Discard recovery draft" }).click();
      await b.getByRole("dialog", { name: "Discard local recovery draft?" }).getByRole("button", { name: "Discard draft", exact: true }).click();
      await expect(b.getByRole("button", { name: "Download draft", exact: true })).toHaveCount(0);
      await sync(b);
      await history.getByRole("button", { name: "Preview sealed generation 1" }).click();
      await expect(history.getByRole("region", { name: "Version preview" })).toContainText("NEWER");
      await history.getByRole("button", { name: "Close version history" }).click();
      await sync(a);
      const paths = (page: number) => [...new Set(rooms[page].filter(room => room.doc === documentId).map(room => room.path))];
      assert.deepEqual(paths(0), ["/ws", "/ws/authority"]);
      assert.deepEqual(paths(1), ["/ws/authority"]);
      assert.deepEqual(paths(2), ["/ws/authority"]);
      console.info("PASS media, snapshot restoration, automatic reattachment and sealed-draft recovery");

      const noteId = await create(a, "Quick note", "Untitled Quick Note");
      await expect(a.locator(".tiptap")).toBeEditable({ timeout });
      await a.locator(".tiptap").focus();
      await a.keyboard.insertText("Quick note seed");
      await migrate(a);
      await expect(anchor(a)).toHaveText("Quick note seed");
      await edge(a, "End");
      await a.keyboard.insertText(" updated");
      await sync(a);
      const storedNote = await owner.request.get(app + "/api/docs/" + noteId);
      assert.equal((await storedNote.json()).doc.content, "Quick note seed updated");
      await a.reload();
      await a.getByRole("heading", { name: "Untitled Quick Note", exact: true }).click();
      await expect(anchor(a)).toHaveText("Quick note seed updated", { timeout });
      await sync(a);
      await a.getByRole("region", { name: "Document browser" }).locator(`[data-document-id="${noteId}"]`).getByTitle("Delete document").click();
      await a.getByRole("button", { name: "Trash", exact: true }).click();
      await a.locator(`[data-document-id="${noteId}"]`).getByTitle("Delete forever").click();
      await a.getByRole("dialog", { name: "Delete document forever?" }).getByRole("button", { name: "Delete forever", exact: true }).click();
      await expect(a.locator(`[data-document-id="${noteId}"]`)).toHaveCount(0);
      assert.equal((await owner.request.get(app + "/api/docs/" + noteId + "/authority")).status(), 404);
      assert.deepEqual(errors, []);
      console.info("PASS regular workspace creation, legacy isolation, migration, sharing, directional selections, formatting, offline replay, media, history recovery, reopen and deletion");
    } finally { await browser.close(); }
  });
}

void main().catch(error => {
  console.error(redactWorkspace(error instanceof Error ? error.stack ?? error.message : String(error)));
  process.exitCode = 1;
});
