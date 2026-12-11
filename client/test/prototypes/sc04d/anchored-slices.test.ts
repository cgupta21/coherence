import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import * as Y from "yjs";
import { AnchoredSlices, type Block } from "./anchored-slices";

const paragraph = (id: string, source = id): Block => ({
  id, type: "paragraph", slices: [{ source, start: null, end: null }],
});

function fixture(t: TestContext, text = { a: "Left", b: "Right", c: "Sentinel" }, root = Object.keys(text).map(id => paragraph(id))) {
  const doc = new Y.Doc();
  AnchoredSlices.seed(doc, root, text);
  return open(t, Y.encodeStateAsUpdate(doc), doc);
}

function open(t: TestContext, state: Uint8Array, existing?: Y.Doc) {
  const doc = existing ?? new Y.Doc();
  if (!existing) Y.applyUpdate(doc, state);
  const model = new AnchoredSlices(doc);
  t.after(() => { model.destroy(); doc.destroy(); });
  return model;
}

const bytes = (m: AnchoredSlices) => Y.encodeStateAsUpdate(m.doc);
const feed = (target: AnchoredSlices, ...sources: Uint8Array[]) => {
  for (const update of sources) Y.applyUpdate(target.doc, update);
};
const rows = (model: AnchoredSlices) => model.document.content.content.map(node => node.textContent);

for (const count of [2, 5]) for (const order of ["actor-first", "peer-first"]) {
  test(`joining source slices preserves a heading, offline text and the anchored selection (${count}, ${order})`, t => {
    const actor = fixture(t, undefined, [
      { ...paragraph("a"), type: "heading", attrs: { level: 2 }, slices: [{ source: "a", start: null, end: null }] },
      paragraph("b"), paragraph("c"),
    ]);
    const initial = bytes(actor);
    const [peer, ...others] = Array.from({ length: count - 1 }, () => open(t, initial));
    const anchor = peer.sourcePoint("b", 4), head = peer.sourcePoint("a", 1);
    actor.apply([{ kind: "join", siblings: ["a", "b"], mask: [] }]);
    peer.insert(peer.sourcePoint("b", 2), "!");
    for (const [i, other] of others.entries()) other.insert(other.sourcePoint("c", i), String(i + 1));
    const ordered = order === "actor-first" ? [bytes(actor), bytes(peer)] : [bytes(peer), bytes(actor)];
    const reopened = open(t, initial);
    feed(reopened, ...ordered, ...others.map(bytes), ordered[0]);
    assert.equal(reopened.document.firstChild?.type.name, "heading");
    assert.equal(reopened.document.firstChild?.attrs.level, 2);
    assert.equal(rows(reopened)[0], "LeftRi!ght");
    assert.deepEqual(reopened.layout().root.map(block => block.id), ["a", "c"]);
    assert.deepEqual(reopened.position(anchor), { block: "a", offset: 9 });
    assert.deepEqual(reopened.position(head), { block: "a", offset: 1 });
    assert.deepEqual(open(t, bytes(reopened)).document.toJSON(), reopened.document.toJSON());
    feed(actor, bytes(reopened));
    assert.equal(actor.undo(), true);
    assert.deepEqual(rows(actor).slice(0, 2), ["Left", "Ri!ght"]);
    assert.equal(actor.redo(), true);
    assert.equal(rows(actor)[0], "LeftRi!ght");
  });
}

test("a range replacement masks only observed source items and restores original anchors on undo", t => {
  const a = fixture(t);
  const peer = open(t, bytes(a));
  const preserved = peer.sourcePoint("b", 4);
  peer.insert(peer.sourcePoint("b", 1), "!");
  a.replace(["a", "b"], 2, 2, "X");
  assert.deepEqual(rows(a), ["LeXght", "Sentinel"]);
  feed(a, bytes(peer));
  assert.deepEqual(rows(a), ["LeX!ght", "Sentinel"]);
  assert.deepEqual(a.position(preserved), { block: "a", offset: 6 });
  assert.equal(a.undo(), true);
  assert.deepEqual(rows(a), ["Left", "R!ight", "Sentinel"]);
  assert.equal(a.redo(), true);
  assert.deepEqual(rows(open(t, bytes(a))), ["LeX!ght", "Sentinel"]);
});

test("a reused projection keeps the retired allocation and agrees with independent replay after a delayed edit", t => {
  const author = fixture(t);
  const delayed = open(t, bytes(author));
  const anchor = delayed.sourcePoint("a", 3);
  author.apply([{ kind: "split", id: "a", right: "retired", at: author.sourcePoint("a", 2), slice: 0 }]);
  assert.equal(author.undo(), true);
  const checkpoint = author.captureCheckpoint();
  const leakedCopy = checkpoint.bytes;
  leakedCopy.fill(0);
  const replica = new Y.Doc({ gc: false });
  const warmed = checkpoint.open(replica);
  const writer = new AnchoredSlices(replica);
  t.after(() => { writer.destroy(); warmed.destroy(); replica.destroy(); });
  writer.reuseProjection(warmed);
  assert.deepEqual(bytes(warmed), bytes(author));
  assert.deepEqual(rows(writer), rows(author));

  delayed.insert(delayed.sourcePoint("a", 1), "!");
  feed(warmed, bytes(delayed));
  const independentReplica = new Y.Doc({ gc: false });
  Y.applyUpdate(independentReplica, bytes(warmed));
  const independent = open(t, bytes(warmed), independentReplica);
  assert.deepEqual(rows(writer), ["L!eft", "Right", "Sentinel"]);
  assert.deepEqual(writer.position(anchor), independent.position(anchor));
  assert.deepEqual(writer.document.toJSON(), independent.document.toJSON());
  assert.throws(() => writer.apply([{ kind: "split", id: "a", right: "retired", at: anchor, slice: 0 }]), /already allocated/);
  assert.deepEqual(bytes(writer), bytes(independent));
});

test("media insertion, partial quote wrapping and partial lifting share original source slices", t => {
  const a = fixture(t, { a: "OneTwoThree", b: "Control", c: "Sentinel" });
  const peer = open(t, bytes(a));
  const middle = peer.sourcePoint("a", 4);
  a.apply([
    { kind: "split", id: "a", right: "middle", at: a.sourcePoint("a", 3), slice: 0 },
    { kind: "split", id: "middle", right: "last", at: a.sourcePoint("a", 6), slice: 0 },
    { kind: "insertAtom", before: "last", atom: { id: "rule", type: "horizontalRule" } },
    { kind: "wrap", siblings: ["a", "middle", "rule", "last"], id: "quote", type: "blockquote" },
  ]);
  peer.insert(peer.sourcePoint("a", 4), "!");
  a.apply([{ kind: "lift", container: "quote", siblings: ["middle", "rule"], suffix: "quote-tail" }]);
  feed(a, bytes(peer));
  assert.deepEqual(a.layout().root.map(block => block.id), ["quote", "middle", "rule", "quote-tail", "b", "c"]);
  assert.deepEqual(rows(a), ["One", "T!wo", "", "Three", "Control", "Sentinel"]);
  assert.deepEqual(a.position(middle), { block: "middle", offset: 2 });
});

test("partial list wrapping and lifting retain item content and recover a removed container with late edits", t => {
  const a = fixture(t);
  a.apply([{ kind: "wrap", siblings: ["a", "b"], id: "list", type: "bulletList", itemIds: ["item-a", "item-b"] }]);
  a.apply([{ kind: "convert", id: "list", type: "orderedList", attrs: { start: 4 } }]);
  a.apply([{ kind: "lift", container: "list", siblings: ["item-a"], suffix: "unused-suffix" }]);
  assert.equal(a.document.child(1).attrs.start, 5);
  const peer = open(t, bytes(a));
  a.apply([{ kind: "remove", id: "list" }]);
  peer.insert(peer.sourcePoint("b", 3), "!");
  feed(a, bytes(peer));
  const reopened = open(t, bytes(a));
  assert.deepEqual(rows(reopened), ["Left", "Sentinel"]);
  assert.equal(reopened.recover("list")?.textContent, "Rig!ht");
  assert.equal(a.undo(), true);
  assert.deepEqual(rows(a), ["Left", "Rig!ht", "Sentinel"]);
  assert.equal(a.redo(), true);
  assert.equal(a.recover("list")?.textContent, "Rig!ht");
});

test("cross-source deletion keeps a delayed insertion and the identity of the left block", t => {
  const a = fixture(t);
  const peer = open(t, bytes(a));
  const delayed = peer.sourcePoint("a", 3);
  a.replace(["a", "b"], 2, 2);
  peer.insert(delayed, "!");
  feed(a, bytes(peer));
  assert.deepEqual(rows(a), ["Le!ght", "Sentinel"]);
  assert.deepEqual(a.layout().root.map(block => block.id), ["a", "c"]);
  assert.equal(a.undo(), true);
  assert.deepEqual(rows(a), ["Lef!t", "Right", "Sentinel"]);
});

test("unplaced replacement text with peer edits remains available in recovery", t => {
  const a = fixture(t);
  a.replace(["a", "b"], 2, 2, "New");
  const first = a.layout().root[0];
  assert.ok("slices" in first);
  const input = first.slices.find(slice => slice.source.startsWith("input-"))!;
  const b = open(t, bytes(a));
  b.insert(b.sourcePoint(input.source, 3), "!");
  feed(a, bytes(b));
  assert.deepEqual(rows(a), ["LeNew!ght", "Sentinel"]);
  assert.equal(a.undo(), true);
  assert.deepEqual(open(t, bytes(a)).detachedDrafts(), [{ id: input.source, text: "New!" }]);
  assert.equal(a.redo(), true);
  assert.deepEqual(rows(a), ["LeNew!ght", "Sentinel"]);
});

test("join keeps source marks and a split ID remains reserved after undo", t => {
  const a = fixture(t);
  const xml = a.doc.getMap<Y.XmlText>("sc04d:isolated-sources").get("b")!;
  xml.format(0, 2, { bold: {} });
  a.apply([{ kind: "join", siblings: ["a", "b"], mask: [] }]);
  const joined = open(t, bytes(a)).document.firstChild!;
  assert.equal(joined.child(1).text, "Ri");
  assert.equal(joined.child(1).marks[0].type.name, "bold");
  const split = { kind: "split", id: "a", right: "new-right", slice: 1, at: a.sourcePoint("b", 2) } as const;
  a.apply([split]);
  assert.equal(a.undo(), true);
  const before = bytes(a);
  assert.throws(() => a.apply([split]), /already allocated/);
  assert.deepEqual(bytes(a), before);
});

test("a conflicting batch rejects as a unit and a failed local batch publishes no update", t => {
  const a = fixture(t);
  const initial = bytes(a);
  const peer = open(t, initial);
  a.apply([{ kind: "join", siblings: ["a", "b"], mask: [] }]);
  peer.apply([
    { kind: "insertAtom", before: "c", atom: { type: "horizontalRule", id: "conditional" } },
    { kind: "wrap", siblings: ["b"], id: "quote", type: "blockquote" },
  ]);
  const first = open(t, initial), second = open(t, initial);
  feed(first, bytes(a), bytes(peer));
  feed(second, bytes(peer), bytes(a), bytes(peer));
  assert.deepEqual(first.document.toJSON(), second.document.toJSON());
  assert.equal(first.layout().rejected.length, 1);
  assert.equal(first.layout().root.some(block => block.id === "conditional"),
    first.layout().root.some(block => block.id === "quote"));
  const before = bytes(first);
  assert.throws(() => first.apply([
    { kind: "insertAtom", before: "c", atom: { id: "untouched", type: "horizontalRule" } },
    { kind: "remove", id: "missing" },
  ]), /invalid or stale/);
  assert.deepEqual(bytes(first), before);
});

for (const order of ["actor-first", "peer-first"]) {
  test(`cross-container splices preserve delayed peer text and do not restore a retired leaf (${order})`, t => {
    const actor = fixture(t, undefined, [
      { id: "quote", type: "blockquote", children: [paragraph("a")] }, paragraph("b"), paragraph("c"),
    ]);
    const base = bytes(actor);
    const peer = open(t, base);
    const oldTail = peer.sourcePoint("b", 4);
    actor.replace(["a", "b"], 2, 2, "X", true);
    peer.insert(peer.sourcePoint("b", 3), "!");
    const ordered = order === "actor-first" ? [bytes(actor), bytes(peer)] : [bytes(peer), bytes(actor)];
    const reopened = open(t, base);
    feed(reopened, ...ordered, ordered[0]);
    assert.deepEqual(rows(reopened), ["LeXg!ht", "Sentinel"]);
    assert.deepEqual(reopened.index().spans.map(span => span.id), ["quote", "a", "c"]);
    assert.equal(reopened.position(oldTail)?.block, "a");
    assert.throws(() => reopened.apply([{ kind: "move", id: "b", after: "c" }]), /retired/);
    feed(actor, bytes(peer));
    assert.ok(actor.undo());
    assert.deepEqual(rows(actor), ["Left", "Rig!ht", "Sentinel"]);
    assert.ok(actor.redo());
    assert.deepEqual(rows(actor), rows(reopened));
  });
}
