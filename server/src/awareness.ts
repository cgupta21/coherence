import * as Y from "yjs";
import { CODE_ASSETS, CODE_PATHS, CODE_REMOVED, codeText } from "./codeWorkspace";

/** Ephemeral protocol only. These limits never apply to durable Yjs updates. */
export const AWARENESS_MAX_BYTES = 16 * 1024;
export const AWARENESS_BURST = 80;
export const AWARENESS_PER_SECOND = 40;
export interface AwarenessBudget { tokens: number; at: number }
export function takeAwarenessToken(previous: AwarenessBudget | undefined, at = performance.now()) {
  const budget = previous ?? { tokens: AWARENESS_BURST, at };
  budget.tokens = Math.min(AWARENESS_BURST, budget.tokens + Math.max(0, at - budget.at) * AWARENESS_PER_SECOND / 1000);
  budget.at = at;
  const accepted = budget.tokens >= 1;
  if (accepted) budget.tokens--;
  return { budget, accepted };
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const integer = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max;
const string = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const id = (v: unknown) => string(v, 512);
const ownKeys = (v: Record<string, unknown>, allowed: string[]) => Object.keys(v).every(k => allowed.includes(k));

export function presenceColor(id: string) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return "#" + [80 + h % 130, 80 + (h >>> 8) % 130, 80 + (h >>> 16) % 130].map(c => c.toString(16).padStart(2, "0")).join("");
}
function safeAvatar(v: unknown) {
  if (!string(v, 2000)) return null;
  if (/^\/(?:avatars|api\/avatars)\//.test(v)) return v;
  try { const u = new URL(v); return u.protocol === "https:" || u.protocol === "http:" ? v : null; } catch { return null; }
}
function relative(value: unknown) {
  if (!record(value) || !ownKeys(value, ["type", "tname", "item", "assoc"])) return null;
  const pair = (v: unknown) => record(v) && ownKeys(v, ["client", "clock"]) && integer(v.client) && integer(v.clock);
  if (value.type != null && !pair(value.type)) return null;
  if (value.item != null && !pair(value.item)) return null;
  if (value.tname != null && !string(value.tname, 1024)) return null;
  if (value.assoc != null && value.assoc !== -1 && value.assoc !== 0 && value.assoc !== 1) return null;
  if ((value.type == null) === (value.tname == null)) return null;
  return Y.createRelativePositionFromJSON(value);
}

export function sanitizeCommandAwareness(value: unknown, user: { id: string; name: string; avatar?: string | null },
  resolve: (point: { source: string; cut: unknown }) => boolean) {
  if (value === null) return null;
  if (!record(value) || !ownKeys(value, ["away", "typing", "selection"])) throw new Error("Invalid awareness state");
  const point = (input: unknown) => {
    if (!record(input) || !ownKeys(input, ["source", "cut"]) || !id(input.source)) return null;
    const cut = relative(input.cut);
    if (!cut || cut.tname) return null;
    const value = { source: input.source, cut: Y.relativePositionToJSON(cut) };
    return resolve(value) ? value : null;
  };
  let selection = null;
  if (value.away !== true && value.selection != null) {
    if (!record(value.selection) || !ownKeys(value.selection, ["anchor", "head"])) throw new Error("Invalid anchored selection");
    const anchor = point(value.selection.anchor), head = point(value.selection.head);
    if (!anchor || !head) throw new Error("Anchored selection does not resolve in this document");
    selection = { anchor, head };
  }
  return { user: { id: user.id, name: user.name.slice(0, 120) || "Collaborator", avatar: safeAvatar(user.avatar),
    color: presenceColor(user.id) }, selection, away: value.away === true, typing: value.away !== true && value.typing === true };
}
function validFile(doc: Y.Doc, value: unknown): value is string {
  if (!id(value) || doc.getMap(CODE_REMOVED).get(value)) return false;
  // Format 2 IDs survive rename; never accept a path as an entry identity.
  if (value.startsWith("legacy:text:")) return doc.getMap("files").get(value.slice(12)) instanceof Y.Text;
  if (value.startsWith("legacy:asset:")) return doc.getMap("assets").has(value.slice(13)) || doc.getMap(CODE_ASSETS).has(value);
  return (value.startsWith("text:") || value.startsWith("asset:")) && typeof doc.getMap(CODE_PATHS).get(value) === "string";
}
function cursor(value: unknown, doc: Y.Doc, category: string, file?: string) {
  if (!record(value) || !ownKeys(value, ["anchor", "head"]) || !["doc", "note", "code"].includes(category)) return null;
  const anchor = relative(value.anchor), head = relative(value.head);
  if (!anchor || !head || (category === "code" && (!file || !(file.startsWith("text:") || file.startsWith("legacy:text:"))))) return null;
  for (const pos of [anchor, head]) {
    // Do not create root types based on untrusted names. Concurrent missing structs
    // are harmless unresolved relative anchors, not absolute character offsets.
    if (pos.tname && !doc.share.has(pos.tname)) return null;
    const absolute = Y.createAbsolutePositionFromRelativePosition(pos, doc);
    if (!absolute) continue;
    if (category === "code") {
      if (absolute.type !== codeText(doc, file!)) return null;
    } else {
      let type: Y.AbstractType<unknown> | null = absolute.type;
      while (type?.parent) type = type.parent;
      if (type !== doc.getXmlFragment("default")) return null;
    }
  }
  // CodeMirror resolves received positions directly. Preserve their explicit
  // null fields so Yjs can distinguish a root or end position from an ID.
  return category === "code" ? { anchor, head } : {
    anchor: Y.relativePositionToJSON(anchor), head: Y.relativePositionToJSON(head),
  };
}
function findMap(doc: Y.Doc, root: string, value: unknown) {
  if (!id(value)) return undefined;
  return doc.getArray(root).toArray().find((entry): entry is Y.Map<unknown> => entry instanceof Y.Map && entry.get("id") === value);
}
function cell(value: unknown, doc: Y.Doc, editing = false) {
  if (!record(value) || !ownKeys(value, editing ? ["sheetId", "r", "c", "value"] : ["sheetId", "r", "c"])) return null;
  const sheet = findMap(doc, "sheets", value.sheetId);
  const rows = Math.min(2000, Math.max(1, Number(sheet?.get("nrows")) || 100));
  const cols = Math.min(100, Math.max(1, Number(sheet?.get("ncols")) || 26));
  if (!sheet || !integer(value.r, rows - 1) || !integer(value.c, cols - 1)) return null;
  if (editing && (typeof value.value !== "string" || value.value.length > 2000)) return null;
  return { sheetId: value.sheetId as string, r: value.r, c: value.c, ...(editing ? { value: value.value as string } : {}) };
}

/** Construct fresh allowlisted objects; never merge client objects or trust user metadata. */
export function sanitizeAwareness(value: unknown, context: { doc: Y.Doc; category: string; userId: string; userName: string; avatar?: string | null }) {
  if (value === null) return null;
  if (!record(value)) throw new Error("Invalid Awareness state");
  const { doc, category } = context, color = presenceColor(context.userId), away = value.away === true;
  const out: Record<string, unknown> = {
    user: { id: context.userId, name: context.userName.slice(0, 120) || "Collaborator", avatar: safeAvatar(context.avatar), color, colorLight: color + "44" },
    away, editing: !away && value.editing === true, typing: !away && value.typing === true,
    cursor: null, selection: null,
  };
  if (category === "code" && validFile(doc, value.file)) out.file = value.file;
  if (!away) {
    out.cursor = cursor(value.cursor, doc, category, out.file as string | undefined);
    out.selection = cursor(value.selection, doc, category, out.file as string | undefined);
  }
  if (category === "slides") {
    const slide = findMap(doc, "slides", value.slide ?? value.file);
    if (slide) {
      out.slide = slide.get("id"); out.file = out.slide;
      const elements = slide.get("elements");
      const element = (v: unknown) => id(v) && elements instanceof Y.Array && elements.toArray().some(e => e instanceof Y.Map && e.get("id") === v) ? v : null;
      out.selected = away ? null : element(value.selected);
      out.editing = away ? false : element(value.editing) ?? (value.editing === true);
    }
  }
  if (category === "sheet") {
    out.sheetActive = away ? null : cell(value.sheetActive, doc);
    out.sheetEditing = away ? null : cell(value.sheetEditing, doc, true);
    const range = value.sheetRange;
    out.sheetRange = null;
    if (!away && record(range) && ownKeys(range, ["sheetId", "r1", "c1", "r2", "c2"])) {
      const start = cell({ sheetId: range.sheetId, r: range.r1, c: range.c1 }, doc), end = cell({ sheetId: range.sheetId, r: range.r2, c: range.c2 }, doc);
      if (start && end) out.sheetRange = { sheetId: start.sheetId, r1: Math.min(start.r, end.r), c1: Math.min(start.c, end.c), r2: Math.max(start.r, end.r), c2: Math.max(start.c, end.c) };
    }
    const active = out.sheetActive as { sheetId: string; r: number; c: number } | null;
    if (active) { let n = active.c + 1, label = ""; while (n) { label = String.fromCharCode(65 + (n - 1) % 26) + label; n = Math.floor((n - 1) / 26); } out.file = `${active.sheetId}!${label}${active.r + 1}`; }
  }
  return out;
}
