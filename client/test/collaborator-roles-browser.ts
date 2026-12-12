import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, expect, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { app, timeout, anchor, signup, invite, openWorkspace, withWorkspace, migrate } from "./workspace-browser-fixture";

const share = (page: Page) => page.getByRole("dialog", { name: "Share document" });
const titleInput = (page: Page) => page.getByRole("textbox", { name: "Document title", exact: true });

async function main() {
  await withWorkspace(async () => {
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    ].find(existsSync) });
    try {
      const owner = await browser.newContext({ serviceWorkers: "block" });
      const peer = await browser.newContext({ serviceWorkers: "block" });
      const [, email] = await Promise.all([signup(owner, "Roleowner"), signup(peer, "Rolepeer")]);
      const a = await owner.newPage(), b = await peer.newPage();
      const errors: string[] = [];
      for (const page of [a, b]) page.on("pageerror", error => errors.push(error.message));
      const checkSurface = async (category: string, anchored: boolean, editable: boolean) => {
        if (category === "doc" || category === "note") {
          const body = anchored ? anchor(b) : b.locator(".tiptap");
          await expect(body).toHaveAttribute("contenteditable", String(editable), { timeout });
          if (!editable) {
            const read = () => body.evaluate(node => (node as HTMLElement & { editor: Editor }).editor.getJSON());
            const before = await read();
            await body.click();
            await b.keyboard.type("Viewer write must be blocked");
            assert.deepEqual(await read(), before);
          }
        } else {
          const control = category === "sheet" ? b.getByRole("button", { name: "Bold (Ctrl+B)", exact: true })
            : category === "slides" ? b.getByRole("button", { name: "Add text box", exact: true }) : b.getByTitle("New file", { exact: true });
          if (editable) await expect(control).toBeEnabled({ timeout });
          else await expect(control).toBeDisabled({ timeout });
        }
      };
      for (const [category, anchored] of [
        ["doc", false], ["note", false], ["sheet", false], ["slides", false], ["code", false],
        ["doc", true], ["note", true],
      ] as const) {
        if (process.argv.includes("--anchored") && !anchored) continue;
        const title = category + (anchored ? " anchored roles" : " roles");
        const created = await owner.request.post(app + "/api/docs", {
          headers: { Origin: app }, data: { category, title },
        });
        assert.equal(created.status(), 200);
        const { doc } = await created.json() as { doc: { id: string } };
        await openWorkspace(a);
        await a.getByRole("heading", { name: title, exact: true }).click();
        await expect(titleInput(a)).toBeEditable({ timeout });
        if (anchored) await migrate(a);
        await invite(a, email, "editor");
        await openWorkspace(b);
        await b.getByRole("heading", { name: title, exact: true }).click();
        await expect(titleInput(b)).toBeEditable({ timeout });
        const before = await (await owner.request.get(app + "/api/docs/" + doc.id)).json();
        let navigations = 0;
        b.on("framenavigated", frame => { if (frame === b.mainFrame()) navigations++; });
        await b.getByRole("button", { name: "Share", exact: true }).click();
        await expect(share(b).getByRole("combobox")).toHaveCount(0);
        await share(b).getByRole("button", { name: "Close", exact: true }).click();
        await a.getByRole("button", { name: "Share", exact: true }).click();
        const role = share(a).getByRole("combobox", { name: "Role for " + email, exact: true });
        await expect(role).toHaveValue("editor");
        await role.selectOption("viewer");
        await expect(role).toHaveValue("viewer");
        await expect(role).toBeEnabled({ timeout });
        await expect(titleInput(b)).not.toBeEditable({ timeout });
        await checkSurface(category, anchored, false);
        await role.selectOption("editor");
        await expect(role).toHaveValue("editor");
        await expect(role).toBeEnabled({ timeout });
        await expect(titleInput(b)).toBeEditable({ timeout });
        await checkSurface(category, anchored, true);
        const after = await (await owner.request.get(app + "/api/docs/" + doc.id)).json();
        assert.equal(after.doc.title, before.doc.title);
        assert.equal(after.doc.content, before.doc.content);
        assert.equal(navigations, 0, "Role changes navigated the collaborator page");
        assert.equal((await peer.request.get(app + "/api/me")).status(), 200);
        await share(a).getByRole("button", { name: "Close", exact: true }).click();
        console.info("PASS " + title + ": owner controls, immediate revoke/restore, content and session preserved");
      }
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
