import * as Y from "yjs";

/**
 * Helpers for the rich-text document, which lives in a Y.XmlFragment named "default"
 * (the structure the browser's Tiptap/ProseMirror editor reads and writes).
 */
export const FRAGMENT = "default";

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
  if (node instanceof Y.XmlText) {
    lines.push(deltaText(node));
  } else if (node instanceof Y.XmlElement && LEAF_BLOCKS.has(node.nodeName)) {
    lines.push(inlineText(node));
  } else if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
    node.toArray().forEach((c) => collect(c, lines));
  }
}

/** Plain text of the whole document, one line per block (used for search, word count, previews). */
export function fragmentText(frag: Y.XmlFragment): string {
  const lines: string[] = [];
  frag.toArray().forEach((c) => collect(c, lines));
  return lines.join("\n");
}

export const countWords = (text: string) => (text.trim() ? text.trim().split(/\s+/).length : 0);

// ---------- minimal Markdown -> Tiptap structure (seed content, legacy migration, old snapshots) ----------

type Mark = "bold" | "italic" | "strike" | "code";
type Run = { text: string; marks: Mark[] };

function inlineRuns(text: string): Run[] {
  const runs: Run[] = [];
  const re = /(\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`|\*[^*]+\*)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) runs.push({ text: text.slice(last, m.index), marks: [] });
    const tok = m[0];
    if (tok.startsWith("**")) runs.push({ text: tok.slice(2, -2), marks: ["bold"] });
    else if (tok.startsWith("~~")) runs.push({ text: tok.slice(2, -2), marks: ["strike"] });
    else if (tok.startsWith("`")) runs.push({ text: tok.slice(1, -1), marks: ["code"] });
    else runs.push({ text: tok.slice(1, -1), marks: ["italic"] });
    last = m.index! + tok.length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), marks: [] });
  return runs;
}

/** Append a block (paragraph/heading) with inline formatting to `parent`. */
function addTextBlock(parent: Y.XmlFragment | Y.XmlElement, name: string, text: string, attrs?: Record<string, unknown>) {
  const el = new Y.XmlElement(name);
  parent.insert(parent.length, [el]); // attach first so the nested types can hold content
  if (attrs) for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v as string);
  const runs = inlineRuns(text);
  if (runs.length) {
    const xt = new Y.XmlText();
    el.insert(0, [xt]);
    xt.applyDelta(
      runs.map((r) => ({
        insert: r.text,
        ...(r.marks.length ? { attributes: Object.fromEntries(r.marks.map((m) => [m, {}])) } : {}),
      }))
    );
  }
  return el;
}

function addList(parent: Y.XmlFragment, listName: string, itemName: string, items: { text: string; checked?: boolean }[]) {
  const list = new Y.XmlElement(listName);
  parent.insert(parent.length, [list]);
  for (const it of items) {
    const li = new Y.XmlElement(itemName);
    list.insert(list.length, [li]);
    if (itemName === "taskItem") li.setAttribute("checked", (it.checked ? true : false) as unknown as string);
    addTextBlock(li, "paragraph", it.text);
  }
}

/** Replace the contents of `frag` with the structure for a Markdown string. Must run inside a transaction. */
export function markdownToFragment(md: string, frag: Y.XmlFragment) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let para: string[] = [];
  let list: { kind: "ul" | "ol" | "task"; items: { text: string; checked?: boolean }[] } | null = null;
  let quote: string[] = [];

  const flushPara = () => {
    if (para.length) addTextBlock(frag, "paragraph", para.join(" "));
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    if (list.kind === "ul") addList(frag, "bulletList", "listItem", list.items);
    else if (list.kind === "ol") addList(frag, "orderedList", "listItem", list.items);
    else addList(frag, "taskList", "taskItem", list.items);
    list = null;
  };
  const flushQuote = () => {
    if (!quote.length) return;
    const bq = new Y.XmlElement("blockquote");
    frag.insert(frag.length, [bq]);
    addTextBlock(bq, "paragraph", quote.join(" "));
    quote = [];
  };
  const flushAll = () => {
    flushPara();
    flushList();
    flushQuote();
  };

  for (const line of lines) {
    let m: RegExpMatchArray | null;
    if (!line.trim()) flushAll();
    else if ((m = line.match(/^(#{1,3})\s+(.*)$/))) {
      flushAll();
      addTextBlock(frag, "heading", m[2], { level: m[1].length });
    } else if ((m = line.match(/^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/))) {
      flushPara();
      flushQuote();
      if (list?.kind !== "task") {
        flushList();
        list = { kind: "task", items: [] };
      }
      list.items.push({ text: m[2], checked: m[1].toLowerCase() === "x" });
    } else if ((m = line.match(/^\s*[-*]\s+(.*)$/))) {
      flushPara();
      flushQuote();
      if (list?.kind !== "ul") {
        flushList();
        list = { kind: "ul", items: [] };
      }
      list.items.push({ text: m[1] });
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      flushPara();
      flushQuote();
      if (list?.kind !== "ol") {
        flushList();
        list = { kind: "ol", items: [] };
      }
      list.items.push({ text: m[1] });
    } else if ((m = line.match(/^>\s?(.*)$/))) {
      flushPara();
      flushList();
      quote.push(m[1]);
    } else {
      flushList();
      flushQuote();
      para.push(line.trim());
    }
  }
  flushAll();
}

/** Replace everything in `frag` with deep copies of the nodes in `source`. Must run inside a transaction. */
export function replaceFragment(frag: Y.XmlFragment, source: Y.XmlFragment) {
  if (frag.length) frag.delete(0, frag.length);
  const clones = source
    .toArray()
    .filter((n): n is Y.XmlElement | Y.XmlText => !(n instanceof Y.XmlHook))
    .map((n) => n.clone());
  if (clones.length) frag.insert(0, clones);
}

/** Plain-text version of a Markdown string (what fragmentText would return for the converted document). */
export function plainFromMarkdown(md: string): string {
  const doc = new Y.Doc();
  const frag = doc.getXmlFragment(FRAGMENT);
  doc.transact(() => markdownToFragment(md, frag));
  const text = fragmentText(frag);
  doc.destroy();
  return text;
}
