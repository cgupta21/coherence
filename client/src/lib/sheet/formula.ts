/**
 * Spreadsheet formula engine: A1 references, ranges, cross-sheet references, operators and ~60 functions.
 * Pure TypeScript (no DOM) so it can be tested in Node.
 */

// ---------------------------------------------------------------- addresses
export const MAX_COLS = 100;
export const MAX_ROWS = 2000;

export function colToLabel(c: number): string {
  let n = c + 1;
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
export function labelToCol(label: string): number {
  let n = 0;
  for (const ch of label.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
export const cellKey = (col: number, row: number) => `${colToLabel(col)}${row + 1}`;

export interface Address {
  col: number;
  row: number;
  absCol: boolean;
  absRow: boolean;
}
const REF_RE = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})$/;
export function parseAddress(text: string): Address | null {
  const m = REF_RE.exec(text);
  if (!m) return null;
  const col = labelToCol(m[2]);
  const row = Number(m[4]) - 1;
  if (row < 0 || col < 0 || col >= 18278) return null;
  return { col, row, absCol: !!m[1], absRow: !!m[3] };
}
export const formatAddress = (a: Address) => `${a.absCol ? "$" : ""}${colToLabel(a.col)}${a.absRow ? "$" : ""}${a.row + 1}`;

// ---------------------------------------------------------------- values
export class SheetError {
  constructor(public code: string) {}
  toString() {
    return this.code;
  }
}
export const E = {
  DIV0: new SheetError("#DIV/0!"),
  VALUE: new SheetError("#VALUE!"),
  REF: new SheetError("#REF!"),
  NAME: new SheetError("#NAME?"),
  NUM: new SheetError("#NUM!"),
  NA: new SheetError("#N/A"),
  CIRC: new SheetError("#CIRC!"),
  PARSE: new SheetError("#ERROR!"),
};
export type CellValue = number | string | boolean | null | SheetError;
export const isErr = (v: unknown): v is SheetError => v instanceof SheetError;

// ---------------------------------------------------------------- tokenizer
type Tok =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "id"; v: string }
  | { k: "ref"; v: string; start: number; end: number }
  | { k: "sheet"; v: string }
  | { k: "err"; v: string }
  | { k: "op"; v: string }
  | { k: "eof" };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
    } else if (/[0-9.]/.test(ch) && !(ch === "." && !/[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(src.slice(i))!;
      out.push({ k: "num", v: Number(m[0]) });
      i += m[0].length;
    } else if (ch === '"') {
      let j = i + 1;
      let s = "";
      for (;;) {
        if (j >= src.length) throw new Error("unterminated string");
        if (src[j] === '"') {
          if (src[j + 1] === '"') {
            s += '"';
            j += 2;
            continue;
          }
          break;
        }
        s += src[j++];
      }
      out.push({ k: "str", v: s });
      i = j + 1;
    } else if (ch === "#") {
      const m = /^#(REF!|DIV\/0!|VALUE!|NAME\?|N\/A|NUM!|NULL!)/i.exec(src.slice(i));
      if (!m) throw new Error('unexpected "#"');
      out.push({ k: "err", v: m[0].toUpperCase() });
      i += m[0].length;
    } else if (ch === "'") {
      const j = src.indexOf("'", i + 1);
      if (j < 0 || src[j + 1] !== "!") throw new Error("bad sheet name");
      out.push({ k: "sheet", v: src.slice(i + 1, j).replace(/''/g, "'") });
      i = j + 2;
    } else if (/[A-Za-z_$]/.test(ch)) {
      const m = /^[$A-Za-z_][$A-Za-z0-9_.]*/.exec(src.slice(i))![0];
      const next = src[i + m.length];
      if (next === "!") {
        out.push({ k: "sheet", v: m });
        i += m.length + 1;
      } else if (next !== "(" && REF_RE.test(m)) {
        out.push({ k: "ref", v: m, start: i, end: i + m.length });
        i += m.length;
      } else {
        out.push({ k: "id", v: m });
        i += m.length;
      }
    } else {
      const two = src.slice(i, i + 2);
      if (["<>", "<=", ">="].includes(two)) {
        out.push({ k: "op", v: two });
        i += 2;
      } else if ("+-*/^&=<>%:,();".includes(ch)) {
        out.push({ k: "op", v: ch });
        i++;
      } else throw new Error(`unexpected "${ch}"`);
    }
  }
  out.push({ k: "eof" });
  return out;
}

// ---------------------------------------------------------------- parser
interface RefNode extends Address {
  t: "ref";
  sheet?: string;
}
type Node =
  | { t: "err"; code: string }
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "bool"; v: boolean }
  | RefNode
  | { t: "range"; sheet?: string; a: Address; b: Address }
  | { t: "fn"; name: string; args: Node[] }
  | { t: "bin"; op: string; l: Node; r: Node }
  | { t: "un"; op: string; e: Node }
  | { t: "pct"; e: Node };

class Parser {
  private p = 0;
  constructor(private toks: Tok[]) {}
  private peek = () => this.toks[this.p];
  private next = () => this.toks[this.p++];
  private isOp(v: string) {
    const t = this.peek();
    return t.k === "op" && t.v === v;
  }
  parse(): Node {
    const n = this.comparison();
    if (this.peek().k !== "eof") throw new Error("unexpected token");
    return n;
  }
  private binary(sub: () => Node, ops: string[]): Node {
    let l = sub();
    for (;;) {
      const t = this.peek();
      if (t.k === "op" && ops.includes(t.v)) {
        this.next();
        l = { t: "bin", op: t.v, l, r: sub() };
      } else return l;
    }
  }
  private comparison = (): Node => this.binary(this.concat, ["=", "<>", "<=", ">=", "<", ">"]);
  private concat = (): Node => this.binary(this.additive, ["&"]);
  private additive = (): Node => this.binary(this.term, ["+", "-"]);
  private term = (): Node => this.binary(this.power, ["*", "/"]);
  private power = (): Node => this.binary(this.unary, ["^"]);
  private unary = (): Node => {
    if (this.isOp("-") || this.isOp("+")) {
      const op = (this.next() as { v: string }).v;
      return { t: "un", op, e: this.unary() };
    }
    return this.percent();
  };
  private percent = (): Node => {
    let e = this.primary();
    while (this.isOp("%")) {
      this.next();
      e = { t: "pct", e };
    }
    return e;
  };
  private primary = (): Node => {
    const t = this.next();
    let sheet: string | undefined;
    let tok = t;
    if (t.k === "sheet") {
      sheet = t.v;
      tok = this.next();
    }
    if (tok.k === "err") return { t: "err", code: tok.v };
    if (tok.k === "num") return { t: "num", v: tok.v };
    if (tok.k === "str") return { t: "str", v: tok.v };
    if (tok.k === "ref") {
      const a = parseAddress(tok.v)!;
      if (this.isOp(":")) {
        this.next();
        let nt = this.next();
        if (nt.k === "sheet") nt = this.next();
        if (nt.k !== "ref") throw new Error("bad range");
        return { t: "range", sheet, a, b: parseAddress(nt.v)! };
      }
      return { t: "ref", sheet, ...a };
    }
    if (tok.k === "id") {
      const up = tok.v.toUpperCase();
      if (this.isOp("(")) {
        this.next();
        const args: Node[] = [];
        if (!this.isOp(")")) {
          for (;;) {
            args.push(this.isOp(",") || this.isOp(")") ? { t: "str", v: "" } : this.comparison());
            if (this.isOp(",")) this.next();
            else break;
          }
        }
        if (!this.isOp(")")) throw new Error("missing )");
        this.next();
        return { t: "fn", name: up, args };
      }
      if (up === "TRUE") return { t: "bool", v: true };
      if (up === "FALSE") return { t: "bool", v: false };
      throw new Error("NAME");
    }
    if (tok.k === "op" && tok.v === "(") {
      const e = this.comparison();
      if (!this.isOp(")")) throw new Error("missing )");
      this.next();
      return e;
    }
    throw new Error("unexpected token");
  };
}

const astCache = new Map<string, Node | Error>();
function parseFormula(raw: string): Node {
  let hit = astCache.get(raw);
  if (!hit) {
    try {
      hit = new Parser(tokenize(raw.slice(1))).parse();
    } catch (e) {
      hit = e instanceof Error ? e : new Error("parse");
    }
    if (astCache.size > 5000) astCache.clear();
    astCache.set(raw, hit);
  }
  if (hit instanceof Error) throw hit;
  return hit;
}

// ---------------------------------------------------------------- evaluation
export interface Resolver {
  /** raw text stored in a cell, or undefined when empty */
  raw(sheet: string, col: number, row: number): string | undefined;
  hasSheet(name: string): boolean;
}

type Matrix = { rows: CellValue[][] };
const isMatrix = (v: unknown): v is Matrix => typeof v === "object" && v !== null && "rows" in v;
type Val = CellValue | Matrix;

const NUM_RE = /^\s*[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i;

/** What typing `raw` into a cell means (number / boolean / text / empty). Formulas are handled separately. */
export function literal(raw: string): CellValue {
  if (raw === "") return null;
  if (NUM_RE.test(raw)) return Number(raw);
  const up = raw.trim().toUpperCase();
  if (up === "TRUE") return true;
  if (up === "FALSE") return false;
  return raw;
}

function toNum(v: CellValue): number | SheetError {
  if (isErr(v)) return v;
  if (v === null) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (NUM_RE.test(v)) return Number(v);
  return E.VALUE;
}
function toText(v: CellValue): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") return numToText(v);
  return String(v);
}
export const numToText = (n: number) => (Number.isFinite(n) ? String(Number(n.toPrecision(12))) : String(n));
function toBool(v: CellValue): boolean | SheetError {
  if (isErr(v)) return v;
  if (v === null) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const up = v.trim().toUpperCase();
  if (up === "TRUE") return true;
  if (up === "FALSE") return false;
  return E.VALUE;
}

const rank = (v: CellValue) => (v === null ? 0 : typeof v === "number" ? 1 : typeof v === "string" ? 2 : 3);
function compare(a: CellValue, b: CellValue): number {
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) {
    if (a === null && rb === 1) return compare(0, b);
    if (b === null && ra === 1) return compare(a, 0);
    if (a === null && rb === 2) return compare("", b);
    if (b === null && ra === 2) return compare(a, "");
    return ra - rb;
  }
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return 0;
}

const EPOCH = Date.UTC(1899, 11, 30);
export const serialFromDate = (d: Date) => (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - EPOCH) / 86400000;
export const dateFromSerial = (n: number) => new Date(EPOCH + Math.floor(n) * 86400000);

function criteriaMatcher(crit: CellValue): (v: CellValue) => boolean {
  if (typeof crit !== "string") return (v) => compare(v, crit) === 0 && v !== null;
  const m = /^(<=|>=|<>|<|>|=)?(.*)$/.exec(crit)!;
  const op = m[1] ?? "=";
  const rhsRaw = m[2];
  const rhs: CellValue = NUM_RE.test(rhsRaw) ? Number(rhsRaw) : rhsRaw;
  const wild = typeof rhs === "string" && /[*?]/.test(rhs) ? new RegExp("^" + rhs.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i") : null;
  return (v) => {
    if (op === "=" || op === "<>") {
      const eq = wild ? typeof v === "string" && wild.test(v) : v !== null && typeof rhs === typeof v && compare(v, rhs) === 0;
      const blank = rhs === "" && (v === null || v === "");
      const res = eq || blank;
      return op === "=" ? res : !res;
    }
    if (v === null || typeof v === "boolean" || typeof v !== typeof rhs) return false;
    const c = compare(v, rhs);
    return op === "<" ? c < 0 : op === ">" ? c > 0 : op === "<=" ? c <= 0 : c >= 0;
  };
}

export class Evaluator {
  private cache = new Map<string, CellValue>();
  private visiting = new Set<string>();
  constructor(private resolver: Resolver) {}

  /** Value of a cell after evaluating its formula (if any). */
  value(sheet: string, col: number, row: number): CellValue {
    const key = `${sheet}\u0001${col},${row}`;
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    if (this.visiting.has(key)) return E.CIRC;
    const raw = this.resolver.raw(sheet, col, row);
    let out: CellValue;
    if (raw === undefined || raw === "") out = null;
    else if (raw[0] === "=" && raw.length > 1) {
      this.visiting.add(key);
      try {
        const ast = parseFormula(raw);
        const v = this.evalNode(ast, sheet);
        out = isMatrix(v) ? (v.rows[0]?.[0] ?? null) : v;
      } catch (e) {
        out = e instanceof Error && e.message === "NAME" ? E.NAME : E.PARSE;
      } finally {
        this.visiting.delete(key);
      }
    } else out = literal(raw);
    // (a circular reference is detected while evaluating; don't memoise partial results)
    this.cache.set(key, out);
    return out;
  }

  private rangeMatrix(sheet: string, a: Address, b: Address): Matrix | SheetError {
    if (!this.resolver.hasSheet(sheet)) return E.REF;
    const r1 = Math.min(a.row, b.row), r2 = Math.max(a.row, b.row);
    const c1 = Math.min(a.col, b.col), c2 = Math.max(a.col, b.col);
    if ((r2 - r1 + 1) * (c2 - c1 + 1) > 250_000) return E.VALUE;
    const rows: CellValue[][] = [];
    for (let r = r1; r <= r2; r++) {
      const line: CellValue[] = [];
      for (let c = c1; c <= c2; c++) line.push(this.value(sheet, c, r));
      rows.push(line);
    }
    return { rows };
  }

  private scalar(v: Val): CellValue {
    return isMatrix(v) ? (v.rows[0]?.[0] ?? null) : v;
  }

  private evalNode(n: Node, sheet: string): Val {
    switch (n.t) {
      case "err":
        return Object.values(E).find((e) => e.code === n.code) ?? E.VALUE;
      case "num":
      case "str":
      case "bool":
        return n.v;
      case "ref": {
        const sh = n.sheet ?? sheet;
        return this.resolver.hasSheet(sh) ? this.value(sh, n.col, n.row) : E.REF;
      }
      case "range":
        return this.rangeMatrix(n.sheet ?? sheet, n.a, n.b);
      case "pct": {
        const x = toNum(this.scalar(this.evalNode(n.e, sheet)));
        return isErr(x) ? x : x / 100;
      }
      case "un": {
        const x = toNum(this.scalar(this.evalNode(n.e, sheet)));
        return isErr(x) ? x : n.op === "-" ? -x : x;
      }
      case "bin":
        return this.binary(n, sheet);
      case "fn":
        return this.call(n.name, n.args, sheet);
    }
  }

  private binary(n: Extract<Node, { t: "bin" }>, sheet: string): CellValue {
    const l = this.scalar(this.evalNode(n.l, sheet));
    const r = this.scalar(this.evalNode(n.r, sheet));
    if (isErr(l)) return l;
    if (isErr(r)) return r;
    switch (n.op) {
      case "&":
        return toText(l) + toText(r);
      case "=":
        return compare(l, r) === 0;
      case "<>":
        return compare(l, r) !== 0;
      case "<":
        return compare(l, r) < 0;
      case ">":
        return compare(l, r) > 0;
      case "<=":
        return compare(l, r) <= 0;
      case ">=":
        return compare(l, r) >= 0;
    }
    const a = toNum(l);
    const b = toNum(r);
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    switch (n.op) {
      case "+":
        return a + b;
      case "-":
        return a - b;
      case "*":
        return a * b;
      case "/":
        return b === 0 ? E.DIV0 : a / b;
      case "^": {
        const p = Math.pow(a, b);
        return Number.isFinite(p) ? p : E.NUM;
      }
    }
    return E.PARSE;
  }

  // ---- functions
  private flat(args: Node[], sheet: string, opts: { text?: boolean } = {}): CellValue[] | SheetError {
    const out: CellValue[] = [];
    for (const a of args) {
      const v = this.evalNode(a, sheet);
      if (isMatrix(v)) {
        for (const row of v.rows) for (const c of row) out.push(c);
      } else if (isErr(v)) return v;
      else out.push(v);
    }
    void opts;
    return out;
  }
  /** numbers inside ranges are used; text/blank/boolean in ranges are ignored (like Excel) */
  private nums(args: Node[], sheet: string): number[] | SheetError {
    const out: number[] = [];
    for (const a of args) {
      const v = this.evalNode(a, sheet);
      if (isMatrix(v)) {
        for (const row of v.rows)
          for (const c of row) {
            if (isErr(c)) return c;
            if (typeof c === "number") out.push(c);
          }
      } else {
        if (isErr(v)) return v;
        if (v === null) continue;
        const x = toNum(v);
        if (isErr(x)) return x;
        out.push(x);
      }
    }
    return out;
  }
  private num(args: Node[], i: number, sheet: string, d?: number): number | SheetError {
    if (i >= args.length) return d === undefined ? E.VALUE : d;
    return toNum(this.scalar(this.evalNode(args[i], sheet)));
  }
  private sc(args: Node[], i: number, sheet: string): CellValue {
    return i < args.length ? this.scalar(this.evalNode(args[i], sheet)) : null;
  }
  private text(args: Node[], i: number, sheet: string): string | SheetError {
    const v = this.sc(args, i, sheet);
    return isErr(v) ? v : toText(v);
  }
  private matrix(args: Node[], i: number, sheet: string): Matrix | SheetError {
    const v = this.evalNode(args[i], sheet);
    if (isErr(v)) return v;
    return isMatrix(v) ? v : { rows: [[v]] };
  }

  private call(name: string, args: Node[], sheet: string): Val {
    const need = (min: number, max = min) => args.length >= min && args.length <= max;
    switch (name) {
      // ---- aggregates
      case "SUM": case "AVERAGE": case "MIN": case "MAX": case "PRODUCT": case "MEDIAN": case "COUNT": {
        const xs = this.nums(args, sheet);
        if (isErr(xs)) return xs;
        if (name === "COUNT") return xs.length;
        if (name === "SUM") return xs.reduce((a, b) => a + b, 0);
        if (name === "PRODUCT") return xs.length ? xs.reduce((a, b) => a * b, 1) : 0;
        if (!xs.length) return name === "MIN" || name === "MAX" ? 0 : E.DIV0;
        if (name === "AVERAGE") return xs.reduce((a, b) => a + b, 0) / xs.length;
        if (name === "MIN") return Math.min(...xs);
        if (name === "MAX") return Math.max(...xs);
        const s = [...xs].sort((a, b) => a - b);
        return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
      }
      case "COUNTA": case "COUNTBLANK": {
        const xs = this.flat(args, sheet);
        if (isErr(xs)) return xs;
        const blank = xs.filter((v) => v === null || v === "").length;
        return name === "COUNTA" ? xs.length - blank : blank;
      }
      case "SUMPRODUCT": {
        const ms = args.map((_, i) => this.matrix(args, i, sheet));
        for (const m of ms) if (isErr(m)) return m;
        const mats = ms as Matrix[];
        const cells = mats.map((m) => m.rows.flat());
        const len = cells[0]?.length ?? 0;
        if (cells.some((c) => c.length !== len)) return E.VALUE;
        let total = 0;
        for (let i = 0; i < len; i++) total += cells.reduce((p, c) => p * (typeof c[i] === "number" ? (c[i] as number) : 0), 1);
        return total;
      }
      case "SUMIF": case "COUNTIF": case "AVERAGEIF": {
        if (!need(2, 3)) return E.VALUE;
        const range = this.matrix(args, 0, sheet);
        if (isErr(range)) return range;
        const match = criteriaMatcher(this.sc(args, 1, sheet));
        const sumR = name === "COUNTIF" || args.length < 3 ? range : this.matrix(args, 2, sheet);
        if (isErr(sumR)) return sumR;
        const a = range.rows.flat();
        const b = sumR.rows.flat();
        let total = 0, n = 0;
        a.forEach((v, i) => {
          if (match(v)) {
            n++;
            const x = b[i];
            if (typeof x === "number") total += x;
          }
        });
        return name === "COUNTIF" ? n : name === "SUMIF" ? total : n ? total / n : E.DIV0;
      }
      // ---- math
      case "ABS": case "SQRT": case "INT": case "SIGN": case "EXP": case "LN": case "LOG10": {
        const x = this.num(args, 0, sheet);
        if (isErr(x)) return x;
        if (name === "ABS") return Math.abs(x);
        if (name === "INT") return Math.floor(x);
        if (name === "SIGN") return Math.sign(x);
        if (name === "EXP") return Math.exp(x);
        if (name === "SQRT") return x < 0 ? E.NUM : Math.sqrt(x);
        return x <= 0 ? E.NUM : name === "LN" ? Math.log(x) : Math.log10(x);
      }
      case "ROUND": case "ROUNDUP": case "ROUNDDOWN": {
        const x = this.num(args, 0, sheet);
        const d = this.num(args, 1, sheet, 0);
        if (isErr(x)) return x;
        if (isErr(d)) return d;
        const k = Math.pow(10, Math.trunc(d));
        const y = x * k;
        const r = name === "ROUND" ? Math.sign(y) * Math.round(Math.abs(y) + 1e-12) : name === "ROUNDUP" ? Math.sign(y) * Math.ceil(Math.abs(y) - 1e-12) : Math.trunc(y);
        return r / k;
      }
      case "POWER": case "MOD": case "CEILING": case "FLOOR": {
        const a = this.num(args, 0, sheet);
        const b = this.num(args, 1, sheet);
        if (isErr(a)) return a;
        if (isErr(b)) return b;
        if (name === "POWER") return Number.isFinite(Math.pow(a, b)) ? Math.pow(a, b) : E.NUM;
        if (b === 0) return name === "MOD" ? E.DIV0 : 0;
        if (name === "MOD") return a - b * Math.floor(a / b);
        return name === "CEILING" ? Math.ceil(a / b) * b : Math.floor(a / b) * b;
      }
      case "PI":
        return Math.PI;
      // ---- logic
      case "IF": {
        if (!need(2, 3)) return E.VALUE;
        const c = toBool(this.sc(args, 0, sheet));
        if (isErr(c)) return c;
        if (c) return this.evalNode(args[1], sheet);
        return args.length > 2 ? this.evalNode(args[2], sheet) : false;
      }
      case "IFERROR": {
        const v = this.evalNode(args[0], sheet);
        const s = this.scalar(v);
        return isErr(s) ? this.evalNode(args[1] ?? { t: "str", v: "" }, sheet) : v;
      }
      case "AND": case "OR": {
        const xs = this.flat(args, sheet);
        if (isErr(xs)) return xs;
        const bs: boolean[] = [];
        for (const x of xs) {
          if (x === null || x === "") continue;
          const b = toBool(x);
          if (isErr(b)) return b;
          bs.push(b);
        }
        if (!bs.length) return E.VALUE;
        return name === "AND" ? bs.every(Boolean) : bs.some(Boolean);
      }
      case "NOT": {
        const b = toBool(this.sc(args, 0, sheet));
        return isErr(b) ? b : !b;
      }
      case "ISBLANK": return this.sc(args, 0, sheet) === null;
      case "ISNUMBER": return typeof this.sc(args, 0, sheet) === "number";
      case "ISTEXT": return typeof this.sc(args, 0, sheet) === "string";
      case "ISERROR": return isErr(this.sc(args, 0, sheet));
      // ---- text
      case "CONCAT": case "CONCATENATE": {
        const xs = this.flat(args, sheet);
        return isErr(xs) ? xs : xs.map(toText).join("");
      }
      case "LEN": { const t = this.text(args, 0, sheet); return isErr(t) ? t : t.length; }
      case "UPPER": { const t = this.text(args, 0, sheet); return isErr(t) ? t : t.toUpperCase(); }
      case "LOWER": { const t = this.text(args, 0, sheet); return isErr(t) ? t : t.toLowerCase(); }
      case "TRIM": { const t = this.text(args, 0, sheet); return isErr(t) ? t : t.trim().replace(/\s+/g, " "); }
      case "PROPER": { const t = this.text(args, 0, sheet); return isErr(t) ? t : t.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()); }
      case "LEFT": case "RIGHT": {
        const t = this.text(args, 0, sheet);
        const n = this.num(args, 1, sheet, 1);
        if (isErr(t)) return t;
        if (isErr(n)) return n;
        if (n < 0) return E.VALUE;
        return name === "LEFT" ? t.slice(0, n) : n === 0 ? "" : t.slice(-n);
      }
      case "MID": {
        const t = this.text(args, 0, sheet);
        const s = this.num(args, 1, sheet);
        const n = this.num(args, 2, sheet);
        if (isErr(t)) return t;
        if (isErr(s)) return s;
        if (isErr(n)) return n;
        return s < 1 || n < 0 ? E.VALUE : t.substr(s - 1, n);
      }
      case "FIND": case "SEARCH": {
        const needle = this.text(args, 0, sheet);
        const hay = this.text(args, 1, sheet);
        const start = this.num(args, 2, sheet, 1);
        if (isErr(needle)) return needle;
        if (isErr(hay)) return hay;
        if (isErr(start)) return start;
        const i = name === "FIND" ? hay.indexOf(needle, start - 1) : hay.toLowerCase().indexOf(needle.toLowerCase(), start - 1);
        return i < 0 ? E.VALUE : i + 1;
      }
      case "SUBSTITUTE": {
        const t = this.text(args, 0, sheet), a = this.text(args, 1, sheet), b = this.text(args, 2, sheet);
        if (isErr(t)) return t;
        if (isErr(a)) return a;
        if (isErr(b)) return b;
        return a === "" ? t : t.split(a).join(b);
      }
      case "VALUE": {
        const v = this.sc(args, 0, sheet);
        const x = toNum(v);
        return x;
      }
      case "TEXT": {
        const x = this.num(args, 0, sheet);
        const f = this.text(args, 1, sheet);
        if (isErr(x)) return x;
        if (isErr(f)) return f;
        return textFormat(x, f);
      }
      // ---- lookup
      case "VLOOKUP": {
        const key = this.sc(args, 0, sheet);
        const m = this.matrix(args, 1, sheet);
        const col = this.num(args, 2, sheet);
        const approx = args.length > 3 ? toBool(this.sc(args, 3, sheet)) : true;
        if (isErr(key)) return key;
        if (isErr(m)) return m;
        if (isErr(col)) return col;
        if (isErr(approx)) return approx;
        if (col < 1 || col > (m.rows[0]?.length ?? 0)) return E.REF;
        if (!approx) {
          const hit = m.rows.find((r) => r[0] !== null && compare(r[0], key) === 0);
          return hit ? hit[col - 1] : E.NA;
        }
        let best: CellValue[] | null = null;
        for (const r of m.rows) if (r[0] !== null && compare(r[0], key) <= 0) best = r;
        return best ? best[col - 1] : E.NA;
      }
      case "INDEX": {
        const m = this.matrix(args, 0, sheet);
        const r = this.num(args, 1, sheet);
        const c = this.num(args, 2, sheet, 1);
        if (isErr(m)) return m;
        if (isErr(r)) return r;
        if (isErr(c)) return c;
        const row = m.rows.length === 1 && args.length < 3 ? m.rows[0] : m.rows[r - 1];
        const idx = m.rows.length === 1 && args.length < 3 ? r : c;
        return row && idx >= 1 && idx <= row.length ? row[idx - 1] : E.REF;
      }
      case "MATCH": {
        const key = this.sc(args, 0, sheet);
        const m = this.matrix(args, 1, sheet);
        const type = this.num(args, 2, sheet, 1);
        if (isErr(key)) return key;
        if (isErr(m)) return m;
        if (isErr(type)) return type;
        const xs = m.rows.flat();
        if (type === 0) {
          const i = xs.findIndex((v) => v !== null && compare(v, key) === 0);
          return i < 0 ? E.NA : i + 1;
        }
        let best = -1;
        xs.forEach((v, i) => {
          if (v !== null && (type > 0 ? compare(v, key) <= 0 : compare(v, key) >= 0)) best = i;
        });
        return best < 0 ? E.NA : best + 1;
      }
      // ---- dates
      case "TODAY": return serialFromDate(new Date());
      case "NOW": { const d = new Date(); return serialFromDate(d) + (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400; }
      case "DATE": {
        const y = this.num(args, 0, sheet), mo = this.num(args, 1, sheet), d = this.num(args, 2, sheet);
        if (isErr(y)) return y;
        if (isErr(mo)) return mo;
        if (isErr(d)) return d;
        return (Date.UTC(y, mo - 1, d) - EPOCH) / 86400000;
      }
      case "YEAR": case "MONTH": case "DAY": {
        const x = this.num(args, 0, sheet);
        if (isErr(x)) return x;
        const d = dateFromSerial(x);
        return name === "YEAR" ? d.getUTCFullYear() : name === "MONTH" ? d.getUTCMonth() + 1 : d.getUTCDate();
      }
    }
    throw new Error("NAME");
  }
}

function textFormat(x: number, f: string): string {
  const pct = f.endsWith("%");
  const core = pct ? f.slice(0, -1) : f;
  const dec = (core.split(".")[1] ?? "").replace(/[^0#]/g, "").length;
  const grouped = core.includes(",");
  const v = pct ? x * 100 : x;
  const s = v.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: grouped });
  return pct ? `${s}%` : s;
}

// ---------------------------------------------------------------- display
export type NumberFormat = "general" | "number" | "percent" | "usd" | "inr" | "date";
export const NUMBER_FORMATS: { id: NumberFormat; label: string }[] = [
  { id: "general", label: "General" },
  { id: "number", label: "Number (1,234.56)" },
  { id: "percent", label: "Percent (12.5%)" },
  { id: "usd", label: "Currency ($)" },
  { id: "inr", label: "Currency (₹)" },
  { id: "date", label: "Date (2025-01-31)" },
];

export function formatValue(v: CellValue, nf: string = "general"): string {
  if (v === null) return "";
  if (isErr(v)) return v.code;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "string") return v;
  if (!Number.isFinite(v)) return "#NUM!";
  switch (nf) {
    case "number":
      return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    case "percent":
      return (v * 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + "%";
    case "usd":
      return (v < 0 ? "-" : "") + "$" + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    case "inr":
      return (v < 0 ? "-" : "") + "₹" + Math.abs(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    case "date":
      return dateFromSerial(v).toISOString().slice(0, 10);
    default:
      return numToText(v);
  }
}

// ---------------------------------------------------------------- editing formulas
/** Rewrite every reference in a formula (copy/paste & fill: relative parts move, $-fixed parts stay). */
function rewriteRefs(raw: string, fn: (a: Address, sheet: boolean) => Address | null): string {
  if (raw[0] !== "=") return raw;
  let toks: Tok[];
  try {
    toks = tokenize(raw.slice(1));
  } catch {
    return raw;
  }
  let out = "";
  let last = 0;
  const body = raw.slice(1);
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k !== "ref") continue;
    const a = parseAddress(t.v)!;
    const hasSheet = toks[i - 1]?.k === "sheet";
    const moved = fn(a, hasSheet);
    out += body.slice(last, t.start) + (moved ? formatAddress(moved) : "#REF!");
    last = t.end;
  }
  return "=" + out + body.slice(last);
}

/** Formula copied by (dRow, dCol): `=A1+B$2` pasted one row down becomes `=A2+B$2`. */
export function shiftFormula(raw: string, dRow: number, dCol: number): string {
  return rewriteRefs(raw, (a) => {
    const row = a.absRow ? a.row : a.row + dRow;
    const col = a.absCol ? a.col : a.col + dCol;
    return row < 0 || col < 0 ? null : { ...a, row, col };
  });
}

/**
 * A row/column was inserted (delta +1) or deleted (delta -1) at `at`: references to cells after it move,
 * references to a deleted cell become #REF!. Only references to the same sheet are touched.
 */
export function adjustRefs(raw: string, axis: "row" | "col", at: number, delta: 1 | -1): string {
  return rewriteRefs(raw, (a, qualified) => {
    if (qualified) return a; // refers to another sheet
    const v = axis === "row" ? a.row : a.col;
    if (delta === -1 && v === at) return null;
    const nv = v >= at ? v + delta : v;
    return axis === "row" ? { ...a, row: nv } : { ...a, col: nv };
  });
}
