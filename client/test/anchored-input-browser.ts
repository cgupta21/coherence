import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium, devices, expect, firefox, webkit, type BrowserContext, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import { AnchoredSlices } from "./prototypes/sc04d/anchored-slices";
import type { Fence } from "./prototypes/sc05b/command-client";
import { anchor, app, content, create, edge, invite, migrate, openWorkspace, position, redactWorkspace, signup, sync, timeout, withWorkspace } from "./workspace-browser-fixture";

const engines = { chromium, firefox, webkit };
type Engine = keyof typeof engines;
type Participant = { engine: Engine; context: BrowserContext; page: Page; email: string };

async function select(page: Page, anchorPosition: number, head = anchorPosition) {
  await anchor(page).focus();
  await anchor(page).evaluate((element, range) => {
    const { editor } = element as HTMLElement & { editor: Editor };
    const selection = editor.state.selection.constructor as typeof import("@tiptap/pm/state").TextSelection;
    editor.view.dispatch(editor.state.tr.setSelection(selection.create(editor.state.doc, range.anchorPosition, range.head)));
  }, { anchorPosition, head });
}

async function tree(page: Page) {
  return anchor(page).evaluate(element => {
    const { editor } = element as HTMLElement & { editor: Editor };
    return editor.getJSON();
  });
}

async function same(pages: Page[], expected: string) {
  for (const page of pages) await expect.poll(() => content(page), { timeout }).toBe(expected);
}

async function checkpoint(page: Page, id: string) {
  const response = await page.context().request.get(app + "/api/docs/" + id + "/authority");
  assert.ok(response.ok(), response.ok() ? undefined : redactWorkspace(await response.text()));
  return (await response.json()) as Fence & { update: string };
}

function withStored<T>({ update }: { update: string }, inspect: (model: AnchoredSlices) => T) {
  const doc = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(doc, Buffer.from(update, "base64"));
    const model = new AnchoredSlices(doc);
    try { return inspect(model); }
    finally { model.destroy(); }
  } finally { doc.destroy(); }
}

async function persisted(pages: Page[], reader: Page, id: string) {
  await Promise.all(pages.map(sync));
  const stored = await checkpoint(reader, id);
  const body = withStored(stored, model => JSON.parse(JSON.stringify(model.document.toJSON())));
  for (const page of pages) await expect.poll(() => tree(page), { timeout }).toEqual(body);
  return stored;
}

async function storedText(page: Page, id: string) {
  const response = await page.context().request.get(app + "/api/docs/" + id);
  assert.ok(response.ok(), response.ok() ? undefined : redactWorkspace(await response.text()));
  return (await response.json()).doc.content as string;
}

async function paste(page: Page, html: string, text: string) {
  const dispatch = await anchor(page).evaluate((element, data) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/html", data.html);
    clipboardData.setData("text/plain", data.text);
    const event = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
    // Firefox masks data in the synthetic event's clipboard wrapper.
    if (event.clipboardData?.getData("text/html") !== data.html) {
      Object.defineProperty(event, "clipboardData", { value: clipboardData });
    }
    const richPayload = event.clipboardData?.getData("text/html");
    return { richPayload, handled: !element.dispatchEvent(event) };
  }, { html, text });
  assert.deepEqual(dispatch, { richPayload: html, handled: true });
}

async function copyOrCut(page: Page, action: "copy" | "cut") {
  const copied = page.evaluate(kind => new Promise<{ html: string; text: string }>((resolve, reject) => {
    const cancel = new AbortController();
    const timer = setTimeout(() => { cancel.abort(); reject(new Error("Missing clipboard event")); }, 5000);
    document.addEventListener(kind, event => {
      clearTimeout(timer);
      resolve({ html: event.clipboardData?.getData("text/html") || "", text: event.clipboardData?.getData("text/plain") || "" });
    }, { once: true, signal: cancel.signal });
  }), action);
  await page.keyboard.press(action === "copy" ? "Control+c" : "Control+x");
  return await copied;
}

function wav() {
  const rate = 8000, data = Buffer.alloc(rate * 2);
  for (let index = 0; index < rate; index++) data.writeInt16LE(Math.floor(2000 * Math.sin(index * Math.PI / 10)), index * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF"); header.writeUInt32LE(36 + data.length, 4); header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

async function upload(page: Page, name: string, mimeType: string, buffer: Buffer) {
  await page.bringToFront();
  const end = await anchor(page).evaluate(element => {
    const { editor } = element as HTMLElement & { editor: Editor };
    return editor.state.doc.content.size - 1;
  });
  await select(page, end);
  const [response] = await Promise.all([
    page.waitForResponse(value => new URL(value.url()).pathname.endsWith("/media") && value.request().method() === "POST", { timeout }),
    page.locator('input[type="file"]').setInputFiles({ name, mimeType, buffer }),
  ]);
  assert.ok(response.ok(), redactWorkspace(await response.text()));
  const mediaId = (await response.json()).media.id as string;
  await expect.poll(async () => ({ stored: JSON.stringify(await tree(page)).includes(mediaId),
    alerts: (await page.getByRole("alert").allTextContents()).filter(Boolean) }), { timeout })
    .toEqual({ stored: true, alerts: [] });
  await sync(page);
  return mediaId;
}

async function recordVideo(page: Page) {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    const context = canvas.getContext("2d")!;
    const stream = canvas.captureStream(15);
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
    const chunks: Blob[] = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
    recorder.start();
    for (const color of ["red", "blue", "green", "orange"]) {
      context.fillStyle = color;
      context.fillRect(0, 0, 32, 32);
      await new Promise(resolve => setTimeout(resolve, 85));
    }
    recorder.stop();
    await stopped;
    stream.getTracks().forEach(track => track.stop());
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  });
  return Buffer.from(bytes);
}

async function probeWebKitMedia(context: BrowserContext, type: "audio" | "video", mime: string, bytes: Buffer) {
  const page = await context.newPage();
  const extension = type === "audio" ? "wav" : "webm";
  const publicPath = "/public." + extension, protectedPath = "/protected." + extension;
  const cookie = "sc06b_media=synthetic";
  let rangeWithoutCookie = false;
  const server = createServer((request, response) => {
    if (request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html", "Set-Cookie": cookie + "; HttpOnly; SameSite=Lax; Path=/" });
      response.end("<!doctype html><title>Decoder control</title>");
      return;
    }
    if (request.url !== publicPath && request.url !== protectedPath) {
      response.writeHead(404).end();
      return;
    }
    if (request.url === protectedPath && !request.headers.cookie?.split("; ").includes(cookie)) {
      rangeWithoutCookie ||= Boolean(request.headers.range);
      response.writeHead(401).end();
      return;
    }
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
    const headers: Record<string, string | number> = { "Content-Type": mime, "Accept-Ranges": "bytes" };
    if (!range) {
      response.writeHead(200, { ...headers, "Content-Length": bytes.length }).end(bytes);
      return;
    }
    const start = Number(range[1]);
    const end = Math.min(range[2] ? Number(range[2]) : bytes.length - 1, bytes.length - 1);
    if (start > end) {
      response.writeHead(416, { ...headers, "Content-Range": `bytes */${bytes.length}` }).end();
      return;
    }
    response.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${bytes.length}`,
      "Content-Length": end - start + 1 }).end(bytes.subarray(start, end + 1));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const listening = server.address();
    assert.ok(listening && typeof listening === "object");
    assert.equal((await page.goto("http://127.0.0.1:" + listening.port))?.status(), 200);
    const controls = await page.evaluate(async ({ type, mime, publicPath, protectedPath }) => {
      const capability = document.createElement(type).canPlayType(mime);
      const browserFetch = await fetch(protectedPath, { credentials: "include", cache: "no-store" });
      const fetchedBytes = (await browserFetch.arrayBuffer()).byteLength;
      const [openMedia, protectedMedia] = await Promise.all([publicPath, protectedPath].map(async url => {
        const media = document.createElement(type);
        media.muted = true;
        media.src = url;
        document.body.append(media);
        void media.play().catch(() => {});
        const deadline = performance.now() + 8000;
        while (!media.error && media.currentTime <= 0 && performance.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        return { error: media.error?.code ?? null, currentTime: media.currentTime };
      }));
      return { capability, openMedia, protectedMedia, status: browserFetch.status, fetchedBytes };
    }, { type, mime, publicPath, protectedPath });
    return { ...controls, rangeWithoutCookie };
  } finally {
    try { await page.close(); }
    finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  }
}

async function verifyPlayback({ context, page, engine }: Participant, id: string, type: "audio" | "video",
  mime: string, bytes: Buffer) {
  const media = anchor(page).locator(type);
  const path = app + "/api/media/" + id;
  await expect(media).toHaveCount(1);
  assert.equal(await media.evaluate((el: HTMLMediaElement) => el.src), path);
  if (engine === "webkit") {
    const [fetched, ranged, anonymous] = await Promise.all([
      context.request.get(path), context.request.get(path, { headers: { Range: "bytes=0-15" } }), fetch(path),
    ]);
    assert.equal(fetched.status(), 200);
    assert.equal(fetched.headers()["content-type"], mime);
    assert.deepEqual(await fetched.body(), bytes);
    assert.equal(ranged.status(), 206);
    assert.equal(ranged.headers()["content-range"], `bytes 0-15/${bytes.length}`);
    assert.deepEqual(await ranged.body(), bytes.subarray(0, 16));
    assert.equal(anonymous.status, 401);
    await anonymous.body?.cancel();
    const control = await probeWebKitMedia(context, type, mime, bytes);
    assert.equal(control.status, 200);
    assert.equal(control.fetchedBytes, bytes.length);
    if (process.platform === "win32" && control.rangeWithoutCookie) {
      assert.equal(control.protectedMedia.error, 4, JSON.stringify(control));
      assert.equal(control.openMedia.error, null, JSON.stringify(control));
      assert.ok(control.openMedia.currentTime > 0, JSON.stringify(control));
      await expect.poll(() => media.evaluate((el: HTMLMediaElement) => el.error?.code), { timeout }).toBe(4);
      const download = await context.request.get(path + "?download=1");
      assert.equal(download.status(), 200);
      assert.match(download.headers()["content-disposition"] ?? "", /^attachment;/);
      assert.deepEqual(await download.body(), bytes);
      console.info("LIMITATION", engine, mime, "Windows media requests omit the session cookie", JSON.stringify(control));
      return;
    }
  }
  await expect.poll(() => media.evaluate((el: HTMLMediaElement) => ({ ready: el.readyState > 0,
    error: el.error?.message ?? null })), { message: engine + " " + mime + " metadata", timeout })
    .toEqual({ ready: true, error: null });
  await media.evaluate(async (el: HTMLMediaElement) => { el.muted = true; await el.play(); });
  await expect.poll(() => media.evaluate((el: HTMLMediaElement) => el.currentTime)).toBeGreaterThan(0);
}

async function main() {
  await withWorkspace(async front => {
    const started = await Promise.allSettled((Object.keys(engines) as Engine[]).map(async engine => {
      const browser = await engines[engine].launch();
      return { engine, browser };
    }));
    const active = started.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    const unavailable = started.flatMap((result, index) => result.status === "rejected"
      ? [(Object.keys(engines) as Engine[])[index] + " " + String(result.reason).split("\n")[0]] : []);
    for (const item of unavailable) console.info("UNAVAILABLE", item);
    const errors: string[] = [], cases: string[] = [];
    const simulatedFailures = new WeakMap<Page, Set<string>>();
    const disconnected = new WeakSet<Page>();
    let passed = 0;
    const selectionFilter = process.env.SC06B_CASES && new RegExp(process.env.SC06B_CASES, "i");
    async function scenario(name: string, work: () => Promise<void>) {
      if (selectionFilter && !selectionFilter.test(name)) return;
      try { await work(); passed++; console.info("PASS", name); }
      catch (error) {
        cases.push(name);
        console.error("FAIL", name, redactWorkspace(error instanceof Error ? error.stack ?? error.message : String(error)));
      }
    }
    function blockApi(page: Page) {
      const blocked = new Set<string>();
      simulatedFailures.set(page, blocked);
      return (route: import("@playwright/test").Route) => {
        blocked.add(route.request().url());
        return route.abort();
      };
    }
    function observe(page: Page, label: string) {
      page.on("pageerror", error => {
        // WebKit reports a rejected Playwright route as an access-control page error.
        const blocked = simulatedFailures.get(page);
        const simulatedNetworkError = error.message.startsWith("/" + new URL(app).host + "/api/") &&
          error.message.endsWith(" due to access control checks.");
        if (simulatedNetworkError && disconnected.has(page)) return;
        if (blocked && error.message.endsWith(" due to access control checks.") &&
            (error.message.endsWith("/" + new URL(app).host + "/api/presence due to access control checks.") ||
              [...blocked].some(url => error.message.endsWith("/" + url.split("://")[1] + " due to access control checks.")))) return;
        errors.push(label + " " + error.message);
      });
      page.on("console", message => {
        if (message.text().includes("Yjs was already imported")) errors.push(label + " " + message.text());
      });
    }
    try {
      assert.ok(active.length >= 2, "Two engines are required for cross-engine synchronization");
      const members: Participant[] = [];
      for (const { engine, browser } of active) {
        const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
        const email = await signup(context, engine);
        const page = await context.newPage();
        observe(page, engine);
        await openWorkspace(page);
        members.push({ engine, context, page, email });
        console.info("ENGINE", engine, browser.version());
      }
      const primary = members.find(value => value.engine === "chromium") ?? members[0];
      const others = members.filter(value => value !== primary);
      const pages = members.map(value => value.page);
      const a = primary.page, b = others[0].page;
      async function createShared(owner: Participant, kind: "Document" | "Quick note", title: string, seed: string) {
        const page = owner.page;
        const id = await create(page, kind, kind === "Document" ? "Untitled Document" : "Untitled Quick Note");
        const legacy = page.locator(".tiptap");
        await expect(legacy).toBeEditable({ timeout });
        await legacy.click();
        await page.keyboard.insertText(seed);
        await expect(legacy).toContainText(seed);
        await migrate(page);
        const label = page.getByRole("textbox", { name: "Document title" });
        await label.fill(title);
        await label.press("Enter");
        for (const peer of members.filter(value => value !== owner)) await invite(page, peer.email, "editor");
        for (const peer of members.filter(value => value !== owner)) {
          await peer.page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await peer.page.getByRole("heading", { name: title, exact: true }).click();
        }
        await same(pages, seed);
        await Promise.all(pages.map(async page => {
          await sync(page);
          await expect(anchor(page)).toBeEditable({ timeout });
        }));
        return id;
      }
      const documentId = await createShared(primary, "Document", "Input qualification", "Start | End");
      const inserted = ["漢字e\u0301", "👩🏽‍💻", "العربية"].slice(0, members.length);
      await scenario("Documents Unicode and persisted cross-engine synchronization", async () => {
        for (const [index, { page }] of members.entries()) await select(page, [2, 8, 12][index]);
        await Promise.all(members.map(({ page }, index) => page.keyboard.insertText(inserted[index])));
        const expected = "S" + inserted[0] + "tart |" + inserted[1] + " End" + (inserted[2] ?? "");
        await same(pages, expected);
        await persisted(pages, b, documentId);
        assert.equal(await storedText(b, documentId), expected);
      });
      if (primary.engine === "chromium") await scenario("Chromium composition with a remote edit", async () => {
        const before = await content(a);
        await a.bringToFront();
        await anchor(a).locator("p").click();
        await select(a, 1);
        const cdp = await primary.context.newCDPSession(a);
        try {
          const preeditBase = await checkpoint(b, documentId);
          await cdp.send("Input.imeSetComposition", { text: "仮", selectionStart: 1, selectionEnd: 1 });
          await expect.poll(() => anchor(a).innerText()).toContain("仮");
          await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
          await same(pages, before);
          await persisted(pages, b, documentId);
          assert.deepEqual(await checkpoint(b, documentId), preeditBase);
          await select(a, 1);
          await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
          await expect.poll(() => anchor(a).innerText()).toContain("に");
          for (let update = 0; update < 34; update++) {
            const text = update % 2 ? "日本" : "に";
            await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
          }
          assert.equal(await content(b), before);
          await edge(b, "End");
          await b.keyboard.insertText(" PEER");
          await sync(b);
          assert.equal(await storedText(b, documentId), before + " PEER");
          const peerHead = await checkpoint(b, documentId);
          await cdp.send("Input.insertText", { text: "日本語" });
          await same(pages, "日本語" + before + " PEER");
          assert.equal((await persisted(pages, b, documentId)).revision, peerHead.revision + 1);
          await a.keyboard.press("Control+z");
          await same(pages, before + " PEER");
          await persisted(pages, b, documentId);
          await a.keyboard.press("Control+y");
          await same(pages, "日本語" + before + " PEER");
          await persisted(pages, b, documentId);
        } finally { await cdp.detach(); }
      });
      for (const member of others) await scenario(member.engine + " simulated composition", async () => {
        const page = member.page;
        const before = await content(page);
        await page.bringToFront();
        await anchor(page).locator("p").click();
        await select(page, 1);
        await anchor(page).evaluate(element => {
          element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        });
        try {
          await anchor(page).evaluate(element => {
            const selection = window.getSelection()!;
            const input = document.createTextNode("한");
            selection.getRangeAt(0).insertNode(input);
            selection.collapse(input, input.length);
            element.dispatchEvent(new InputEvent("input", { bubbles: true, data: "한",
              inputType: "insertCompositionText", isComposing: true }));
          });
          await expect.poll(() => anchor(page).innerText()).toContain("한");
          assert.equal(await content(a), before);
          await edge(a, "End");
          await a.keyboard.insertText(" 校");
          await sync(a);
          assert.equal(await storedText(a, documentId), before + " 校");
        } finally {
          await anchor(page).evaluate(element => {
            element.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "한" }));
          });
        }
        await same(pages, "한" + before + " 校");
        await persisted(pages, a, documentId);
      });

      const noteOwner = members.find(value => value.engine === "webkit") ?? others[0];
      for (const { engine, page } of members) await scenario(engine + " formatted paste, directional selection and selective undo/redo", async () => {
        const id = await createShared(noteOwner, "Quick note", "Clipboard exercise " + engine, "Plain tail");
        const peer = members.find(member => member.page !== page)!.page;
        await page.bringToFront();
        await select(page, 1, 6);
        await paste(page, "<p><strong>Bold</strong></p><p><em>italic</em></p>", "Bold\nitalic");
        await expect.poll(async () => ({
          body: await content(page), warnings: (await page.getByRole("alert").allTextContents()).filter(Boolean),
        }), { timeout }).toEqual({ body: "Bold\nitalic tail", warnings: [] });
        await same(pages, "Bold\nitalic tail");
        await persisted(pages, peer, id);
        await expect(anchor(peer).locator("p").first().locator("strong")).toContainText("Bold");
        await expect(anchor(peer).locator("p").last().locator("em")).toContainText("italic");
        for (const [direction, start, end] of [["forward", 1, 5], ["backward", 5, 1]] as const) {
          await select(page, start, end);
          assert.deepEqual(await position(page), { anchor: start, head: end });
          await expect(peer.locator(`.coh-remote-caret[data-direction="${direction}"]`).filter({ hasText: engine })).toBeVisible();
          await expect(anchor(peer).locator(".coh-remote-selection").filter({ hasText: "Bold" })).toBeVisible();
        }
        const copied = await copyOrCut(page, "copy");
        assert.match(copied.html, /<strong>Bold<\/strong>/);
        assert.equal(copied.text, "Bold");
        const cut = await copyOrCut(page, "cut");
        assert.match(cut.html, /<strong>Bold<\/strong>/);
        assert.equal(cut.text, "Bold");
        await same(pages, "\nitalic tail");
        const cutHead = await persisted(pages, peer, id);
        await edge(peer, "End");
        await peer.keyboard.insertText(" PEER");
        await same(pages, "\nitalic tail PEER");
        await persisted(pages, peer, id);
        await page.bringToFront();
        await page.keyboard.press("Control+z");
        await same(pages, "Bold\nitalic tail PEER");
        const undone = await persisted(pages, peer, id);
        assert.ok(undone.revision > cutHead.revision);
        await expect(anchor(peer).locator("p").first().locator("strong")).toContainText("Bold");
        await page.keyboard.press("Control+y");
        await same(pages, "\nitalic tail PEER");
        await persisted(pages, peer, id);

        await select(page, 3, 6);
        const initial = await checkpoint(peer, id);
        const warning = page.getByRole("alert").filter({ hasText: /unsupported|preserve/i });
        await paste(page, "<blockquote><p><strong>Quote</strong></p><ul><li><p>First</p><ol><li><p>Nested</p></li></ol></li></ul></blockquote>", "Quote First Nested");
        await expect(warning).toBeVisible();
        assert.deepEqual(await position(page), { anchor: 3, head: 6 });
        assert.deepEqual(await persisted(pages, peer, id), initial);
        await paste(page, '<img src="https://example.test/foreign.png" alt="foreign">', "foreign");
        await expect(warning).toContainText("The clipboard contains unsupported");
        assert.deepEqual(await position(page), { anchor: 3, head: 6 });
        assert.deepEqual(await persisted(pages, peer, id), initial);
      });
      await scenario("cross-container selection replacement and deletion", async () => {
        const owner = noteOwner.page;
        const structureId = await createShared(noteOwner, "Quick note", "Cross-container input", "Alpha tail");
        await owner.bringToFront();
        await select(owner, "Alpha tail".length + 1);
        await owner.keyboard.press("Enter");
        await owner.keyboard.insertText("Quote text");
        await owner.getByRole("button", { name: "Block quote", exact: true }).click();
        await expect(anchor(a).locator("blockquote")).toContainText("Quote text");
        const original = await persisted(pages, owner, structureId);
        const before = await content(owner);
        const [firstLine, quoteLine, ...trailing] = before.split("\n");
        assert.deepEqual([firstLine, quoteLine], ["Alpha tail", "Quote text"]);
        const from = firstLine.length - 2;
        const to = firstLine.length + 6;
        const beforeTree = await tree(owner);
        const { leftId, survivor } = withStored(original, model => ({
          leftId: model.index().spans[0].id,
          survivor: model.pointAt(to + 1, 1),
        }));
        assert.ok(survivor);
        for (const { engine, page } of members) {
          await page.bringToFront();
          await select(page, 2, firstLine.length + 4 + quoteLine.length);
          assert.match((await copyOrCut(page, "copy")).html, /<blockquote[\s>]/);
          for (const inserted of ["X", ""]) {
            if (inserted) {
              await select(page, from, to);
              await page.keyboard.insertText(inserted);
            } else {
              await select(page, to, from);
              await page.keyboard.press("Delete");
            }
            const joined = firstLine.slice(0, -3) + inserted + quoteLine.slice(2);
            const expected = [joined, ...trailing].join("\n");
            await expect.poll(async () => ({ body: await content(page),
              warnings: (await page.getByRole("alert").allTextContents()).filter(Boolean) }), { timeout })
              .toEqual({ body: expected, warnings: [] });
            await same(pages, expected);
            const after = await persisted(pages, owner, structureId);
            withStored(after, model => {
              assert.equal(model.index().spans[0].id, leftId);
              assert.equal(model.editorPosition(survivor), from + inserted.length + 1);
            });
            assert.deepEqual((await tree(page)).content, [
              { ...beforeTree.content![0], content: [{ type: "text", text: joined }] },
              ...beforeTree.content!.slice(2),
            ]);
            await page.keyboard.press("Control+z");
            await same(pages, before);
            const restored = await persisted(pages, owner, structureId);
            assert.deepEqual(await tree(page), beforeTree);
            withStored(restored, model => assert.equal(model.editorPosition(survivor), to + 1));
          }
          console.info("VERIFIED", engine, "native copy, replacement and deletion across containers");
        }
      });

      const noteId = await createShared(noteOwner, "Quick note", "Structures and offline", "Offline seed");
      for (const member of members) await scenario(member.engine + " storage, tab lock, offline reload and cold tab", async () => {
        const { context, page } = member;
        await sync(page);
        await page.evaluate(async () => {
          if (!navigator.locks || !indexedDB || !localStorage || !sessionStorage) throw new Error("Required storage unavailable");
          await navigator.locks.request("coherence-test-lock", () => {});
        });
        const duplicate = await context.newPage();
        try {
          await openWorkspace(duplicate);
          await duplicate.getByRole("heading", { name: "Structures and offline", exact: true }).click();
          await expect(duplicate.getByText("This document is open in another tab.", { exact: true })).toBeVisible({ timeout });
          await expect(anchor(duplicate)).toHaveCount(0);
        } finally { await duplicate.close(); }
        const initial = await content(page);
        const suffix = " " + member.engine + " offline";
        disconnected.add(page);
        await context.setOffline(true);
        await expect(page.getByTitle("Offline — changes saved locally")).toBeVisible({ timeout });
        await edge(page, "End");
        const localEdit = initial + suffix;
        await page.keyboard.insertText(suffix);
        await expect.poll(() => content(page)).toBe(localEdit);

        const peer = members.find(value => value !== member)!.page;
        await edge(peer, "Home");
        await peer.keyboard.insertText("Peer edit ");
        await expect.poll(() => content(peer)).toBe("Peer edit " + initial);
        await sync(peer);
        assert.equal(await storedText(peer, noteId), "Peer edit " + initial);
        assert.equal(await content(page), localEdit);

        // Copy the actual pending outbox and workspace cache into a cold context.
        // Playwright storage state omits sessionStorage, so the tab has no trust token.
        const storageState = await context.storageState({ indexedDB: true });
        const storedDraft = storageState.origins.find(origin => origin.origin === app)?.localStorage.find(({ name }) =>
          name.startsWith("coherence_command_outbox_v1:") && name.endsWith(":" + noteId));
        assert.ok(storedDraft);
        assert.equal(JSON.parse(storedDraft.value).branch.items.length, 1);
        const coldContext = await context.browser()!.newContext({
          storageState, viewport: { width: 1440, height: 900 }, serviceWorkers: "block",
        });
        try {
          const cold = await coldContext.newPage();
          observe(cold, member.engine + " cold");
          await cold.route("**/api/**", blockApi(cold));
          await openWorkspace(cold);
          await cold.getByRole("heading", { name: "Structures and offline", exact: true }).click();
          await expect(cold.getByTestId("offline-session-banner")).toBeVisible({ timeout });
          await expect(cold.getByText("Connect once to open this document on this device.", { exact: true })).toBeVisible();
          await expect(anchor(cold)).toHaveCount(0);
          await expect(cold.getByRole("button", { name: "Download draft", exact: true })).toHaveCount(0);
        } finally { await coldContext.close(); }

        // Serve the regular shell while backend requests remain disconnected during reload.
        const block = blockApi(page);
        await page.route("**/api/**", block);
        try {
          await context.setOffline(false);
          await page.reload();
          await page.getByRole("heading", { name: "Structures and offline", exact: true }).click();
          await expect.poll(() => content(page), { timeout }).toBe(localEdit);
          await expect(page.getByRole("button", { name: "Download draft", exact: true })).toBeVisible();
          assert.equal(await content(peer), "Peer edit " + initial);
        } finally { await page.unroute("**/api/**", block); await context.setOffline(false); }
        // A real connectivity transition retriggers session verification after the simulated shell reload.
        await context.setOffline(true);
        await context.setOffline(false);
        await same(pages, "Peer edit " + localEdit);
        await persisted(pages, peer, noteId);
        simulatedFailures.delete(page);
        disconnected.delete(page);
        assert.equal(await storedText(peer, noteId), "Peer edit " + localEdit);
      });

      await scenario("authenticated image decoding", async () => {
        const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMIS5z0HwAEowJJPgfjewAAAABJRU5ErkJggg==", "base64");
        const id = await upload(a, "pixel.png", "image/png", png);
        for (const { page, context, engine } of members) {
          const image = anchor(page).getByRole("img", { name: "pixel.png" });
          await expect(image).toHaveCount(1, { timeout });
          await image.scrollIntoViewIfNeeded();
          const asset = await context.request.get(app + "/api/media/" + id);
          assert.deepEqual(await asset.body(), png);
          await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth), { message: engine, timeout }).toBe(1);
        }
      });
      await scenario("inline WAV audio", async () => {
        const audioBytes = wav();
        const id = await upload(a, "tone.wav", "audio/wav", audioBytes);
        for (const member of members) await verifyPlayback(member, id, "audio", "audio/wav", audioBytes);
      });
      await scenario("authenticated attachment downloads", async () => {
        const data = Buffer.from("synthetic attachment");
        const id = await upload(a, "sample.txt", "text/plain", data);
        for (const { page, context } of members) {
          const attachment = await context.request.get(app + "/api/media/" + id + "?download=1");
          assert.match(attachment.headers()["content-disposition"] ?? "", /^attachment;/);
          const [download] = await Promise.all([page.waitForEvent("download", { timeout }), anchor(page).getByRole("link", { name: /sample.txt/ }).click()]);
          assert.equal(download.suggestedFilename(), "sample.txt");
          const stream = await download.createReadStream();
          assert.ok(stream);
          const chunks: Buffer[] = [];
          for await (const chunk of stream) chunks.push(chunk);
          assert.deepEqual(Buffer.concat(chunks), data);
        }
      });
      if (primary.engine === "chromium") await scenario("WebM capability and playback", async () => {
        await a.bringToFront();
        const video = await recordVideo(a);
        assert.ok(video.length > 100);
        const id = await upload(a, "motion.webm", "video/webm", video);
        for (const member of members) await verifyPlayback(member, id, "video", "video/webm", video);
      });
      for (const { engine, browser } of active.filter(value => value.engine !== "firefox")) {
        await scenario(engine + " simulated touch viewport", async () => {
          const account = members.find(value => value.engine === engine)!;
          const context = await browser.newContext({
            ...devices[engine === "webkit" ? "iPhone 13" : "Pixel 7"], serviceWorkers: "block",
            storageState: await account.context.storageState(),
          });
          try {
            const page = await context.newPage();
            observe(page, engine + " touch");
            await page.goto(app + "/app");
            const cookies = page.getByRole("button", { name: "I Accept", exact: true });
            if (await cookies.isVisible()) await cookies.tap();
            await page.getByRole("button", { name: "Open documents" }).tap();
            await page.getByRole("heading", { name: "Structures and offline", exact: true }).tap();
            await expect(anchor(page)).toBeEditable({ timeout });
            await anchor(page).locator("p").first().tap();
            await expect(anchor(page)).toBeFocused();
            const toolbar = page.getByRole("toolbar", { name: "Formatting" });
            const bold = toolbar.getByRole("button", { name: "Bold (Ctrl+B)" });
            await bold.tap();
            await expect(bold).toBeEnabled();
            const layout = await page.evaluate(() => ({ viewport: window.innerWidth, scroll: document.documentElement.scrollWidth,
              app: document.querySelector(".workspace-app")?.getBoundingClientRect().width, touch: navigator.maxTouchPoints,
              overflow: [...document.querySelectorAll("body *")].filter(el => {
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.right > window.innerWidth + 1;
              }).map(el => [el.localName, el.className, Math.round(el.getBoundingClientRect().right)]).slice(0, 14) }));
            assert.ok(layout.scroll <= layout.viewport + 1, JSON.stringify(layout));
          } finally { await context.close(); }
        });
      }
      await scenario("frontend Yjs singleton and browser errors", async () => {
        assert.doesNotMatch(front.stderr + front.stdout, /Yjs was already imported/);
        assert.deepEqual(errors, []);
      });
      console.info("SC-06B", JSON.stringify({ passed, failed: cases, unavailable }));
      assert.deepEqual(cases, []);
      assert.deepEqual(unavailable, []);
    } finally { await Promise.all(active.map(({ browser }) => browser.close())); }
  });
}

void main().catch(error => {
  console.error(redactWorkspace(error instanceof Error ? error.stack ?? error.message : String(error)));
  process.exitCode = 1;
});
