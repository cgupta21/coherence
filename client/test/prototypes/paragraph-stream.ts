/** Isolated model experiment. The application never reads or writes these roots. */
import * as Y from "yjs";

export type Mark = "bold" | "italic" | "link";
type MarkValue = true | string;
type Annotation = {
  mark: Mark;
  value: MarkValue | null;
  start: Y.RelativePosition;
  end: Y.RelativePosition;
  replaces: string[];
};
type Selection = { anchor: Y.RelativePosition; head: Y.RelativePosition };

/**
 * Paragraphs in one compatible run share character IDs. Enter inserts a break,
 * and a join deletes only that break. Marks refer to IDs in the same sequence.
 */
export class ParagraphStream {
  private readonly localOrigin = Symbol("paragraph-edit");
  private readonly text: Y.Text;
  private readonly annotations: Y.Map<Annotation>;
  private readonly history: Y.UndoManager;

  constructor(readonly doc: Y.Doc = new Y.Doc()) {
    this.text = doc.getText("prototype:paragraph-text");
    this.annotations = doc.getMap("prototype:paragraph-marks");
    this.history = new Y.UndoManager([this.text, this.annotations], {
      trackedOrigins: new Set([this.localOrigin]),
      captureTimeout: 0,
    });
  }

  get content() { return this.text.toString(); }
  get paragraphs() { return this.content.split("\n"); }

  private requireOffset(offset: number) {
    if (!Number.isInteger(offset) || offset < 0 || offset > this.text.length) {
      throw new RangeError("Invalid text offset");
    }
    const content = this.content;
    const previous = content.charCodeAt(offset - 1);
    const next = content.charCodeAt(offset);
    if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      throw new RangeError("Offset splits a UTF-16 surrogate pair");
    }
  }

  replace(from: number, to: number, value: string) {
    this.requireOffset(from);
    this.requireOffset(to);
    if (from > to) throw new RangeError("Reversed edit range");
    this.doc.transact(() => {
      if (from !== to) this.text.delete(from, to - from);
      if (value) this.text.insert(from, value);
    }, this.localOrigin);
  }

  split(offset: number) { this.replace(offset, offset, "\n"); }

  /** Translate a Backspace at line start or a Delete at line end into the same operation. */
  join(offset: number, key: "Backspace" | "Delete") {
    this.requireOffset(offset);
    const breakAt = key === "Backspace" ? offset - 1 : offset;
    if (this.content[breakAt] !== "\n") throw new RangeError("Join requires a paragraph boundary");
    this.replace(breakAt, breakAt + 1, "");
  }

  private anchor(offset: number, side: -1 | 0) {
    return Y.createRelativePositionFromTypeIndex(this.text, offset, side);
  }

  selection(anchor: number, head = anchor): Selection {
    this.requireOffset(anchor);
    this.requireOffset(head);
    return {
      anchor: this.anchor(anchor, anchor <= head ? 0 : -1),
      head: this.anchor(head, head <= anchor ? 0 : -1),
    };
  }

  private resolve(position: Y.RelativePosition) {
    const absolute = Y.createAbsolutePositionFromRelativePosition(position, this.doc, false);
    return absolute?.type === this.text ? absolute.index : null;
  }

  resolveSelection(selection: Selection) {
    const anchor = this.resolve(selection.anchor), head = this.resolve(selection.head);
    return anchor === null || head === null ? null : { anchor, head };
  }

  /**
   * Each event replaces only same-mark additions it has observed in its range.
   * An unaware concurrent add survives a removal. Conflicting concurrent link
   * values use a stable operation-ID tie-break. There is no whole-text overwrite.
   */
  format(mark: Mark, from: number, to: number, value: MarkValue | null) {
    this.requireOffset(from);
    this.requireOffset(to);
    if (from >= to) throw new RangeError("Formatting requires a non-empty range");
    const replaces: string[] = [];
    for (const [id, entry] of this.annotations) {
      if (entry.mark === mark && entry.value !== null) replaces.push(id);
    }
    this.doc.transact(() => this.annotations.set(crypto.randomUUID(), {
      mark, value, replaces,
      start: this.anchor(from, 0),
      // Style includes inserts on the right edge. Links exclude both edges.
      end: this.anchor(to, mark === "link" ? -1 : 0),
    }), this.localOrigin);
  }

  marksAt(offset: number): Partial<Record<Mark, MarkValue>> {
    this.requireOffset(offset);
    if (this.content[offset] === "\n") return {};
    const active = new Map<string, Annotation>();
    const replaced = new Set<string>();
    for (const [id, entry] of this.annotations) {
      const start = this.resolve(entry.start), end = this.resolve(entry.end);
      if (start === null || end === null || start > offset || end <= offset) continue;
      if (entry.value !== null) active.set(id, entry);
      for (const old of entry.replaces) replaced.add(old);
    }
    const marks: Partial<Record<Mark, MarkValue>> = {};
    // Identifier order is independent of arrival and locale. Independent mark kinds compose.
    for (const id of [...active.keys()].sort()) {
      if (replaced.has(id)) continue;
      const annotation = active.get(id)!;
      marks[annotation.mark] ??= annotation.value!;
    }
    return marks;
  }

  undo() { return this.history.undo(); }
  redo() { return this.history.redo(); }
  destroy() {
    this.history.destroy();
    this.doc.destroy();
  }
}
