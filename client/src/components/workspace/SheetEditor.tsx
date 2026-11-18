"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { TextDraft, textField } from "@/lib/sync/textFields";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDownAZ,
  ArrowDownToLine,
  ArrowUpZA,
  Bold,
  FileUp,
  Italic,
  Plus,
  Redo2,
  Underline,
  Undo2,
  X,
} from "lucide-react";
import { SyncProvider as SyncProviderClass, type SyncProvider } from "@/lib/sync/SyncProvider";
import type { Peer } from "@/lib/sync/useCollabDoc";
import {
  Evaluator,
  MAX_COLS,
  MAX_ROWS,
  NUMBER_FORMATS,
  cellKey,
  colToLabel,
  formatValue,
  isErr,
  labelToCol,
  parseAddress,
  formatAddress,
  type NumberFormat,
} from "@/lib/sheet/formula";
import {
  DEFAULT_COL_W,
  LOCAL,
  cellsOf,
  clearRange,
  colsOf,
  copyBlock,
  deleteCols,
  deleteRows,
  fillRange,
  fmtOf,
  getSheets,
  insertCols,
  insertRows,
  makeEvaluator,
  newSheetMap,
  normRange,
  parseStyle,
  parseTsv,
  pasteBlock,
  patchStyle,
  rangeDisplayTsv,
  readInfo,
  renameSheet,
  setCells,
  setColWidth,
  sortRows,
  summarizeSheets,
  toTsv,
  uniqueSheetName,
  type CellBlock,
  type Range,
  type SheetStyle,
} from "@/lib/sheet/model";
import { importCsv, importXlsx, plainToMap } from "@/lib/sheet/xlsx";
import { FileTransferProgress, useFileTransfers } from "./FileTransferProgress";
import { useAppDialog } from "@/components/common/AppDialog";
import { FontSizeControl } from "@/components/common/FontSizeControl";
import { normalizeFontSize, SHEET_FONT_SIZE } from "@/lib/fontSize";
import { buildRowLayout, DEFAULT_ROW_HEIGHT } from "@/lib/sheet/rowLayout";

interface Props {
  ydoc: Y.Doc;
  provider: SyncProvider;
  canEdit: boolean;
  isLight: boolean;
  peers: Peer[];
  banner?: React.ReactNode;
  onContent: (text: string, count: number, touch: boolean) => void;
  toast: (m: string) => void;
  markEditing: () => void;
  /** tells the page which sheet is in front (used by "Export CSV") */
  onSheetChange?: (name: string) => void;
}

const HEADER_W = 50;
const HEADER_H = 26;
const OVERSCAN_ROWS = 4;
const OVERSCAN_COLS = 2;

type Pos = { r: number; c: number };
type Editing = { r: number; c: number; value: string; draft: TextDraft; mode: "enter" | "edit"; fromBar?: boolean };

const TB: React.FC<{ isLight: boolean; title: string; onClick: () => void; active?: boolean; disabled?: boolean; children: React.ReactNode }> = ({ isLight, title, onClick, active, disabled, children }) => (
  <button
    title={title}
    aria-label={title}
    aria-pressed={active}
    disabled={disabled}
    onMouseDown={(e) => e.preventDefault()}
    onClick={onClick}
    className={`h-[28px] min-w-[28px] px-1.5 grid place-items-center rounded-md border text-[12px] transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
      active ? "border-[#B86B3C] bg-[#B86B3C]/20 text-[#B86B3C]" : `border-transparent ${isLight ? "hover:bg-black/5" : "hover:bg-white/10"}`
    }`}
  >
    {children}
  </button>
);
const Sep: React.FC<{ isLight: boolean }> = ({ isLight }) => <span className={`h-5 w-px mx-1 ${isLight ? "bg-black/10" : "bg-white/10"}`} />;

export const SheetEditor: React.FC<Props> = ({ ydoc, provider, canEdit, isLight, peers, banner, onContent, toast, markEditing, onSheetChange }) => {
  const { confirmDialog, dialog } = useAppDialog(isLight);
  const sheets = useMemo(() => getSheets(ydoc), [ydoc]);
  const [version, setVersion] = useState(0);
  const { transfers, startTransfer } = useFileTransfers();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<Pos>({ r: 0, c: 0 });
  const [active, setActive] = useState<Pos>({ r: 0, c: 0 });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [scroll, setScroll] = useState({ left: 0, top: 0 });
  const [view, setView] = useState({ w: 1100, h: 600 });
  const [resize, setResize] = useState<{ col: number; w: number } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [nameBox, setNameBox] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const cellsLayer = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLInputElement>(null);
  const drag = useRef<"select" | null>(null);
  const resizing = useRef<{ col: number; startX: number; startW: number } | null>(null);
  const clip = useRef<CellBlock | null>(null);
  /** set when an edit was already committed/cancelled, so the input's blur (caused by moving focus away) doesn't save it again */
  const skipBlur = useRef(false);
  const undo = useRef<Y.UndoManager | null>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const contentRef = useRef(onContent);
  useEffect(() => {
    contentRef.current = onContent;
  });

  // ---- document -> state
  const sheetList = useMemo(
    // Offline and server starter sheets can share an ID until the cleanup
    // effect runs. Show each logical sheet once during that merge as well.
    () => sheets.toArray().map((s) => readInfo(s)).filter((s, i, list) => list.findIndex((other) => other.id === s.id) === i),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sheets, version]
  );
  const sheet = useMemo(
    () => sheets.toArray().find((s) => s.get("id") === activeId) ?? sheets.toArray()[0] ?? null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sheets, activeId, version]
  );
  const info = sheet ? readInfo(sheet) : null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const evaluator: Evaluator = useMemo(() => makeEvaluator(ydoc), [ydoc, version]);
  const cells = sheet ? cellsOf(sheet) : null;
  const fmt = sheet ? fmtOf(sheet) : null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rowLayout = useMemo(() => buildRowLayout(info?.nrows ?? 0, fmt?.entries() ?? []), [sheet, info?.nrows, version]);
  const widths = useMemo(() => {
    const out: number[] = [];
    const m = sheet ? colsOf(sheet) : null;
    for (let c = 0; c < (info?.ncols ?? 0); c++) out.push(m?.get(String(c)) ?? DEFAULT_COL_W);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet, info?.ncols, version]);
  const colX = useMemo(() => {
    const x = [0];
    widths.forEach((w, i) => x.push(x[i] + (resize && resize.col === i ? resize.w : w)));
    return x;
  }, [widths, resize]);
  const totalW = colX[colX.length - 1] ?? 0;
  const totalH = rowLayout.totalHeight;

  useEffect(() => {
    const um = new Y.UndoManager(ydoc, {
      trackedOrigins: new Set([LOCAL]), captureTimeout: 500,
      captureTransaction: (tr) => tr.changedParentTypes.has(sheets) || sheets.toArray().some((s) =>
        [...cellsOf(s).texts()].some((text) => [...tr.changed.keys()].some((type) => type === (text as unknown)))),
      // A cell's reference is permanent; undo only its characters, so a peer's edits remain visible.
      deleteFilter: (item) => !item.content.getContent().some((v) =>
        v && typeof v === "object" && "sharedText" in v),
    });
    undo.current = um;
    return () => {
      um.destroy();
      undo.current = null;
    };
  }, [sheets, ydoc]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let touch = false;
    const onChange = (tr: Y.Transaction) => {
      if (tr.changed.size === 0) return;
      setVersion((v) => v + 1);
      if (tr.origin === LOCAL || tr.origin instanceof SyncProviderClass) touch = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const s = summarizeSheets(ydoc);
        contentRef.current(s.text, s.count, touch);
        touch = false;
      }, 500);
    };
    ydoc.on("afterTransaction", onChange);
    setVersion((v) => v + 1);
    return () => {
      ydoc.off("afterTransaction", onChange);
      if (timer) clearTimeout(timer);
    };
  }, [ydoc, sheets]);

  // A spreadsheet created while offline starts with no sheet (the server adds "Sheet1" once it hears about the document).
  // Create the same starter sheet locally, and when the server's copy arrives drop whichever duplicate is empty.
  useEffect(() => {
    if (!canEdit) return;
    ydoc.transact(() => {
      if (sheets.length === 0) {
        sheets.push([newSheetMap("Sheet1", 100, 26, "sh1")]);
        return;
      }
      const seen = new Map<string, number>();
      const drop: number[] = [];
      sheets.toArray().forEach((sh, i) => {
        const id = String(sh.get("id"));
        if (id !== "sh1") return;
        const prev = seen.get(id);
        if (prev === undefined) return void seen.set(id, i);
        const empty = (idx: number) => cellsOf(sheets.get(idx)).size === 0 && fmtOf(sheets.get(idx)).size === 0;
        if (empty(i)) drop.push(i);
        else if (empty(prev)) {
          drop.push(prev);
          seen.set(id, i);
        }
      });
      drop.sort((x, y) => y - x).forEach((i) => sheets.delete(i, 1));
    }, LOCAL);
  }, [version, canEdit, sheets, ydoc]);

  // keep a valid active sheet
  useEffect(() => {
    if (!sheetList.length) return;
    if (!sheetList.some((s) => s.id === activeId)) setActiveId(sheetList[0].id);
  }, [sheetList, activeId]);
  useEffect(() => {
    if (info) onSheetChange?.(info.name);
  }, [info?.name, onSheetChange]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- selection helpers
  const range: Range = normRange(anchor, active);

  // presence: which cell and range am I on, and what am I editing?
  useEffect(() => {
    if (!info) return;
    provider.awareness.setLocalStateField("file", `${info.id}!${cellKey(active.c, active.r)}`);
    provider.awareness.setLocalStateField("sheetActive", { sheetId: info.id, r: active.r, c: active.c });
    provider.awareness.setLocalStateField("sheetRange", {
      sheetId: info.id,
      r1: range.r1,
      c1: range.c1,
      r2: range.r2,
      c2: range.c2,
    });
    provider.awareness.setLocalStateField(
      "sheetEditing",
      editing ? { sheetId: info.id, r: editing.r, c: editing.c, value: editing.value } : null
    );
  }, [provider, info?.id, active.r, active.c, range.r1, range.c1, range.r2, range.c2, editing?.r, editing?.c, editing?.value]); // eslint-disable-line react-hooks/exhaustive-deps

  // viewport size
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 50 && r.height > 50) setView({ w: r.width, h: r.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const rawAt = (r: number, c: number) => cells?.get(cellKey(c, r)) ?? "";
  const styleAt = (r: number, c: number): SheetStyle => parseStyle(fmt?.get(cellKey(c, r)));

  const moveTo = useCallback(
    (p: Pos, extend = false) => {
      const q = { r: Math.max(0, Math.min(MAX_ROWS - 1, p.r)), c: Math.max(0, Math.min(MAX_COLS - 1, p.c)) };
      // moving past the last row/column grows the sheet a little
      if (sheet && canEdit && (q.r >= (info?.nrows ?? 0) || q.c >= (info?.ncols ?? 0))) {
        ydoc.transact(() => {
          if (q.r >= (info?.nrows ?? 0)) sheet.set("nrows", q.r + 1);
          if (q.c >= (info?.ncols ?? 0)) sheet.set("ncols", q.c + 1);
        }, LOCAL);
      } else {
        q.r = Math.min(q.r, (info?.nrows ?? 1) - 1);
        q.c = Math.min(q.c, (info?.ncols ?? 1) - 1);
      }
      setActive(q);
      if (!extend) setAnchor(q);
    },
    [sheet, canEdit, info?.nrows, info?.ncols, ydoc]
  );

  // keep the active cell on screen
  useEffect(() => {
    const el = scroller.current;
    if (!el || !info) return;
    const left = colX[active.c] ?? 0;
    const right = colX[active.c + 1] ?? left;
    const top = rowLayout.offsets[active.r] ?? 0;
    const bottom = rowLayout.offsets[active.r + 1] ?? top;
    const vw = view.w - HEADER_W;
    const vh = view.h - HEADER_H;
    let nl = el.scrollLeft;
    let nt = el.scrollTop;
    if (left < nl) nl = left;
    else if (right > nl + vw) nl = right - vw;
    if (top < nt) nt = top;
    else if (bottom > nt + vh) nt = bottom - vh;
    if (nl !== el.scrollLeft) el.scrollLeft = nl;
    if (nt !== el.scrollTop) el.scrollTop = nt;
  }, [active.r, active.c, rowLayout]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- editing
  const startEdit = (r: number, c: number, mode: "enter" | "edit", initial?: string) => {
    if (!canEdit || !cells) return toast("You have view-only access to this spreadsheet");
    skipBlur.current = false;
    const draft = new TextDraft(textField(cells.map, cellKey(c, r)));
    setEditing({ r, c, value: initial ?? draft.value, mode, draft });
  };
  const commit = useCallback(
    (e: Editing | null, move?: Pos) => {
      if (!e || !sheet) return;
      skipBlur.current = true;
      setEditing(null);
      if (rawAt(e.r, e.c) !== e.value) {
        e.draft.set(e.value);
        e.draft.commit(LOCAL);
        markEditing();
      }
      if (move) moveTo({ r: e.r + move.r, c: e.c + move.c });
      scroller.current?.focus({ preventScroll: true });
    },
    [sheet, ydoc, markEditing, moveTo] // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => {
    if (editing && !editing.fromBar) editor.current?.focus();
  }, [editing?.r, editing?.c, editing?.fromBar]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => editing?.draft.destroy(), [editing?.draft]);

  const apply = (fn: () => void) => {
    if (!canEdit || !sheet) return toast("You have view-only access to this spreadsheet");
    fn();
    markEditing();
  };
  const setStyle = (patch: Partial<Record<keyof SheetStyle, SheetStyle[keyof SheetStyle] | null>>) =>
    apply(() => patchStyle(ydoc, sheet!, range, patch));
  const toggle = (key: "b" | "i" | "u") => {
    const on = !!styleAt(active.r, active.c)[key];
    setStyle({ [key]: on ? null : 1 });
  };

  // ---- clipboard
  const onCopy = (e: React.ClipboardEvent, cut = false) => {
    if (editing || !sheet) return;
    e.preventDefault();
    clip.current = copyBlock(sheet, range);
    e.clipboardData.setData("text/plain", rangeDisplayTsv(ydoc, sheet, range));
    if (cut) apply(() => clearRange(ydoc, sheet, range));
  };
  const onPaste = (e: React.ClipboardEvent) => {
    if (editing || !sheet) return;
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain");
    const own = clip.current;
    if (own && text === rangeDisplayTsv(ydoc, sheet, { r1: own.origin.r, c1: own.origin.c, r2: own.origin.r + own.rows - 1, c2: own.origin.c + own.cols - 1 })) {
      apply(() => pasteBlock(ydoc, sheet, own, range.r1, range.c1));
    } else if (text) {
      const rows = parseTsv(text);
      apply(() =>
        setCells(
          ydoc,
          sheet,
          rows.flatMap((row, i) => row.map((v, j) => ({ r: range.r1 + i, c: range.c1 + j, raw: v })))
        )
      );
      clip.current = null;
    }
  };

  // ---- keyboard on the grid
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (editing || !info) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    const ext = e.shiftKey;
    const jump = (dr: number, dc: number): Pos => {
      // Ctrl+arrow: run to the end of the block of data, or to the next filled cell / the edge of the sheet
      const inside = (rr: number, cc: number) => rr >= 0 && cc >= 0 && rr < info.nrows && cc < info.ncols;
      const filled = (rr: number, cc: number) => inside(rr, cc) && rawAt(rr, cc) !== "";
      let { r, c } = active;
      if (!inside(r + dr, c + dc)) return active;
      if (filled(r, c) && filled(r + dr, c + dc)) {
        while (filled(r + dr, c + dc)) {
          r += dr;
          c += dc;
        }
      } else {
        r += dr;
        c += dc;
        while (inside(r + dr, c + dc) && !filled(r, c)) {
          r += dr;
          c += dc;
        }
      }
      return { r, c };
    };
    const arrow: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (arrow[k]) {
      e.preventDefault();
      const [dr, dc] = arrow[k];
      moveTo(mod ? jump(dr, dc) : { r: active.r + dr, c: active.c + dc }, ext);
    } else if (mod && k.toLowerCase() === "a") {
      e.preventDefault();
      setAnchor({ r: 0, c: 0 });
      setActive({ r: info.nrows - 1, c: info.ncols - 1 });
    } else if (mod && k.toLowerCase() === "z") {
      e.preventDefault();
      if (ext) undo.current?.redo();
      else undo.current?.undo();
    } else if (mod && k.toLowerCase() === "y") {
      e.preventDefault();
      undo.current?.redo();
    } else if (mod && ["b", "i", "u"].includes(k.toLowerCase())) {
      e.preventDefault();
      toggle(k.toLowerCase() as "b" | "i" | "u");
    } else if (mod && k.toLowerCase() === "d") {
      e.preventDefault();
      apply(() => fillRange(ydoc, sheet!, range, "down"));
    } else if (mod && k.toLowerCase() === "r") {
      e.preventDefault();
      apply(() => fillRange(ydoc, sheet!, range, "right"));
    } else if (k === "Enter" || k === "F2") {
      e.preventDefault();
      startEdit(active.r, active.c, "edit");
    } else if (k === "Tab") {
      e.preventDefault();
      moveTo({ r: active.r, c: active.c + (ext ? -1 : 1) });
    } else if (k === "Delete" || k === "Backspace") {
      e.preventDefault();
      apply(() => clearRange(ydoc, sheet!, range));
    } else if (k === "Home") {
      e.preventDefault();
      moveTo({ r: mod ? 0 : active.r, c: 0 }, ext);
    } else if (k === "End") {
      e.preventDefault();
      moveTo({ r: active.r, c: info.ncols - 1 }, ext);
    } else if (k === "PageDown" || k === "PageUp") {
      e.preventDefault();
      const direction = k === "PageDown" ? 1 : -1;
      const target = rowLayout.rowAt((rowLayout.offsets[active.r] ?? 0) + direction * Math.max(DEFAULT_ROW_HEIGHT, view.h - HEADER_H - DEFAULT_ROW_HEIGHT));
      moveTo({ r: direction === 1 ? Math.max(active.r + 1, target) : Math.min(active.r - 1, target), c: active.c }, ext);
    } else if (k.length === 1 && !mod && !e.altKey) {
      e.preventDefault();
      startEdit(active.r, active.c, "enter", k);
    }
  };

  const onEditKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (!editing) return;
    const dir = (dr: number, dc: number) => {
      e.preventDefault();
      commit(editing, { r: dr, c: dc });
    };
    if (e.key === "Enter") dir(e.shiftKey ? -1 : 1, 0);
    else if (e.key === "Tab") dir(0, e.shiftKey ? -1 : 1);
    else if (e.key === "Escape") {
      e.preventDefault();
      skipBlur.current = true; // Escape throws the typed text away
      setEditing(null);
      scroller.current?.focus({ preventScroll: true });
    } else if (editing.mode === "enter" && !editing.fromBar && e.key.startsWith("Arrow") && !e.shiftKey) {
      const m: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      dir(...m[e.key]);
    }
  };

  // ---- mouse
  const cellAt = (clientX: number, clientY: number): Pos | null => {
    const el = cellsLayer.current;
    if (!el || !info) return null;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let c = 0;
    while (c < info.ncols - 1 && colX[c + 1] <= x) c++;
    return { r: rowLayout.rowAt(y), c };
  };

  const onCellsDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const p = cellAt(e.clientX, e.clientY);
    if (!p) return;
    // while typing a formula, clicking a cell inserts its address instead
    if (editing && editing.value.startsWith("=")) {
      const input = editor.current;
      const caret = input?.selectionStart ?? editing.value.length;
      if (/[=+\-*/^&(,<>:]\s*$/.test(editing.value.slice(0, caret))) {
        e.preventDefault();
        const ref = formatAddress({ col: p.c, row: p.r, absCol: false, absRow: false });
        const next = editing.value.slice(0, caret) + ref + editing.value.slice(caret);
        setEditing({ ...editing, value: next });
        requestAnimationFrame(() => input?.setSelectionRange(caret + ref.length, caret + ref.length));
        return;
      }
    }
    if (editing) commit(editing);
    scroller.current?.focus({ preventScroll: true });
    drag.current = "select";
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (e.shiftKey) setActive(p);
    else {
      setAnchor(p);
      setActive(p);
    }
  };
  const onCellsMove = (e: React.PointerEvent) => {
    if (drag.current !== "select") return;
    const p = cellAt(e.clientX, e.clientY);
    if (p && (p.r !== active.r || p.c !== active.c)) setActive(p);
  };
  const onCellsUp = () => {
    drag.current = null;
  };

  const startColResize = (e: React.PointerEvent, col: number) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    resizing.current = { col, startX: e.clientX, startW: widths[col] ?? DEFAULT_COL_W };
    setResize({ col, w: widths[col] ?? DEFAULT_COL_W });
  };
  const moveColResize = (e: React.PointerEvent) => {
    const r = resizing.current;
    if (r) setResize({ col: r.col, w: Math.max(30, Math.min(600, r.startW + e.clientX - r.startX)) });
  };
  const endColResize = () => {
    const r = resizing.current;
    resizing.current = null;
    if (r && resize && canEdit && sheet) {
      setColWidth(ydoc, sheet, r.col, resize.w);
      markEditing();
    }
    setResize(null);
  };

  // ---- sheets (tabs)
  const addSheet = () =>
    apply(() => {
      const name = uniqueSheetName(ydoc, `Sheet${sheets.length + 1}`);
      const m = newSheetMap(name);
      ydoc.transact(() => sheets.push([m]), LOCAL);
      setActiveId(String(m.get("id")));
      setAnchor({ r: 0, c: 0 });
      setActive({ r: 0, c: 0 });
    });
  const removeSheet = async (s: Y.Map<unknown>) => {
    if (sheets.length <= 1) return toast("A spreadsheet needs at least one sheet");
    if (!(await confirmDialog({ title: "Delete sheet?", description: `Delete “${readInfo(s).name}” and its cells? You can undo this change.`, confirmLabel: "Delete sheet", danger: true }))) return;
    apply(() => {
      const i = sheets.toArray().indexOf(s);
      if (i < 0 || sheets.length <= 1) return;
      ydoc.transact(() => sheets.delete(i, 1), LOCAL);
    });
  };
  const finishRename = () => {
    if (!renaming) return;
    const s = sheets.toArray().find((x) => x.get("id") === renaming.id);
    setRenaming(null);
    if (!s || !canEdit) return;
    const err = renameSheet(ydoc, s, renaming.value);
    if (err) toast(err);
  };

  // ---- import
  const onImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!canEdit) return toast("You have view-only access to this spreadsheet");
    const transfer = startTransfer(`Importing ${file.name}…`);
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const incoming = /\.xlsx$/i.test(file.name)
        ? await importXlsx(new Uint8Array(await file.arrayBuffer()))
        : { sheets: [importCsv(await file.text(), file.name.replace(/\.[^.]+$/, "").slice(0, 31) || "Imported", parseTsv)], warnings: [] as string[] };
      const wasEmpty = sheets.length === 1 && cellsOf(sheets.get(0)).size === 0;
      ydoc.transact(() => {
        for (const s of incoming.sheets) sheets.push([plainToMap(s, uniqueSheetName(ydoc, s.name.slice(0, 31) || "Sheet"))]);
        if (wasEmpty) sheets.delete(0, 1);
      }, LOCAL);
      markEditing();
      toast(`Imported ${incoming.sheets.length} sheet${incoming.sheets.length === 1 ? "" : "s"}${incoming.warnings.length ? " · " + incoming.warnings[0] : ""}`);
    } catch (err) {
      toast(err instanceof Error ? `Could not read the file: ${err.message}` : "Could not read the file");
    } finally {
      transfer.finish();
    }
  };

  // ---- visible window
  const firstRow = Math.max(0, rowLayout.rowAt(scroll.top) - OVERSCAN_ROWS);
  const lastRow = Math.min((info?.nrows ?? 0) - 1, rowLayout.rowAt(scroll.top + view.h) + OVERSCAN_ROWS);
  let firstCol = 0;
  while (firstCol < widths.length - 1 && colX[firstCol + 1] <= scroll.left) firstCol++;
  firstCol = Math.max(0, firstCol - OVERSCAN_COLS);
  let lastCol = firstCol;
  while (lastCol < widths.length - 1 && colX[lastCol] < scroll.left + view.w) lastCol++;
  lastCol = Math.min(widths.length - 1, lastCol + OVERSCAN_COLS);

  const colsRange = useMemo(() => {
    const out: number[] = [];
    for (let c = firstCol; c <= lastCol; c++) out.push(c);
    return out;
  }, [firstCol, lastCol]);

  // selection statistics (Sum / Average / Count) like a spreadsheet status bar
  const stats = useMemo(() => {
    if (!info || (range.r1 === range.r2 && range.c1 === range.c2)) return null;
    let n = 0, sum = 0;
    for (let r = range.r1; r <= Math.min(range.r2, range.r1 + 4000); r++)
      for (let c = range.c1; c <= range.c2; c++) {
        const v = evaluator.value(info.name, c, r);
        if (typeof v === "number") {
          n++;
          sum += v;
        }
      }
    return n ? { n, sum, avg: sum / n } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range.r1, range.r2, range.c1, range.c2, evaluator, info?.name]);

  // ---- styling
  const line = isLight ? "rgba(0,0,0,0.09)" : "rgba(241,235,221,0.08)";
  const headBg = isLight ? "#F1EEE6" : "#1A1B19";
  const bodyBg = isLight ? "#FFFFFF" : "#121311";
  const text = isLight ? "#1E1F1D" : "#EDE7D8";
  const muted = isLight ? "text-[#6B685F]" : "text-[#98958A]";
  const panel = isLight ? "bg-[#F4F1EA] border-[rgba(0,0,0,0.08)]" : "bg-[#161715] border-[rgba(241,235,221,0.06)]";
  const field = isLight ? "border-[rgba(0,0,0,0.12)] bg-white text-[#1E1F1D]" : "border-[rgba(241,235,221,0.12)] bg-[#101110] text-[#F1EBDD]";

  const activeStyle = styleAt(active.r, active.c);
  const activeRaw = rawAt(active.r, active.c);
  const barValue = editing ? editing.value : activeRaw;
  const peersHere = peers
    .map((p) => {
      const [sid, addr] = (p.file ?? "").split("!");
      const a = addr ? parseAddress(addr) : null;
      return sid === info?.id && a ? { p, ...a } : null;
    })
    .filter(Boolean) as { p: Peer; row: number; col: number }[];

  if (!sheet || !info) {
    return <div className={`flex-1 grid place-items-center text-[13px] ${muted}`}>Loading spreadsheet…</div>;
  }

  const cellRects = (r1: number, c1: number, r2: number, c2: number) => ({
    left: colX[c1] ?? 0,
    top: rowLayout.offsets[r1] ?? 0,
    width: (colX[c2 + 1] ?? 0) - (colX[c1] ?? 0),
    height: (rowLayout.offsets[r2 + 1] ?? totalH) - (rowLayout.offsets[r1] ?? 0),
  });

  const rendered: React.ReactNode[] = [];
  for (let r = firstRow; r <= lastRow; r++) {
    for (const c of colsRange) {
      const key = cellKey(c, r);
      const raw = cells?.get(key);
      const st = parseStyle(fmt?.get(key));
      if ((raw === undefined || raw === "") && !st.bg) continue;
      const v = raw ? evaluator.value(info.name, c, r) : null;
      const shown = formatValue(v, st.nf);
      const align = st.al ?? (typeof v === "number" ? "right" : typeof v === "boolean" || isErr(v) ? "center" : "left");
      const rect = cellRects(r, c, r, c);
      rendered.push(
        <div
          key={key}
          data-cell={key}
          style={{
            position: "absolute",
            ...rect,
            padding: "0 6px",
            lineHeight: `${rowLayout.heights[r] - 1}px`,
            fontSize: normalizeFontSize(st.fs) ?? SHEET_FONT_SIZE,
            overflow: "hidden",
            whiteSpace: "nowrap",
            textOverflow: "ellipsis",
            textAlign: align,
            background: st.bg,
            color: isErr(v) ? "#D9534F" : st.color ?? text,
            fontWeight: st.b ? 700 : 400,
            fontStyle: st.i ? "italic" : "normal",
            textDecoration: st.u ? "underline" : "none",
            boxSizing: "border-box",
          }}
        >
          {shown}
        </div>
      );
    }
  }

  const selRect = cellRects(range.r1, range.c1, range.r2, range.c2);
  const actRect = cellRects(active.r, active.c, active.r, active.c);
  const editWidth = Math.max(actRect.width, 140);

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0" style={{ color: text }}>
      {banner}
      <input ref={importInput} type="file" accept=".xlsx,.csv,.tsv,.txt" className="hidden" onChange={onImport} />

      {/* Toolbar */}
      <div className={`shrink-0 border-b px-2 py-1.5 flex md:flex-wrap items-center gap-0.5 overflow-x-auto toolbar-scroll [&>*]:shrink-0 ${panel}`} role="toolbar" aria-label="Spreadsheet toolbar">
        <TB isLight={isLight} title="Undo (Ctrl+Z)" disabled={!canEdit} onClick={() => undo.current?.undo()}><Undo2 className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Redo (Ctrl+Y)" disabled={!canEdit} onClick={() => undo.current?.redo()}><Redo2 className="h-3.5 w-3.5" /></TB>
        <Sep isLight={isLight} />
        <FontSizeControl value={activeStyle.fs ?? null} defaultValue={SHEET_FONT_SIZE} isLight={isLight} disabled={!canEdit}
          onChange={(size) => setStyle({ fs: size })} />
        <Sep isLight={isLight} />
        <TB isLight={isLight} title="Bold (Ctrl+B)" disabled={!canEdit} active={!!activeStyle.b} onClick={() => toggle("b")}><Bold className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Italic (Ctrl+I)" disabled={!canEdit} active={!!activeStyle.i} onClick={() => toggle("i")}><Italic className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Underline (Ctrl+U)" disabled={!canEdit} active={!!activeStyle.u} onClick={() => toggle("u")}><Underline className="h-3.5 w-3.5" /></TB>
        <label className="flex items-center gap-1 text-[11px] px-1" title="Text color">
          <span className={muted}>A</span>
          <input type="color" aria-label="Text color" disabled={!canEdit} value={activeStyle.color ?? "#1E1F1D"} onChange={(e) => setStyle({ color: e.target.value.toUpperCase() })} className="h-[22px] w-[26px] rounded border-0 bg-transparent p-0 disabled:opacity-35" />
        </label>
        <label className="flex items-center gap-1 text-[11px] px-1" title="Fill color">
          <span className={muted}>Fill</span>
          <input type="color" aria-label="Fill color" disabled={!canEdit} value={activeStyle.bg ?? "#FFFFFF"} onChange={(e) => setStyle({ bg: e.target.value.toUpperCase() })} className="h-[22px] w-[26px] rounded border-0 bg-transparent p-0 disabled:opacity-35" />
        </label>
        <TB isLight={isLight} title="No fill" disabled={!canEdit} onClick={() => setStyle({ bg: null })}><span className="text-[10px] font-semibold">∅</span></TB>
        <Sep isLight={isLight} />
        <TB isLight={isLight} title="Align left" disabled={!canEdit} active={activeStyle.al === "left"} onClick={() => setStyle({ al: activeStyle.al === "left" ? null : "left" })}><AlignLeft className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Align center" disabled={!canEdit} active={activeStyle.al === "center"} onClick={() => setStyle({ al: activeStyle.al === "center" ? null : "center" })}><AlignCenter className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Align right" disabled={!canEdit} active={activeStyle.al === "right"} onClick={() => setStyle({ al: activeStyle.al === "right" ? null : "right" })}><AlignRight className="h-3.5 w-3.5" /></TB>
        <select
          aria-label="Number format"
          disabled={!canEdit}
          value={activeStyle.nf ?? "general"}
          onChange={(e) => setStyle({ nf: e.target.value as NumberFormat })}
          className={`h-[28px] max-w-[150px] rounded-md border px-1.5 text-[12px] outline-none disabled:opacity-35 ${field}`}
        >
          {NUMBER_FORMATS.map((f) => (
            <option key={f.id} value={f.id}>{f.label}</option>
          ))}
        </select>
        <Sep isLight={isLight} />
        <TB isLight={isLight} title="Insert row above" disabled={!canEdit} onClick={() => apply(() => insertRows(ydoc, sheet, range.r1, range.r2 - range.r1 + 1))}><span className="text-[11px] font-medium">+Row</span></TB>
        <TB isLight={isLight} title="Delete selected rows" disabled={!canEdit} onClick={() => apply(() => { deleteRows(ydoc, sheet, range.r1, range.r2 - range.r1 + 1); moveTo({ r: range.r1, c: active.c }); })}><span className="text-[11px] font-medium">−Row</span></TB>
        <TB isLight={isLight} title="Insert column left" disabled={!canEdit} onClick={() => apply(() => insertCols(ydoc, sheet, range.c1, range.c2 - range.c1 + 1))}><span className="text-[11px] font-medium">+Col</span></TB>
        <TB isLight={isLight} title="Delete selected columns" disabled={!canEdit} onClick={() => apply(() => { deleteCols(ydoc, sheet, range.c1, range.c2 - range.c1 + 1); moveTo({ r: active.r, c: range.c1 }); })}><span className="text-[11px] font-medium">−Col</span></TB>
        <Sep isLight={isLight} />
        <TB isLight={isLight} title="Sort selection A→Z by the active column" disabled={!canEdit} onClick={() => apply(() => sortRows(ydoc, sheet, range, active.c, true))}><ArrowDownAZ className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Sort selection Z→A by the active column" disabled={!canEdit} onClick={() => apply(() => sortRows(ydoc, sheet, range, active.c, false))}><ArrowUpZA className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Fill down (Ctrl+D)" disabled={!canEdit} onClick={() => apply(() => fillRange(ydoc, sheet, range, "down"))}><ArrowDownToLine className="h-3.5 w-3.5" /></TB>
        <Sep isLight={isLight} />
        <TB isLight={isLight} title="Import an .xlsx or .csv file as new sheets" disabled={!canEdit} onClick={() => importInput.current?.click()}><FileUp className="h-3.5 w-3.5" /></TB>
      </div>

      <FileTransferProgress transfers={transfers} isLight={isLight} />
      {/* Formula bar */}
      <div className={`shrink-0 flex items-center gap-2 px-2 py-1 border-b ${panel}`}>
        <input
          aria-label="Cell address"
          value={nameBox ?? (range.r1 === range.r2 && range.c1 === range.c2 ? cellKey(active.c, active.r) : `${cellKey(range.c1, range.r1)}:${cellKey(range.c2, range.r2)}`)}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setNameBox(e.target.value)}
          onBlur={() => setNameBox(null)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              const m = /^\s*([A-Za-z]{1,3}\d{1,7})(?::([A-Za-z]{1,3}\d{1,7}))?\s*$/.exec(nameBox ?? "");
              const a = m && parseAddress(m[1]);
              const b = m?.[2] ? parseAddress(m[2]) : a;
              if (a && b && a.row < (info.nrows) && a.col < info.ncols) {
                setAnchor({ r: a.row, c: a.col });
                setActive({ r: Math.min(b.row, info.nrows - 1), c: Math.min(b.col, info.ncols - 1) });
              }
              setNameBox(null);
              scroller.current?.focus();
            } else if (e.key === "Escape") {
              setNameBox(null);
              scroller.current?.focus();
            }
          }}
          className={`h-[26px] w-[92px] rounded-md border px-2 text-[12px] text-center outline-none focus:ring-1 focus:ring-[#B86B3C] ${field}`}
        />
        <span className={`text-[12px] italic font-serif ${muted}`} aria-hidden>fx</span>
        <input
          aria-label="Formula bar"
          value={barValue}
          readOnly={!canEdit}
          onFocus={() => {
            if (canEdit && !editing && cells) {
              const draft = new TextDraft(textField(cells.map, cellKey(active.c, active.r)));
              setEditing({ r: active.r, c: active.c, value: draft.value, mode: "edit", fromBar: true, draft });
            }
          }}
          onChange={(e) => {
            if (canEdit && cells) setEditing({ r: active.r, c: active.c, value: e.target.value, mode: "edit", fromBar: true,
              draft: editing?.draft ?? new TextDraft(textField(cells.map, cellKey(active.c, active.r))) });
          }}
          onKeyDown={onEditKey}
          onBlur={() => {
            if (skipBlur.current) skipBlur.current = false;
            else if (editing?.fromBar) commit(editing);
          }}
          placeholder={canEdit ? "Type a value or a formula like =SUM(A1:A5)" : ""}
          className={`flex-1 min-w-0 h-[26px] rounded-md border px-2 text-[12.5px] outline-none focus:ring-1 focus:ring-[#B86B3C] font-mono ${field}`}
        />
      </div>

      {/* Grid */}
      <div
        ref={scroller}
        tabIndex={0}
        role="grid"
        aria-label="Spreadsheet grid"
        aria-rowcount={info.nrows}
        aria-colcount={info.ncols}
        onKeyDown={onKeyDown}
        onCopy={(e) => onCopy(e)}
        onCut={(e) => onCopy(e, true)}
        onPaste={onPaste}
        onScroll={(e) => setScroll({ left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop })}
        className="flex-1 min-h-0 overflow-auto outline-none relative"
        style={{ background: bodyBg }}
      >
        <div
          ref={grid}
          style={{ display: "grid", gridTemplateColumns: `${HEADER_W}px ${totalW}px`, gridTemplateRows: `${HEADER_H}px ${totalH}px`, width: HEADER_W + totalW }}
        >
          {/* corner */}
          <div
            style={{ position: "sticky", top: 0, left: 0, zIndex: 30, background: headBg, borderRight: `1px solid ${line}`, borderBottom: `1px solid ${line}` }}
            onClick={() => {
              setAnchor({ r: 0, c: 0 });
              setActive({ r: info.nrows - 1, c: info.ncols - 1 });
            }}
            title="Select all"
          />
          {/* column headers */}
          <div style={{ position: "sticky", top: 0, zIndex: 20, background: headBg, borderBottom: `1px solid ${line}`, height: HEADER_H }}>
            {colsRange.map((c) => {
              const inSel = c >= range.c1 && c <= range.c2;
              return (
                <div
                  key={c}
                  data-col-header={colToLabel(c)}
                  onClick={() => {
                    setAnchor({ r: 0, c });
                    setActive({ r: info.nrows - 1, c });
                  }}
                  className="select-none"
                  style={{
                    position: "absolute", left: colX[c], width: (colX[c + 1] ?? 0) - colX[c], height: HEADER_H, textAlign: "center", lineHeight: `${HEADER_H}px`,
                    fontSize: 11.5, fontWeight: inSel ? 700 : 500, color: inSel ? "#B86B3C" : undefined, background: inSel ? "rgba(184,107,60,0.12)" : undefined,
                    borderRight: `1px solid ${line}`, boxSizing: "border-box", cursor: "pointer",
                  }}
                >
                  {colToLabel(c)}
                  <div
                    role="separator"
                    aria-label={`Resize column ${colToLabel(c)}`}
                    onPointerDown={(e) => startColResize(e, c)}
                    onPointerMove={moveColResize}
                    onPointerUp={endColResize}
                    onClick={(e) => e.stopPropagation()}
                    style={{ position: "absolute", right: -3, top: 0, width: 7, height: HEADER_H, cursor: "col-resize", zIndex: 5 }}
                  />
                </div>
              );
            })}
          </div>
          {/* row headers */}
          <div style={{ position: "sticky", left: 0, zIndex: 20, background: headBg, borderRight: `1px solid ${line}`, width: HEADER_W, height: totalH }}>
            {Array.from({ length: Math.max(0, lastRow - firstRow + 1) }, (_, i) => firstRow + i).map((r) => {
              const inSel = r >= range.r1 && r <= range.r2;
              return (
                <div
                  key={r}
                  data-row-header={r + 1}
                  onClick={() => {
                    setAnchor({ r, c: 0 });
                    setActive({ r, c: info.ncols - 1 });
                  }}
                  className="select-none"
                  style={{
                    position: "absolute", top: rowLayout.offsets[r], height: rowLayout.heights[r], width: HEADER_W, textAlign: "center", lineHeight: `${rowLayout.heights[r]}px`, fontSize: 11.5,
                    fontWeight: inSel ? 700 : 500, color: inSel ? "#B86B3C" : undefined, background: inSel ? "rgba(184,107,60,0.12)" : undefined,
                    borderBottom: `1px solid ${line}`, boxSizing: "border-box", cursor: "pointer",
                  }}
                >
                  {r + 1}
                </div>
              );
            })}
          </div>
          {/* cells */}
          <div
            ref={cellsLayer}
            data-cells-layer
            onPointerDown={onCellsDown}
            onPointerMove={onCellsMove}
            onPointerUp={onCellsUp}
            onDoubleClick={(e) => {
              const p = cellAt(e.clientX, e.clientY);
              if (p) startEdit(p.r, p.c, "edit");
            }}
            style={{
              position: "relative", width: totalW, height: totalH,
            }}
          >
            {colsRange.map((c) => (
              <div key={`v${c}`} style={{ position: "absolute", left: (colX[c + 1] ?? 0) - 1, top: 0, width: 1, height: totalH, background: line, pointerEvents: "none" }} />
            ))}
            {rendered}
            {Array.from({ length: Math.max(0, lastRow - firstRow + 1) }, (_, index) => firstRow + index).map((row) => (
              <div key={`h${row}`} style={{ position: "absolute", left: 0, top: rowLayout.offsets[row + 1] - 1, width: totalW, height: 1, background: line, pointerEvents: "none" }} />
            ))}
            {peersHere.map(({ p, row, col }) => {
              const rng = p.sheetRange && p.sheetRange.sheetId === info.id ? p.sheetRange : null;
              const hasMultiRange = rng && (rng.r1 !== rng.r2 || rng.c1 !== rng.c2);
              const edit = p.sheetEditing && p.sheetEditing.sheetId === info.id ? p.sheetEditing : null;
              return (
                <React.Fragment key={p.clientId}>
                  {hasMultiRange && (
                    <div
                      style={{
                        position: "absolute",
                        ...cellRects(rng.r1, rng.c1, rng.r2, rng.c2),
                        background: `${p.color}15`,
                        border: `1px solid ${p.color}80`,
                        pointerEvents: "none",
                        boxSizing: "border-box",
                        zIndex: 5,
                      }}
                    />
                  )}
                  <div
                    title={`${p.name} is here`}
                    style={{
                      position: "absolute",
                      ...cellRects(row, col, row, col),
                      border: `2px solid ${p.color}`,
                      pointerEvents: "none",
                      boxSizing: "border-box",
                      zIndex: 10,
                    }}
                  >
                    <span
                      style={{
                        position: "absolute",
                        top: -16,
                        left: -2,
                        background: p.color,
                        color: "#101110",
                        fontSize: 10,
                        padding: "0 4px",
                        borderRadius: 3,
                        whiteSpace: "nowrap",
                        fontWeight: 600,
                      }}
                    >
                      {p.name.split(" ")[0]}
                    </span>
                  </div>
                  {edit && (
                    <div
                      style={{
                        position: "absolute",
                        ...cellRects(edit.r, edit.c, edit.r, edit.c),
                        zIndex: 14,
                        pointerEvents: "none",
                        boxSizing: "border-box",
                      }}
                    >
                      <div
                        style={{
                          position: "absolute",
                          inset: 0,
                          background: isLight ? "rgba(255,255,255,0.95)" : "rgba(22,23,21,0.95)",
                          border: `2px solid ${p.color}`,
                          padding: "0 5px",
                          fontSize: normalizeFontSize(styleAt(edit.r, edit.c).fs) ?? SHEET_FONT_SIZE,
                          lineHeight: `${rowLayout.heights[edit.r]}px`,
                          overflow: "hidden",
                          whiteSpace: "nowrap",
                          color: isLight ? "#1E1F1D" : "#F1EBDD",
                          display: "flex",
                          alignItems: "center",
                        }}
                      >
                        <span>{edit.value}</span>
                        <span style={{ width: 1.5, height: 14, backgroundColor: p.color, marginLeft: 1 }} />
                      </div>
                    </div>
                  )}
                </React.Fragment>
              );
            })}
            <div style={{ position: "absolute", ...selRect, background: "rgba(184,107,60,0.10)", border: "1px solid rgba(184,107,60,0.6)", pointerEvents: "none", boxSizing: "border-box" }} />
            <div data-active-cell={cellKey(active.c, active.r)} style={{ position: "absolute", ...actRect, border: "2px solid #B86B3C", pointerEvents: "none", boxSizing: "border-box" }} />
            {editing && !editing.fromBar && (
              <input
                ref={editor}
                aria-label={`Editing ${cellKey(editing.c, editing.r)}`}
                value={editing.value}
                spellCheck={false}
                onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                onKeyDown={onEditKey}
                onBlur={() => {
                  if (skipBlur.current) skipBlur.current = false;
                  else if (editing) commit(editing);
                }}
                style={{
                  position: "absolute", left: actRect.left, top: actRect.top, width: editWidth, height: actRect.height, zIndex: 15,
                  border: "2px solid #B86B3C", outline: "none", padding: "0 5px", font: "inherit", fontSize: normalizeFontSize(activeStyle.fs) ?? SHEET_FONT_SIZE, boxSizing: "border-box",
                  background: bodyBg, color: text, fontFamily: editing.value.startsWith("=") ? "ui-monospace, Menlo, monospace" : undefined,
                }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Sheet tabs + selection stats */}
      <div className={`shrink-0 min-h-[34px] flex flex-col sm:flex-row sm:items-center justify-between border-t px-2 py-1 sm:py-0 gap-1 sm:gap-3 ${panel}`}>
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
          {sheetList.map((s) => {
            const isActive = s.id === info.id;
            const map = sheets.toArray().find((x) => x.get("id") === s.id)!;
            return renaming?.id === s.id ? (
              <input
                key={s.id}
                autoFocus
                aria-label="Sheet name"
                value={renaming.value}
                onChange={(e) => setRenaming({ id: s.id, value: e.target.value })}
                onBlur={finishRename}
                onKeyDown={(e) => {
                  if (e.key === "Enter") finishRename();
                  if (e.key === "Escape") setRenaming(null);
                }}
                className={`h-[24px] w-[110px] rounded border px-2 text-[12px] outline-none focus:ring-1 focus:ring-[#B86B3C] ${field}`}
              />
            ) : (
              <div
                key={s.id}
                role="tab"
                aria-selected={isActive}
                onClick={() => {
                  setActiveId(s.id);
                  setEditing(null);
                  setAnchor({ r: 0, c: 0 });
                  setActive({ r: 0, c: 0 });
                }}
                onDoubleClick={() => canEdit && setRenaming({ id: s.id, value: s.name })}
                title="Double-click to rename"
                className={`group flex items-center gap-1.5 h-[26px] px-3 rounded-md text-[12px] cursor-pointer whitespace-nowrap ${
                  isActive ? "bg-[#B86B3C]/18 text-[#B86B3C] font-semibold" : `${muted} ${isLight ? "hover:bg-black/5" : "hover:bg-white/8"}`
                }`}
              >
                {s.name}
                {isActive && canEdit && sheetList.length > 1 && (
                  <button aria-label={`Delete sheet ${s.name}`} onClick={(e) => { e.stopPropagation(); removeSheet(map); }} className="opacity-60 hover:opacity-100">
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            );
          })}
          <TB isLight={isLight} title="Add sheet" disabled={!canEdit} onClick={addSheet}><Plus className="h-3.5 w-3.5" /></TB>
        </div>
        <div className={`text-[11.5px] whitespace-nowrap ${muted}`} aria-live="polite">
          {stats ? `Sum ${formatValue(stats.sum)} · Average ${formatValue(Math.round(stats.avg * 1e6) / 1e6)} · Count ${stats.n}` : `${info.nrows} rows × ${info.ncols} columns`}
        </div>
      </div>
      {dialog}
    </div>
  );
};

// re-exports used by tests
export { toTsv, labelToCol };
