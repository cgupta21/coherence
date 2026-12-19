import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium, expect, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import { AnchoredSlices } from "./prototypes/sc04d/anchored-slices";
import type { Fence, Pending } from "./prototypes/sc05b/command-client";
import { readUpdate } from "./prototypes/sc05c/outbox";
import { app, timeout, anchor, sync, content, signup, create, migrate, invite, openWorkspace, withWorkspace } from "./workspace-browser-fixture";

const undo = (page: Page) => page.getByRole("button", { name: "Undo (Ctrl+Z)", exact: true });
const redo = (page: Page) => page.getByRole("button", { name: "Redo (Ctrl+Y)", exact: true });
const insert = (page: Page, edge: "start" | "end", text: string) => anchor(page).evaluate((node, edit) => {
  const { view, state } = (node as HTMLElement & { editor: Editor }).editor;
  const at = edit.edge === "start" ? 1 : state.doc.content.size - 1;
  view.dispatch(state.tr.insertText(edit.text, at));
}, { edge, text });
const paragraph = (page: Page, operation: "split" | "join") => anchor(page).evaluate((node, command) => {
  const { view, state } = (node as HTMLElement & { editor: Editor }).editor;
  view.dispatch(command === "split" ? state.tr.split("[owner] Alpha".length + 1) : state.tr.join(state.doc.firstChild!.nodeSize));
}, operation);

type Frame = { type: string; code?: string; id?: string; request?: Pending };
type Checkpoint = Fence & { update: string };
const sourceMap = "sc04d:isolated-sources";

async function main() {
  await withWorkspace(async () => {
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
      "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    ].find(existsSync) });
    try {
      const contexts = await Promise.all([0, 1].map(() =>
        browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" })));
      const [owner, peer] = contexts;
      const [, peerEmail] = await Promise.all([signup(owner, "Historyowner"), signup(peer, "Historypeer")]);
      const [a, b] = await Promise.all(contexts.map(context => context.newPage()));
      const peerCommands: string[] = [];
      b.on("websocket", socket => {
        if (!new URL(socket.url()).pathname.endsWith("/ws/authority")) return;
        socket.on("framesent", ({ payload }) => {
          const { request } = JSON.parse(String(payload)) as Frame;
          if (request) peerCommands.push(request.id);
        });
      });
      const rejected: Frame[] = [];
      let holdRedo = false;
      let held: { request: Pending; release: () => void } | undefined;
      await a.routeWebSocket(/\/ws\/authority\?/, route => {
        const server = route.connectToServer();
        route.onMessage(payload => {
          const { request } = JSON.parse(String(payload)) as Frame;
          if (holdRedo && request?.command.kind === "redo") {
            held ??= { request, release: () => server.send(payload) };
          } else server.send(payload);
        });
        server.onMessage(payload => {
          const frame = JSON.parse(String(payload)) as Frame;
          if (frame.type === "rejected") rejected.push(frame);
          route.send(payload);
        });
      });
      await openWorkspace(a);
      for (const [kind, title] of [["Document", "Untitled Document"], ["Quick note", "Untitled Quick Note"]]) {
        const id = await create(a, kind, title);
        const authority = app + "/api/docs/" + id + "/authority";
        const read = async () => {
          const reply = await owner.request.get(authority);
          assert.equal(reply.status(), 200);
          return await reply.json() as Checkpoint;
        };
        const converge = async (text: string) => {
          await Promise.all([a, b].map(async page => {
            await expect.poll(() => content(page), { timeout }).toBe(text);
            await sync(page);
          }));
        };
        const body = a.locator(".tiptap");
        await expect(body).toBeEditable({ timeout });
        await body.focus();
        await a.keyboard.insertText("Alpha Bravo");
        await expect(body).toHaveText("Alpha Bravo");
        await sync(a);
        await migrate(a);
        const original = new Y.Doc({ gc: false });
        Y.applyUpdate(original, readUpdate((await read()).update));
        const originalModel = new AnchoredSlices(original);
        assert.equal(originalModel.document.textContent, "Alpha Bravo");
        // Migration retains an empty seed source. Resolve the live text's
        // document positions instead of relying on map insertion order.
        const first = originalModel.pointAt(3), second = originalModel.pointAt(9);
        assert.ok(first && second);
        const source = first.source;
        assert.equal(second.source, source);
        const originalSource = original.getMap<Y.XmlText>(sourceMap).get(source);
        assert.ok(originalSource);
        assert.equal(originalSource.toString(), "Alpha Bravo");
        const originalAnchors = [first, second];
        const originalPositions = originalAnchors.map(point => originalModel.position(point)!);
        originalModel.destroy();
        original.destroy();
        await invite(a, peerEmail, "editor");
        await openWorkspace(b);
        await b.getByRole("heading", { name: title, exact: true }).click();
        await converge("Alpha Bravo");
        for (const page of [a, b]) {
          await expect(undo(page)).toBeDisabled();
          await expect(redo(page)).toBeDisabled();
        }
        const beforeUnavailableUndo = peerCommands.length;
        await anchor(b).press("Control+z");
        await insert(a, "start", "[owner] ");
        await converge("[owner] Alpha Bravo");
        await expect(undo(a)).toBeEnabled({ timeout });
        await expect(undo(b)).toBeDisabled();
        assert.equal(peerCommands.length, beforeUnavailableUndo, "Unavailable Undo shortcut sent a command");
        await insert(b, "end", " [peer]");
        await converge("[owner] Alpha Bravo [peer]");
        await expect(undo(b)).toBeEnabled({ timeout });
        await undo(a).click();
        await converge("Alpha Bravo [peer]");
        await expect(redo(a)).toBeEnabled({ timeout });
        await expect(redo(b)).toBeDisabled();
        const priorPeerCommands = peerCommands.length;
        await anchor(b).press("Control+y");
        await anchor(b).press("Control+Shift+z");
        await undo(b).click();
        await converge("Alpha Bravo");
        assert.equal(peerCommands.length, priorPeerCommands + 1, "Unavailable Redo shortcuts sent a command");
        await expect(redo(b)).toBeEnabled({ timeout });
        await anchor(b).press("Control+y");
        await converge("Alpha Bravo [peer]");
        await redo(a).click();
        await converge("[owner] Alpha Bravo [peer]");
        await expect(redo(a)).toBeDisabled();

        const splitText = "[owner] Alpha\n Bravo [peer]";
        await paragraph(a, "split");
        await converge(splitText);
        await paragraph(a, "join");
        await converge("[owner] Alpha Bravo [peer]");
        await undo(a).click();
        await converge(splitText);
        await expect(redo(a)).toBeEnabled({ timeout });
        await expect(redo(b)).toBeDisabled();
        await redo(a).click();
        await converge("[owner] Alpha Bravo [peer]");

        await undo(a).click();
        await converge(splitText);
        await expect(redo(a)).toBeEnabled({ timeout });
        const beforeRace = await read();
        held = undefined;
        holdRedo = true;
        await redo(a).click();
        await expect.poll(() => Boolean(held), { timeout }).toBe(true);
        const stale = held!;
        await insert(a, "start", "[queued] ");
        const withQueued = "[queued] [owner] Alpha Bravo [peer]";
        await expect.poll(() => content(a), { timeout }).toBe("[queued] " + splitText);
        const acceptedId = randomUUID();
        const accepted = await owner.request.post(authority + "/commands", {
          headers: { Origin: app }, data: { ...stale.request, id: acceptedId },
        });
        assert.equal(accepted.status(), 200, await accepted.text());
        assert.equal((await accepted.json()).receipt.id, acceptedId);
        assert.equal((await read()).revision, beforeRace.revision + 1);
        stale.release();
        await expect.poll(() => rejected.find(frame => frame.id === stale.request.id)?.code, { timeout }).toBe("history-empty");
        holdRedo = false;
        await converge(withQueued);
        await expect(a.getByTitle("Recovery pending", { exact: true })).toHaveCount(0);
        await expect(redo(a)).toBeDisabled();

        await peer.setOffline(true);
        await expect(b.getByTitle("Offline — changes saved locally")).toBeVisible({ timeout });
        await expect(undo(b)).toBeDisabled();
        await peer.setOffline(false);
        await converge(withQueued);
        await expect(undo(b)).toBeEnabled({ timeout });
        await expect(redo(b)).toBeDisabled();
        const newWriter = await browser.newContext({ serviceWorkers: "block" });
        try {
          await newWriter.addCookies(await peer.cookies());
          const reopened = await newWriter.newPage();
          await openWorkspace(reopened);
          await reopened.getByRole("heading", { name: title, exact: true }).click();
          await sync(reopened);
          await expect(undo(reopened)).toBeDisabled();
          await expect(redo(reopened)).toBeDisabled();
        } finally { await newWriter.close(); }

        const current = await read();
        assert.equal(current.generation, beforeRace.generation);
        assert.equal(current.revision, beforeRace.revision + 2);
        const final = new Y.Doc({ gc: false });
        Y.applyUpdate(final, readUpdate(current.update));
        const finalModel = new AnchoredSlices(final);
        assert.equal(finalModel.document.textContent, withQueued);
        const sourceText = final.getMap<Y.XmlText>(sourceMap).get(source);
        assert.ok(sourceText);
        for (const [index, point] of originalAnchors.entries()) {
          const resolved = Y.createAbsolutePositionFromRelativePosition(point.cut, final, false);
          assert.equal(resolved?.type, sourceText);
          assert.equal(resolved?.index, [2, 8][index]);
          const position = originalPositions[index];
          assert.deepEqual(finalModel.position(point), { block: position.block, offset: "[queued] [owner] ".length + position.offset });
        }
        finalModel.destroy();
        final.destroy();
        console.info(kind + " PASS: writer-specific history, split/join, stale Redo with queued edit, reconnect and original anchors");
      }
    } finally { await browser.close(); }
  });
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
