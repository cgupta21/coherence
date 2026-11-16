import assert from "node:assert/strict";
import * as Y from "yjs";
import { TextDraft, textField, readTextField } from "../src/lib/sync/textFields";
import { newSheetMap, cellsOf, getSheets, setCells, makeEvaluator } from "../src/lib/sheet/model";

function pair() {
  const a = new Y.Doc(), b = new Y.Doc();
  a.getMap("meta").set("title", "Hello world");
  getSheets(a).push([newSheetMap("Sheet1")]);
  (getSheets(a).get(0).get("cells") as Y.Map<string>).set("A1", "Hello world");
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  return { a, b };
}
const merge = (a: Y.Doc, b: Y.Doc) => {
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
};

for (const field of ["title", "A1", "B1"]) {
  const { a, b } = pair();
  const map = (d: Y.Doc) => field === "title" ? d.getMap("meta") : cellsOf(getSheets(d).get(0)).map;
  // Upgrade independent offline caches, including simultaneous first writes to a blank cell.
  const da = new TextDraft(textField(map(a), field));
  const db = new TextDraft(textField(map(b), field));
  da.set(da.value + " Ann"); db.set(db.value + " Bob");
  da.commit("local-edit"); db.commit("local-edit");
  merge(a, b);
  const text = readTextField(map(a), field);
  assert.equal(text, readTextField(map(b), field));
  assert.match(text, /Ann/); assert.match(text, /Bob/);
  assert.equal(text.split("Hello world").length - 1, field === "B1" ? 0 : 1, "legacy baseline is seeded only once");
  da.destroy(); db.destroy(); a.destroy(); b.destroy();
}

{
  const { a, b } = pair();
  const ca = cellsOf(getSheets(a).get(0)), cb = cellsOf(getSheets(b).get(0));
  const da = new TextDraft(textField(ca.map, "A1"));
  const db = new TextDraft(textField(cb.map, "A1"));
  da.set("Hello Ann"); db.set("Hello Bob");
  da.commit("local-edit");
  merge(a, b); // Ann arrives while Bob's input still holds his old draft.
  db.commit("local-edit"); merge(a, b);
  assert.match(ca.get("A1")!, /Ann/); assert.match(ca.get("A1")!, /Bob/);
  assert.equal(ca.get("A1"), cb.get("A1"));
  // Deleted cells keep their identity so concurrent inserts survive a clear.
  const clear = new TextDraft(textField(ca.map, "A1"));
  const insert = new TextDraft(textField(cb.map, "A1"));
  clear.set(""); insert.set(insert.value + " survivor");
  clear.commit("local-edit"); insert.commit("local-edit"); merge(a, b);
  assert.equal(ca.get("A1"), " survivor");
  setCells(a, getSheets(a).get(0), [{ r: 1, c: 0, raw: "7" }, { r: 1, c: 1, raw: "=A2*2" }]);
  assert.equal(makeEvaluator(a).value("Sheet1", 1, 1), 14);
  for (const d of [da, db, clear, insert]) d.destroy();
  a.destroy(); b.destroy();
}
console.log("Concurrent title/cell edits, offline upgrades, stale drafts, deletion and formulas: ALL PASSED");
