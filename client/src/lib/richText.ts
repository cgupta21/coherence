import * as Y from "yjs";

const LEAF_BLOCKS = new Set(["paragraph", "heading", "codeBlock"]);

const deltaText = (t: Y.XmlText) =>
  t
    .toDelta()
    .map((op: { insert?: unknown }) => (typeof op.insert === "string" ? op.insert : ""))
    .join("");

function inlineText(node: Y.XmlElement | Y.XmlFragment): string {
  return node
    .toArray()
    .map((c) => {
      if (c instanceof Y.XmlText) return deltaText(c);
      if (c instanceof Y.XmlElement) return c.nodeName === "hardBreak" ? "\n" : inlineText(c);
      return "";
    })
    .join("");
}

function collect(node: Y.XmlElement | Y.XmlText | Y.XmlFragment | Y.XmlHook, lines: string[]) {
  if (node instanceof Y.XmlText) lines.push(deltaText(node));
  else if (node instanceof Y.XmlElement && LEAF_BLOCKS.has(node.nodeName)) lines.push(inlineText(node));
  else if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) node.toArray().forEach((c) => collect(c, lines));
}

/** Plain text of the rich-text document, one line per block (same logic as the server). */
export function fragmentText(frag: Y.XmlFragment): string {
  const lines: string[] = [];
  frag.toArray().forEach((c) => collect(c, lines));
  return lines.join("\n");
}

export const countWords = (text: string) => (text.trim() ? text.trim().split(/\s+/).length : 0);
