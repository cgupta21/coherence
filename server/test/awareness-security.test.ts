import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import * as syncProtocol from "y-protocols/sync";
import { sanitizeAwareness, takeAwarenessToken } from "../src/awareness";
import { CODE_ASSETS, CODE_PATHS, CODE_REMOVED, codeText } from "../src/codeWorkspace";
import { getRoom, onOpen, onMessage, onClose } from "../src/sync";
import { db, now, uid } from "../src/db";

function context(category = "doc") { return { doc: new Y.Doc(), category, userId: "verified", userName: "Verified", avatar: "/avatars/pixel-cat.svg" }; }
const position = (text: Y.Text | Y.XmlText, index = 0) => JSON.parse(JSON.stringify(Y.createRelativePositionFromTypeIndex(text, index)));
function wire(id: number, clock: number, state: unknown, extra = false) {
  const inner = encoding.createEncoder(); encoding.writeVarUint(inner, 1); encoding.writeVarUint(inner, id); encoding.writeVarUint(inner, clock); encoding.writeVarString(inner, JSON.stringify(state));
  if (extra) encoding.writeVarUint(inner, 0);
  const frame = encoding.createEncoder(); encoding.writeVarUint(frame, 1); encoding.writeVarUint8Array(frame, encoding.toUint8Array(inner)); return encoding.toUint8Array(frame);
}
describe("bounded Awareness schema", () => {
  test("identity, avatar and CSS colors come from authenticated metadata", () => {
    const c = context(), result = sanitizeAwareness({ user: { id: "spoof", name: "spoof", color: "url(https://example.test)", colorLight: "red", avatar: "javascript:bad" } }, c)!;
    expect(result.user).toMatchObject({ id: "verified", name: "Verified", avatar: "/avatars/pixel-cat.svg" });
    expect((result.user as { color: string }).color).toMatch(/^#[0-9a-f]{6}$/); c.doc.destroy();
  });
  test("unknown nested data, prototype keys, wrong types and oversized fields cannot escape", () => {
    const c = context(), input = JSON.parse('{"__proto__":{"polluted":true},"constructor":{},"unknown":{"a":[1]},"away":"yes","editing":[],"typing":"true","file":"' + "x".repeat(2048) + '"}');
    const result = sanitizeAwareness(input, c)!;
    expect(Object.hasOwn(result, "__proto__")).toBe(false); expect(Object.hasOwn(result, "constructor")).toBe(false); expect(result.unknown).toBeUndefined(); expect(result.file).toBeUndefined(); expect(result.away).toBe(false); expect(result.editing).toBe(false); expect(result.typing).toBe(false); expect(({} as { polluted?: boolean }).polluted).toBeUndefined(); c.doc.destroy();
  });
  test("non-object states reject; null is an actual disconnect", () => {
    const c = context(); for (const input of [[], false, 42, "bad"]) expect(() => sanitizeAwareness(input, c)).toThrow(); expect(sanitizeAwareness(null, c)).toBeNull(); c.doc.destroy();
  });
  test("real rich-text relative positions retain anchors after concurrent insertion", () => {
    const c = context(), text = new Y.XmlText(); c.doc.getXmlFragment("default").push([text]); text.insert(0, "abc");
    const anchor = position(text, 2), result = sanitizeAwareness({ cursor: { anchor, head: anchor } }, c)!;
    text.insert(0, "prefix"); const cursor = result.cursor as { anchor: object };
    expect(Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(cursor.anchor), c.doc)?.index).toBe(8); c.doc.destroy();
  });
  test("invalid absolute offsets, IDs, associations and cross-root cursors normalize to null", () => {
    const c = context(), other = c.doc.getText("unrelated"); other.insert(0, "secret");
    for (const anchor of [1, [], { type: { client: "x", clock: -1 } }, { tname: "default", assoc: 1e20 }, { tname: "missing" }, position(other)]) expect(sanitizeAwareness({ cursor: { anchor, head: anchor } }, c)?.cursor).toBeNull(); c.doc.destroy();
  });
  test("code references use immutable format 2 identity across rename and clear after deletion", () => {
    const c = context("code"), id = "text:stable"; c.doc.getMap(CODE_PATHS).set(id, "old.ts"); const text = codeText(c.doc, id); text.insert(0, "abc"); const anchor = position(text, 1);
    const input = { file: id, cursor: { anchor, head: anchor } };
    expect(sanitizeAwareness(input, c)?.cursor).not.toBeNull(); c.doc.getMap(CODE_PATHS).set(id, "renamed.ts"); expect(sanitizeAwareness(input, c)?.file).toBe(id);
    expect(sanitizeAwareness({ ...input, file: "renamed.ts" }, c)?.file).toBeUndefined(); c.doc.getMap(CODE_REMOVED).set(id, true); expect(sanitizeAwareness(input, c)?.cursor).toBeNull(); c.doc.destroy();
  });
  test("code cursor positions remain directly resolvable after JSON transport", () => {
    const c = context("code"), id = "text:cursor";
    c.doc.getMap(CODE_PATHS).set(id, "cursor.txt");
    const text = codeText(c.doc, id);
    text.insert(0, "abc");
    try {
      const cursor = { anchor: { tname: position(text).tname, item: position(text).item },
        head: { tname: position(text, 3).tname } };
      const state = JSON.parse(JSON.stringify(sanitizeAwareness({ file: id, cursor }, c)));
      expect(state.cursor.anchor.type).toBeNull();
      expect(state.cursor.head.item).toBeNull();
      expect(Y.createAbsolutePositionFromRelativePosition(state.cursor.anchor, c.doc)?.index).toBe(0);
      expect(Y.createAbsolutePositionFromRelativePosition(state.cursor.head, c.doc)?.index).toBe(3);
    } finally { c.doc.destroy(); }
  });
  test("legacy code text IDs remain supported by format 2", () => {
    const c = context("code"); c.doc.getMap("files").set("README.md", new Y.Text("legacy")); expect(sanitizeAwareness({ file: "legacy:text:README.md" }, c)?.file).toBe("legacy:text:README.md"); c.doc.destroy();
  });
  test("binary asset viewing preserves file presence without creating a text cursor root", () => {
    const c = context("code"); c.doc.getMap(CODE_PATHS).set("asset:pdf", "preview.pdf"); c.doc.getMap(CODE_ASSETS).set("asset:pdf", { id: "upload" });
    const result = sanitizeAwareness({ file: "asset:pdf", cursor: { anchor: { tname: "default" }, head: { tname: "default" } } }, c)!;
    expect(result.file).toBe("asset:pdf"); expect(result.cursor).toBeNull(); expect(c.doc.share.has("codeTextV2:asset:pdf")).toBe(false);
    c.doc.getMap("assets").set("legacy.png", { id: "upload" }); expect(sanitizeAwareness({ file: "legacy:asset:legacy.png" }, c)?.file).toBe("legacy:asset:legacy.png"); c.doc.destroy();
  });
  test("slides preserve only existing slide and element references", () => {
    const c = context("slides"); c.doc.getArray("slides").push([new Y.Map(Object.entries({ id: "slide", elements: new Y.Array() }))]); const slide = c.doc.getArray<Y.Map<unknown>>("slides").get(0); (slide.get("elements") as Y.Array<Y.Map<unknown>>).push([new Y.Map(Object.entries({ id: "element" }))]);
    expect(sanitizeAwareness({ slide: "slide", selected: "element", editing: "element" }, c)).toMatchObject({ slide: "slide", selected: "element", editing: "element" });
    expect(sanitizeAwareness({ slide: "slide", selected: "missing", editing: "missing" }, c)).toMatchObject({ selected: null, editing: false }); expect(sanitizeAwareness({ slide: "missing" }, c)?.slide).toBeUndefined(); c.doc.destroy();
  });
  test("worksheet cell/range values are bounded and row/column ordering is canonical", () => {
    const c = context("sheet"); c.doc.getArray("sheets").push([new Y.Map(Object.entries({ id: "sheet", nrows: 100, ncols: 26 }))]);
    const result = sanitizeAwareness({ sheetActive: { sheetId: "sheet", r: 2, c: 1 }, sheetRange: { sheetId: "sheet", r1: 8, c1: 4, r2: 1, c2: 0 }, sheetEditing: { sheetId: "sheet", r: 0, c: 0, value: "=1+2" } }, c)!;
    expect(result).toMatchObject({ file: "sheet!B3", sheetRange: { sheetId: "sheet", r1: 1, c1: 0, r2: 8, c2: 4 } });
    for (const cell of [{ sheetId: "missing", r: 0, c: 0 }, { sheetId: "sheet", r: -1, c: 0 }, { sheetId: "sheet", r: 0, c: 100 }, { sheetId: "sheet", r: 0.5, c: 1 }]) expect(sanitizeAwareness({ sheetActive: cell }, c)?.sheetActive).toBeNull();
    expect(sanitizeAwareness({ sheetEditing: { sheetId: "sheet", r: 0, c: 0, value: "a".repeat(2001) } }, c)?.sheetEditing).toBeNull(); c.doc.destroy();
  });
  test("Away always clears typing, editing and selection", () => {
    const c = context("note"); expect(sanitizeAwareness({ away: true, typing: true, editing: true, cursor: {} }, c)).toMatchObject({ away: true, typing: false, editing: false, cursor: null, selection: null }); c.doc.destroy();
  });
  test("per-socket budget permits bursts and refills without a wall-clock dependency", () => {
    let budget; for (let i = 0; i < 80; i++) { const next = takeAwarenessToken(budget, 100); expect(next.accepted).toBe(true); budget = next.budget; }
    expect(takeAwarenessToken(budget, 100).accepted).toBe(false); expect(takeAwarenessToken(budget, 125).accepted).toBe(true); expect(takeAwarenessToken(undefined, 100).accepted).toBe(true);
  });
});

async function fixture() {
  const owner = uid(), docId = uid(); await db.run("INSERT INTO users (id,name,email,created_at) VALUES ($1,'Authenticated Name',$2,$3)", [owner, owner + "@example.test", now()]); await db.run("INSERT INTO documents (id,owner_id,title,category,created_at,updated_at) VALUES ($1,$2,'Awareness boundary','doc',$3,$3)", [docId, owner, now()]);
  const room = await getRoom(docId);
  function make() { const closes: number[] = [], sent: Uint8Array[] = []; const ws = { data: { docId, userId: owner, userName: "forged constructor name", role: "owner", tokenVersion: 0, expiresAt: Date.now() + 60000, controlled: new Set<number>() }, sendBinary: (m: Uint8Array) => { sent.push(m); return m.length; }, close: (code: number) => { closes.push(code); }, getBufferedAmount: () => 0 } as unknown as Parameters<typeof onOpen>[0]; return { ws, closes, sent }; }
  return { owner, room, make };
}
describe("Awareness wire enforcement", () => {
  test("authenticated metadata replaces spoofed identity and unknown fields on the broadcast", async () => {
    const { room, owner, make } = await fixture(), a = make(), b = make(); await onOpen(a.ws); await onOpen(b.ws); b.sent.length = 0;
    onMessage(a.ws, wire(101, 1, { user: { id: "forged", name: "forged" }, bad: { x: [1] }, cursor: { anchor: 1, head: 1 } }));
    expect(room.awareness.getStates().get(101)).toMatchObject({ user: { id: owner, name: "Authenticated Name" }, cursor: null }); expect(room.awareness.getStates().get(101)?.bad).toBeUndefined();
    const decoder = decoding.createDecoder(b.sent.at(-1)!); expect(decoding.readVarUint(decoder)).toBe(1); expect(decoding.readVarUint8Array(decoder).length).toBeLessThan(2048); onClose(a.ws); onClose(b.ws);
  });
  test("null removal retains ownership for that socket; multiple tabs keep independent IDs", async () => {
    const { room, make } = await fixture(), a = make(), b = make(); await onOpen(a.ws); await onOpen(b.ws); onMessage(a.ws, wire(111, 1, {})); onMessage(b.ws, wire(112, 1, {})); onMessage(a.ws, wire(111, 2, null)); expect(room.awareness.getStates().has(111)).toBe(false); onMessage(b.ws, wire(111, 3, {})); expect(b.closes).toContain(1008); onMessage(a.ws, wire(111, 3, { away: true })); expect(room.awareness.getStates().get(111)?.away).toBe(true); onMessage(a.ws, wire(113, 4, {})); expect(a.closes).toContain(1008); onClose(a.ws); onClose(b.ws);
  });
  test("invalid JSON shapes, trailing bytes and oversized states close before broadcast", async () => {
    for (const frame of [wire(123, 1, []), wire(123, 1, {}, true), wire(123, 1, { unknown: "x".repeat(17000) }), new Uint8Array([1, 1, 255]), new Uint8Array([1, 255]), new Uint8Array([1])]) {
      const { room, make } = await fixture(), a = make(); await onOpen(a.ws); onMessage(a.ws, frame); expect(a.closes.some(code => code === 1008 || code === 1009)).toBe(true); expect(room.awareness.getStates().size).toBe(0); onClose(a.ws);
    }
  });
  test("rate drops do not close sockets, throttle edits or falsify persistence ACKs", async () => {
    const { room, make } = await fixture(), a = make(); await onOpen(a.ws);
    a.ws.data.awarenessBudget = { tokens: 0, at: performance.now() + 10000 };
    for (let i = 0; i < 100; i++) onMessage(a.ws, wire(201, i + 1, { typing: true })); expect(room.awareness.getStates().size).toBe(0); expect(a.closes).toEqual([]);
    const replica = new Y.Doc(); Y.applyUpdate(replica, Y.encodeStateAsUpdate(room.doc)); replica.getMap("meta").set("title", "DurableUnderAwarenessRateLimit"); const e = encoding.createEncoder(); encoding.writeVarUint(e, 0); syncProtocol.writeUpdate(e, Y.encodeStateAsUpdate(replica)); onMessage(a.ws, encoding.toUint8Array(e)); await room.whenDurable(); expect(room.doc.getMap("meta").get("title")).toBe("DurableUnderAwarenessRateLimit");
    const ack = encoding.createEncoder(); encoding.writeVarUint(ack, 3); encoding.writeVarUint(ack, 7); onMessage(a.ws, encoding.toUint8Array(ack)); await new Promise(r => setTimeout(r, 10));
    expect(a.sent.some(bytes => { const d = decoding.createDecoder(bytes); return decoding.readVarUint(d) === 3 && decoding.readVarUint(d) === 7 && decoding.readVarUint(d) === 1; })).toBe(true); onClose(a.ws); replica.destroy();
  });
});
