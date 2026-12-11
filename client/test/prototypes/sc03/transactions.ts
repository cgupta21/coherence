import type { JSONContent } from "@tiptap/core";
import type { Mark, Node } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { AddMarkStep, RemoveMarkStep, ReplaceStep } from "@tiptap/pm/transform";
import { hardBreak, paragraph, safeLink, sameMarks, sameTokens, type Edit, type Marks, type Operation, type Token } from "./typed-stream";

export type Content = { tokens: Token[]; marks: Marks[] };
const brokenSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function readMark(mark: Mark) {
  const name = mark.type.name;
  if ((name === "bold" || name === "italic") && mark.eq(mark.type.create())) return { name, value: true } as const;
  const href = mark.attrs.href;
  if (name === "link" && typeof href === "string" && safeLink(href) && mark.eq(mark.type.create({ href }))) {
    return { name, value: href } as const;
  }
  throw new Error("Unsupported inline mark: " + name);
}

export function readPM(doc: Node): Content {
  const tokens: Token[] = [], marks: Marks[] = [];
  if (doc.type.name !== "doc" || !doc.childCount) throw new Error("Expected a paragraph document");
  doc.forEach((block, _, i) => {
    if (block.type.name !== "paragraph" || Object.keys(block.attrs).length) {
      throw new Error("Unsupported block: " + block.type.name);
    }
    if (i) { tokens.push(paragraph); marks.push({}); }
    block.forEach(child => {
      if (child.type.name === "hardBreak" && !child.marks.length) { tokens.push(hardBreak); marks.push({}); return; }
      if (!child.isText || !child.text || /[\r\n]/.test(child.text) || brokenSurrogate.test(child.text)) {
        throw new Error("Unsupported inline content: " + child.type.name);
      }
      const style: Marks = {};
      for (const mark of child.marks) {
        const { name, value } = readMark(mark);
        style[name] = value;
      }
      for (let at = 0; at < child.text.length; at++) { tokens.push(child.text[at]); marks.push(style); }
    });
  });
  return { tokens, marks };
}

export function project({ tokens, marks }: Content): JSONContent {
  const blocks: JSONContent[] = [];
  let content: JSONContent[] = [];
  let run = "", style: Marks = {};
  const flush = () => {
    if (!run) return;
    const marks = Object.entries(style).map(([type, value]) => type === "link"
      ? { type, attrs: { href: value } } : { type });
    content.push({ type: "text", text: run, ...(marks.length ? { marks } : {}) });
    run = "";
  };
  for (const [i, token] of tokens.entries()) {
    if (typeof token === "string") {
      if (!sameMarks(style, marks[i])) { flush(); style = marks[i]; }
      run += token;
    } else {
      flush();
      if (token === hardBreak) content.push({ type: "hardBreak" });
      else { blocks.push({ type: "paragraph", content }); content = []; }
    }
  }
  flush();
  blocks.push({ type: "paragraph", content });
  return { type: "doc", content: blocks };
}

function offsets(doc: Node, pos: number): number[] {
  const r = doc.resolve(pos);
  if (r.depth === 1 && r.parent.type.name === "paragraph") return [pos - 1 - r.index(0)];
  if (r.depth !== 0) throw new Error("Unsupported document position");
  const preceding = r.index();
  const left = pos - preceding - 1;
  if (!preceding) return [0];
  if (preceding === doc.childCount) return [left];
  // A root position in between blocks can be either edge of the delimiter.
  // Check both against the actual step and reject genuinely ambiguous edits.
  return [left, left + 1];
}

export function toStream(doc: Node, position: number) {
  const found = offsets(doc, position);
  if (found.length !== 1) throw new Error("Selection does not identify a paragraph edge");
  return found[0];
}

export function toPM(doc: Node, position: number) {
  let at = 0, result = 0;
  doc.forEach((block, offset) => {
    if (result) return;
    const end = at + block.content.size;
    if (position <= end) result = offset + 1 + position - at;
    at = end + 1;
  });
  if (!result || position < 0) throw new Error("Unknown stream position");
  return result;
}

function matches(a: Content, b: Content) {
  return sameTokens(a.tokens, b.tokens) && a.marks.every((marks, i) => sameMarks(marks, b.marks[i]));
}

function slice(view: Content, from: number, to?: number) {
  return { tokens: view.tokens.slice(from, to), marks: view.marks.slice(from, to) };
}

function replacement(step: ReplaceStep, doc: Node, before: Content, after: Content): Edit {
  const candidates: Edit[] = [];
  for (const from of offsets(doc, step.from)) for (const to of offsets(doc, step.to)) {
    const end = after.tokens.length - (before.tokens.length - to);
    if (to < from || end < from || from < 0 || (end > after.tokens.length)) continue;
    if (matches(slice(before, 0, from), slice(after, 0, from)) && matches(slice(before, to), slice(after, end))) {
      candidates.push({ from, to, ...slice(after, from, end) });
    }
  }
  if (candidates.length !== 1) throw new Error("The replacement does not identify one stable text range");
  return candidates[0];
}

export function planTransactions(model: Content, transactions: readonly Transaction[]): Operation[] {
  const ops: Operation[] = [];
  let current = model;
  for (const tr of transactions) {
    if (!tr.docChanged) continue;
    if (!matches(current, readPM(tr.before))) throw new Error("The editor projection is stale");
    for (const [i, step] of tr.steps.entries()) {
      const next = readPM(tr.docs[i + 1] ?? tr.doc);
      if (step instanceof ReplaceStep) ops.push(replacement(step, tr.docs[i], current, next));
      else if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
        if (!sameTokens(current.tokens, next.tokens)) throw new Error("Mark operation changes text");
        const { name, value } = readMark(step.mark);
        const from = toStream(tr.docs[i], step.from), to = toStream(tr.docs[i], step.to);
        ops.push({ from, to, name, value: step instanceof AddMarkStep ? value : null });
      } else throw new Error("Unsupported ProseMirror step: " + step.constructor.name);
      current = next;
    }
  }
  return ops;
}
