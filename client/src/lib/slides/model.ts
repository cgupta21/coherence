import * as Y from "yjs";

/**
 * Presentation = one Y.Doc. Schema (mirrors server/src/kinds.ts):
 *   slides: Y.Array<Y.Map { id, bg, elements: Y.Array<Y.Map> }>
 *   element Y.Map: id, type, x, y, w, h, text (Y.Text), fontFamily, fontSize, color, bold, italic,
 *                  underline, align, valign, fill, stroke, strokeWidth, radius, src
 * All geometry is in a fixed 960 × 540 design space and scaled when drawn.
 */
export const SLIDE_W = 960;
export const SLIDE_H = 540;
export const LOCAL = "local-edit";

export type ElType = "text" | "rect" | "ellipse" | "image" | "video" | "audio";
export type Align = "left" | "center" | "right";
export type VAlign = "top" | "middle" | "bottom";

export interface ElementData {
  id: string;
  type: ElType;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  fontFamily: string;
  fontSize: number;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: Align;
  valign: VAlign;
  fill: string;
  stroke: string;
  strokeWidth: number;
  radius: number;
  src: string;
}
export interface SlideData {
  id: string;
  bg: string;
  elements: ElementData[];
}

export const FONT_GROUPS: { label: string; fonts: string[] }[] = [
  { label: "Sans-serif", fonts: ["Inter", "Sora", "Arial", "Calibri", "Verdana", "Tahoma", "Trebuchet MS", "Segoe UI", "Impact"] },
  { label: "Serif", fonts: ["Georgia", "Times New Roman", "Cambria", "Garamond", "Palatino Linotype"] },
  { label: "Monospace", fonts: ["Courier New", "Consolas"] },
  { label: "Playful", fonts: ["Comic Sans MS"] },
];
const SERIF = new Set(["Georgia", "Times New Roman", "Cambria", "Garamond", "Palatino Linotype"]);
const MONO = new Set(["Courier New", "Consolas"]);
const SUBSTITUTE: Record<string, string> = { Calibri: "Carlito", Cambria: "Caladea", "Segoe UI": "Inter", Sora: "Inter" };

/** CSS font stack with a sensible fallback so slides still look right when a font isn't installed. */
export function fontStack(name: string): string {
  const generic = SERIF.has(name) ? "serif" : MONO.has(name) ? "monospace" : "sans-serif";
  const sub = SUBSTITUTE[name];
  return `"${name}", ${sub ? `"${sub}", ` : ""}${generic}`;
}

export const newId = () => Math.random().toString(36).slice(2, 10);

const BASE: Omit<ElementData, "id" | "type" | "text"> = {
  x: 80, y: 80, w: 400, h: 100, fontFamily: "Inter", fontSize: 28, color: "#1E1F1D",
  bold: false, italic: false, underline: false, align: "left", valign: "top",
  fill: "", stroke: "", strokeWidth: 0, radius: 0, src: "",
};

/** Sensible starting values for each kind of element the toolbar can insert. */
export function presetElement(type: ElType, src = "", natural?: { w: number; h: number }): Partial<ElementData> & { type: ElType } {
  switch (type) {
    case "text":
      return { type, x: 120, y: 200, w: 520, h: 90, text: "Click to edit text", fontSize: 32 };
    case "rect":
      return { type, x: 300, y: 190, w: 360, h: 160, fill: "#B86B3C", color: "#FFFFFF", align: "center", valign: "middle", radius: 12, fontSize: 28 };
    case "ellipse":
      return { type, x: 380, y: 170, w: 200, h: 200, fill: "#7A8B6F", color: "#FFFFFF", align: "center", valign: "middle", fontSize: 28 };
    case "video":
      return { type, src, x: 240, y: 135, w: 480, h: 270, text: natural ? "" : "" };
    case "audio":
      return { type, src, x: 300, y: 240, w: 360, h: 60, fontSize: 16 };
    default: {
      const nw = natural?.w ?? 400;
      const nh = natural?.h ?? 300;
      const k = Math.min(1, 560 / nw, 380 / nh);
      const w = Math.round(nw * k);
      const h = Math.round(nh * k);
      return { type, src, w, h, x: Math.round((SLIDE_W - w) / 2), y: Math.round((SLIDE_H - h) / 2) };
    }
  }
}

const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);
const bool = (v: unknown) => v === true;
const oneOf = <T extends string>(v: unknown, list: readonly T[], d: T): T => (list.includes(v as T) ? (v as T) : d);

export function readElement(m: Y.Map<unknown>): ElementData {
  const t = m.get("text");
  return {
    id: str(m.get("id"), ""),
    type: oneOf(m.get("type"), ["text", "rect", "ellipse", "image", "video", "audio"] as const, "text"),
    x: num(m.get("x"), BASE.x),
    y: num(m.get("y"), BASE.y),
    w: Math.max(4, num(m.get("w"), BASE.w)),
    h: Math.max(4, num(m.get("h"), BASE.h)),
    text: t instanceof Y.Text ? t.toString() : "",
    fontFamily: str(m.get("fontFamily"), BASE.fontFamily),
    fontSize: Math.max(4, num(m.get("fontSize"), BASE.fontSize)),
    color: str(m.get("color"), BASE.color),
    bold: bool(m.get("bold")),
    italic: bool(m.get("italic")),
    underline: bool(m.get("underline")),
    align: oneOf(m.get("align"), ["left", "center", "right"] as const, "left"),
    valign: oneOf(m.get("valign"), ["top", "middle", "bottom"] as const, "top"),
    fill: str(m.get("fill"), ""),
    stroke: str(m.get("stroke"), ""),
    strokeWidth: Math.max(0, num(m.get("strokeWidth"), 0)),
    radius: Math.max(0, num(m.get("radius"), 0)),
    src: str(m.get("src"), ""),
  };
}

export function readSlide(m: Y.Map<unknown>): SlideData {
  const els = m.get("elements");
  return {
    id: str(m.get("id"), ""),
    bg: str(m.get("bg"), "#FFFFFF"),
    elements: els instanceof Y.Array ? els.toArray().filter((e): e is Y.Map<unknown> => e instanceof Y.Map).map(readElement) : [],
  };
}

export const getSlides = (doc: Y.Doc) => doc.getArray<Y.Map<unknown>>("slides");
export const readDeck = (doc: Y.Doc): SlideData[] =>
  getSlides(doc).toArray().filter((s): s is Y.Map<unknown> => s instanceof Y.Map).map(readSlide);

export function elementFromData(d: Partial<ElementData> & { type: ElType }): Y.Map<unknown> {
  const full = { ...BASE, text: "", ...d, id: d.id ?? newId() };
  const { text, ...rest } = full;
  return new Y.Map<unknown>([...Object.entries(rest), ["text", new Y.Text(text)]]);
}

export function slideFromData(s: { id?: string; bg?: string; elements?: (Partial<ElementData> & { type: ElType })[] }): Y.Map<unknown> {
  return new Y.Map<unknown>([
    ["id", s.id ?? newId()],
    ["bg", s.bg ?? "#FFFFFF"],
    ["elements", Y.Array.from((s.elements ?? []).map(elementFromData))],
  ]);
}

/** Deep copy of a slide with fresh ids (for Duplicate). */
export function cloneSlide(m: Y.Map<unknown>, id: string = newId()): Y.Map<unknown> {
  const d = readSlide(m);
  return slideFromData({ ...d, id, elements: d.elements.map((e) => ({ ...e, id: newId() })) });
}

export function summarizeSlides(doc: Y.Doc): { text: string; count: number } {
  const deck = readDeck(doc);
  const lines = deck.map((s, i) => `Slide ${i + 1}: ${s.elements.map((e) => e.text.trim()).filter(Boolean).join(" · ")}`);
  return { text: lines.join("\n").slice(0, 200_000), count: deck.length };
}

/** Write `next` into a Y.Text as a minimal diff so simultaneous typing still merges. */
export function setYText(text: Y.Text, next: string) {
  const prev = text.toString();
  if (prev === next) return;
  let start = 0;
  const min = Math.min(prev.length, next.length);
  while (start < min && prev[start] === next[start]) start++;
  let ep = prev.length;
  let en = next.length;
  while (ep > start && en > start && prev[ep - 1] === next[en - 1]) {
    ep--;
    en--;
  }
  if (ep > start) text.delete(start, ep - start);
  if (en > start) text.insert(start, next.slice(start, en));
}

// ---------- drawing (shared by the editor, thumbnails, presenter and PDF export) ----------
export type Css = Record<string, string | number>;

export function elementCss(e: ElementData): Css {
  const css: Css = {
    position: "absolute",
    left: e.x,
    top: e.y,
    width: e.w,
    height: e.h,
    boxSizing: "border-box",
    overflow: "hidden",
  };
  if (e.fill) css.backgroundColor = e.fill;
  if (e.stroke && e.strokeWidth > 0) css.border = `${e.strokeWidth}px solid ${e.stroke}`;
  if (e.type === "ellipse") css.borderRadius = "50%";
  else if (e.radius) css.borderRadius = e.radius;
  return css;
}

export function textCss(e: ElementData): Css {
  return {
    width: "100%",
    height: "100%",
    display: "flex",
    flexDirection: "column",
    justifyContent: e.valign === "middle" ? "center" : e.valign === "bottom" ? "flex-end" : "flex-start",
    padding: "6px 10px",
    boxSizing: "border-box",
    fontFamily: fontStack(e.fontFamily),
    fontSize: e.fontSize,
    lineHeight: 1.2,
    color: e.color,
    fontWeight: e.bold ? 700 : 400,
    fontStyle: e.italic ? "italic" : "normal",
    textDecoration: e.underline ? "underline" : "none",
    textAlign: e.align,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  };
}

export const cssToString = (c: Css) =>
  Object.entries(c)
    .map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase())}:${typeof v === "number" && !["fontWeight", "lineHeight"].includes(k) ? v + "px" : v}`)
    .join(";");
