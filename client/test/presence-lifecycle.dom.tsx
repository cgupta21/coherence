import "./dom-setup";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { trackDocumentPresence } from "../src/lib/sync/presence";
import { bindCollaborationSession } from "../src/lib/sync/collaborationSession";
import { setUnauthorizedHandler } from "../src/lib/api";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function checkTicketOwnership() {
  Object.assign(globalThis, { indexedDB: new IDBFactory(), IDBKeyRange });
  const originalFetch = globalThis.fetch;
  const requests: ((response: Response) => void)[] = [];
  let expirations = 0;
  setUnauthorizedHandler(() => { expirations++; });
  globalThis.fetch = async (input) => {
    assert.match(String(input), /\/api\/ws-ticket$/);
    return new Promise(resolve => requests.push(resolve));
  };
  const bindings: (() => void)[] = [];
  function open(docId: string) {
    return new Promise<void>(ready => {
      const dispose = bindCollaborationSession({
        docId, userId: "local-fixture", userName: "Fixture", userAvatar: null, color: "#96553a",
        forcedOffline: false, onDeniedRef: { current: undefined },
        setCore(core) { core?.provider.connect(); },
        setLocalLoaded(loaded) { if (loaded) ready(); },
        setHasState() {}, setDenied() {},
      });
      bindings.push(dispose);
    });
  }
  const unauthorized = () => Response.json({ error: "Fixture session expired" }, { status: 401 });
  try {
    await open("retired-ticket");
    bindings[0]();
    await open("active-ticket");
    assert.equal(requests.length, 2);
    requests[0](unauthorized());
    await sleep(0);
    assert.equal(expirations, 0, "the API must not apply a late 401 side effect from a retired binding");
    requests[1](unauthorized());
    await sleep(0);
    assert.equal(expirations, 1, "the active provider still reports session expiry exactly once");
  } finally {
    bindings.forEach(dispose => dispose());
    globalThis.fetch = originalFetch;
    setUnauthorizedHandler(null);
  }
}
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
  await checkTicketOwnership();
  console.log("Presence idle, visibility, cursors and lifecycle: ALL PASSED");
}
main().catch((error) => { console.error(error); process.exit(1); });
