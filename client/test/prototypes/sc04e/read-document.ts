import type { Node } from "@tiptap/pm/model";
import * as Y from "yjs";
import { materializeRichDoc } from "../sc04/crdt-model";
import { convertLegacyBody, projectRichBody, type RichCategory } from "../sc04/rich-body";
import { AnchoredSlices } from "../sc04d/anchored-slices";
import type { RichNode } from "../../../src/lib/export";

export type StorageFormat = "legacy-fragment" | "rich-body" | "anchored-slices";
export type DocumentProjection = {
  format: StorageFormat;
  category: RichCategory;
  title: string;
  content: RichNode;
  summary: { text: string; count: number };
  media: { type: string; src: string; attrs: NonNullable<RichNode["attrs"]> }[];
};

const mediaTypes = new Set(["image", "video", "audio", "attachment"]);
const summaryBlocks = new Set(["paragraph", "heading", "codeBlock"]);

function describe(doc: Node, title: string, category: RichCategory, format: StorageFormat): DocumentProjection {
  const lines: string[] = [];
  const media: DocumentProjection["media"] = [];
  doc.descendants(node => {
    if (summaryBlocks.has(node.type.name)) lines.push(node.textBetween(0, node.content.size, "", "\n"));
    if (mediaTypes.has(node.type.name)) media.push({ type: node.type.name, src: String(node.attrs.src), attrs: structuredClone(node.attrs) });
  });
  const text = lines.join("\n");
  return { format, category, title, content: structuredClone(doc.toJSON()), media,
    summary: { text, count: text.trim() ? text.trim().split(/\s+/).length : 0 } };
}

/** Decode V1 Yjs checkpoint bytes in an entirely separate document. */
export function readDocumentSnapshot(update: Uint8Array, category: RichCategory): DocumentProjection {
  if (category !== "doc" && category !== "note") throw new Error("Unsupported document category");
  const doc = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(doc, update);
    const roots = [...doc.share.keys()];
    const sharedTitle = doc.getMap("meta").get("title");
    const title = typeof sharedTitle === "string" ? sharedTitle :
      sharedTitle && typeof sharedTitle === "object" && "sharedText" in sharedTitle &&
      typeof sharedTitle.sharedText === "string" ? doc.getText(sharedTitle.sharedText).toString() : "";
    const version = doc.getMap("sc04:format").get("version");
    const anchored = AnchoredSlices.hasFormat(doc);
    if (anchored) {
      if (version !== undefined || doc.getXmlFragment("default").length) throw new Error("Ambiguous Yjs document format");
      const model = new AnchoredSlices(doc);
      try { return describe(model.document, title, category, "anchored-slices"); }
      finally { model.destroy(); }
    }
    if (roots.some(key => key.startsWith("sc04d:"))) {
      throw new Error("Missing anchored-slice layout");
    }
    if (version !== undefined) {
      const { body } = materializeRichDoc(doc);
      if (body.category !== category) throw new Error("Document category mismatch");
      return describe(projectRichBody(body), title, category, "rich-body");
    }
    if (roots.some(key => key.startsWith("sc04:"))) {
      throw new Error("Missing rich-body format marker");
    }
    return describe(projectRichBody(convertLegacyBody(doc.getXmlFragment("default"), category)), title, category, "legacy-fragment");
  } finally { doc.destroy(); }
}

export function readDocument(doc: Y.Doc, category: RichCategory): DocumentProjection {
  return readDocumentSnapshot(Y.encodeStateAsUpdate(doc), category);
}
