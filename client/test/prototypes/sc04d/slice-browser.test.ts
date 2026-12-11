import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import type { Editor } from "@tiptap/core";
import { chromium, expect, type Page } from "@playwright/test";
import * as Y from "yjs";
import { RichFixtureAuthority } from "../sc04/authority";
import { serveRichFixtureAuthority } from "../sc04/authority-fixture";
import type { RichCategory } from "../sc04/rich-body";
import { AnchoredSlices, type TextBlock } from "./anchored-slices";

const paragraph = (id: string): TextBlock => ({ id, type: "paragraph", slices: [{ source: id, start: null, end: null }] });

function inspect(update: string) {
  const doc = new Y.Doc({ gc: false });
  Y.applyUpdate(doc, Buffer.from(update, "base64"));
  const model = new AnchoredSlices(doc);
  try {
    return { content: JSON.parse(JSON.stringify(model.document.toJSON())), text: model.document.textContent,
      count: model.document.childCount, ids: model.index().spans.map(span => span.id) };
  }
  finally { model.destroy(); doc.destroy(); }
}

const synced = (page: Page) => expect(page.getByRole("status")).toHaveText("Synced");
const commit = async (page: Page, edit: () => Promise<unknown>) => {
  const [response] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith("/submit") && response.request().method() === "POST", { timeout: 6000 }),
    edit(),
  ]).catch(async error => {
    throw new Error(`The browser edit did not submit. ${await page.getByRole("alert").textContent()}`, { cause: error });
  });
  assert.ok(response.ok(), await response.text());
  await synced(page);
};
const refresh = async (page: Page) => {
  await page.getByRole("button", { name: "Refresh checkpoint" }).click();
  await synced(page);
};
const selection = (page: Page) => page.locator(".tiptap").evaluate(element => {
  const { editor } = element as HTMLElement & { editor: Editor };
  const { anchor, head, from, to } = editor.state.selection;
  return { anchor, head, text: editor.state.doc.textBetween(from, to) };
});
const home = async (page: Page, selector: string) => {
  await page.bringToFront();
  const line = page.locator(selector);
  await line.click();
  await expect(page.locator(".tiptap")).toBeFocused();
  await line.evaluate(element => {
    const { editor } = element.closest(".tiptap") as HTMLElement & { editor: Editor };
    const start = editor.view.posAtDOM(element, 0);
    if (!editor.commands.setTextSelection(start) || editor.state.selection.from !== start) {
      throw new Error("Could not position the caret at the start of the test paragraph");
    }
  });
};

test("real browser commands preserve anchored intent with two and five isolated writers", async t => {
  const build = await promisify(execFile)("bun", [
    "build", "test/prototypes/sc04/authority-browser.ts", "--target=browser",
    "--banner=var process={env:{NODE_ENV:'production',NEXT_PUBLIC_API_URL:'',NEXT_PUBLIC_WS_URL:''}};",
  ], { encoding: "buffer", maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  const executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find(existsSync);
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const combinations = [
    { category: "doc", count: 2, order: "actor-first" }, { category: "doc", count: 5, order: "peer-first" },
    { category: "note", count: 2, order: "peer-first" }, { category: "note", count: 5, order: "actor-first" },
    { category: "doc", count: 2, order: "peer-first" }, { category: "doc", count: 5, order: "actor-first" },
    { category: "note", count: 2, order: "actor-first" }, { category: "note", count: 5, order: "peer-first" },
  ] as const satisfies readonly { category: RichCategory; count: number; order: string }[];
  for (const { category, count, order } of combinations) await t.test(`${category}, ${count}, ${order}`, async sub => {
    const directory = mkdtempSync(join(tmpdir(), "coherence-sc04d-browser-"));
    const writers = Array.from({ length: count }, (_, index) => "writer-" + index);
    const open = () => new RichFixtureAuthority(join(directory, "journal.sqlite"), {
      category, writers,
      slices: {
        root: [{ ...paragraph("a"), type: "heading", attrs: { level: 2 } }, paragraph("b"), paragraph("c")],
        content: { a: "Alpha", b: "Bravo", c: "Sentinel" },
      },
    });
    const authority = open();
    const credentials = new Map(writers.map(writer => ["synthetic-" + writer, writer]));
    const fixture = await serveRichFixtureAuthority(authority, "synthetic-operator", credentials, build.stdout);
    const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
    sub.after(async () => {
      for (const context of contexts) await context.close();
      await fixture.close();
      authority.close();
      assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
      rmSync(directory, { recursive: true, force: true });
    });
    const errors: string[] = [];
    const pages = await Promise.all(writers.map(async writer => {
      const context = await browser.newContext({ acceptDownloads: true, serviceWorkers: "block" });
      contexts.push(context);
      await context.addInitScript(config => { Object.assign(window, { sc04bAuthority: config }); },
        { fixture: "SC04B-slices-" + category, writer, capability: "synthetic-" + writer, category });
      const page = await context.newPage();
      page.on("pageerror", error => errors.push(error.message));
      page.on("websocket", () => errors.push("Unexpected raw-sync WebSocket"));
      page.on("console", message => {
        if (message.type() === "error" &&
            !/^(Failed to load resource: (net::ERR_INTERNET_DISCONNECTED|the server responded with a status of 409 \(Conflict\)))$/.test(message.text())) {
          errors.push(message.text());
        }
      });
      page.on("response", response => {
        if (response.status() >= 400 && !(response.url().endsWith("/submit") && response.status() === 409)) {
          errors.push(response.status() + " " + response.url());
        }
      });
      page.on("requestfailed", request => {
        if (!(request.url().endsWith("/submit") && /INTERNET_DISCONNECTED/.test(request.failure()?.errorText ?? ""))) {
          errors.push(request.failure()?.errorText ?? request.url());
        }
      });
      await page.goto(fixture.url + "/app");
      await synced(page);
      return { page, context };
    }));
    const [actor, peer, ...others] = pages;
    const joinParagraphs = async (page: Page) => {
      await home(page, ".tiptap > p:first-of-type");
      await page.keyboard.press("Backspace");
    };
    const editBravo = async (page: Page, joined = false) => {
      await home(page, joined ? ".tiptap h2" : ".tiptap > p:first-of-type");
      for (let i = 0; i < (joined ? 7 : 2); i++) await page.keyboard.press("ArrowRight");
      await page.keyboard.insertText("!");
    };
    const first = order === "actor-first" ? actor : peer;
    const second = order === "actor-first" ? peer : actor;
    await second.context.setOffline(true);
    await commit(first.page, () => first === actor ? joinParagraphs(first.page) : editBravo(first.page));
    await expect(first.page.getByRole("alert")).toBeEmpty();
    if (second === actor) await joinParagraphs(second.page);
    else await editBravo(second.page);
    await expect(second.page.getByRole("status")).toHaveText("Recovery pending");
    const beforeRetry = authority.view(writers[0]);
    await second.context.setOffline(false);
    await second.page.reload();
    await expect(second.page.getByRole("status")).toHaveText("Recovery pending");
    await second.page.getByRole("button", { name: "Retry original edit" }).click();
    await expect(second.page.getByRole("alert")).toContainText("document has changed");
    assert.deepEqual(authority.view(writers[0]), beforeRetry);
    const downloading = second.page.waitForEvent("download");
    await second.page.getByRole("button", { name: "Download recovery" }).click();
    const download = await downloading;
    const draft = inspect(JSON.parse(readFileSync(await download.path(), "utf8")).update);
    assert.deepEqual({ text: draft.text, count: draft.count }, second === actor
      ? { text: "AlphaBravoSentinel", count: 2 } : { text: "AlphaBr!avoSentinel", count: 3 });
    await second.page.getByRole("button", { name: "Archive draft and resume" }).click();
    await synced(second.page);
    await commit(second.page, () => second === actor ? joinParagraphs(second.page) : editBravo(second.page, true));
    await expect(second.page.getByRole("alert")).toBeEmpty();
    await Promise.all(pages.map(({ page }) => refresh(page)));
    for (const { page } of pages) await expect(page.locator(".tiptap h2")).toHaveText("AlphaBr!avo");

    for (const [index, { page }] of others.entries()) {
      await refresh(page);
      await home(page, ".tiptap > p");
      await page.keyboard.press("End");
      await commit(page, () => page.keyboard.insertText(String(index + 1)));
      await expect(page.getByRole("alert")).toBeEmpty();
    }
    await refresh(actor.page);
    await home(actor.page, ".tiptap h2");
    await commit(actor.page, () => actor.page.keyboard.press("Control+z"));
    await expect(actor.page.locator(".tiptap h2")).toHaveText("Alpha");
    await expect(actor.page.locator(".tiptap > p:first-of-type")).toHaveText("Br!avo");
    await commit(actor.page, () => actor.page.keyboard.press("Control+y"));
    await expect(actor.page.locator(".tiptap h2")).toHaveText("AlphaBr!avo");
    const saved = authority.view(writers[0]);
    const reopened = open();
    try { assert.deepEqual(reopened.view(writers[0]), saved); }
    finally { reopened.close(); }
    for (const { page } of pages) {
      await page.reload();
      await synced(page);
      const browserDocument = await page.locator(".tiptap").evaluate(node => (node as HTMLElement & { editor: Editor }).editor.getJSON());
      assert.deepEqual(browserDocument, inspect(saved.update).content);
    }
    const sentinelTail = count === 5 ? "123" : "";
    assert.equal(inspect(saved.update).text, "AlphaBr!avoSentinel" + sentinelTail);
    {
      await home(actor.page, ".tiptap h2");
      for (let i = 0; i < 8; i++) await actor.page.keyboard.press("ArrowRight");
      for (let i = 0; i < 4; i++) await actor.page.keyboard.press("Shift+ArrowLeft");
      await expect.poll(() => selection(actor.page)).toEqual({ anchor: 9, head: 5, text: "aBr!" });
      await home(peer.page, ".tiptap h2");
      await peer.page.keyboard.press("ArrowRight");
      await commit(peer.page, () => peer.page.keyboard.insertText("?"));
      await refresh(actor.page);
      assert.deepEqual(await selection(actor.page), { anchor: 10, head: 6, text: "aBr!" });

      await home(actor.page, ".tiptap > p");
      await commit(actor.page, () => actor.page.locator(".tiptap").evaluate(element => {
        const { editor } = element as HTMLElement & { editor: Editor };
        if (!editor.commands.toggleBlockquote()) throw new Error("Could not wrap the paragraph");
      }));
      await refresh(peer.page);
      await home(peer.page, ".tiptap blockquote p");
      await peer.page.keyboard.press("ArrowRight");
      await commit(peer.page, () => peer.page.keyboard.insertText("!"));
      await refresh(actor.page);
      await commit(actor.page, () => actor.page.locator(".tiptap blockquote").evaluate(element => {
        const { editor } = element.closest(".tiptap") as HTMLElement & { editor: Editor };
        const start = editor.view.posAtDOM(element, 0) - 1;
        const node = editor.state.doc.nodeAt(start);
        if (!node || !editor.commands.deleteRange({ from: start, to: start + node.nodeSize })) {
          throw new Error("Could not remove the container");
        }
      }));
      await expect(actor.page.locator(".tiptap blockquote")).toHaveCount(0);
      await actor.page.reload();
      await synced(actor.page);
      const removedFile = actor.page.waitForEvent("download");
      await actor.page.getByRole("button", { name: "Download removed content for review" }).click();
      const removed = JSON.parse(readFileSync(await (await removedFile).path(), "utf8"));
      assert.equal(removed.removed[0].content.content[0].content[0].content[0].text, "S!entinel" + sentinelTail);
      assert.equal(inspect(authority.view(writers[0]).update).text, "A?lphaBr!avo");

      await home(actor.page, ".tiptap h2");
      for (let i = 0; i < 8; i++) await actor.page.keyboard.press("ArrowRight");
      for (let i = 0; i < 4; i++) await actor.page.keyboard.press("Shift+ArrowLeft");
      await expect.poll(() => selection(actor.page)).toEqual({ anchor: 9, head: 5, text: "haBr" });
      await commit(actor.page, () => actor.page.locator(".tiptap").evaluate(element => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "One\nTwo");
        element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
      }));
      await expect(actor.page.locator(".tiptap h2")).toHaveText("A?lpOne");
      await expect(actor.page.locator(".tiptap > p").first()).toHaveText("Two!avo");

      await commit(actor.page, () => actor.page.locator(".tiptap h2").evaluate(element => {
        const { editor } = element.closest(".tiptap") as HTMLElement & { editor: Editor };
        const from = editor.state.doc.firstChild!.nodeSize;
        if (!editor.commands.insertContentAt(from, { type: "attachment",
          attrs: { src: "/api/media/11b44031-7c07-4716-a21e-74b426634ac9", name: "Synthetic.txt", size: 10 } })) {
          throw new Error("Could not insert the synthetic attachment");
        }
      }));
      await commit(actor.page, () => actor.page.locator(".tiptap").evaluate(element => {
        const { editor } = element as HTMLElement & { editor: Editor };
        if (!editor.commands.insertContentAt(editor.state.doc.content.size, { type: "horizontalRule" })) {
          throw new Error("Could not add the drop target");
        }
      }));
      const ids = inspect(authority.view(writers[0]).update).ids;
      await commit(actor.page, () => actor.page.getByRole("button", { name: "Move attachment" })
        .dragTo(actor.page.locator(".tiptap hr")));
      await expect(actor.page.locator(".tiptap > p").first()).toHaveText("Two!avo");
      assert.deepEqual(inspect(authority.view(writers[0]).update).ids.filter(id => id !== ids[1]), ids.filter(id => id !== ids[1]));
      const moved = inspect(authority.view(writers[0]).update).ids;
      assert.ok(moved.indexOf(ids[1]) > moved.indexOf(ids[2]));
      await home(actor.page, ".tiptap > p:first-of-type");
      await actor.page.keyboard.press("ArrowRight");
      await commit(actor.page, () => actor.page.keyboard.press("Shift+Enter"));
      await expect(actor.page.locator(".tiptap > p:first-of-type > br")).toHaveCount(1);
      const toggleList = (ordered: boolean) => actor.page.locator(".tiptap").evaluate((element, useOrdered) => {
        const { editor } = element as HTMLElement & { editor: Editor };
        if (!(useOrdered ? editor.commands.toggleOrderedList() : editor.commands.toggleBulletList())) {
          throw new Error("Could not apply the list command");
        }
      }, ordered);
      await commit(actor.page, () => toggleList(false));
      await expect(actor.page.locator(".tiptap > ul li p br")).toHaveCount(1);
      await home(actor.page, ".tiptap > ul li p");
      await commit(actor.page, () => toggleList(true));
      await expect(actor.page.locator(".tiptap > ol li p br")).toHaveCount(1);
      await home(actor.page, ".tiptap > ol li p");
      await commit(actor.page, () => toggleList(true));
      await expect(actor.page.locator(".tiptap > p:first-of-type > br")).toHaveCount(1);
      const latest = authority.view(writers[0]);
      await Promise.all(pages.map(async ({ page }) => {
        await page.reload();
        await synced(page);
        const state = await page.locator(".tiptap").evaluate(element => (element as HTMLElement & { editor: Editor }).editor.getJSON());
        assert.deepEqual(state, inspect(latest.update).content);
      }));
    }
    assert.deepEqual(errors, []);
  });
});
