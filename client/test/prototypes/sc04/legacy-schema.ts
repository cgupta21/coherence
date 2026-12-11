import { getSchema, type JSONContent } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { FontSize } from "../../../src/lib/richFontSize";
import { mediaExtensions } from "../../../src/lib/richMedia";

// Schema-bearing extensions from RichEditor, shared by Documents and Quick Notes.
// Keep this isolated mirror synchronized with the production configuration.
export const legacyRichSchema = getSchema([
  StarterKit.configure({ undoRedo: false, link: false, dropcursor: { color: "#B86B3C", width: 3 } }),
  FontSize,
  TextAlign.configure({ types: ["heading", "paragraph"] }),
  TaskList,
  TaskItem.configure({ nested: true }),
  ...mediaExtensions,
]);

export type JsonValue = null | boolean | number | string | JsonValue[] | Attributes;
export interface Attributes {
  [name: string]: JsonValue;
}

export function cloneJSON(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return Array.from(value, cloneJSON);
  if (value && typeof value === "object" &&
      (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, cloneJSON(child)]));
  }
  throw new Error("Rich attributes must be JSON values");
}

export const attributes = (value: object) => cloneJSON(value) as Attributes;

function checkAttributes(value: object | undefined, declared: object | undefined, location: string) {
  if (!value) return;
  attributes(value);
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(declared ?? {}, key)) throw new Error("Unsupported attribute " + location + "." + key);
  }
}

function checkNode(node: JSONContent, path: string) {
  const type = legacyRichSchema.nodes[node.type ?? ""];
  if (!type) throw new Error("Unsupported legacy node at " + path + ": " + node.type);
  checkAttributes(node.attrs, type.spec.attrs, path);
  for (const mark of node.marks ?? []) {
    const known = legacyRichSchema.marks[mark.type];
    if (!known) throw new Error("Unsupported legacy mark at " + path + ": " + mark.type);
    checkAttributes(mark.attrs, known.spec.attrs, path + "." + mark.type);
  }
  if (type.isText && (typeof node.text !== "string" || !node.text.length)) {
    throw new Error("Invalid legacy text at " + path);
  }
  node.content?.forEach((child, i) => checkNode(child, path + "/" + i));
}

export function checkedLegacyDocument(json: JSONContent): Node {
  checkNode(json, "doc");
  const doc = legacyRichSchema.nodeFromJSON(json);
  if (doc.type !== legacyRichSchema.topNodeType) throw new Error("Expected a legacy rich document");
  doc.check();
  return doc;
}

export function checkedLegacyBlock(json: JSONContent): Node {
  checkNode(json, "block");
  const block = legacyRichSchema.nodeFromJSON(json);
  block.check();
  return block;
}
