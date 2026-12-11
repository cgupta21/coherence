import type { JSONContent } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { prosemirrorToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { attributes, checkedLegacyDocument, legacyRichSchema, type Attributes } from "./legacy-schema";

export type RichCategory = "doc" | "note";
export type BlockId = `legacy:${number}:${number}` | `new:${string}`;
export type FlowId = `flow:${BlockId}`;
export type Placement = { kind: "block"; id: BlockId } | { kind: "flow"; id: FlowId };
export type RichMark = { type: string; attrs: Attributes };
export type InlineUnit =
  | { kind: "text"; text: string; marks: RichMark[] }
  | { kind: "softBreak"; attrs: Attributes; marks: RichMark[] };
export type FlowUnit = InlineUnit | { kind: "paragraphBoundary"; next: BlockId };
export type BlockRecord = { type: string; attrs: Attributes; marks: RichMark[] } & (
  | { kind: "container"; children: Placement[] }
  | { kind: "inline" }
  | { kind: "atom" }
);
export type TextFlow = { first: BlockId; units: FlowUnit[] };
export type CanonicalRichBody = {
  format: "coherence-rich-body/1";
  category: RichCategory;
  root: Placement[];
  blocks: Record<BlockId, BlockRecord>;
  flows: Record<FlowId, TextFlow>;
};

export function newBlockId(): BlockId {
  return `new:${crypto.randomUUID()}`;
}

function sourceId(node: Y.XmlElement): BlockId {
  const id = Y.createRelativePositionFromTypeIndex(node, 0).type;
  if (!node.doc || !id || !Number.isSafeInteger(id.client) || !Number.isSafeInteger(id.clock) || id.client < 0 || id.clock < 0) {
    throw new Error("Legacy block has no integrated identity");
  }
  return `legacy:${id.client}:${id.clock}`;
}

function scanSource(root: Y.XmlFragment | Y.XmlElement) {
  for (const node of root.toArray()) {
    if (node instanceof Y.XmlElement) scanSource(node);
    else if (node instanceof Y.XmlText) {
      for (const { insert, attributes: marks } of node.toDelta()) {
        if (typeof insert !== "string") throw new Error("Unexpected legacy text embed");
        if (marks && Object.values(marks).some(mark => !mark || typeof mark !== "object" || Array.isArray(mark))) {
          throw new Error("Unexpected legacy mark encoding");
        }
      }
    } else throw new Error("Unsupported legacy XML child");
  }
}

const marksOf = (node: Node): RichMark[] =>
  node.marks.map(mark => ({ type: mark.type.name, attrs: attributes(mark.attrs) }));

function inlineOf(node: Node) {
  const units: InlineUnit[] = [];
  node.forEach(child => {
    const marks = marksOf(child);
    if (child.isText) units.push({ kind: "text", text: child.text!, marks });
    else if (child.type.name === "hardBreak") units.push({ kind: "softBreak", attrs: attributes(child.attrs), marks });
    else throw new Error("Unsupported inline node " + child.type.name);
  });
  return units;
}

function checkCategory(category: RichCategory) {
  if (category !== "doc" && category !== "note") throw new Error("Unsupported rich document category");
}

export function convertLegacyBody(source: Y.XmlFragment, category: RichCategory): CanonicalRichBody {
  if (!source.doc) throw new Error("Legacy body must be attached to a Y.Doc");
  checkCategory(category);
  const body: CanonicalRichBody = { format: "coherence-rich-body/1", category, root: [], blocks: {}, flows: {} };
  if (!source.length) return body;
  scanSource(source);
  const doc = checkedLegacyDocument(yXmlFragmentToProsemirrorJSON(source));

  function placementOf(parent: Node, legacy: Y.XmlFragment | Y.XmlElement) {
    const children = legacy.toArray();
    if (parent.childCount !== children.length) throw new Error("Legacy block shape differs from its schema");
    const slots: Placement[] = [];
    let paragraphFlow: TextFlow | undefined;
    parent.forEach((child, _offset, index) => {
      const element = children[index];
      if (!(element instanceof Y.XmlElement) || child.type.name !== element.nodeName) {
        throw new Error("Legacy block identity does not match its decoded node");
      }
      const id = sourceId(element);
      if (Object.hasOwn(body.blocks, id)) throw new Error("Duplicate legacy block identity " + id);
      const info = { type: child.type.name, attrs: attributes(child.attrs), marks: marksOf(child) };

      if (child.isTextblock) {
        body.blocks[id] = { ...info, kind: "inline" };
        if (child.type.name === "paragraph" && paragraphFlow) {
          paragraphFlow.units.push({ kind: "paragraphBoundary", next: id }, ...inlineOf(child));
        } else {
          const flowId: FlowId = `flow:${id}`;
          const flow: TextFlow = { first: id, units: inlineOf(child) };
          body.flows[flowId] = flow;
          slots.push({ kind: "flow", id: flowId });
          paragraphFlow = child.type.name === "paragraph" ? flow : undefined;
        }
        return;
      }

      paragraphFlow = undefined;
      body.blocks[id] = child.isLeaf
        ? { ...info, kind: "atom" }
        : { ...info, kind: "container", children: placementOf(child, element) };
      slots.push({ kind: "block", id });
    });
    return slots;
  }

  body.root = placementOf(doc, source);
  if (!doc.eq(projectRichBody(body))) throw new Error("Rich body conversion would change legacy content");
  return body;
}

const markJSON = (marks: RichMark[]) => marks.map(mark => ({ type: mark.type, attrs: attributes(mark.attrs) }));

export function projectRichBody(body: CanonicalRichBody): Node {
  if (body.format !== "coherence-rich-body/1") throw new Error("Unsupported rich body format");
  checkCategory(body.category);
  const visitedBlocks = new Set<BlockId>(), visitedFlows = new Set<FlowId>();

  function block(id: BlockId, kind: BlockRecord["kind"]) {
    if (!Object.hasOwn(body.blocks, id) || visitedBlocks.has(id)) throw new Error("Missing or repeated block " + id);
    const record = body.blocks[id];
    const type = legacyRichSchema.nodes[record.type];
    const schemaKind = type?.isTextblock ? "inline" : type?.isLeaf ? "atom" : "container";
    if (!type?.isBlock || type === legacyRichSchema.topNodeType || record.kind !== kind || kind !== schemaKind) {
      throw new Error("Invalid placement for block " + id);
    }
    visitedBlocks.add(id);
    return record;
  }

  function nodeJSON(record: BlockRecord, content: JSONContent[]): JSONContent {
    return { type: record.type, attrs: attributes(record.attrs), marks: markJSON(record.marks), content };
  }

  function expand(slot: Placement): JSONContent[] {
    if (slot.kind === "block") {
      if (!Object.hasOwn(body.blocks, slot.id)) throw new Error("Missing block " + slot.id);
      const candidate = body.blocks[slot.id];
      if (candidate.kind === "inline") throw new Error("Inline block requires a flow");
      const record = block(slot.id, candidate.kind);
      return [nodeJSON(record, record.kind === "container" ? record.children.flatMap(expand) : [])];
    }
    if (slot.kind !== "flow" || !Object.hasOwn(body.flows, slot.id) || visitedFlows.has(slot.id)) {
      throw new Error("Missing or repeated flow " + slot.id);
    }
    const flow = body.flows[slot.id];
    visitedFlows.add(slot.id);
    const paragraphs: JSONContent[] = [];
    let record = block(flow.first, "inline");
    let content: JSONContent[] = [];
    for (const unit of flow.units) {
      if (unit.kind === "paragraphBoundary") {
        const next = block(unit.next, "inline");
        if (![record.type, next.type].every(type => type === "paragraph" || type === "heading")) {
          throw new Error("Only paragraphs and headings can share a flow");
        }
        paragraphs.push(nodeJSON(record, content));
        record = next;
        content = [];
      } else if (unit.kind === "text") {
        content.push({ type: "text", text: unit.text, marks: markJSON(unit.marks) });
      } else if (unit.kind === "softBreak") {
        content.push({ type: "hardBreak", attrs: attributes(unit.attrs), marks: markJSON(unit.marks) });
      } else throw new Error("Unknown inline unit");
    }
    paragraphs.push(nodeJSON(record, content));
    return paragraphs;
  }

  const content = body.root.flatMap(expand);
  if (visitedBlocks.size !== Object.keys(body.blocks).length || visitedFlows.size !== Object.keys(body.flows).length) {
    throw new Error("Unreachable canonical block or flow");
  }
  // A truly empty legacy fragment is kept empty on write-back. The view alone
  // gets ProseMirror's default paragraph until the first actual edit.
  return content.length ? checkedLegacyDocument({ type: "doc", content }) : legacyRichSchema.topNodeType.createAndFill()!;
}

/** Inverse for isolated verification. Existing Y.Docs cannot be targets. */
export function encodeLegacyBodyFixture(body: CanonicalRichBody) {
  const projected = projectRichBody(body);
  const fixture = new Y.Doc();
  try {
    if (body.root.length) {
      const root = fixture.getXmlFragment("default");
      prosemirrorToYXmlFragment(projected, root);
      if (!projected.eq(checkedLegacyDocument(yXmlFragmentToProsemirrorJSON(root)))) {
        throw new Error("Legacy fixture encoding would change projected content");
      }
    }
    return Y.encodeStateAsUpdate(fixture);
  } finally { fixture.destroy(); }
}
