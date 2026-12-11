import * as Y from "yjs";
import {
  MAX_COLS,
  MAX_ROWS,
  cellKey,
  colToLabel,
  formatValue,
  isErr,
  labelToCol,
  parseAddress,
  serialFromDate,
  type CellValue,
  type Evaluator,
} from "./formula";
import { DEFAULT_COLS, DEFAULT_COL_W, DEFAULT_ROWS, cellsOf, colsOf, fmtOf, getSheets, newId, parseStyle, readInfo, type SheetStyle } from "./model";
import { normalizeFontSize } from "../fontSize";
import { buildRowLayout, DEFAULT_ROW_HEIGHT } from "./rowLayout";

/** Plain-object view of a sheet — what import/export read and write. */
export interface PlainSheet {
  name: string;
  nrows: number;
  ncols: number;
  cells: Record<string, string>;
  fmt: Record<string, SheetStyle>;
  cols: Record<number, number>;
}

export function readPlain(doc: Y.Doc): PlainSheet[] {
  return getSheets(doc)
    .toArray()
    .map((s) => {
      const info = readInfo(s);
      const cells: Record<string, string> = {};
      const fmt: Record<string, SheetStyle> = {};
      const cols: Record<number, number> = {};
      cellsOf(s).forEach((v, k) => (cells[k] = v));
      fmtOf(s).forEach((v, k) => (fmt[k] = parseStyle(v)));
      colsOf(s).forEach((v, k) => (cols[Number(k)] = v));
      return { name: info.name, nrows: info.nrows, ncols: info.ncols, cells, fmt, cols };
    });
}

export function plainToMap(p: PlainSheet, name: string): Y.Map<unknown> {
  // built from preliminary maps: they only become readable once the sheet is inserted into a document
  const cells = new Y.Map<string>(Object.entries(p.cells));
  const fmt = new Y.Map<string>(Object.entries(p.fmt).filter(([, v]) => Object.keys(v).length).map(([k, v]) => [k, JSON.stringify(v)] as [string, string]));
  const cols = new Y.Map<number>(Object.entries(p.cols));
  return new Y.Map<unknown>(
    Object.entries({
      id: newId(),
      name,
      nrows: Math.max(DEFAULT_ROWS, p.nrows),
      ncols: Math.max(DEFAULT_COLS, p.ncols),
      cells,
      fmt,
      cols,
    })
  );
}

const argb = (hex: string) => "FF" + hex.replace("#", "").toUpperCase().padStart(6, "0").slice(0, 6);
const fromArgb = (c?: string) => (c && /^[0-9a-f]{8}$/i.test(c) && c.slice(0, 2).toUpperCase() !== "00" ? "#" + c.slice(2).toUpperCase() : undefined);

const NUMFMT: Record<string, string> = {
  number: "#,##0.00",
  percent: "0.00%",
  usd: '"$"#,##0.00',
  inr: '"₹"#,##0.00',
  date: "yyyy-mm-dd",
};
function nfFromExcel(code?: string): SheetStyle["nf"] | undefined {
  if (!code || code === "General") return undefined;
  if (code.includes("%")) return "percent";
  if (code.includes("₹")) return "inr";
  if (code.includes("$")) return "usd";
  if (/[ymd]{1,4}/i.test(code.replace(/\[[^\]]*\]|"[^"]*"/g, "")) && !/[#0]/.test(code)) return "date";
  if (/[#0]/.test(code)) return "number";
  return undefined;
}

/** Build an .xlsx file (formulas stay formulas; bold/italic/colours/alignment/number formats are kept). */
export async function exportXlsx(sheets: PlainSheet[], evaluator: Evaluator): Promise<Blob> {
  // Both the browser and Next's SSR bundle only need the in-memory API.
  const ExcelJS = (await import("exceljs/dist/exceljs.min.js")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Coherence";
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name.slice(0, 31) || "Sheet");
    const layout = buildRowLayout(s.nrows, Object.entries(s.fmt));
    layout.heights.forEach((height, row) => {
      if (height > DEFAULT_ROW_HEIGHT) ws.getRow(row + 1).height = height * 0.75;
    });
    for (const [idx, w] of Object.entries(s.cols)) ws.getColumn(Number(idx) + 1).width = Math.max(4, w / 7);
    for (const [key, raw] of Object.entries(s.cells)) {
      const a = parseAddress(key);
      if (!a || raw === "") continue;
      const cell = ws.getCell(a.row + 1, a.col + 1);
      if (raw.startsWith("=") && raw.length > 1) {
        const v = evaluator.value(s.name, a.col, a.row);
        cell.value = { formula: raw.slice(1), result: isErr(v) ? { error: v.code as never } : (v ?? undefined) } as never;
      } else {
        const v = evaluator.value(s.name, a.col, a.row);
        cell.value = v === null ? raw : (v as string | number | boolean);
      }
    }
    for (const [key, st] of Object.entries(s.fmt)) {
      const a = parseAddress(key);
      if (!a) continue;
      const cell = ws.getCell(a.row + 1, a.col + 1);
      const size = normalizeFontSize(st.fs);
      if (st.b || st.i || st.u || st.color || size !== null)
        cell.font = { bold: !!st.b, italic: !!st.i, underline: !!st.u, ...(size === null ? {} : { size: size * 0.75 }), ...(st.color ? { color: { argb: argb(st.color) } } : {}) };
      if (st.bg) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: argb(st.bg) } };
      if (st.al) cell.alignment = { horizontal: st.al };
      if (st.nf && NUMFMT[st.nf]) cell.numFmt = NUMFMT[st.nf];
    }
  }
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

export interface ImportResult {
  sheets: PlainSheet[];
  warnings: string[];
}

/** Read an .xlsx file: values, formulas, basic styles and column widths. */
export async function importXlsx(data: ArrayBuffer | Uint8Array): Promise<ImportResult> {
  const ExcelJS = (await import("exceljs/dist/exceljs.min.js")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as never);
  const warnings = new Set<string>();
  const sheets: PlainSheet[] = [];
  wb.eachSheet((ws) => {
    const out: PlainSheet = { name: ws.name, nrows: DEFAULT_ROWS, ncols: DEFAULT_COLS, cells: {}, fmt: {}, cols: {} };
    // Include styled blank cells while bounding work even for very sparse workbooks.
    for (let rn = 1; rn <= Math.min(ws.rowCount, MAX_ROWS); rn++) {
      const row = ws.getRow(rn);
      if (row.cellCount > MAX_COLS) warnings.add(`Only the first ${MAX_COLS} columns were imported`);
      for (let cn = 1; cn <= Math.min(row.cellCount, MAX_COLS); cn++) {
        const cell = row.getCell(cn);
        const r = rn - 1, c = cn - 1, key = cellKey(c, r);
        let raw = "";
        const v = cell.value as unknown;
        if (v === null || v === undefined) raw = "";
        else if (typeof v === "number" || typeof v === "boolean") raw = String(v);
        else if (typeof v === "string") raw = v;
        else if (v instanceof Date) {
          const serial = serialFromDate(v) + (v.getUTCHours() * 3600 + v.getUTCMinutes() * 60 + v.getUTCSeconds()) / 86400;
          raw = String(Math.round(serial * 1e6) / 1e6);
          out.fmt[key] = { ...(out.fmt[key] ?? {}), nf: "date" };
        } else if (typeof v === "object") {
          const o = v as { formula?: string; sharedFormula?: string; result?: unknown; richText?: { text: string }[]; text?: string; error?: string };
          const formula = o.formula ?? (cell.formula as string | undefined);
          if (formula) raw = "=" + formula;
          else if (o.sharedFormula && o.result !== undefined) raw = String(o.result);
          else if (o.richText) raw = o.richText.map((t) => t.text).join("");
          else if (typeof o.text === "string") raw = o.text;
          else if (o.error) raw = o.error;
          else if (o.result !== undefined && o.result !== null) raw = String(o.result);
          if (o.formula && /[\u0000-\u0008]/.test(raw)) raw = "";
        }
        if (raw !== "") out.cells[key] = raw;

        const st: SheetStyle = { ...(out.fmt[key] ?? {}) };
        const f = cell.font;
        const size = typeof f?.size === "number" ? normalizeFontSize(f.size * 4 / 3) : null;
        if (size !== null) st.fs = size;
        if (f?.bold) st.b = 1;
        if (f?.italic) st.i = 1;
        if (f?.underline) st.u = 1;
        const fc = fromArgb((f?.color as { argb?: string } | undefined)?.argb);
        if (fc && fc !== "#000000") st.color = fc;
        const fill = cell.fill as { type?: string; fgColor?: { argb?: string } } | undefined;
        const bg = fill?.type === "pattern" ? fromArgb(fill.fgColor?.argb) : undefined;
        if (bg && bg !== "#FFFFFF") st.bg = bg;
        const h = cell.alignment?.horizontal;
        if (h === "left" || h === "center" || h === "right") st.al = h;
        const nf = nfFromExcel(cell.numFmt);
        if (nf && !st.nf) st.nf = nf;
        if (Object.keys(st).length) out.fmt[key] = st;
        if (raw !== "" || Object.keys(st).length) {
          out.nrows = Math.max(out.nrows, rn);
          out.ncols = Math.max(out.ncols, cn);
        }
      }
    }
    ws.columns?.forEach((col, i) => {
      if (col?.width && i < MAX_COLS) out.cols[i] = Math.round(col.width * 7);
    });
    if (ws.rowCount > MAX_ROWS) warnings.add(`Only the first ${MAX_ROWS} rows were imported`);
    sheets.push(out);
  });
  if (!sheets.length) throw new Error("No sheets found in this file");
  return { sheets, warnings: [...warnings] };
}

// ---------------------------------------------------------------- CSV
const csvCell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** CSV of one sheet as displayed (formulas become their results). */
export function exportCsv(sheet: PlainSheet, evaluator: Evaluator): string {
  let maxR = 0, maxC = 0;
  for (const k of Object.keys(sheet.cells)) {
    const a = parseAddress(k);
    if (a && sheet.cells[k] !== "") {
      maxR = Math.max(maxR, a.row + 1);
      maxC = Math.max(maxC, a.col + 1);
    }
  }
  const lines: string[] = [];
  for (let r = 0; r < maxR; r++) {
    const row: string[] = [];
    for (let c = 0; c < maxC; c++) {
      const v: CellValue = evaluator.value(sheet.name, c, r);
      row.push(csvCell(formatValue(v, sheet.fmt[cellKey(c, r)]?.nf)));
    }
    lines.push(row.join(","));
  }
  return "\ufeff" + lines.join("\r\n"); // BOM so Excel opens UTF-8 correctly
}

export function importCsv(text: string, name: string, parse: (t: string, d?: string) => string[][]): PlainSheet {
  const clean = text.replace(/^\ufeff/, "");
  const first = clean.split("\n", 1)[0] ?? "";
  const delim = (first.match(/\t/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? "\t" : (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows = parse(clean, delim).slice(0, MAX_ROWS);
  const out: PlainSheet = { name, nrows: Math.max(DEFAULT_ROWS, rows.length), ncols: DEFAULT_COLS, cells: {}, fmt: {}, cols: {} };
  rows.forEach((row, r) =>
    row.slice(0, MAX_COLS).forEach((v, c) => {
      if (v !== "") {
        out.cells[cellKey(c, r)] = v;
        out.ncols = Math.max(out.ncols, c + 1);
      }
    })
  );
  return out;
}

export { colToLabel, labelToCol, DEFAULT_COL_W };
