/** Spreadsheet model + .xlsx/.csv round trip. Run: npm run test:logic */
import assert from "node:assert/strict";
import * as Y from "yjs";
import {
  clearRange, cellsOf, colsOf, copyBlock, deleteCols, deleteRows, fillRange, fmtOf, getSheets, insertCols, insertRows, makeEvaluator, newSheetMap,
  parseStyle, parseTsv, pasteBlock, patchStyle, rangeDisplayTsv, readInfo, setCells, setColWidth, sortRows, summarizeSheets, toTsv, uniqueSheetName,
} from "../src/lib/sheet/model";
import { exportCsv, exportXlsx, importCsv, importXlsx, plainToMap, readPlain } from "../src/lib/sheet/xlsx";
import { formatValue } from "../src/lib/sheet/formula";

const doc = new Y.Doc();
getSheets(doc).push([newSheetMap("Sheet1", 20, 10, "s1")]);
const sh = getSheets(doc).get(0);
const get = (k: string) => cellsOf(sh).get(k);
const ev = (cell: string) => {
  const m = /^([A-Z]+)(\d+)$/.exec(cell)!;
  const col = m[1].split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  return makeEvaluator(doc).value("Sheet1", col, Number(m[2]) - 1);
};

async function main() {
  // --- typing cells, bounds grow automatically
  setCells(doc, sh, [{ r: 0, c: 0, raw: "Item" }, { r: 0, c: 1, raw: "Price" }, { r: 1, c: 0, raw: "Pen" }, { r: 1, c: 1, raw: "10" }, { r: 2, c: 0, raw: "Book" }, { r: 2, c: 1, raw: "25" }, { r: 3, c: 1, raw: "=SUM(B2:B3)" }]);
  assert.equal(ev("B4"), 35);
  setCells(doc, sh, [{ r: 40, c: 12, raw: "far" }]);
  assert.equal(readInfo(sh).nrows, 41, "rows grow when typing below the grid");
  assert.equal(readInfo(sh).ncols, 13);
  setCells(doc, sh, [{ r: 40, c: 12, raw: "" }]);
  assert.equal(get("M41"), undefined, "empty input clears the cell");
  assert.equal(ev("B4"), 35);

  // --- styles
  patchStyle(doc, sh, { r1: 0, c1: 0, r2: 0, c2: 1 }, { b: 1, bg: "#FFFF00", nf: "number" });
  assert.deepEqual(parseStyle(fmtOf(sh).get("A1")), { b: 1, bg: "#FFFF00", nf: "number" });
  patchStyle(doc, sh, { r1: 0, c1: 0, r2: 0, c2: 0 }, { b: null, bg: null, nf: "general" });
  assert.equal(fmtOf(sh).get("A1"), undefined, "removing every property removes the entry");
  assert.deepEqual(parseStyle(fmtOf(sh).get("B1")), { b: 1, bg: "#FFFF00", nf: "number" });

  // --- insert row: cells move down, formulas follow
  insertRows(doc, sh, 1, 1); // new blank row 2
  assert.equal(get("A2"), undefined);
  assert.equal(get("A3"), "Pen");
  assert.equal(get("B5"), "=SUM(B3:B4)", "formula range moved with the data");
  assert.equal(ev("B5"), 35);
  // delete that row again: back to the start
  deleteRows(doc, sh, 1, 1);
  assert.equal(get("A2"), "Pen");
  assert.equal(get("B4"), "=SUM(B2:B3)");
  // deleting a row that a formula points at gives #REF!
  setCells(doc, sh, [{ r: 5, c: 3, raw: "=B3*2" }]);
  deleteRows(doc, sh, 2, 1);
  assert.equal(get("D5"), "=#REF!*2");
  assert.equal(String(ev("D5")), "#REF!");
  insertRows(doc, sh, 2, 1);
  setCells(doc, sh, [{ r: 2, c: 0, raw: "Book" }, { r: 2, c: 1, raw: "25" }, { r: 3, c: 1, raw: "=SUM(B2:B3)" }, { r: 5, c: 3, raw: "" }]);

  // --- columns
  setColWidth(doc, sh, 1, 150);
  insertCols(doc, sh, 1, 1);
  assert.equal(get("C2"), "10");
  assert.equal(get("B2"), undefined);
  assert.equal(get("C4"), "=SUM(C2:C3)");
  assert.equal(colsOf(sh).get("2"), 150, "column width moved with its column");
  assert.deepEqual(parseStyle(fmtOf(sh).get("C1")), { b: 1, bg: "#FFFF00", nf: "number" }, "formats move with their column");
  deleteCols(doc, sh, 1, 1);
  assert.equal(get("B2"), "10");
  assert.equal(colsOf(sh).get("1"), 150);

  // --- copy / paste keeps formulas meaningful
  setCells(doc, sh, [{ r: 5, c: 0, raw: "=B2*2" }]);
  const block = copyBlock(sh, { r1: 5, c1: 0, r2: 5, c2: 0 });
  pasteBlock(doc, sh, block, 6, 0);
  assert.equal(get("A7"), "=B3*2", "relative reference moves with the paste");
  assert.equal(ev("A7"), 50);
  pasteBlock(doc, sh, copyBlock(sh, { r1: 0, c1: 0, r2: 1, c2: 1 }), 10, 4);
  assert.equal(get("E11"), "Item");
  assert.equal(get("F12"), "10");
  assert.deepEqual(parseStyle(fmtOf(sh).get("F11")), { b: 1, bg: "#FFFF00", nf: "number" }, "formatting is pasted too");

  // --- fill down / right
  setCells(doc, sh, [{ r: 14, c: 0, raw: "=B2+1" }]);
  fillRange(doc, sh, { r1: 14, c1: 0, r2: 17, c2: 0 }, "down");
  assert.deepEqual([get("A15"), get("A16"), get("A17"), get("A18")], ["=B2+1", "=B3+1", "=B4+1", "=B5+1"]);
  fillRange(doc, sh, { r1: 14, c1: 0, r2: 14, c2: 2 }, "right");
  assert.equal(get("C15"), "=D2+1");

  // --- sort
  clearRange(doc, sh, { r1: 0, c1: 0, r2: 19, c2: 9 });
  const rows: [string, string][] = [["pear", "3"], ["apple", "10"], ["", "7"], ["fig", "2"], ["kiwi", ""]];
  setCells(doc, sh, rows.flatMap(([a, b], i) => [{ r: i, c: 0, raw: a }, { r: i, c: 1, raw: b }]));
  sortRows(doc, sh, { r1: 0, c1: 0, r2: 4, c2: 1 }, 1, true); // by number, ascending
  assert.deepEqual([0, 1, 2, 3, 4].map((r) => get(`B${r + 1}`) ?? ""), ["2", "3", "7", "10", ""], "blank last");
  assert.deepEqual([0, 1, 2, 3, 4].map((r) => get(`A${r + 1}`) ?? ""), ["fig", "pear", "", "apple", "kiwi"], "rows move as units");
  sortRows(doc, sh, { r1: 0, c1: 0, r2: 4, c2: 1 }, 0, false); // by text, descending
  assert.deepEqual([0, 1, 2, 3].map((r) => get(`A${r + 1}`)), ["pear", "kiwi", "fig", "apple"]);
  assert.equal(get("A5") ?? "", "", "blank stays last when descending");

  // --- clipboard text
  assert.equal(toTsv([["a", "b c"], ['x"y', "l1\nl2"]]), 'a\tb c\n"x""y"\t"l1\nl2"');
  assert.deepEqual(parseTsv('a\tb c\n"x""y"\t"l1\nl2"\n'), [["a", "b c"], ['x"y', "l1\nl2"]]);
  assert.deepEqual(parseTsv("1,2\r\n3,4", ","), [["1", "2"], ["3", "4"]]);
  setCells(doc, sh, [{ r: 8, c: 0, raw: "=1+2" }]);
  assert.equal(rangeDisplayTsv(doc, sh, { r1: 8, c1: 0, r2: 8, c2: 0 }), "3", "copying a formula to another program gives its value");

  // --- sheet names + summary
  assert.equal(uniqueSheetName(doc, "Sheet1"), "Sheet1 2");
  assert.equal(uniqueSheetName(doc, "Budget"), "Budget");
  assert.ok(summarizeSheets(doc).text.startsWith("Sheet1:"));
  assert.ok(summarizeSheets(doc).count >= 8);

  // --- .xlsx round trip (formulas, styles, widths, several sheets)
  const d2 = new Y.Doc();
  getSheets(d2).push([newSheetMap("Budget", 20, 10, "a"), newSheetMap("Notes", 20, 10, "b")]);
  const b = getSheets(d2).get(0);
  setCells(d2, b, [
    { r: 0, c: 0, raw: "Item" }, { r: 0, c: 1, raw: "Cost" }, { r: 1, c: 0, raw: "Tea" }, { r: 1, c: 1, raw: "4.5" },
    { r: 2, c: 0, raw: "Cake" }, { r: 2, c: 1, raw: "12" }, { r: 3, c: 0, raw: "Total" }, { r: 3, c: 1, raw: "=SUM(B2:B3)" },
    { r: 4, c: 0, raw: "Tax" }, { r: 4, c: 1, raw: '=IF(B4>10,B4*0.1,0)' }, { r: 5, c: 0, raw: "Flag" }, { r: 5, c: 1, raw: "TRUE" },
    { r: 6, c: 0, raw: "Link" }, { r: 6, c: 1, raw: "=Notes!A1*2" },
  ]);
  setCells(d2, getSheets(d2).get(1), [{ r: 0, c: 0, raw: "21" }]);
  patchStyle(d2, b, { r1: 0, c1: 0, r2: 0, c2: 1 }, { b: 1, color: "#FF0000", bg: "#EEEEEE", al: "center", fs: 24 });
  patchStyle(d2, b, { r1: 6, c1: 1, r2: 6, c2: 1 }, { fs: 32 });
  patchStyle(d2, b, { r1: 9, c1: 2, r2: 9, c2: 2 }, { fs: 36 });
  patchStyle(d2, b, { r1: 3, c1: 1, r2: 3, c2: 1 }, { nf: "usd", i: 1, u: 1 });
  setColWidth(d2, b, 0, 210);
  const blob = await exportXlsx(readPlain(d2), makeEvaluator(d2));
  assert.ok(blob.size > 3000);
  const back = await importXlsx(new Uint8Array(await blob.arrayBuffer()));
  assert.deepEqual(back.sheets.map((s) => s.name), ["Budget", "Notes"]);
  const bs = back.sheets[0];
  assert.equal(bs.cells.A1, "Item");
  assert.equal(bs.cells.B2, "4.5");
  assert.equal(bs.cells.B4, "=SUM(B2:B3)", "formula survives");
  assert.equal(bs.cells.B5, "=IF(B4>10,B4*0.1,0)");
  assert.equal(bs.cells.B6, "true");
  assert.equal(bs.cells.B7, "=Notes!A1*2");
  assert.equal(back.sheets[1].cells.A1, "21");
  assert.deepEqual(bs.fmt.A1, { b: 1, color: "#FF0000", bg: "#EEEEEE", al: "center", fs: 24 });
  assert.equal(bs.fmt.B7.fs, 32, "a font-size-only style survives Excel import/export");
  assert.equal(bs.fmt.C10.fs, 36, "font sizes on blank cells survive Excel import/export");
  assert.equal(bs.cells.C10, undefined, "formatting a blank cell does not add text");
  assert.deepEqual(bs.fmt.B4, { i: 1, u: 1, nf: "usd" });
  assert.ok(Math.abs(bs.cols[0] - 210) <= 8, `column width ${bs.cols[0]}`);
  // imported sheets can be re-inserted and calculate the same
  const d3 = new Y.Doc();
  back.sheets.forEach((s) => getSheets(d3).push([plainToMap(s, s.name)]));
  assert.equal(makeEvaluator(d3).value("Budget", 1, 3), 16.5);
  assert.ok(Math.abs((makeEvaluator(d3).value("Budget", 1, 4) as number) - 1.65) < 1e-9);
  assert.equal(makeEvaluator(d3).value("Budget", 1, 6), 42);

  // --- CSV
  const csv = exportCsv(readPlain(d2)[0], makeEvaluator(d2));
  assert.ok(csv.startsWith("\ufeffItem,Cost\r\nTea,4.5"));
  assert.ok(csv.includes("Total,$16.50"), "CSV holds the displayed (formatted) value");
  const imp = importCsv('name;qty\nPen;3\n"a;b";4', "Data", parseTsv);
  assert.equal(imp.cells.A1, "name");
  assert.equal(imp.cells.A3, "a;b");
  assert.equal(imp.cells.B3, "4");
  assert.equal(formatValue(16.5, "usd"), "$16.50");

  console.log("spreadsheet model + xlsx/csv: ALL PASSED");
}
main().catch((e) => {
  console.error("FAILED:", e);
  process.exit(1);
});
