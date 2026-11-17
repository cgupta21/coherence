/** Continuous native typing through the real page, persistence and sync hook. */
import "fake-indexeddb/auto";
import "./dom-setup";
import React from "react";
import assert from "node:assert/strict";
import * as Y from "yjs";
import * as sync from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { act, click, document, installFetch, mount, must, mustLabel, settle, win } from "./ui";

const user = { id: "typing-user", name: "Typing User", email: "typing@example.test", bio: "", organization: "", location: "" };
const docs = ["doc", "note"].map((category, i) => ({ id: `typing-${category}`, category, title: `Typing ${category}`, workspace: "", tags: [], role: "owner", content: "Start ", wordCount: 1, updatedAt: 2 - i, deletedAt: null, starred: false }));
const serverDocs = new Map(docs.map((d) => {
  const ydoc = new Y.Doc();
  ydoc.getMap("meta").set("title", d.title);
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText("Start ")]);
  ydoc.getXmlFragment("default").insert(0, [p]);
  return [d.id, ydoc];
}));
const frame = (type: number, write: (e: encoding.Encoder) => void) => {
  const e = encoding.createEncoder(); encoding.writeVarUint(e, type); write(e); return encoding.toUint8Array(e);
};
const sockets: Socket[] = [];
class Socket {
  static OPEN = 1;
  readyState = 0;
  binaryType = "";
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: Uint8Array }) => void) | null = null;
  onerror = null;
  server: Y.Doc;
  acknowledgements = 0;
  constructor(url: string) {
    this.server = serverDocs.get(new URL(url).searchParams.get("doc")!)!;
    sockets.push(this);
    setTimeout(() => {
      if (this.readyState === 3) return;
      this.readyState = 1; this.onopen?.();
      this.receive(frame(0, (e) => sync.writeSyncStep1(e, this.server)));
    }, 5);
  }
  close() { this.readyState = 3; }
  receive(data: Uint8Array) { if (this.readyState === 1) this.onmessage?.({ data }); }
  send(data: Uint8Array) {
    const d = decoding.createDecoder(data);
    const type = decoding.readVarUint(d);
    if (type === 0) {
      const reply = encoding.createEncoder(); encoding.writeVarUint(reply, 0);
      sync.readSyncMessage(d, reply, this.server, this);
      if (encoding.length(reply) > 1) setTimeout(() => this.receive(encoding.toUint8Array(reply)), 0);
    } else if (type === 3) {
      const sequence = decoding.readVarUint(d);
      setTimeout(() => {
        this.acknowledgements++;
        this.receive(frame(3, (e) => { encoding.writeVarUint(e, sequence); encoding.writeVarUint(e, 1); }));
      }, 5);
    }
  }
}
(globalThis as { WebSocket: unknown }).WebSocket = Socket;
(win as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const navPath = require.resolve("next/navigation");
(require.cache as Record<string, unknown>)[navPath] = { id: navPath, filename: navPath, loaded: true, exports: { useRouter: () => ({ replace() {}, push() {} }), usePathname: () => "/app" } };
installFetch((c) => {
  if (c.url.endsWith("/api/me")) return { user };
  if (c.url.endsWith("/api/docs")) return { docs };
  if (c.url.endsWith("/api/docs?trash=1")) return { docs: [] };
  if (c.url.endsWith("/ws-ticket")) return { ticket: "test" };
  if (c.url.endsWith("/api/workspaces")) return { workspaces: [] };
  if (c.url.endsWith("/activity")) return { activity: [] };
  if (c.url.endsWith("/collaborators")) return { collaborators: [] };
  return {};
});
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Page = require("../src/app/app/page").default;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ThemeProvider } = require("../src/context/ThemeContext");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AuthProvider } = require("../src/context/AuthContext");

async function main() {
  const m = await mount(<ThemeProvider><AuthProvider><Page /></AuthProvider></ThemeProvider>);
  for (let i = 0; i < 10; i++) await settle(60);
  for (const category of ["doc", "note"]) {
    if (category === "note") {
      await click(Array.from(m.container.querySelectorAll("h3")).find((el) => el.textContent === "Typing note")!);
      for (let i = 0; i < 10; i++) await settle(60);
    }
    assert.equal(mustLabel<HTMLInputElement>(m.container, "Document title").value, `Typing ${category}`);
    const body = must<HTMLElement>(m.container, ".ProseMirror");
    const socket = sockets.at(-1)!;
    await act(async () => {
      body.focus();
      const text = body.querySelector("p")!.firstChild!;
      document.getSelection()!.collapse(text, text.textContent!.length);
    });
    for (const char of "continuous") {
      assert.equal(document.activeElement, body, `focus before ${char}`);
      await act(async () => {
        const text = body.querySelector("p")!.firstChild!;
        text.textContent += char;
        document.getSelection()!.collapse(text, text.textContent!.length);
        // A peer types on the same line before our DOM observer processes the key.
        const vector = Y.encodeStateVector(socket.server);
        const paragraph = socket.server.getXmlFragment("default").get(0) as Y.XmlElement;
        (paragraph.get(0) as Y.XmlText).insert(0, "r");
        socket.receive(frame(0, (e) => sync.writeUpdate(e, Y.encodeStateAsUpdate(socket.server, vector))));
      });
      await settle(200);
      assert.equal(must(m.container, ".ProseMirror"), body, "editor DOM stays mounted");
      assert.equal(body.getAttribute("contenteditable"), "true");
      assert.equal(document.activeElement, body, `${category} focus after ${char}`);
      const selection = document.getSelection()!;
      assert.ok(body.contains(selection.anchorNode), `${category} caret stays inside the editor`);
      assert.equal(selection.anchorOffset, selection.anchorNode!.textContent!.length, "caret stays after the typed character");
    }
    assert.equal(body.textContent, "rrrrrrrrrrStart continuous");
    assert.equal(socket.server.getXmlFragment("default").toString(), "<paragraph>rrrrrrrrrrStart continuous</paragraph>");
    assert.ok(socket.acknowledgements >= 10, "typing crosses server acknowledgement renders");
  }
  await m.unmount();
  for (const doc of serverDocs.values()) doc.destroy();
  console.log("Continuous document and quick-note typing with live sync: ALL PASSED");
  process.exit(0);
}
main().catch((error) => { console.error(error); process.exit(1); });
