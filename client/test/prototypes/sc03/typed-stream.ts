import * as Y from "yjs";

export const paragraph = Object.freeze({ boundary: "paragraph" } as const);
export const hardBreak = Object.freeze({ boundary: "soft" } as const);
export type Token = string | typeof paragraph | typeof hardBreak;
export type MarkName = "bold" | "italic" | "link";
export type Marks = Partial<Record<MarkName, true | string>>;
export type Cursor = { anchor: Y.RelativePosition; head: Y.RelativePosition };
export type MarkRange = { from: number; to: number; name: MarkName; value: true | string | null };
type Annotation = Pick<MarkRange, "name" | "value"> & {
  start: Y.RelativePosition; end: Y.RelativePosition; replaces: string[];
};
type Anchors = Pick<Annotation, "start" | "end">;
export type Edit = { from: number; to: number; tokens: Token[]; marks: Marks[] };
export type Operation = Edit | MarkRange;
const format = "sc03-typed-paragraphs";

export function safeLink(value: string): boolean {
  try {
    const url = new URL(value);
    return value === value.trim() && /^https?:\/\//i.test(value) && !url.username && !url.password;
  } catch { return false; }
}

// The same signed-free Yjs seed bytes may be replayed by two initial clients.
// This client ID is reserved by the isolated fixture and outside the normally generated 32-bit IDs.
const seed = (() => {
  const doc = new Y.Doc();
  doc.clientID = 2 ** 32 + 303;
  doc.getXmlFragment("default").insert(0, [new Y.XmlText()]);
  doc.getMap("sc03:format").set("version", format);
  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return bytes;
})();

export function initializeFixture(doc: Y.Doc) {
  if (doc.getMap("sc03:format").get("version") !== undefined) {
    fixtureText(doc);
    return;
  }
  if (doc.getXmlFragment("default").length || doc.getMap("sc03:marks").size) {
    throw new Error("The experimental editor refuses an existing document body");
  }
  Y.applyUpdate(doc, seed, "sc03-fixture-seed");
  fixtureText(doc);
}

function fixtureText(doc: Y.Doc): Y.XmlText {
  const children = doc.getXmlFragment("default").toArray();
  if (doc.getMap("sc03:format").get("version") !== format || children.length !== 1 || !(children[0] instanceof Y.XmlText)) {
    throw new Error("Invalid experimental document format");
  }
  return children[0];
}

function readTokens(text: Y.XmlText): Token[] {
  const tokens: Token[] = [];
  for (const { insert, attributes } of text.toDelta()) {
    if (attributes && Object.keys(attributes).length) throw new Error("Unsupported Yjs text attributes");
    if (typeof insert === "string") {
      if (/[\r\n]/.test(insert)) throw new Error("Literal newlines require a typed boundary");
      for (let i = 0; i < insert.length; i++) tokens.push(insert[i]);
    } else if (insert && Object.keys(insert).length === 1 && insert.boundary === "paragraph") tokens.push(paragraph);
    else if (insert && Object.keys(insert).length === 1 && insert.boundary === "soft") tokens.push(hardBreak);
    else throw new Error("Unsupported experimental text embed");
  }
  return tokens;
}

export function sameTokens(a: Token[], b: Token[]) {
  return a.length === b.length && a.every((token, i) => token === b[i]);
}
const names: MarkName[] = ["bold", "italic", "link"];
export function sameMarks(a: Marks, b: Marks) {
  return names.every(name => a[name] === b[name]);
}

function resolve(text: Y.XmlText, point: Y.RelativePosition, followLocalRedo = false) {
  // Rich awareness uses compact JSON and omits null type/item fields.
  const normalized = Y.createRelativePositionFromJSON(point);
  const absolute = Y.createAbsolutePositionFromRelativePosition(normalized, text.doc!, followLocalRedo);
  return absolute?.type === text ? absolute.index : null;
}

function markReader(text: Y.XmlText, annotations: Y.Map<Annotation>, repairs: Y.Map<Anchors>) {
  const intervals = [...annotations].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).flatMap(([id, annotation]) => {
    if (!names.includes(annotation.name) || !Array.isArray(annotation.replaces) ||
        (annotation.value !== null && (annotation.name === "link"
          ? typeof annotation.value !== "string" || !safeLink(annotation.value)
          : annotation.value !== true))) throw new Error("Invalid experimental mark");
    const anchors = repairs.get(id) ?? annotation;
    const start = resolve(text, anchors.start), end = resolve(text, anchors.end);
    return start === null || end === null ? [] : [{ id, annotation, start, end }];
  });
  return (index: number): Marks => {
    const active = intervals.filter(({ start, end }) => start <= index && index < end);
    const replaced = new Set(active.flatMap(({ annotation }) => annotation.replaces));
    const marks: Marks = {};
    for (const { id, annotation } of active) {
      if (!replaced.has(id) && annotation.value !== null) marks[annotation.name] ??= annotation.value;
    }
    return marks;
  };
}

export function readFixture(doc: Y.Doc) {
  const text = fixtureText(doc);
  const tokens = readTokens(text);
  const marksAt = markReader(text, doc.getMap<Annotation>("sc03:marks"), doc.getMap<Anchors>("sc03:redo-anchors"));
  return { tokens, marks: tokens.map((token, at) => typeof token === "string" ? marksAt(at) : {}) };
}

export class TypedStream {
  readonly origin = Symbol("sc03-local-edit");
  private readonly history: Y.UndoManager;
  private readonly text: Y.XmlText;
  private readonly annotations: Y.Map<Annotation>;
  private readonly repairs: Y.Map<Anchors>;

  constructor(readonly doc: Y.Doc) {
    this.text = fixtureText(doc);
    this.annotations = doc.getMap("sc03:marks");
    this.repairs = doc.getMap("sc03:redo-anchors");
    this.history = new Y.UndoManager([this.text, this.annotations], {
      captureTimeout: Infinity, trackedOrigins: new Set([this.origin]),
    });
  }

  get state() { return readFixture(this.doc); }

  selection(anchor: number, head: number): Cursor {
    return {
      anchor: Y.createRelativePositionFromTypeIndex(this.text, anchor, anchor <= head ? 0 : -1),
      head: Y.createRelativePositionFromTypeIndex(this.text, head, head <= anchor ? 0 : -1),
    };
  }

  resolve(cursor: Cursor) {
    const anchor = resolve(this.text, cursor.anchor), head = resolve(this.text, cursor.head);
    return anchor === null || head === null ? null : { anchor, head };
  }

  private annotate({ from, to, name, value }: MarkRange) {
    if (from >= to) return;
    this.annotations.set(crypto.randomUUID(), {
      name, value,
      replaces: [...this.annotations].filter(([, op]) => op.name === name && op.value !== null).map(([id]) => id),
      start: Y.createRelativePositionFromTypeIndex(this.text, from, 0),
      end: Y.createRelativePositionFromTypeIndex(this.text, to, name === "link" ? -1 : 0),
    });
  }

  private replace({ from, to, tokens, marks }: Edit) {
    if (from < to) this.text.delete(from, to - from);
    let at = from;
    let pending = "";
    for (const token of tokens) {
      if (typeof token === "string") { pending += token; continue; }
      if (pending) { this.text.insert(at, pending); at += pending.length; pending = ""; }
      this.text.insertEmbed(at++, token);
    }
    if (pending) this.text.insert(at, pending);
    // Paste and stored marks carry explicit inline style. Emit only differences
    // from currently inherited style, leaving concurrent unseen mark additions alone.
    const inherited = markReader(this.text, this.annotations, this.repairs);
    for (const name of names) {
      let start = 0;
      while (start < marks.length) {
        const value = marks[start][name] ?? null;
        let end = start + 1;
        while (end < marks.length && (marks[end][name] ?? null) === value) end++;
        let run = start;
        while (run < end) {
          if (typeof tokens[run] !== "string" || (inherited(from + run)[name] ?? null) === value) { run++; continue; }
          let limit = run + 1;
          while (limit < end && typeof tokens[limit] === "string" && (inherited(from + limit)[name] ?? null) !== value) limit++;
          this.annotate({ from: from + run, to: from + limit, name, value });
          run = limit;
        }
        start = end;
      }
    }
  }

  apply(operations: Operation[], continueUndoGroup = false) {
    if (!operations.length) return;
    if (!continueUndoGroup) this.history.stopCapturing();
    this.doc.transact(() => {
      for (const op of operations) {
        if ("tokens" in op) this.replace(op);
        else this.annotate(op);
      }
    }, this.origin);
  }

  undo() { return this.history.undo(); }

  redo() {
    const wasActive = new Set(this.annotations.keys());
    const item = this.history.redo();
    if (!item) return;
    // Only the redo author has Yjs's internal redone-item links. Publish the
    // reattached anchors for its reactivated marks. The mark's existing ID
    // stays subject to selective undo and all existing observed removals.
    this.doc.transact(() => {
      for (const [id, annotation] of this.annotations) {
        if (wasActive.has(id)) continue;
        const { start, end } = this.repairs.get(id) ?? annotation;
        const from = resolve(this.text, start, true), to = resolve(this.text, end, true);
        if (from === null || to === null ||
            (from === resolve(this.text, start) && to === resolve(this.text, end))) continue;
        this.repairs.set(id, {
          start: Y.createRelativePositionFromTypeIndex(this.text, from, start.assoc),
          end: Y.createRelativePositionFromTypeIndex(this.text, to, end.assoc),
        });
      }
    }, "sc03-redo-anchors");
  }

  destroy() { this.history.destroy(); }
}

export const experimentDraftName = (account: string, id: string) =>
  "coherence-sc03-fixtures:" + encodeURIComponent(account) + ":" + encodeURIComponent(id);
