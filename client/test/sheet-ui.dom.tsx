/** Drives the real SheetEditor component like a user would. */
import assert from "node:assert/strict";
import React from "react";
import * as Y from "yjs";
import ExcelJS from "exceljs";
import { SyncProvider } from "../src/lib/sync/SyncProvider";
import { SheetEditor } from "../src/components/workspace/SheetEditor";
import { cellsOf, fmtOf, getSheets, newSheetMap, parseStyle, readInfo, setCells } from "../src/lib/sheet/model";
import { textField } from "../src/lib/sync/textFields";
import { act, byLabel, check, choose, click, clipboard, dblclick, document, finish, key, mount, mustLabel, must, q, qa, setValue, settle, pointer, pickFiles, waitForUi, win } from "./ui";

function setup(canEdit = true) {
  const ydoc = new Y.Doc();
  getSheets(ydoc).push([newSheetMap("Sheet1", 30, 10, "s1")]);
  const provider = new SyncProvider(ydoc, { getUrl: () => "ws://127.0.0.1:1/ws" });
  const toasts: string[] = [];
  const contents: [string, number][] = [];
  const el = (
    <SheetEditor ydoc={ydoc} provider={provider} canEdit={canEdit} isLight={false} peers={[]} toast={(m) => toasts.push(m)} markEditing={() => {}}
      onContent={(t, n) => contents.push([t, n])} />
  );
  const sheet = () => getSheets(ydoc).get(0);
  return { ydoc, provider, el, toasts, contents, sheet, raw: (k: string) => cellsOf(sheet()).get(k) };
}
const grid = (c: HTMLElement) => must(c, '[role="grid"]');
const active = (c: HTMLElement) => must(c, "[data-active-cell]").getAttribute("data-active-cell");
const shown = (c: HTMLElement, key: string) => q(c, `[data-cell="${key}"]`)?.textContent;

async function main() {
  await check("font size formats a range, grows only that row and keeps hit testing and editing aligned", async () => {
    const s = setup();
    setCells(s.ydoc, s.sheet(), [{ r: 0, c: 0, raw: "Title" }, { r: 1, c: 0, raw: "Body" }]);
    const m = await mount(s.el);
    await setValue(mustLabel(m.container, "Cell address"), "A1:B1");
    await key(mustLabel(m.container, "Cell address"), "Enter");
    await choose(mustLabel(m.container, "Font size"), "32");
    assert.equal(parseStyle(fmtOf(s.sheet()).get("A1")).fs, 32);
    assert.equal(parseStyle(fmtOf(s.sheet()).get("B1")).fs, 32);
    assert.equal(parseStyle(fmtOf(s.sheet()).get("A2")).fs, undefined);
    const title = must(m.container, '[data-cell="A1"]');
    const body = must(m.container, '[data-cell="A2"]');
    const height = Number.parseFloat(title.style.height);
    assert.equal(title.style.fontSize, "32px");
    assert.ok(height >= 44, "the enlarged text fits its row");
    assert.equal(Number.parseFloat(body.style.top), height);
    assert.equal(body.style.height, "26px");
    assert.equal(must(m.container, '[data-row-header="2"]').style.top, body.style.top);
    const layer = must(m.container, "[data-cells-layer]");
    await pointer(layer, "pointerdown", { clientX: 10, clientY: height + 2 });
    await pointer(layer, "pointerup", { clientX: 10, clientY: height + 2 });
    await dblclick(layer, { clientX: 10, clientY: height + 2 });
    assert.equal(mustLabel<HTMLInputElement>(m.container, "Editing A2").style.fontSize, "13px");
    await key(mustLabel(m.container, "Editing A2"), "Escape");
    const reloaded = new Y.Doc();
    Y.applyUpdate(reloaded, Y.encodeStateAsUpdate(s.ydoc));
    assert.equal(parseStyle(fmtOf(getSheets(reloaded).get(0)).get("A1")).fs, 32);
    await setValue(mustLabel(m.container, "Cell address"), "A1:B1");
    await key(mustLabel(m.container, "Cell address"), "Enter");
    await choose(mustLabel(m.container, "Font size"), "");
    assert.equal(must(m.container, '[data-cell="A1"]').style.fontSize, "13px");
    assert.equal(must(m.container, '[data-cell="A2"]').style.top, "26px");
    await m.unmount(); s.provider.destroy(); s.ydoc.destroy(); reloaded.destroy();
  });

  await check("CSV and XLSX imports load into sheets; no picture insertion is offered", async () => {
    const s = setup();
    const m = await mount(s.el);
    const picker = must<HTMLInputElement>(m.container, 'input[accept*=".xlsx"]');
    assert.equal(byLabel(m.container, "Insert image"), null);
    assert.equal(qa(m.container, 'input[accept*="image"]').length, 0);
    await click(mustLabel(m.container, "Import an .xlsx or .csv file as new sheets"));
    const csv = new win.File(["Name,Count\nTea,4"], "Inventory.csv");
    let resolveCsv!: (text: string) => void;
    Object.defineProperty(csv, "text", { value: () => new Promise<string>((resolve) => { resolveCsv = resolve; }) });
    await pickFiles(picker, [csv]);
    const progress = must(m.container, '[role="progressbar"]');
    assert.match(progress.getAttribute("aria-label") ?? "", /Importing Inventory.csv/);
    assert.equal(progress.getAttribute("aria-valuenow"), null, "local parsing uses an activity bar without a guessed percentage");
    await act(async () => resolveCsv("Name,Count\nTea,4"));
    await waitForUi(() => !q(m.container, '[role="progressbar"]') && s.toasts.length === 1, "CSV import completion");
    assert.equal(q(m.container, '[role="progressbar"]'), null);
    assert.equal(getSheets(s.ydoc).length, 1, "empty starter replaced");
    assert.equal(s.raw("B2"), "4");
    const workbook = new ExcelJS.Workbook();
    const costs = workbook.addWorksheet("Costs");
    costs.getCell("A1").value = 7;
    costs.getCell("B1").value = { formula: "A1*2", result: 14 };
    const bytes = new Uint8Array(await workbook.xlsx.writeBuffer());
    const xlsx = new win.File([bytes], "Costs.xlsx");
    let releaseXlsx!: () => void;
    Object.defineProperty(xlsx, "arrayBuffer", { value: () => new Promise<ArrayBufferLike>((resolve) => { releaseXlsx = () => resolve(bytes.buffer); }) });
    await pickFiles(picker, [xlsx]);
    await waitForUi(() => !!releaseXlsx, "XLSX file read started");
    assert.equal(getSheets(s.ydoc).length, 1, "parsing has not completed before the file read resolves");
    assert.ok(q(m.container, '[role="progressbar"]'), "the actual import remains busy");
    await act(async () => releaseXlsx());
    await waitForUi(() => !q(m.container, '[role="progressbar"]') && s.toasts.length === 2, "XLSX decode, Yjs transaction and React completion");
    assert.equal(getSheets(s.ydoc).length, 2, "populated sheet preserved");
    const imported = getSheets(s.ydoc).get(1);
    assert.equal(readInfo(imported).name, "Costs");
    assert.equal(cellsOf(imported).get("A1"), "7");
    assert.equal(cellsOf(imported).get("B1"), "=A1*2");
    assert.equal(readInfo(getSheets(s.ydoc).get(0)).name, "Inventory");
    assert.equal(cellsOf(getSheets(s.ydoc).get(0)).get("B2"), "4", "original populated data survives");
    await click(qa(m.container, '[role="tab"]').find(tab => tab.textContent?.includes("Costs"))!);
    assert.equal(shown(m.container, "B1"), "14", "the imported formula is computed");
    const reloaded = new Y.Doc(); Y.applyUpdate(reloaded, Y.encodeStateAsUpdate(s.ydoc));
    assert.deepEqual(getSheets(reloaded).toArray().map(sheet => readInfo(sheet).name), ["Inventory", "Costs"]);
    assert.equal(cellsOf(getSheets(reloaded).get(1)).get("B1"), "=A1*2");
    assert.equal(getSheets(s.ydoc).toArray().filter(sheet => readInfo(sheet).name === "Costs").length, 1, "one picker event creates exactly one import");
    assert.ok(s.toasts.every((t) => /Imported 1 sheet/.test(t)), s.toasts.join("|"));
    await m.unmount(); s.provider.destroy(); s.ydoc.destroy(); reloaded.destroy();
  });

  await check("cancelled and failed imports preserve the populated Yjs workbook", async () => {
    const s = setup(); setCells(s.ydoc, s.sheet(), [{ r: 0, c: 0, raw: "Keep me" }, { r: 0, c: 1, raw: "=A1" }]);
    const m = await mount(s.el), picker = must<HTMLInputElement>(m.container, 'input[accept*=".xlsx"]');
    const original = Y.encodeStateAsUpdate(s.ydoc);
    await pickFiles(picker, []);
    assert.deepEqual(Y.encodeStateAsUpdate(s.ydoc), original); assert.deepEqual(s.toasts, []);
    const bad = new win.File([new Uint8Array([1, 2, 3])], "corrupt.xlsx");
    Object.defineProperty(bad, "arrayBuffer", { value: async () => new Uint8Array([1, 2, 3]).buffer });
    await pickFiles(picker, [bad]);
    await waitForUi(() => s.toasts.some(text => /Could not read the file/.test(text)) && !q(m.container, '[role="progressbar"]'), "failed import settled");
    assert.deepEqual(Y.encodeStateAsUpdate(s.ydoc), original); assert.equal(getSheets(s.ydoc).length, 1);
    assert.equal(s.raw("A1"), "Keep me"); assert.equal(s.raw("B1"), "=A1");
    await m.unmount(); s.provider.destroy(); s.ydoc.destroy();
  });

  await check("undo removes only my cell text, preserving a collaborator's insertion", async () => {
    const s = setup();
    const m = await mount(s.el);
    await key(grid(m.container), "x");
    await key(mustLabel(m.container, "Editing A1"), "Enter");
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(s.ydoc));
    textField(cellsOf(getSheets(peer).get(0)).map, "A1").insert(1, "peer");
    await act(async () => { Y.applyUpdate(s.ydoc, Y.encodeStateAsUpdate(peer)); });
    await click(mustLabel(m.container, "Undo (Ctrl+Z)"));
    assert.equal(s.raw("A1"), "peer");
    await m.unmount(); s.provider.destroy(); s.ydoc.destroy(); peer.destroy();
  });
  // ---------------------------------------------------------------- basic rendering
  await check("renders headers, a sheet tab and the formula bar", async () => {
    const s = setup();
    const m = await mount(s.el);
    assert.ok(q(m.container, '[data-col-header="A"]') && q(m.container, '[data-col-header="J"]'), "column headers A..J");
    assert.ok(q(m.container, '[data-row-header="1"]'), "row header 1");
    assert.equal(qa(m.container, '[role="tab"]').length, 1);
    assert.ok(byLabel(m.container, "Formula bar") && byLabel(m.container, "Cell address"));
    assert.equal(active(m.container), "A1");
    await m.unmount();
  });

  // ---------------------------------------------------------------- typing & formulas
  await check("typing a value then Enter stores it and moves down", async () => {
    const s = setup();
    const m = await mount(s.el);
    await key(grid(m.container), "5");
    const input = mustLabel<HTMLInputElement>(m.container, "Editing A1");
    assert.equal(input.value, "5", "the typed character starts the edit");
    await key(input, "Enter");
    assert.equal(s.raw("A1"), "5");
    assert.equal(active(m.container), "A2");
    assert.equal(shown(m.container, "A1"), "5");
    await m.unmount();
  });

  await check("formulas calculate, update live and show errors", async () => {
    const s = setup();
    const m = await mount(s.el);
    for (const [v] of [["10"], ["20"], ["=SUM(A1:A2)*2"]]) {
      await key(grid(m.container), v[0]);
      const input = must<HTMLInputElement>(m.container, "input[aria-label^='Editing']");
      await setValue(input, v);
      await key(input, "Enter");
    }
    assert.equal(shown(m.container, "A3"), "60");
    // change a precedent -> dependent recalculates
    await act_edit(m.container, "A1", "100");
    assert.equal(shown(m.container, "A3"), "240");
    await act_edit(m.container, "B1", "=A1/0");
    assert.equal(shown(m.container, "B1"), "#DIV/0!");
    await act_edit(m.container, "B2", "=NOPE(1)");
    assert.equal(shown(m.container, "B2"), "#NAME?");
    await act_edit(m.container, "B3", "=B3+1");
    assert.equal(shown(m.container, "B3"), "#CIRC!");
    await m.unmount();
  });

  await check("Tab moves right, Escape cancels, Delete clears", async () => {
    const s = setup();
    const m = await mount(s.el);
    await key(grid(m.container), "a");
    await key(must(m.container, "input[aria-label^='Editing']"), "Tab");
    assert.equal(s.raw("A1"), "a");
    assert.equal(active(m.container), "B1");
    await key(grid(m.container), "z");
    await setValue(must(m.container, "input[aria-label^='Editing']"), "zzz");
    await key(must(m.container, "input[aria-label^='Editing']"), "Escape");
    assert.equal(s.raw("B1"), undefined, "Escape discards the edit");
    await key(grid(m.container), "ArrowLeft");
    await key(grid(m.container), "Delete");
    assert.equal(s.raw("A1"), undefined, "Delete clears the cell");
    await m.unmount();
  });

  await check("double-click and F2 edit existing content; formula bar edits too", async () => {
    const s = setup();
    setCells(s.ydoc, s.sheet(), [{ r: 0, c: 0, raw: "hello" }]);
    const m = await mount(s.el);
    await key(grid(m.container), "F2");
    assert.equal(mustLabel<HTMLInputElement>(m.container, "Editing A1").value, "hello");
    await key(mustLabel(m.container, "Editing A1"), "Escape");
    await dblclick(must(m.container, "[data-cells-layer]"), { clientX: 10, clientY: 10 });
    assert.ok(byLabel(m.container, "Editing A1"), "double-click opens the cell editor");
    await key(mustLabel(m.container, "Editing A1"), "Escape");
    const bar = mustLabel<HTMLInputElement>(m.container, "Formula bar");
    assert.equal(bar.value, "hello", "formula bar shows the raw content");
    await setValue(bar, "changed via bar");
    await key(bar, "Enter");
    assert.equal(s.raw("A1"), "changed via bar");
    await m.unmount();
  });

  // ---------------------------------------------------------------- navigation & selection
  await check("arrows, Shift-selection, Ctrl+A, Home/End and the name box", async () => {
    const s = setup();
    setCells(s.ydoc, s.sheet(), [{ r: 0, c: 0, raw: "1" }, { r: 1, c: 0, raw: "2" }, { r: 2, c: 0, raw: "3" }]);
    const m = await mount(s.el);
    await key(grid(m.container), "ArrowDown");
    await key(grid(m.container), "ArrowRight");
    assert.equal(active(m.container), "B2");
    await key(grid(m.container), "ArrowUp", { shiftKey: true });
    assert.equal(mustLabel<HTMLInputElement>(m.container, "Cell address").value, "B1:B2", "shift extends the selection");
    await key(grid(m.container), "Home");
    assert.equal(active(m.container), "A1");
    await key(grid(m.container), "End");
    assert.equal(active(m.container), "J1");
    await key(grid(m.container), "ArrowDown", { ctrlKey: true });
    assert.equal(active(m.container), "J30", "Ctrl+arrow runs to the end of an empty column");
    const box = mustLabel<HTMLInputElement>(m.container, "Cell address");
    await setValue(box, "C5");
    await key(box, "Enter");
    assert.equal(active(m.container), "C5");
    await setValue(box, "A1:A3");
    await key(box, "Enter");
    await key(grid(m.container), "a", { ctrlKey: true });
    assert.equal(mustLabel<HTMLInputElement>(m.container, "Cell address").value, "A1:J30");
    await m.unmount();
  });

  await check("selecting numbers shows Sum / Average / Count", async () => {
    const s = setup();
    setCells(s.ydoc, s.sheet(), [{ r: 0, c: 0, raw: "10" }, { r: 1, c: 0, raw: "20" }, { r: 2, c: 0, raw: "30" }]);
    const m = await mount(s.el);
    await key(grid(m.container), "ArrowDown", { shiftKey: true });
    await key(grid(m.container), "ArrowDown", { shiftKey: true });
    assert.match(must(m.container, "[aria-live]").textContent ?? "", /Sum 60 · Average 20 · Count 3/);
    await m.unmount();
  });

  await check("clicking and dragging with the mouse selects a range; clicking a header selects a column", async () => {
    const s = setup();
    const m = await mount(s.el);
    const layer = must(m.container, "[data-cells-layer]");
    await pointer(layer, "pointerdown", { clientX: 10, clientY: 10 });
    await pointer(layer, "pointermove", { clientX: 250, clientY: 60 });
    await pointer(layer, "pointerup", { clientX: 250, clientY: 60 });
    assert.equal(mustLabel<HTMLInputElement>(m.container, "Cell address").value, "A1:C3");
    await click(must(m.container, '[data-col-header="B"]'));
    assert.equal(mustLabel<HTMLInputElement>(m.container, "Cell address").value, "B1:B30");
    await click(must(m.container, '[data-row-header="2"]'));
    assert.equal(mustLabel<HTMLInputElement>(m.container, "Cell address").value, "A2:J2");
    await m.unmount();
  });

  // ---------------------------------------------------------------- formatting toolbar
  await check("Bold / Italic / Underline toggle and show on the cell", async () => {
    const s = setup();
    setCells(s.ydoc, s.sheet(), [{ r: 0, c: 0, raw: "Title" }]);
    const m = await mount(s.el);
    await click(mustLabel(m.container, "Bold (Ctrl+B)"));
    assert.equal(parseStyle(fmtOf(s.sheet()).get("A1")).b, 1);
    assert.equal(q(m.container, '[data-cell="A1"]')!.style.fontWeight, "700");
    assert.equal(mustLabel(m.container, "Bold (Ctrl+B)").getAttribute("aria-pressed"), "true");
    await click(mustLabel(m.container, "Italic (Ctrl+I)"));
    await click(mustLabel(m.container, "Underline (Ctrl+U)"));
    const st = parseStyle(fmtOf(s.sheet()).get("A1"));
    assert.deepEqual([st.b, st.i, st.u], [1, 1, 1]);
    await click(mustLabel(m.container, "Bold (Ctrl+B)")); // toggles off
    assert.equal(parseStyle(fmtOf(s.sheet()).get("A1")).b, undefined);
    await key(grid(m.container), "b", { ctrlKey: true });
    assert.equal(parseStyle(fmtOf(s.sheet()).get("A1")).b, 1, "Ctrl+B works from the keyboard");
    await m.unmount();
  });

  await check("colours, alignment and number formats", async () => {
    const s = setup();
    setCells(s.ydoc, s.sheet(), [{ r: 0, c: 0, raw: "1234.5" }]);
    const m = await mount(s.el);
    await setValue(must(m.container, 'input[aria-label="Fill color"]'), "#ffff00");
    await setValue(must(m.container, 'input[aria-label="Text color"]'), "#ff0000");
    await click(mustLabel(m.container, "Align center"));
    await choose(mustLabel(m.container, "Number format"), "usd");
    const st = parseStyle(fmtOf(s.sheet()).get("A1"));
    assert.deepEqual(st, { bg: "#FFFF00", color: "#FF0000", al: "center", nf: "usd" });
    assert.equal(shown(m.container, "A1"), "$1,234.50");
    await choose(mustLabel(m.container, "Number format"), "percent");
    assert.equal(shown(m.container, "A1"), "123,450%");
    await click(mustLabel(m.container, "No fill"));
    assert.equal(parseStyle(fmtOf(s.sheet()).get("A1")).bg, undefined);
    await m.unmount();
  });

  // ---------------------------------------------------------------- structure
  await check("insert / delete rows and columns keep formulas right", async () => {
    const s = setup();
    setCells(s.ydoc, s.sheet(), [{ r: 0, c: 0, raw: "5" }, { r: 1, c: 0, raw: "7" }, { r: 2, c: 0, raw: "=A1+A2" }]);
    const m = await mount(s.el);
    await key(grid(m.container), "ArrowDown");
    await click(mustLabel(m.container, "Insert row above"));
    assert.equal(s.raw("A3"), "7");
    assert.equal(s.raw("A4"), "=A1+A3", "formula follows the moved cells");
    assert.equal(readInfo(s.sheet()).nrows, 31);
    await click(mustLabel(m.container, "Delete selected rows"));
    assert.equal(s.raw("A3"), "=A1+A2");
    await click(mustLabel(m.container, "Insert column left"));
    assert.equal(s.raw("B1"), "5");
    await click(mustLabel(m.container, "Delete selected columns"));
    assert.equal(s.raw("A1"), "5");
    await m.unmount();
  });

  await check("sort and fill down from the toolbar", async () => {
    const s = setup();
    setCells(s.ydoc, s.sheet(), [{ r: 0, c: 0, raw: "30" }, { r: 1, c: 0, raw: "10" }, { r: 2, c: 0, raw: "20" }]);
    const m = await mount(s.el);
    await key(grid(m.container), "ArrowDown", { shiftKey: true });
    await key(grid(m.container), "ArrowDown", { shiftKey: true });
    await click(mustLabel(m.container, "Sort selection A→Z by the active column"));
    assert.deepEqual(["A1", "A2", "A3"].map(s.raw), ["10", "20", "30"]);
    await click(mustLabel(m.container, "Sort selection Z→A by the active column"));
    assert.deepEqual(["A1", "A2", "A3"].map(s.raw), ["30", "20", "10"]);
    await key(grid(m.container), "ArrowUp");
    await key(grid(m.container), "ArrowUp");
    await key(grid(m.container), "ArrowRight");
    setCells(s.ydoc, s.sheet(), [{ r: 0, c: 1, raw: "=A1*2" }]);
    for (let i = 0; i < 2; i++) await key(grid(m.container), "ArrowDown", { shiftKey: true });
    await click(mustLabel(m.container, "Fill down (Ctrl+D)"));
    assert.deepEqual(["B1", "B2", "B3"].map(s.raw), ["=A1*2", "=A2*2", "=A3*2"]);
    await m.unmount();
  });

  await check("undo and redo", async () => {
    const s = setup();
    const m = await mount(s.el);
    await key(grid(m.container), "x");
    await key(mustLabel(m.container, "Editing A1"), "Enter");
    assert.equal(s.raw("A1"), "x");
    await settle(600); // new undo step
    await click(mustLabel(m.container, "Undo (Ctrl+Z)"));
    assert.equal(s.raw("A1"), undefined);
    await click(mustLabel(m.container, "Redo (Ctrl+Y)"));
    assert.equal(s.raw("A1"), "x");
    await m.unmount();
  });

  // ---------------------------------------------------------------- clipboard
  await check("copy and paste keep formulas working (relative references move)", async () => {
    const s = setup();
    setCells(s.ydoc, s.sheet(), [{ r: 0, c: 0, raw: "4" }, { r: 0, c: 1, raw: "=A1*3" }]);
    const m = await mount(s.el);
    await key(grid(m.container), "ArrowRight"); // B1
    const store = await clipboard(grid(m.container), "copy");
    assert.equal(store["text/plain"], "12", "other programs receive the value");
    await key(grid(m.container), "ArrowDown"); // B2
    await clipboard(grid(m.container), "paste", store);
    assert.equal(s.raw("B2"), "=A2*3", "pasted formula points at its own row");
    // paste text copied from outside (tab-separated, like Excel)
    await key(grid(m.container), "ArrowDown");
    await clipboard(grid(m.container), "paste", { "text/plain": "x\ty\n1\t2" });
    assert.deepEqual([s.raw("B3"), s.raw("C3"), s.raw("B4"), s.raw("C4")], ["x", "y", "1", "2"]);
    // cut
    await clipboard(grid(m.container), "cut");
    assert.equal(s.raw("B4"), "1", "cut only clears the selected cell");
    await m.unmount();
  });

  // ---------------------------------------------------------------- sheets
  await check("add, rename, switch and delete sheets (formulas follow renames)", async () => {
    const s = setup();
    const m = await mount(s.el);
    await click(mustLabel(m.container, "Add sheet"));
    assert.equal(qa(m.container, '[role="tab"]').length, 2);
    assert.equal(getSheets(s.ydoc).length, 2);
    // type on sheet 2, reference it from sheet 1
    await key(grid(m.container), "9");
    await key(mustLabel(m.container, "Editing A1"), "Enter");
    const tabs = () => qa(m.container, '[role="tab"]');
    await dblclick(tabs()[1]);
    const nameInput = mustLabel<HTMLInputElement>(m.container, "Sheet name");
    await setValue(nameInput, "Costs");
    await key(nameInput, "Enter");
    assert.equal(readInfo(getSheets(s.ydoc).get(1)).name, "Costs");
    await click(tabs()[0]);
    await key(grid(m.container), "=");
    await setValue(mustLabel(m.container, "Editing A1"), "=Costs!A1*2");
    await key(mustLabel(m.container, "Editing A1"), "Enter");
    assert.equal(shown(m.container, "A1"), "18", "cross-sheet reference works");
    await click(tabs()[1]);
    await dblclick(tabs()[1]);
    await setValue(mustLabel(m.container, "Sheet name"), "Budget 2025");
    await key(mustLabel(m.container, "Sheet name"), "Enter");
    assert.equal(cellsOf(getSheets(s.ydoc).get(0)).get("A1"), "='Budget 2025'!A1*2", "formulas follow the rename");
    await dblclick(tabs()[1]);
    await setValue(mustLabel(m.container, "Sheet name"), "Sheet1");
    await key(mustLabel(m.container, "Sheet name"), "Enter");
    assert.ok(s.toasts.some((t) => /already has that name/.test(t)), "duplicate names are refused");
    await click(mustLabel(m.container, "Delete sheet Budget 2025"));
    await click(must(document, '[role="dialog"] button[type="submit"]'));
    assert.equal(getSheets(s.ydoc).length, 1);
    await m.unmount();
  });

  // ---------------------------------------------------------------- bookkeeping
  await check("a spreadsheet created offline gets its first sheet; the server's starter sheet merges in without duplicates", async () => {
    const ydoc = new Y.Doc(); // brand-new document, nothing from the server yet
    const provider = new SyncProvider(ydoc, { getUrl: () => "ws://127.0.0.1:1/ws" });
    const m = await mount(<SheetEditor ydoc={ydoc} provider={provider} canEdit isLight={false} peers={[]} toast={() => {}} markEditing={() => {}} onContent={() => {}} />);
    await settle(50);
    assert.equal(getSheets(ydoc).length, 1, "a first sheet appears instead of 'Loading…' forever");
    await key(grid(m.container), "7");
    await key(mustLabel(m.container, "Editing A1"), "Enter");
    // later the server's own seed (same id) arrives
    const server = new Y.Doc();
    getSheets(server).push([newSheetMap("Sheet1", 100, 26, "sh1")]);
    await act(async () => void Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(server)));
    await settle(50);
    assert.equal(getSheets(ydoc).length, 1, "duplicate starter sheet removed");
    assert.equal(cellsOf(getSheets(ydoc).get(0)).get("A1"), "7", "the user's typing is the one that survives");
    await m.unmount();
  });

  await check("the list preview and count are reported to the page", async () => {
    const s = setup();
    const m = await mount(s.el);
    await key(grid(m.container), "h");
    await key(mustLabel(m.container, "Editing A1"), "Enter");
    await settle(700);
    const last = s.contents[s.contents.length - 1];
    assert.ok(last && last[0].includes("A1=h") && last[1] === 1, JSON.stringify(last));
    await m.unmount();
  });

  await check("view-only users can look but not change anything", async () => {
    const s = setup(false);
    setCells(s.ydoc, s.sheet(), [{ r: 0, c: 0, raw: "locked" }]);
    const m = await mount(s.el);
    await key(grid(m.container), "x");
    assert.equal(byLabel(m.container, "Editing A1"), null, "typing doesn't open an editor");
    await key(grid(m.container), "Delete");
    assert.equal(s.raw("A1"), "locked");
    assert.equal(mustLabel<HTMLButtonElement>(m.container, "Bold (Ctrl+B)").disabled, true);
    assert.equal(mustLabel<HTMLSelectElement>(m.container, "Font size").disabled, true);
    assert.equal(mustLabel<HTMLButtonElement>(m.container, "Increase font size").disabled, true);
    assert.equal(mustLabel<HTMLInputElement>(m.container, "Formula bar").readOnly, true);
    assert.equal(mustLabel<HTMLButtonElement>(m.container, "Add sheet").disabled, true);
    assert.ok(s.toasts.some((t) => /view-only/.test(t)));
    await m.unmount();
  });

  await check("a friend's cell shows up as a coloured outline with their name", async () => {
    const s = setup();
    const peer = { clientId: 2, userId: "u2", name: "Asha Rao", color: "#5C7A9A", editing: false, file: "s1!C4" };
    const m = await mount(React.cloneElement(s.el, { peers: [peer] }));
    const tag = qa(m.container, "span").find((x) => x.textContent === "Asha");
    assert.ok(tag, "name tag is drawn");
    await m.unmount();
  });

  finish("spreadsheet editor (UI)");
}

async function act_edit(c: HTMLElement, cellKeyName: string, value: string) {
  // jump with the name box, then type
  const box = mustLabel<HTMLInputElement>(c, "Cell address");
  await setValue(box, cellKeyName);
  await key(box, "Enter");
  await key(must(c, '[role="grid"]'), value[0]);
  const input = must<HTMLInputElement>(c, "input[aria-label^='Editing']");
  await setValue(input, value);
  await key(input, "Enter");
}

main().catch((e) => {
  console.error("CRASHED:", e);
  process.exit(1);
});
