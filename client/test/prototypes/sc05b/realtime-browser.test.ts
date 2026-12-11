import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import type { Editor } from "@tiptap/core";
import { chromium, expect, type Page } from "@playwright/test";
import * as Y from "yjs";
import { AnchoredSlices } from "../sc04d/anchored-slices";

const ephemeralPort = () => new Promise<number>((resolve, reject) => {
  const server = createServer().once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    server.close(error => error || !address || typeof address === "string" ? reject(error ?? new Error("No test port")) : resolve(address.port));
  });
});
const run = promisify(execFile);

const offlineMode = process.env.SC05C_BROWSER === "1";
test(offlineMode ? "real Chromium editors replay durable offline branches" :
  "real Chromium editors synchronize direction, reordered delivery and recovered receipts", async t => {
  const directory = mkdtempSync(join(tmpdir(), "coherence-sc05a-browser-"));
  const port = await ephemeralPort();
  const backend = "http://127.0.0.1:" + port;
  const origin = "http://127.0.0.1:" + await ephemeralPort();
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test", DATABASE_URL: "", TEST_DATABASE_URL: "", PGLITE_DATA_DIR: directory,
    CLIENT_ORIGIN: origin, JWT_SECRET: randomBytes(32).toString("hex"), SINGLE_INSTANCE_LOCK: "off",
    COHERENCE_EXPERIMENTAL_AUTHORITY: "1", PORT: String(port) };
  await run("bun", ["test/command-fixture.ts", "realtime"], { cwd: resolve("../server"), env, windowsHide: true });
  const bundle = await run("bun", ["build", `test/prototypes/${offlineMode ? "sc05c" : "sc05b"}/browser.ts`, "--target=browser",
    "--banner=var process={env:{NODE_ENV:'production',NEXT_PUBLIC_API_URL:'',NEXT_PUBLIC_WS_URL:''}};"],
  { encoding: "buffer", maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  const frontend = createHttp((request, response) => {
    if (request.url === "/sc05b-editor.js") {
      response.writeHead(200, { "Content-Type": "text/javascript" }).end(bundle.stdout);
    } else if (request.url === "/sc05b-fixture") {
      response.writeHead(200, {
        "Content-Type": "text/html",
        "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src " +
          backend + " " + backend.replace("http:", "ws:"),
      }).end("<!doctype html><meta charset=utf-8><style>.coh-remote-caret{position:relative}.coh-remote-caret span{position:absolute;font-size:11px;top:-1em;white-space:nowrap}</style>" +
        '<main><p id="status" role="status"></p><p id="warning" role="alert"></p><div id="presence"></div>' +
        (offlineMode ? '<button id="offline-bold">Bold</button>' : '') +
        '<button id="download-recovery" hidden>Download draft</button><button id="archive-recovery" hidden>Archive and resume</button>' +
        '<div id="editor"></div></main>' +
        '<script type="module" src="/sc05b-editor.js"></script>');
    } else response.writeHead(request.url === "/favicon.ico" ? 204 : 404).end();
  });
  await new Promise<void>((resolve, reject) =>
    frontend.once("error", reject).listen(Number(new URL(origin).port), "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { frontend.closeAllConnections(); frontend.close(() => resolve()); }));
  const child = spawn("bun", ["src/index.ts"], { cwd: resolve("../server"), env, windowsHide: true });
  let logs = "";
  const capture = (value: Buffer) => { logs = (logs + value.toString()).slice(-15_000); };
  child.stderr.on("data", capture);
  child.stdout.on("data", capture);
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = new Promise<void>(resolve => child.once("exit", () => resolve()));
      child.kill();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([exited, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Server exit timeout")), 5000); })]); }
      finally { clearTimeout(timer); }
    }
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    rmSync(directory, { recursive: true, force: true });
  });
  const deadline = performance.now() + 12000;
  while (true) {
    try { if ((await fetch(backend + "/health", { signal: AbortSignal.timeout(500) })).ok) break; }
    catch { /* Await the synthetic fixture listener. */ }
    if (performance.now() >= deadline || child.exitCode !== null) throw new Error(logs);
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  const executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find(existsSync);
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const cookies = await Promise.all(Array.from({ length: 10 }, async (_, i) => {
    const response = await fetch(backend + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ email: "matrix-user-" + i + "@example.test", password: "synthetic-phase05-pass" }) });
    assert.ok(response.ok, await response.text());
    return response.headers.get("set-cookie")!.split(";")[0].split("=")[1];
  }));
  const home = async (page: Page, line: number, offset: number) => {
    const target = page.locator(".tiptap p").nth(line);
    await target.click();
    await target.evaluate((element, relative) => {
      const { editor } = element.closest(".tiptap") as HTMLElement & { editor: Editor };
      const at = editor.view.posAtDOM(element, 0) + relative;
      if (!editor.commands.setTextSelection(at)) throw new Error("Failed to place browser text caret");
    }, offset);
  };
  const rows = (page: Page) => page.locator(".tiptap").evaluate(element =>
    (element as HTMLElement & { editor: Editor }).editor.state.doc.content.content.map(child => child.textContent));
  for (const [category, count] of [["doc", 2], ["note", 2], ["doc", 5], ["note", 5], ["doc", 10], ["note", 10]] as const) {
    if (process.env.SC05B_BROWSER_CASE && process.env.SC05B_BROWSER_CASE !== category + "-" + count) continue;
    if (offlineMode && count !== 5) continue;
    await t.test(category + " " + count, async sub => {
      const doc = "sc05b-" + category + "-" + count;
      const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
      sub.after(async () => { for (const context of contexts) await context.close(); });
      const errors: string[] = [];
      let loss = false;
      let droppedReceipt = false, duplicated = false, delayed = false;
      const fault = count === 2 && category === "doc";
      const pages = await Promise.all(cookies.slice(0, count).map(async (cookie, i) => {
        const context = await browser.newContext({ serviceWorkers: "block" });
        contexts.push(context);
        await context.addCookies([{ name: "coherence_token", value: cookie, url: origin }]);
        await context.addInitScript(config => { Object.assign(window, { sc05bFixture: config }); },
          { document: doc, user: "matrix-user-" + i, tab: "browser-" + i, backend });
        const page = await context.newPage();
        page.on("pageerror", error => errors.push(error.message));
        const diagnostics: string[] = [];
        page.on("response", response => {
          if (response.url().endsWith("/authority/ticket")) diagnostics.push("ticket " + response.status());
        });
        page.on("console", message => {
          if (message.type() === "error") {
            const sanitized = message.text().replace(/[?&]ticket=[^'"\s]+/g, "?ticket=[redacted]");
            diagnostics.push(sanitized);
            errors.push(sanitized);
          }
        });
        if (offlineMode && i === 0) await page.routeWebSocket(/\/ws\/authority\?/, route => {
          const remote = route.connectToServer();
          remote.onMessage(raw => {
            const frame = JSON.parse(String(raw));
            if (!loss && frame.type === "receipt") { loss = true; return; }
            route.send(raw);
          });
        });
        if (!offlineMode && fault) await page.routeWebSocket(/\/ws\/authority\?/, route => {
          const remote = route.connectToServer();
          let held: string | undefined;
          remote.onMessage(raw => {
            const message = JSON.parse(String(raw));
            if (i === 0 && message.type === "receipt" && !droppedReceipt) { droppedReceipt = true; return; }
            if (i === 1 && message.type === "revision" && !delayed) {
              if (!held) { held = String(raw); return; }
              delayed = true;
              route.send(raw);
              route.send(held);
              held = undefined;
              return;
            }
            route.send(raw);
            if (i === 0 && message.type === "revision" && !duplicated) { duplicated = true; route.send(raw); }
          });
        });
        await page.goto(origin + "/sc05b-fixture");
        try { await expect(page.getByRole("status")).toHaveText("Synced"); }
        catch (error) {
          throw new Error(JSON.stringify({ warning: await page.getByRole("alert").textContent(), diagnostics, errors }), { cause: error });
        }
        return page;
      }));
      if (offlineMode) {
        const [first, second, online] = pages;
        const devtools = await contexts[0].newCDPSession(first);
        const heapBefore = (await devtools.send("Runtime.getHeapUsage")).usedSize;
        const replayTimes: number[] = [];
        async function isolate(page: Page) {
          // Leave the static fixture document reachable for a genuine reload.
          await page.route(backend + "/**", route => route.abort("internetdisconnected"));
          await page.routeWebSocket(/\/ws\/authority\?/, route => route.close({ code: 1000, reason: "isolated" }));
          await page.evaluate(() => {
            const client = (window as unknown as { sc05bClient: { socket?: WebSocket } }).sc05bClient;
            client.socket?.close();
          });
          await expect(page.getByRole("status")).toHaveText("Offline");
        }
        async function reconnect(page: Page) {
          await page.unroute(backend + "/**");
          // The newest Playwright socket route applies to future reconnects.
          await page.routeWebSocket(/\/ws\/authority\?/, route => {
            const remote = route.connectToServer();
            remote.onMessage(raw => {
              const frame = JSON.parse(String(raw));
              if (frame.type === "receipt" && !frame.duplicate && Number.isFinite(frame.replayMs)) replayTimes.push(frame.replayMs);
              if (page === first && !loss && frame.type === "receipt") {
                loss = true;
                if (category === "doc") route.close({ code: 1000, reason: "interrupt after commit" });
                return;
              }
              route.send(raw);
            });
          });
        }
        // Two offline authors start at the same fence. An online participant
        // edits a disjoint line before either of them reconnects.
        await Promise.all([isolate(first), isolate(second)]);
        await home(first, 0, 1);
        for (const letter of "abcdefghijklmnop") await first.keyboard.insertText(letter);
        await first.keyboard.press("Enter");
        await first.keyboard.insertText("MID");
        await first.keyboard.press("Control+z");
        await first.keyboard.press("Control+Shift+z");
        await home(first, 1, 3);
        await first.keyboard.press("Shift+ArrowLeft");
        await expect.poll(() => first.locator(".tiptap").evaluate(element => {
          const { state } = (element as HTMLElement & { editor: Editor }).editor;
          return state.doc.textBetween(state.selection.from, state.selection.to);
        })).toBe("D");
        await first.getByRole("button", { name: "Bold" }).click();
        await expect.poll(() => rows(first)).toEqual(["Aabcdefghijklmnop", "MIDlpha", "Bravo"]);
        await expect(first.locator(".tiptap strong")).toHaveText("D");
        await expect(first.locator("#editor")).toHaveAttribute("data-pending", "21");
        await home(second, 0, 4);
        await second.keyboard.press("Delete");
        await second.keyboard.insertText("YZ");
        await second.keyboard.press("End");
        await second.keyboard.press("Delete"); // join Alpha with Bravo
        await expect.poll(() => rows(second)).toEqual(["AlphYZBravo"]);
        await home(online, 1, 1);
        await online.keyboard.insertText("ONLINE");
        await expect.poll(() => rows(pages[3])).toEqual(["Alpha", "BONLINEravo"]);
        const twin = await contexts[0].newPage();
        await twin.goto(origin + "/sc05b-fixture");
        await expect(twin.getByRole("status")).toHaveText("Open in another tab");
        await twin.close();
        const bytes = Number(await first.locator("#editor").getAttribute("data-outbox-bytes"));
        const heapPending = (await devtools.send("Runtime.getHeapUsage")).usedSize;
        await first.reload();
        await expect(first.getByRole("status")).toHaveText("Offline");
        await expect.poll(() => rows(first)).toEqual(["Aabcdefghijklmnop", "MIDlpha", "Bravo"]);
        await expect(first.locator(".tiptap strong")).toHaveText("D");
        const begin = performance.now();
        const order = category === "doc" ? [first, second] : [second, first];
        for (const page of order) {
          await reconnect(page);
          try { await expect(page.getByRole("status")).toHaveText("Synced", { timeout: 12000 }); }
          catch (error) {
            throw new Error(JSON.stringify({ warning: await page.getByRole("alert").textContent(),
              rows: await rows(page), pending: await page.locator("#editor").getAttribute("data-pending") }), { cause: error });
          }
          await expect(page.locator("#editor")).toHaveAttribute("data-pending", "0");
        }
        assert.ok(loss);
        const expected = ["Aabcdefghijklmnop", "MIDlphYZBONLINEravo"];
        for (const page of pages) {
          await expect.poll(() => rows(page)).toEqual(expected);
          await expect(page.locator(".tiptap strong")).toHaveText("D");
        }
        const checkpoint = await fetch(backend + "/api/docs/" + doc + "/authority", {
          headers: { Cookie: "coherence_token=" + cookies[0], Origin: origin },
        });
        assert.ok(checkpoint.ok, await checkpoint.clone().text());
        const stored = await checkpoint.json();
        assert.equal(stored.revision, 25);
        const replay = new Y.Doc({ gc: false });
        const persisted = new AnchoredSlices(replay);
        try {
          Y.applyUpdate(replay, Buffer.from(stored.update, "base64"));
          assert.deepEqual(persisted.document.content.content.map(child => child.textContent), expected);
          assert.equal(persisted.layout().rejected.length, 0);
        } finally { persisted.destroy(); replay.destroy(); }
        await online.reload();
        await expect.poll(() => rows(online)).toEqual(expected);
        assert.equal(replayTimes.length, 24);
        replayTimes.sort((a, b) => a - b);
        sub.diagnostic(`25 commits, first outbox ${bytes} bytes, reconnect and convergence ${(performance.now() - begin).toFixed(1)} ms, authority replay p50 ${replayTimes[12].toFixed(1)} ms and max ${replayTimes.at(-1)!.toFixed(1)} ms, Chromium page heap ${(heapBefore / 1024 ** 2).toFixed(1)} to ${(heapPending / 1024 ** 2).toFixed(1)} MiB`);
        const returning = pages[4];
        await isolate(returning);
        await home(returning, 0, 1);
        await returning.keyboard.insertText("SEALED-DRAFT");
        const { format, generation, revision, digest } = stored;
        const seal = await fetch(backend + "/api/docs/" + doc + "/authority/seal", {
          method: "POST", headers: { Cookie: "coherence_token=" + cookies[0], Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify({ base: { format, generation, revision, digest }, revokeOutstanding: true }),
        });
        assert.ok(seal.ok, await seal.clone().text());
        await reconnect(returning);
        await expect(returning.getByRole("status")).toHaveText("Recovery pending");
        const downloaded = returning.waitForEvent("download");
        await returning.getByRole("button", { name: "Download draft" }).click();
        const saved = JSON.parse(readFileSync(await (await downloaded).path(), "utf8"));
        assert.match(JSON.stringify(saved.authoredDocument), /SEALED-DRAFT/);
        assert.equal(saved.items[0].outcome, "recover");
        await expect.poll(() => rows(online)).toEqual(expected);
        await expect(returning.locator(".tiptap")).toHaveAttribute("contenteditable", "true");
        await home(returning, 0, 1);
        await returning.keyboard.insertText("FRESH");
        await expect.poll(() => rows(online)).toEqual(["AFRESH" + expected[0].slice(1), expected[1]]);
        const retainedDownload = returning.waitForEvent("download");
        await returning.getByRole("button", { name: "Download draft" }).click();
        const retainedDraft = JSON.parse(readFileSync(await (await retainedDownload).path(), "utf8"));
        assert.deepEqual(retainedDraft.authoredDocument, saved.authoredDocument);
        assert.deepEqual(errors.filter(error => !error.includes("net::ERR_INTERNET_DISCONNECTED")), []);
        return;
      }
      const begin = performance.now();
      await Promise.all(pages.map(async (page, i) => {
        await home(page, 0, 1);
        await page.keyboard.insertText(String(i));
      }));
      for (const page of pages) await expect(page.locator("#editor")).toHaveAttribute("data-revision", String(count), { timeout: 12000 });
      const converge = performance.now() - begin;
      const texts = await Promise.all(pages.map(async page => (await rows(page))[0]));
      assert.match(texts[0], /^A[0-9]+lpha$/);
      assert.equal([...texts[0]!.slice(1, -4)].sort().join(""), pages.map((_, i) => String(i)).join(""));
      assert.ok(texts.every(text => text === texts[0]));
      for (const page of pages) await expect(page.getByRole("status")).toHaveText("Synced", { timeout: 8000 });
      if (fault) assert.ok(droppedReceipt && duplicated && delayed);
      await home(pages[0], 0, 3);
      await pages[0].keyboard.press("Shift+ArrowLeft");
      await expect(pages[1].locator('.coh-remote-caret[data-direction="backward"]')).toContainText("matrix-user-0");
      await expect(pages[1].locator(".coh-remote-selection")).toBeVisible();
      await expect(pages[1].locator("#presence")).toContainText("matrix-user-0");
      const firstPage = pages[0], secondPage = pages[1];
      await Promise.all([
        (async () => { await home(firstPage, 0, 1); await firstPage.keyboard.insertText("!"); })(),
        (async () => { await home(secondPage, 1, 1); await secondPage.keyboard.insertText("?"); })(),
      ]);
      for (const page of pages) {
        await expect(page.locator("#editor")).toHaveAttribute("data-revision", String(count + 2), { timeout: 12000 });
        await expect.poll(() => rows(page)).toEqual(["A!" + texts[0].slice(1), "B?ravo"]);
      }
      if (fault) {
        await home(firstPage, 0, 1);
        await firstPage.keyboard.type("uv");
        await expect.poll(() => rows(secondPage), { timeout: 10000 }).toEqual(["Auv!" + texts[0].slice(1), "B?ravo"]);
        await expect(firstPage.getByRole("status")).toHaveText("Synced");
        await firstPage.evaluate(() => {
          const { sc05bClient: transport } = window as Window & {
            sc05bClient?: { submit(edit: { kind: "steps"; steps: unknown[] }): boolean };
          };
          if (!transport?.submit({ kind: "steps", steps: [{ stepType: "unsupportedFixtureStep" }] })) {
            throw new Error("Expected to submit an experiment recovery fixture");
          }
        });
        await expect(firstPage.getByRole("status")).toHaveText("Recovery pending");
        const downloading = firstPage.waitForEvent("download");
        await firstPage.getByRole("button", { name: "Download draft" }).click();
        const recovered = JSON.parse(readFileSync(await (await downloading).path(), "utf8"));
        assert.equal(recovered.draft.command.steps[0].stepType, "unsupportedFixtureStep");
        await firstPage.getByRole("button", { name: "Archive and resume" }).click();
        await expect(firstPage.getByRole("status")).toHaveText("Synced");
        await expect.poll(() => rows(firstPage)).toEqual(["Auv!" + texts[0].slice(1), "B?ravo"]);
      }
      sub.diagnostic("Same-cursor burst converged in " + converge.toFixed(1) + " ms including browser input and render");
      assert.deepEqual(errors, []);
    });
  }
});
