import "./dom-setup";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { trackDocumentPresence } from "../src/lib/sync/presence";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function main() {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  awareness.setLocalState({ user: { id: "u" }, cursor: { anchor: 1, head: 3 }, editing: true, typing: true });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  const stop = trackDocumentPresence(awareness, 20);
  assert.equal(awareness.getLocalState()?.away, false);
  await sleep(35);
  assert.equal(awareness.getLocalState()?.away, true);
  assert.equal(awareness.getLocalState()?.cursor, null);
  assert.equal(awareness.getLocalState()?.editing, false);
  window.dispatchEvent(new Event("keydown"));
  assert.equal(awareness.getLocalState()?.away, false);
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(awareness.getLocalState()?.away, true);
  stop();
  const before = awareness.meta.get(doc.clientID)?.clock;
  window.dispatchEvent(new Event("keydown"));
  await sleep(35);
  assert.equal(awareness.meta.get(doc.clientID)?.clock, before, "destroyed sessions have no listeners or idle timers");
  awareness.destroy(); doc.destroy();
  console.log("Presence idle, visibility, cursors and lifecycle: ALL PASSED");
}
main().catch((error) => { console.error(error); process.exit(1); });
