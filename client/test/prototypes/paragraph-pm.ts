/** One-step adapter spike for the installed ProseMirror commands. */
import { Schema, type Node } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import type { ParagraphStream } from "./paragraph-stream";

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "text*" },
    text: {},
  },
});

export function projectParagraphs(model: ParagraphStream) {
  return schema.nodes.doc.create(null, model.paragraphs.map(text =>
    schema.nodes.paragraph.create(null, text ? schema.text(text) : null)));
}

function readParagraphs(doc: Node) {
  if (doc.type !== schema.nodes.doc) throw new Error("Unsupported prototype schema");
  const lines: string[] = [];
  doc.forEach(node => {
    const text = node.textContent;
    if (text.includes("\n")) throw new Error("Prototype paragraphs cannot contain literal newlines");
    lines.push(text);
  });
  return lines.join("\n");
}

function streamOffset(doc: Node, position: number) {
  const resolved = doc.resolve(position);
  if (resolved.depth !== 1 || resolved.parent.type !== schema.nodes.paragraph) {
    throw new Error("Selection must be inside a compatible paragraph");
  }
  // The first paragraph opens with one PM token. Each following paragraph adds
  // two tokens (close/open) while the stream has one separator.
  return position - 1 - resolved.index(0);
}

export function applyParagraphTransaction(model: ParagraphStream, transaction: Transaction) {
  const [step] = transaction.steps;
  if (transaction.steps.length !== 1 || !(step instanceof ReplaceStep)) {
    throw new Error("Prototype accepts only one paragraph ReplaceStep at a time");
  }
  const before = readParagraphs(transaction.before);
  if (before !== model.content) throw new Error("Prototype projection is stale");
  const from = streamOffset(transaction.before, step.from), to = streamOffset(transaction.before, step.to);
  const { openStart, openEnd, content } = step.slice;

  let replacement: string;
  if (from === to && openStart === 1 && openEnd === 1 &&
      content.childCount === 2 && content.firstChild?.type === schema.nodes.paragraph &&
      content.lastChild?.type === schema.nodes.paragraph &&
      content.firstChild.content.size === 0 && content.lastChild.content.size === 0) {
    replacement = "\n";
  } else if (openStart === 0 && openEnd === 0 &&
    transaction.before.resolve(step.from).index(0) === transaction.before.resolve(step.to).index(0)) {
    replacement = content.textBetween(0, content.size);
  } else if (step.slice.size === 0 && before.slice(from, to) === "\n") {
    replacement = "";
  } else {
    throw new Error("Unsupported paragraph operation");
  }
  // Verify that translating the explicit step reproduces PM's shape before
  // touching the CRDT. This does not infer edits from a before/after string diff.
  if (before.slice(0, from) + replacement + before.slice(to) !== readParagraphs(transaction.doc)) {
    throw new Error("Step translation would change the intended paragraph structure");
  }

  model.replace(from, to, replacement);
}
