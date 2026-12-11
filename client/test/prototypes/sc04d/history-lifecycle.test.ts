import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import * as Y from "yjs";
import { AnchoredSlices, type Operation } from "./anchored-slices";
import { convertMigrationContent, readMigrationContent } from "../sc04e/migration-document";

test("lossless checkpoint encoding retains anchors and retired IDs that a projected rebuild loses", () => {
  const originalDoc = new Y.Doc({ gc: false });
  const reopenedDoc = new Y.Doc({ gc: false });
  const rebuiltDoc = new Y.Doc({ gc: false });
  const paragraph = (id: string) => ({ id, type: "paragraph" as const, slices: [{ source: id, start: null, end: null }] });
  AnchoredSlices.seed(originalDoc, [paragraph("left"), paragraph("right")], { left: "Alpha", right: "Bravo" });
  const original = new AnchoredSlices(originalDoc);
  const reopened = new AnchoredSlices(reopenedDoc);
  const rebuilt = new AnchoredSlices(rebuiltDoc);
  try {
    original.apply([{ kind: "join", siblings: ["left", "right"], mask: [] }]);
    original.mark(6, 8, "bold", {});
    const point = original.sourcePoint("right", 2);
    const split: Operation = { kind: "split", id: "left", right: "retired-placement", slice: 1, at: point };
    original.apply([split]);
    assert.ok(original.undo());
    const checkpoint = Y.encodeStateAsUpdate(originalDoc);
    const inflated = inflateRawSync(deflateRawSync(checkpoint));
    assert.deepEqual(new Uint8Array(inflated), checkpoint);
    Y.applyUpdate(reopenedDoc, inflated);
    assert.deepEqual(reopened.position(point), original.position(point));
    assert.equal(reopened.document.eq(original.document), true);
    assert.throws(() => reopened.apply([split]), /already allocated/);

    const projected = readMigrationContent(checkpoint, "doc", "anchored-slices");
    Y.applyUpdate(rebuiltDoc, convertMigrationContent(projected, "Untitled", "canonical-only"));
    assert.equal(rebuilt.document.eq(original.document), true);
    assert.throws(() => rebuilt.position(point), /Slice anchor does not resolve/);
    const first = rebuilt.index().text[0].id;
    const fresh = rebuilt.blockPoint(first, 4);
    rebuilt.apply([{ kind: "split", id: first, right: "retired-placement", ...fresh }]);
    assert.ok(rebuilt.index().byId.has("retired-placement"));
  } finally {
    for (const model of [original, reopened, rebuilt]) { model.destroy(); model.doc.destroy(); }
  }
});
