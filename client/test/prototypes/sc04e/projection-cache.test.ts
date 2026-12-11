import assert from "node:assert/strict";
import test from "node:test";
import * as Y from "yjs";
import { AnchoredSlices, type TextBlock } from "../sc04d/anchored-slices";

const paragraph = (id: string): TextBlock => ({
  id, type: "paragraph", slices: [{ source: id, start: null, end: null }],
});
const open = (state: Uint8Array) => {
  const doc = new Y.Doc({ gc: false });
  Y.applyUpdate(doc, state);
  return new AnchoredSlices(doc);
};
const encode = (model: AnchoredSlices) => Y.encodeStateAsUpdate(model.doc);

test("warm projection, mark intervals and anchor indices match a cold reader after updates, undo, redo and splits", t => {
  const doc = new Y.Doc({ gc: false });
  AnchoredSlices.seed(doc, ["a", "b", "c"].map(paragraph), { a: "A🙂pha", b: "Bravo", c: "Sentinel" });
  const model = new AnchoredSlices(doc);
  const peer = open(encode(model));
  t.after(() => {
    model.destroy(); model.doc.destroy();
    peer.destroy(); peer.doc.destroy();
  });
  const anchor = model.sourcePoint("b", 3, -1);
  assert.throws(() => model.sourcePoint("a", 2), /Unicode scalar/);
  let readWrites = 0;
  const noteUpdate = () => readWrites++;
  function equalCold(expected: string) {
    const writeCount = readWrites;
    const before = encode(model);
    const cold = open(before);
    try {
      assert.equal(model.document.textContent, expected);
      assert.deepEqual(model.document.toJSON(), cold.document.toJSON());
      assert.equal(model.editorPosition(anchor), cold.editorPosition(anchor));
      assert.deepEqual(model.index().spans.map(({ id, from, to }) => ({ id, from, to })),
        cold.index().spans.map(({ id, from, to }) => ({ id, from, to })));
      assert.deepEqual(encode(model), before);
      assert.equal(readWrites, writeCount);
    } finally { cold.destroy(); cold.doc.destroy(); }
  }
  doc.on("update", noteUpdate);
  equalCold("A🙂phaBravoSentinel");
  model.apply([{ kind: "join", siblings: ["a", "b"], mask: [] }]);
  model.mark(2, 9, "italic", {});
  equalCold("A🙂phaBravoSentinel");
  peer.insert(peer.sourcePoint("b", 2), "!");
  Y.applyUpdate(doc, encode(peer));
  Y.applyUpdate(doc, encode(peer));
  equalCold("A🙂phaBr!avoSentinel");
  model.insert(model.sourcePoint("a", 3), "?", [{ type: "bold" }]);
  equalCold("A🙂?phaBr!avoSentinel");
  assert.ok(model.undo());
  equalCold("A🙂phaBr!avoSentinel");
  assert.ok(model.undo());
  equalCold("A🙂phaBr!avoSentinel");
  assert.ok(model.redo());
  assert.ok(model.redo());
  equalCold("A🙂?phaBr!avoSentinel");
  const mark = model.document.firstChild?.content.content.find(node => node.text?.includes("?"));
  assert.ok(mark?.marks.some(value => value.type.name === "bold"));
  model.apply([{ kind: "split", id: "a", right: "split", ...model.blockPoint("a", 7) }]);
  equalCold("A🙂?phaBr!avoSentinel");
  model.replace(["a", "split"], 4, 1, [{ hardBreak: true }]);
  equalCold("A🙂?r!avoSentinel");
  assert.equal(model.document.firstChild?.content.content.some(node => node.type.name === "hardBreak"), true);
});
