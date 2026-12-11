import * as Y from "yjs";
import { FRAGMENT, markdownToFragment } from "./richText";

const LEGACY_TITLE_ROOT = 'coherence:text:["meta","title"]';

function checkedMarkdown(markdown: string) {
  // The historical reader supports a limited dialect. Refuse syntax that
  // would be flattened or printed literally in place of rich content.
  let next = 1;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^[ \t]*(?:```|~~~|#{4,6}\s|>\s*>|\||\+\s)/.test(line) ||
        /^(?: {4}|\t|[ \t]+(?:[-*+]|\d+[.)])\s)/.test(line) ||
        /^(?:---+|=+|___+|\*\*\*+)\s*$| {2,}$/.test(line) ||
        /\]\s*\(|\]\s*\[|^\[[^\]]+\]:|<\/?[a-z][^>]*>|\\[*_~`]/i.test(line)) {
      throw new Error("Markdown uses syntax outside the historical rich-text dialect");
    }
    const item = /^(\d+)[.)]\s/.exec(line);
    // The historical reader always starts an ordered list at one.
    if (!item) next = 1;
    else if (item[1] !== String(next++)) throw new Error("Markdown ordered-list numbering would change");
  }
  return markdown;
}

/** Keep the original update separately. This only prepares canonical input. */
export function legacyCheckpoint(state: Uint8Array | null, text: string) {
  const doc = new Y.Doc({ gc: false });
  try {
    if (state) {
      Y.applyUpdate(doc, state);
      if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error("Incomplete Yjs checkpoint");
      const meta = doc.getMap("meta");
      const title = meta.get("title");
      const sharedTitle = title && typeof title === "object" && "sharedText" in title && typeof title.sharedText === "string"
        ? title.sharedText : null;
      const roots = new Set([FRAGMENT, "meta", "content", ...(sharedTitle ? [sharedTitle] : [])]);
      if (typeof title === "string" && doc.share.has(LEGACY_TITLE_ROOT)) {
        // A first-open title upgrade can race with initial workspace metadata. A redundant
        // title root is safe to retain in the original checkpoint when its content agrees.
        const dormant = doc.getText(LEGACY_TITLE_ROOT);
        if (dormant._map.size === 0 && dormant.toString() === title &&
            dormant.toDelta().every((item: { insert?: unknown; attributes?: object }) =>
              typeof item.insert === "string" && !item.attributes)) roots.add(LEGACY_TITLE_ROOT);
      }
      if ([...doc.share.keys()].some(key => !roots.has(key)) || [...meta.keys()].some(key => key !== "title" && key !== "tags")) {
        throw new Error("Unexpected legacy shared type or metadata");
      }
      const tags = meta.get("tags");
      if ((title !== undefined && typeof title !== "string" && !sharedTitle) ||
          (tags !== undefined && (!Array.isArray(tags) || tags.some(tag => typeof tag !== "string")))) {
        throw new Error("Invalid legacy title or tags");
      }
      const plain = doc.getText("content");
      if (!plain.length) return state;
      if (doc.getXmlFragment(FRAGMENT).length || plain.toDelta().some((item: { insert?: unknown; attributes?: object }) =>
        typeof item.insert !== "string" || item.attributes && Object.keys(item.attributes).length)) {
        throw new Error("Ambiguous legacy Markdown source");
      }
      text = plain.toString();
    }
    markdownToFragment(checkedMarkdown(text), doc.getXmlFragment(FRAGMENT));
    return Y.encodeStateAsUpdate(doc);
  } finally { doc.destroy(); }
}
