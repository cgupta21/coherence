import * as Y from "yjs";
import { TextFields } from "../sync/textFields";
import { normalizeFontSize } from "../fontSize";
import {
  Evaluator,
  MAX_COLS,
  MAX_ROWS,
  adjustRefs,
  cellKey,
  colToLabel,
  formatValue,
  parseAddress,
  shiftFormula,
  type CellValue,
  type NumberFormat,
  type Resolver,
} from "./formula";

/**
 * Spreadsheet = one Y.Doc (mirrors server/src/kinds.ts):
 *   sheets: Y.Array<Y.Map { id, name, nrows, ncols, cells: Y.Map<"A1" -> {sharedText: rootName} | legacy string>, fmt: Y.Map<"A1" -> JSON style>, cols: Y.Map<"0" -> px> }>
 * Cell text lives in named root Y.Texts so concurrent first edits share the same identity.
 * A cell is stored exactly as typed: "42", "Hello" or "=SUM(A1:A3)". Results are calculated on screen.
 */
export const LOCAL = "local-edit";
export const DEFAULT_ROWS = 100;
export const DEFAULT_COLS = 26;
export const DEFAULT_COL_W = 100;

export interface SheetStyle {
  b?: 1;
  i?: 1;
  u?: 1;
  fs?: number;
  color?: string;
  bg?: string;
  al?: "left" | "center" | "right";
  nf?: NumberFormat;
}
export interface Range {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}
export const normRange = (a: { r: number; c: number }, b: { r: number; c: number }): Range => ({
  r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c), r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c),
});

export const getSheets = (doc: Y.Doc) => doc.getArray<Y.Map<unknown>>("sheets");

export interface SheetInfo {
  id: string;
  name: string;
  nrows: number;
  ncols: number;
}
const clamp = (n: unknown, lo: number, hi: number, d: number) => (typeof n === "number" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d);

export function readInfo(m: Y.Map<unknown>): SheetInfo {
  return {
    id: String(m.get("id") ?? ""),
    name: String(m.get("name") ?? "Sheet"),
    nrows: clamp(m.get("nrows"), 1, MAX_ROWS, DEFAULT_ROWS),
    ncols: clamp(m.get("ncols"), 1, MAX_COLS, DEFAULT_COLS),
  };
}

const sub = <T>(m: Y.Map<unknown>, name: string): Y.Map<T> => {
  let v = m.get(name);
  if (!(v instanceof Y.Map)) {
    v = new Y.Map();
    m.set(name, v);
  }
  return v as Y.Map<T>;
};
export const cellsOf = (m: Y.Map<unknown>) => new TextFields(sub<unknown>(m, "cells"));
export const fmtOf = (m: Y.Map<unknown>) => sub<string>(m, "fmt");
export const colsOf = (m: Y.Map<unknown>) => sub<number>(m, "cols");

export const newId = () => Math.random().toString(36).slice(2, 10);

export function newSheetMap(name: string, nrows = DEFAULT_ROWS, ncols = DEFAULT_COLS, id = newId()): Y.Map<unknown> {
  return new Y.Map<unknown>(Object.entries({ id, name, nrows, ncols, cells: new Y.Map(), fmt: new Y.Map(), cols: new Y.Map() }));
}

export function uniqueSheetName(doc: Y.Doc, base: string): string {
  const names = new Set(getSheets(doc).toArray().map((s) => readInfo(s).name.toLowerCase()));
  if (!names.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
}

export function parseStyle(json: string | undefined): SheetStyle {
  if (!json) return {};
  try {
    const v = JSON.parse(json);
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const size = normalizeFontSize(v.fs);
    if (size === null) delete v.fs;
    else v.fs = size;
    return v as SheetStyle;
  } catch {
    return {};
  }
}
export const styleOf = (fmt: Y.Map<string>, key: string) => parseStyle(fmt.get(key));

// ---------------------------------------------------------------- evaluation
export function makeResolver(doc: Y.Doc): Resolver {
  const byName = new Map<string, TextFields>();
  getSheets(doc).forEach((s) => {
    const cells = s.get("cells");
    if (cells instanceof Y.Map) byName.set(String(s.get("name") ?? "").toLowerCase(), cellsOf(s));
  });
  return {
    raw: (sheet, col, row) => byName.get(sheet.toLowerCase())?.get(cellKey(col, row)),
    hasSheet: (name) => byName.has(name.toLowerCase()),
  };
}
export const makeEvaluator = (doc: Y.Doc) => new Evaluator(makeResolver(doc));

// ---------------------------------------------------------------- editing
const inBounds = (r: number, c: number) => r >= 0 && c >= 0 && r < MAX_ROWS && c < MAX_COLS;

/** Set (or clear, with "") many cells in one undo step. */
export function setCells(doc: Y.Doc, sheet: Y.Map<unknown>, edits: { r: number; c: number; raw: string }[]) {
  doc.transact(() => {
    const cells = cellsOf(sheet);
    const { nrows, ncols } = readInfo(sheet);
    let needRows = nrows;
    let needCols = ncols;
    for (const e of edits) {
      if (!inBounds(e.r, e.c)) continue;
      const k = cellKey(e.c, e.r);
      if (e.raw === "") cells.delete(k);
      else if (cells.get(k) !== e.raw) cells.set(k, e.raw);
      needRows = Math.max(needRows, e.r + 1);
      needCols = Math.max(needCols, e.c + 1);
    }
    if (needRows !== nrows) sheet.set("nrows", needRows);
    if (needCols !== ncols) sheet.set("ncols", needCols);
  }, LOCAL);
}

export function patchStyle(doc: Y.Doc, sheet: Y.Map<unknown>, range: Range, patch: Partial<Record<keyof SheetStyle, SheetStyle[keyof SheetStyle] | null>>) {
  doc.transact(() => {
    const fmt = fmtOf(sheet);
    for (let r = range.r1; r <= range.r2; r++)
      for (let c = range.c1; c <= range.c2; c++) {
        const k = cellKey(c, r);
        const next: Record<string, unknown> = { ...parseStyle(fmt.get(k)) };
        for (const [key, val] of Object.entries(patch)) {
          if (key === "fs") {
            const size = normalizeFontSize(val);
            if (size === null) delete next.fs;
            else next.fs = size;
          }
          else if (val === null || val === undefined || val === "general") delete next[key];
          else next[key] = val;
        }
        if (Object.keys(next).length) fmt.set(k, JSON.stringify(next));
        else fmt.delete(k);
      }
  }, LOCAL);
}

export function setColWidth(doc: Y.Doc, sheet: Y.Map<unknown>, col: number, px: number) {
  doc.transact(() => colsOf(sheet).set(String(col), Math.max(30, Math.min(600, Math.round(px)))), LOCAL);
}

export function clearRange(doc: Y.Doc, sheet: Y.Map<unknown>, range: Range) {
  doc.transact(() => {
    const cells = cellsOf(sheet);
    for (let r = range.r1; r <= range.r2; r++) for (let c = range.c1; c <= range.c2; c++) cells.delete(cellKey(c, r));
  }, LOCAL);
}

const parseKey = (k: string) => parseAddress(k);

/** Re-key every cell/format of a sheet after rows/columns moved, and fix formulas. */
function restructure(
  doc: Y.Doc,
  sheet: Y.Map<unknown>,
  axis: "row" | "col",
  at: number,
  count: number,
  kind: "insert" | "delete"
) {
  const delta = kind === "insert" ? 1 : -1;
  doc.transact(() => {
    const cells = cellsOf(sheet);
    const fmt = fmtOf(sheet);
    const move = (m: Y.Map<string> | TextFields, isCells: boolean) => {
      const entries: [string, string][] = [];
      m.forEach((v, k) => entries.push([k, v]));
      m.clear();
      for (const [k, v] of entries) {
        const a = parseKey(k);
        if (!a) continue;
        const idx = axis === "row" ? a.row : a.col;
        let nidx = idx;
        if (kind === "insert") {
          if (idx >= at) nidx = idx + count;
        } else {
          if (idx >= at && idx < at + count) continue; // deleted
          if (idx >= at + count) nidx = idx - count;
        }
        let raw = v;
        if (isCells && raw.startsWith("=")) for (let i = 0; i < count; i++) raw = adjustRefs(raw, axis, at, delta);
        const nk = axis === "row" ? cellKey(a.col, nidx) : cellKey(nidx, a.row);
        if (nidx < (axis === "row" ? MAX_ROWS : MAX_COLS)) m.set(nk, raw);
      }
    };
    move(cells, true);
    move(fmt, false);
    if (axis === "col") {
      const cols = colsOf(sheet);
      const widths: [number, number][] = [];
      cols.forEach((w, k) => widths.push([Number(k), w]));
      cols.clear();
      for (const [idx, w] of widths) {
        if (kind === "delete" && idx >= at && idx < at + count) continue;
        const n = kind === "insert" ? (idx >= at ? idx + count : idx) : idx >= at + count ? idx - count : idx;
        cols.set(String(n), w);
      }
    }
    const info = readInfo(sheet);
    const key = axis === "row" ? "nrows" : "ncols";
    const cur = axis === "row" ? info.nrows : info.ncols;
    const limit = axis === "row" ? MAX_ROWS : MAX_COLS;
    sheet.set(key, kind === "insert" ? Math.min(limit, cur + count) : Math.max(axis === "row" ? 10 : 5, cur - count));
  }, LOCAL);
}
export const insertRows = (doc: Y.Doc, s: Y.Map<unknown>, at: number, n = 1) => restructure(doc, s, "row", at, n, "insert");
export const deleteRows = (doc: Y.Doc, s: Y.Map<unknown>, at: number, n = 1) => restructure(doc, s, "row", at, n, "delete");
export const insertCols = (doc: Y.Doc, s: Y.Map<unknown>, at: number, n = 1) => restructure(doc, s, "col", at, n, "insert");
export const deleteCols = (doc: Y.Doc, s: Y.Map<unknown>, at: number, n = 1) => restructure(doc, s, "col", at, n, "delete");

// ---------------------------------------------------------------- copy / paste / fill / sort
export interface CellBlock {
  rows: number;
  cols: number;
  raw: string[][];
  fmt: (string | undefined)[][];
  origin: { r: number; c: number };
}

export function copyBlock(sheet: Y.Map<unknown>, range: Range): CellBlock {
  const cells = cellsOf(sheet);
  const fmt = fmtOf(sheet);
  const raw: string[][] = [];
  const f: (string | undefined)[][] = [];
  for (let r = range.r1; r <= range.r2; r++) {
    const rr: string[] = [];
    const ff: (string | undefined)[] = [];
    for (let c = range.c1; c <= range.c2; c++) {
      rr.push(cells.get(cellKey(c, r)) ?? "");
      ff.push(fmt.get(cellKey(c, r)));
    }
    raw.push(rr);
    f.push(ff);
  }
  return { rows: raw.length, cols: raw[0]?.length ?? 0, raw, fmt: f, origin: { r: range.r1, c: range.c1 } };
}

/** Paste a block at (r, c). Formulas keep their meaning: relative references move with the paste. */
export function pasteBlock(doc: Y.Doc, sheet: Y.Map<unknown>, block: CellBlock, r: number, c: number, withFormat = true) {
  doc.transact(() => {
    const cells = cellsOf(sheet);
    const fmt = fmtOf(sheet);
    let needRows = readInfo(sheet).nrows;
    let needCols = readInfo(sheet).ncols;
    for (let i = 0; i < block.rows; i++)
      for (let j = 0; j < block.cols; j++) {
        const tr = r + i, tc = c + j;
        if (!inBounds(tr, tc)) continue;
        const k = cellKey(tc, tr);
        let raw = block.raw[i][j];
        if (raw.startsWith("=")) raw = shiftFormula(raw, tr - (block.origin.r + i), tc - (block.origin.c + j));
        if (raw === "") cells.delete(k);
        else cells.set(k, raw);
        if (withFormat) {
          const f = block.fmt[i][j];
          if (f) fmt.set(k, f);
          else fmt.delete(k);
        }
        needRows = Math.max(needRows, tr + 1);
        needCols = Math.max(needCols, tc + 1);
      }
    if (needRows > readInfo(sheet).nrows) sheet.set("nrows", needRows);
    if (needCols > readInfo(sheet).ncols) sheet.set("ncols", needCols);
  }, LOCAL);
}

/** Fill the first row (down) or first column (right) of the selection into the rest of it. */
export function fillRange(doc: Y.Doc, sheet: Y.Map<unknown>, range: Range, dir: "down" | "right") {
  const first: Range = dir === "down" ? { ...range, r2: range.r1 } : { ...range, c2: range.c1 };
  const block = copyBlock(sheet, first);
  doc.transact(() => {
    if (dir === "down") for (let r = range.r1 + 1; r <= range.r2; r++) pasteBlock(doc, sheet, block, r, range.c1);
    else for (let c = range.c1 + 1; c <= range.c2; c++) pasteBlock(doc, sheet, block, range.r1, c);
  }, LOCAL);
}

/** Sort the rows of `range` by column `byCol` (numbers, then text, blanks last). */
export function sortRows(doc: Y.Doc, sheet: Y.Map<unknown>, range: Range, byCol: number, asc: boolean) {
  const ev = makeEvaluator(doc);
  const name = readInfo(sheet).name;
  const block = copyBlock(sheet, range);
  const keyed = block.raw.map((_, i) => ({ i, v: ev.value(name, byCol, range.r1 + i) as CellValue }));
  const cmp = (a: CellValue, b: CellValue) => {
    const ra = a === null || a === "" ? 3 : typeof a === "number" ? 0 : typeof a === "string" ? 1 : 2;
    const rb = b === null || b === "" ? 3 : typeof b === "number" ? 0 : typeof b === "string" ? 1 : 2;
    if (ra !== rb) return ra - rb;
    if (typeof a === "number" && typeof b === "number") return a - b;
    return String(a).localeCompare(String(b), undefined, { sensitivity: "base", numeric: true });
  };
  keyed.sort((x, y) => {
    const blank = (v: CellValue) => v === null || v === "";
    if (blank(x.v) !== blank(y.v)) return blank(x.v) ? 1 : -1; // blanks always last
    return (asc ? 1 : -1) * cmp(x.v, y.v) || x.i - y.i;
  });
  doc.transact(() => {
    const cells = cellsOf(sheet);
    const fmt = fmtOf(sheet);
    keyed.forEach((k, newIndex) => {
      for (let j = 0; j < block.cols; j++) {
        const key = cellKey(range.c1 + j, range.r1 + newIndex);
        let raw = block.raw[k.i][j];
        if (raw.startsWith("=")) raw = shiftFormula(raw, newIndex - k.i, 0);
        if (raw === "") cells.delete(key);
        else cells.set(key, raw);
        const f = block.fmt[k.i][j];
        if (f) fmt.set(key, f);
        else fmt.delete(key);
      }
    });
  }, LOCAL);
}

// ---------------------------------------------------------------- text clipboard (TSV)
export function toTsv(values: string[][]): string {
  return values
    .map((row) => row.map((v) => (/[\t\n\r"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join("\t"))
    .join("\n");
}
export function parseTsv(text: string, delim = "\t"): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let q = false;
  const t = text.replace(/\r\n?/g, "\n");
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"') {
        if (t[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += ch;
    } else if (ch === '"' && cur === "") q = true;
    else if (ch === delim) {
      row.push(cur);
      cur = "";
    } else if (ch === "\n") {
      row.push(cur);
      rows.push(row);
      row = [];
      cur = "";
    } else cur += ch;
  }
  if (cur !== "" || row.length) {
    row.push(cur);
    rows.push(row);
  }
  return rows;
}

/** Visible text of a range (what other programs receive when you copy). */
export function rangeDisplayTsv(doc: Y.Doc, sheet: Y.Map<unknown>, range: Range): string {
  const ev = makeEvaluator(doc);
  const { name } = readInfo(sheet);
  const fmt = fmtOf(sheet);
  const out: string[][] = [];
  for (let r = range.r1; r <= range.r2; r++) {
    const row: string[] = [];
    for (let c = range.c1; c <= range.c2; c++) row.push(formatValue(ev.value(name, c, r), styleOf(fmt, cellKey(c, r)).nf));
    out.push(row);
  }
  return toTsv(out);
}

// ---------------------------------------------------------------- summaries
export function summarizeSheets(doc: Y.Doc): { text: string; count: number } {
  const lines: string[] = [];
  let count = 0;
  getSheets(doc).forEach((s) => {
    const cells = cellsOf(s);
    const parts: string[] = [];
    {
      const keys = [...cells.keys()].sort((a, b) => a.length - b.length || a.localeCompare(b));
      for (const k of keys) {
        const v = cells.get(k);
        if (typeof v === "string" && v !== "") {
          count++;
          if (parts.join(" ").length < 50_000) parts.push(`${k}=${v}`);
        }
      }
    }
    lines.push(`${readInfo(s).name}: ${parts.join(" ")}`);
  });
  return { text: lines.join("\n").slice(0, 200_000), count };
}

export { colToLabel };

// ---------------------------------------------------------------- sheets (tabs)
const BAD_NAME = /[\[\]:*?/\\]/;
export function validSheetName(doc: Y.Doc, name: string, except?: Y.Map<unknown>): string | null {
  const n = name.trim();
  if (!n) return "A sheet needs a name";
  if (n.length > 31) return "Sheet names can have up to 31 characters";
  if (BAD_NAME.test(n)) return "Sheet names can't contain  [ ] : * ? / \\";
  const clash = getSheets(doc).toArray().some((s) => s !== except && readInfo(s).name.toLowerCase() === n.toLowerCase());
  return clash ? "Another sheet already has that name" : null;
}

const quoteName = (n: string) => (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(n) ? n : `'${n.replace(/'/g, "''")}'`);

/** Rename a sheet and update every formula that refers to it by name. */
export function renameSheet(doc: Y.Doc, sheet: Y.Map<unknown>, newName: string): string | null {
  const err = validSheetName(doc, newName, sheet);
  if (err) return err;
  const old = readInfo(sheet).name;
  const name = newName.trim();
  if (old === name) return null;
  const esc = old.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^|[^A-Za-z0-9_.'])(?:'${esc.replace(/'/g, "''")}'|${esc})!`, "gi");
  doc.transact(() => {
    sheet.set("name", name);
    getSheets(doc).forEach((s) => {
      const cells = cellsOf(s);
      const updates: [string, string][] = [];
      cells.forEach((raw, k) => {
        if (raw.startsWith("=") && raw.includes("!")) {
          const next = raw.replace(re, (_m, pre: string) => `${pre}${quoteName(name)}!`);
          if (next !== raw) updates.push([k, next]);
        }
      });
      updates.forEach(([k, v]) => cells.set(k, v));
    });
  }, LOCAL);
  return null;
}
