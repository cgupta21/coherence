import type { JSONContent } from "@tiptap/core";
import type { Mark, Node, Schema } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { AddMarkStep, AttrStep, RemoveMarkStep, ReplaceAroundStep, ReplaceStep, type Step } from "@tiptap/pm/transform";
import { attributes, checkedLegacyDocument, legacyRichSchema, type Attributes } from "./legacy-schema";
import { newBlockId, projectRichBody, type BlockId, type BlockRecord, type CanonicalRichBody, type FlowId, type FlowUnit, type Placement, type RichMark } from "./rich-body";
import {
  betweenKeys,
  RICH_MARK_NAMES,
  sameRichMarks,
  sameSlot,
  slotKey,
  softBreakToken,
  validateMarkValue,
  type FlowToken,
  type MaterializedDoc,
  type RichBodyDoc,
  type RichMarkName,
  type RichMarks,
  type RichMarkValue,
  type RichOp,
  type RichPlan,
} from "./crdt-model";

const brokenSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export type BlockSpan = {
  id: BlockId;
  parentId: BlockId | null;
  slot: Placement;
  pmPos: number;
  pmEnd: number;
  flowId?: FlowId;
  streamFrom?: number;
  streamTo?: number;
};

export type FlowSpan = {
  id: FlowId;
  parentId: BlockId | null;
  blockIds: BlockId[];
  pmFrom: number;
  pmEnd: number;
};

export type ProjectedDoc = {
  doc: Node;
  emptyDisplay: boolean;
  blocks: BlockSpan[];
  blockById: Map<BlockId, BlockSpan>;
  flows: FlowSpan[];
  flowById: Map<FlowId, FlowSpan>;
};

export function readPMMark(mark: Mark): { name: RichMarkName; value: RichMarkValue } {
  const name = mark.type.name as RichMarkName;
  if (!RICH_MARK_NAMES.includes(name)) throw new Error("Unsupported inline mark: " + mark.type.name);
  const value = validateMarkValue(name, mark.attrs);
  const expected = mark.type.create(name === "fontSize" ? { size: value } : undefined);
  if (!mark.eq(expected)) throw new Error("Unsupported mark attributes on " + name);
  return { name, value };
}

function readPMMarks(marks: readonly Mark[]): RichMarks {
  const out: RichMarks = {};
  for (const m of marks) {
    const { name, value } = readPMMark(m);
    out[name] = value;
  }
  return out;
}

function readInlineBlock(node: Node, allowNewline: boolean): { tokens: (string | typeof softBreakToken)[]; marks: RichMarks[] } {
  const tokens: (string | typeof softBreakToken)[] = [];
  const marks: RichMarks[] = [];
  node.forEach(child => {
    if (child.type.name === "hardBreak") {
      if (child.marks.length) throw new Error("Marks on hardBreak are unsupported in inline projection");
      tokens.push(softBreakToken);
      marks.push({});
      return;
    }
    if (!child.isText || !child.text || (!allowNewline && /[\r\n]/.test(child.text)) || brokenSurrogate.test(child.text)) {
      throw new Error("Unsupported inline content: " + child.type.name);
    }
    const style = readPMMarks(child.marks);
    for (let i = 0; i < child.text.length; i++) {
      tokens.push(child.text[i]);
      marks.push(style);
    }
  });
  return { tokens, marks };
}

export function projectBodyWithIndex(body: CanonicalRichBody, schema = legacyRichSchema): ProjectedDoc {
  const canonical = projectRichBody(body);
  const doc = schema === legacyRichSchema ? canonical : schema.nodeFromJSON(canonical.toJSON());
  const blocks: BlockSpan[] = [];
  const blockById = new Map<BlockId, BlockSpan>();
  const flows: FlowSpan[] = [];
  const flowById = new Map<FlowId, FlowSpan>();

  if (body.root.length === 0) {
    return { doc, emptyDisplay: true, blocks, blockById, flows, flowById };
  }

  function walkSlots(parentId: BlockId | null, slots: Placement[], pmNode: Node, startOffset: number) {
    let childIdx = 0;
    let pos = startOffset;
    for (const slot of slots) {
      if (slot.kind === "block") {
        const pmChild = pmNode.child(childIdx++);
        const rec = body.blocks[slot.id];
        const span: BlockSpan = {
          id: slot.id,
          parentId,
          slot,
          pmPos: pos,
          pmEnd: pos + pmChild.nodeSize,
        };
        blocks.push(span);
        blockById.set(slot.id, span);
        if (rec.kind === "container") {
          walkSlots(slot.id, rec.children, pmChild, pos + 1);
        }
        pos += pmChild.nodeSize;
        continue;
      }

      const flow = body.flows[slot.id];
      const flowStart = pos;
      const blockIds: BlockId[] = [flow.first];
      for (const u of flow.units) if (u.kind === "paragraphBoundary") blockIds.push(u.next);

      let streamCursor = 0;
      for (let bi = 0; bi < blockIds.length; bi++) {
        const bid = blockIds[bi];
        const pmChild = pmNode.child(childIdx++);
        const contentLen = pmChild.content.size;
        const span: BlockSpan = {
          id: bid,
          parentId,
          slot,
          pmPos: pos,
          pmEnd: pos + pmChild.nodeSize,
          flowId: slot.id,
          streamFrom: streamCursor,
          streamTo: streamCursor + contentLen,
        };
        blocks.push(span);
        blockById.set(bid, span);
        streamCursor += contentLen + 1;
        pos += pmChild.nodeSize;
      }

      const fSpan: FlowSpan = { id: slot.id, parentId, blockIds, pmFrom: flowStart, pmEnd: pos };
      flows.push(fSpan);
      flowById.set(slot.id, fSpan);
    }
  }

  walkSlots(null, body.root, doc, 0);
  return { doc, emptyDisplay: false, blocks, blockById, flows, flowById };
}

export function projectRichDoc(model: RichBodyDoc, schema = legacyRichSchema): ProjectedDoc {
  return projectBodyWithIndex(model.state.body, schema);
}

export function toFlowOffsetCandidates(proj: ProjectedDoc, pmPos: number): { flowId: FlowId; offset: number }[] {
  if (proj.emptyDisplay) return [];
  const doc = proj.doc;
  const r = doc.resolve(pmPos);
  if (r.parent.isTextblock) {
    const blockStart = r.before(r.depth);
    const span = proj.blocks.find(b => b.pmPos === blockStart);
    if (!span || !span.flowId || span.streamFrom === undefined) {
      throw new Error("Position does not belong to an anchored flow");
    }
    return [{ flowId: span.flowId, offset: span.streamFrom + r.parentOffset }];
  }

  // Structural boundary inside parent container (depth >= 0).
  const parentPos = r.depth === 0 ? -1 : r.before(r.depth);
  const idx = r.index(r.depth);
  const parentNode = r.parent;
  const candidates: { flowId: FlowId; offset: number }[] = [];

  if (idx > 0) {
    const leftStart = (parentPos + 1) + (r.pos - r.start(r.depth) - parentNode.child(idx - 1).nodeSize);
    const leftSpan = proj.blocks.find(b => b.pmPos === leftStart);
    if (leftSpan?.flowId && leftSpan.streamTo !== undefined) {
      candidates.push({ flowId: leftSpan.flowId, offset: leftSpan.streamTo });
    }
  }
  if (idx < parentNode.childCount) {
    const rightStart = r.pos;
    const rightSpan = proj.blocks.find(b => b.pmPos === rightStart);
    if (rightSpan?.flowId && rightSpan.streamFrom !== undefined) {
      const existsSame = candidates.some(c => c.flowId === rightSpan.flowId && c.offset === rightSpan.streamFrom);
      if (!existsSame) candidates.push({ flowId: rightSpan.flowId, offset: rightSpan.streamFrom });
    }
  }
  return candidates;
}

export function toSingleFlowAnchor(proj: ProjectedDoc, pmPos: number): { flowId: FlowId; offset: number } {
  const cands = toFlowOffsetCandidates(proj, pmPos);
  if (cands.length !== 1) throw new Error("Selection does not identify one stable flow position");
  return cands[0];
}

export function toPMPosition(proj: ProjectedDoc, flowId: FlowId, streamOffset: number): number | null {
  if (proj.emptyDisplay) return 1;
  const fSpan = proj.flowById.get(flowId);
  if (!fSpan) return null;
  for (const bid of fSpan.blockIds) {
    const b = proj.blockById.get(bid)!;
    if (b.streamFrom === undefined || b.streamTo === undefined) continue;
    if (streamOffset >= b.streamFrom && streamOffset <= b.streamTo) {
      return b.pmPos + 1 + (streamOffset - b.streamFrom);
    }
  }
  return null;
}

// --- Shadow state used to preflight multi-step ProseMirror transactions without touching Y.Doc ---

type FlowContent = { tokens: FlowToken[]; marks: RichMarks[] };

function flowToContent(body: CanonicalRichBody, flowId: FlowId): FlowContent {
  const flow = body.flows[flowId];
  const tokens: FlowToken[] = [];
  const marks: RichMarks[] = [];
  for (const unit of flow.units) {
    if (unit.kind === "text") {
      const m: RichMarks = {};
      for (const mark of unit.marks) m[mark.type as RichMarkName] = mark.type === "fontSize" ? Number(mark.attrs.size) : true;
      for (let i = 0; i < unit.text.length; i++) {
        tokens.push(unit.text[i]);
        marks.push(m);
      }
    } else if (unit.kind === "softBreak") {
      tokens.push(softBreakToken);
      marks.push({});
    } else {
      tokens.push({ boundary: "paragraph", next: unit.next });
      marks.push({});
    }
  }
  return { tokens, marks };
}

function contentToUnits(tokens: FlowToken[], marks: RichMarks[]): FlowUnit[] {
  const units: FlowUnit[] = [];
  let buf = "";
  let style: RichMarks = {};
  const flush = () => {
    if (!buf) return;
    const richMarks: RichMark[] = [];
    for (const name of RICH_MARK_NAMES) {
      const v = style[name];
      if (v !== undefined) richMarks.push({ type: name, attrs: name === "fontSize" ? { size: v as number } : {} });
    }
    units.push({ kind: "text", text: buf, marks: richMarks });
    buf = "";
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (typeof t === "string") {
      const m = marks[i];
      if (!buf) { style = m; buf = t; }
      else if (sameRichMarks(style, m)) buf += t;
      else { flush(); style = m; buf = t; }
    } else if ("boundary" in t && t.boundary === "soft") {
      flush();
      units.push({ kind: "softBreak", attrs: {}, marks: [] });
    } else {
      flush();
      units.push({ kind: "paragraphBoundary", next: t.next });
    }
  }
  flush();
  return units;
}

class SimState {
  body: CanonicalRichBody;
  flows: Map<FlowId, FlowContent>;
  parentOfSlot: Map<string, BlockId | null>;

  constructor(mat: Pick<MaterializedDoc, "body" | "parentOfSlot">, readonly schema: Schema = legacyRichSchema) {
    this.body = structuredClone(mat.body);
    this.flows = new Map();
    for (const flowId of Object.keys(this.body.flows) as FlowId[]) {
      this.flows.set(flowId, flowToContent(this.body, flowId));
    }
    this.parentOfSlot = new Map(mat.parentOfSlot);
  }

  project(): ProjectedDoc {
    return projectBodyWithIndex(this.body, this.schema);
  }

  clone() { return new SimState(this, this.schema); }

  private children(parent: BlockId | null): Placement[] {
    if (parent === null) return this.body.root;
    const rec = this.body.blocks[parent];
    if (!rec || rec.kind !== "container") throw new Error("Not a container: " + parent);
    return rec.children;
  }

  private setChildren(parent: BlockId | null, next: Placement[]) {
    if (parent === null) this.body.root = next;
    else {
      const rec = this.body.blocks[parent];
      if (!rec || rec.kind !== "container") throw new Error("Not a container: " + parent);
      rec.children = next;
    }
    for (const s of next) this.parentOfSlot.set(slotKey(s), parent);
  }

  private removeBlockFromParent(blockId: BlockId) {
    const slot: Placement = { kind: "block", id: blockId };
    const p = this.parentOfSlot.get(slotKey(slot)) ?? null;
    this.setChildren(p, this.children(p).filter(s => !sameSlot(s, slot)));
    this.parentOfSlot.delete(slotKey(slot));
    delete this.body.blocks[blockId];
  }

  apply(op: RichOp) {
    if (op.kind === "insertAtom" || op.kind === "wrapQuote" || op.kind === "liftQuote") {
      const slot = { kind: "block", id: op.id } as const;
      const remove = op.kind === "wrapQuote" ? op.slots : op.kind === "liftQuote" ? [slot] : [];
      const siblings = this.children(op.parent).filter(child => !remove.some(item => sameSlot(item, child)));
      const at = op.left ? siblings.findIndex(child => sameSlot(child, op.left)) + 1 : 0;
      let inserted: Placement[] = [slot];
      if (op.kind === "insertAtom") {
        this.body.blocks[op.id] = { kind: "atom", type: op.type, attrs: op.attrs, marks: [] };
      } else if (op.kind === "wrapQuote") {
        this.body.blocks[op.id] = { kind: "container", type: "blockquote", attrs: {}, marks: [], children: op.slots };
        this.setChildren(op.id, op.slots);
      } else {
        inserted = this.children(op.id);
        delete this.body.blocks[op.id];
        this.parentOfSlot.delete(slotKey(slot));
      }
      siblings.splice(at, 0, ...inserted);
      this.setChildren(op.parent, siblings);
      return;
    }
    if (op.kind === "removeAtom") {
      this.removeBlockFromParent(op.id);
      return;
    }
    if (op.kind === "bootstrap") {
      if (this.body.root.length !== 0) return;
      this.body.blocks[op.blockId] = { kind: "inline", type: op.type, attrs: attributes(op.attrs), marks: [] };
      this.body.flows[op.flowId] = { first: op.blockId, units: [] };
      this.flows.set(op.flowId, { tokens: [], marks: [] });
      this.setChildren(null, [{ kind: "flow", id: op.flowId }]);
      return;
    }
    if (op.kind === "editInline") {
      if (op.newParagraphs) {
        for (const p of op.newParagraphs) this.body.blocks[p.id] = { kind: "inline", type: "paragraph", attrs: attributes(p.attrs), marks: [] };
      }
      if (op.retiredParagraphs) {
        for (const r of op.retiredParagraphs) delete this.body.blocks[r.id];
      }
      const fc = this.flows.get(op.flowId)!;
      fc.tokens.splice(op.from, op.to - op.from, ...op.tokens);
      fc.marks.splice(op.from, op.to - op.from, ...op.marks);
      this.body.flows[op.flowId].units = contentToUnits(fc.tokens, fc.marks);
      return;
    }
    if (op.kind === "mark") {
      const fc = this.flows.get(op.flowId)!;
      for (let i = op.from; i < op.to; i++) {
        if (typeof fc.tokens[i] !== "string") continue;
        const m = { ...fc.marks[i] };
        if (op.value === null) delete m[op.name];
        else m[op.name] = op.value;
        fc.marks[i] = m;
      }
      this.body.flows[op.flowId].units = contentToUnits(fc.tokens, fc.marks);
      return;
    }
    if (op.kind === "splitParagraph") {
      this.body.blocks[op.rightId] = { kind: "inline", type: "paragraph", attrs: attributes(op.attrs), marks: [] };
      const fc = this.flows.get(op.flowId)!;
      fc.tokens.splice(op.offset, 0, { boundary: "paragraph", next: op.rightId });
      fc.marks.splice(op.offset, 0, {});
      this.body.flows[op.flowId].units = contentToUnits(fc.tokens, fc.marks);
      return;
    }
    if (op.kind === "joinParagraph") {
      delete this.body.blocks[op.rightId];
      const fc = this.flows.get(op.flowId)!;
      fc.tokens.splice(op.boundaryIndex, 1);
      fc.marks.splice(op.boundaryIndex, 1);
      this.body.flows[op.flowId].units = contentToUnits(fc.tokens, fc.marks);
      return;
    }
    if (op.kind === "deleteParagraph") {
      delete this.body.blocks[op.blockId];
      const fc = this.flows.get(op.flowId)!;
      if (op.from === -1) {
        const successor = fc.tokens[op.to];
        if (typeof successor !== "object" || successor.boundary !== "paragraph") throw new Error("Missing successor paragraph");
        this.body.flows[op.flowId].first = successor.next;
      }
      const start = Math.max(0, op.from);
      fc.tokens.splice(start, op.to - op.from);
      fc.marks.splice(start, op.to - op.from);
      this.body.flows[op.flowId].units = contentToUnits(fc.tokens, fc.marks);
      return;
    }
    if (op.kind === "setAttrs") {
      const rec = this.body.blocks[op.blockId];
      rec.attrs = { ...rec.attrs, ...attributes(op.patch) };
      return;
    }
    if (op.kind === "setBlockType") {
      const rec = this.body.blocks[op.blockId];
      rec.type = op.type;
      rec.attrs = attributes(op.attrs);
      return;
    }
    if (op.kind === "splitBlockToFlow") {
      const fc = this.flows.get(op.sourceFlowId)!;
      fc.tokens.splice(op.boundaryIndex, 1);
      fc.marks.splice(op.boundaryIndex, 1);
      this.body.flows[op.sourceFlowId].units = contentToUnits(fc.tokens, fc.marks);

      const rec = this.body.blocks[op.blockId];
      rec.type = op.newType;
      rec.attrs = attributes(op.newAttrs);
      this.body.flows[op.newFlowId] = { first: op.blockId, units: [] };
      this.flows.set(op.newFlowId, { tokens: [], marks: [] });

      const siblings = [...this.children(op.parentId)];
      const idx = siblings.findIndex(s => sameSlot(s, op.afterSlot));
      siblings.splice(idx + 1, 0, { kind: "flow", id: op.newFlowId });
      this.setChildren(op.parentId, siblings);
      return;
    }
    if (op.kind === "wrapInList") {
      const kids = [...this.children(op.parentId)];
      const firstIdx = kids.findIndex(s => sameSlot(s, op.slots[0]));
      this.body.blocks[op.listId] = { kind: "container", type: op.listType, attrs: attributes(op.listAttrs), marks: [], children: [{ kind: "block", id: op.itemId }] };
      this.parentOfSlot.set("block:" + op.itemId, op.listId);
      this.body.blocks[op.itemId] = { kind: "container", type: op.itemType, attrs: attributes(op.itemAttrs), marks: [], children: [...op.slots] };
      for (const s of op.slots) this.parentOfSlot.set(slotKey(s), op.itemId);
      kids.splice(firstIdx, op.slots.length, { kind: "block", id: op.listId });
      this.setChildren(op.parentId, kids);
      return;
    }
    if (op.kind === "insertAfterSlot") {
      this.body.blocks[op.blockId] = { kind: "inline", type: op.blockType, attrs: attributes(op.blockAttrs), marks: [] };
      this.body.flows[op.flowId] = { first: op.blockId, units: [] };
      this.flows.set(op.flowId, { tokens: [], marks: [] });
      let newSlot: Placement = { kind: "flow", id: op.flowId };
      if (op.wrapperId && op.wrapperType) {
        this.body.blocks[op.wrapperId] = { kind: "container", type: op.wrapperType, attrs: attributes(op.wrapperAttrs ?? {}), marks: [], children: [newSlot] };
        this.parentOfSlot.set(slotKey(newSlot), op.wrapperId);
        newSlot = { kind: "block", id: op.wrapperId };
      }
      const siblings = [...this.children(op.parentId)];
      const idx = siblings.findIndex(s => sameSlot(s, op.afterSlot));
      siblings.splice(idx + 1, 0, newSlot);
      this.setChildren(op.parentId, siblings);
      return;
    }
    if (op.kind === "moveSlot") {
      if (op.createContainer) {
        const c = op.createContainer;
        this.body.blocks[c.id] = { kind: "container", type: c.type, attrs: attributes(c.attrs), marks: [], children: [] };
        const pKids = [...this.children(c.parent)];
        const li = c.left === null ? -1 : pKids.findIndex(s => sameSlot(s, c.left));
        pKids.splice(li + 1, 0, { kind: "block", id: c.id });
        this.setChildren(c.parent, pKids);
      }
      const fromKids = [...this.children(op.from)];
      const pos = fromKids.findIndex(s => sameSlot(s, op.slot));
      if (pos < 0) throw new Error("Move source has changed");
      fromKids.splice(pos, 1);
      this.setChildren(op.from, fromKids);

      const toKids = op.from === op.to ? fromKids : [...this.children(op.to)];
      const li = op.left === null ? -1 : toKids.findIndex(s => sameSlot(s, op.left));
      toKids.splice(li + 1, 0, op.slot);
      this.setChildren(op.to, toKids);

      if (op.retireContainers) {
        for (const cid of op.retireContainers) this.removeBlockFromParent(cid);
      }
      return;
    }
    if (op.kind === "outdentToParent") {
      const siblings = [...this.children(op.listParent)];
      const listSlot: Placement = { kind: "block", id: op.listId };
      const listIdx = siblings.findIndex(s => sameSlot(s, listSlot));
      const listItems = [...this.children(op.listId)];
      const itemIdx = listItems.findIndex(s => s.kind === "block" && s.id === op.itemId);
      const itemChildren = [...this.children(op.itemId)];

      listItems.splice(itemIdx, 1);
      if (op.trailingWrap && op.trailingWrap.slots.length > 0) {
        for (const s of op.trailingWrap.slots) {
          const idx = listItems.findIndex(x => sameSlot(x, s));
          if (idx >= 0) listItems.splice(idx, 1);
        }
        this.setChildren(op.listId, listItems);
        const tw = op.trailingWrap;
        this.body.blocks[tw.listId] = { kind: "container", type: tw.listType, attrs: attributes(tw.listAttrs), marks: [], children: [...tw.slots] };
        for (const s of tw.slots) this.parentOfSlot.set(slotKey(s), tw.listId);
        siblings.splice(listIdx + 1, 0, ...itemChildren, { kind: "block", id: tw.listId });
        this.setChildren(op.listParent, siblings);
      } else {
        this.setChildren(op.listId, listItems);
        siblings.splice(itemIdx === 0 ? listIdx : listIdx + 1, 0, ...itemChildren);
        this.setChildren(op.listParent, siblings);
      }
      this.parentOfSlot.delete("block:" + op.itemId);
      delete this.body.blocks[op.itemId];
      if (this.children(op.listId).length === 0) this.removeBlockFromParent(op.listId);
    }
  }
}

function inlineEqual(aTokens: FlowToken[], aMarks: RichMarks[], bTokens: FlowToken[], bMarks: RichMarks[]) {
  if (aTokens.length !== bTokens.length) return false;
  for (let i = 0; i < aTokens.length; i++) {
    const x = aTokens[i], y = bTokens[i];
    if (typeof x === "string" || typeof y === "string") {
      if (x !== y || !sameRichMarks(aMarks[i], bMarks[i])) return false;
    } else if (x === softBreakToken || y === softBreakToken) {
      if (x !== y) return false;
    } else if (typeof x === "object" && typeof y === "object" && "next" in x && "next" in y && x.next !== y.next) {
      return false;
    } else if (!(typeof x === "object" && typeof y === "object" && "next" in x && "next" in y)) {
      return false;
    }
  }
  return true;
}

function readFlowContentFromPM(beforeFlow: FlowSpan, afterDoc: Node, shift: number) {
  // Reconstruct the exact sequence of tokens & marks across the flow span in afterDoc.
  const startPos = beforeFlow.pmFrom;
  const endPos = beforeFlow.pmEnd + shift;
  const rStart = afterDoc.resolve(startPos);
  const rEnd = afterDoc.resolve(endPos);
  if (rStart.parent !== rEnd.parent) throw new Error("Cross-flow boundary corruption");
  const parent = rStart.parent;
  const startIdx = rStart.index();
  const endIdx = rEnd.index();

  const beforeBlockIds = beforeFlow.blockIds;
  // Extract paragraph blocks in afterDoc covering [startIdx .. endIdx).
  const nodes: Node[] = [];
  for (let idx = startIdx; idx < endIdx; idx++) nodes.push(parent.child(idx));
  if (!nodes.length) throw new Error("Cannot delete entire flow content via inline replace");

  return { nodes, beforeBlockIds };
}

function completeSlots(proj: ProjectedDoc, parent: BlockId | null) {
  return [
    ...proj.blocks.filter(block => block.parentId === parent && !block.flowId)
      .map(block => ({ slot: block.slot, start: block.pmPos, end: block.pmEnd })),
    ...proj.flows.filter(flow => flow.parentId === parent)
      .map(flow => ({ slot: { kind: "flow", id: flow.id } as const, start: flow.pmFrom, end: flow.pmEnd })),
  ].sort((a, b) => a.start - b.start);
}

function slotGap(proj: ProjectedDoc, pos: number) {
  const position = proj.doc.resolve(pos);
  if (position.parent.isTextblock) throw new Error("A structural block requires a gap between whole placements");
  const container = position.depth ? proj.blocks.find(block => block.pmPos === position.before()) : undefined;
  if (position.depth && !container) throw new Error("Structural parent is missing");
  const parent = container?.id ?? null;
  const siblings = completeSlots(proj, parent);
  if (siblings.some(slot => slot.start < pos && slot.end > pos)) throw new Error("Cross-flow structural editing is unsupported");
  return {
    parent, left: siblings.find(slot => slot.end === pos)?.slot ?? null,
    right: siblings.find(slot => slot.start === pos)?.slot ?? null,
  };
}

const isCompatibleAtom = (node: Node | null): node is Node => Boolean(node &&
  ["image", "video", "audio", "attachment", "horizontalRule"].includes(node.type.name));

function planReplaceStep(sim: SimState, step: ReplaceStep, beforeDoc: Node, nextDoc: Node): RichOp[] {
  const ops: RichOp[] = [];
  if (sim.body.root.length === 0) {
    const pId = newBlockId();
    const fId: FlowId = `flow:${pId}`;
    const boot: RichOp = { kind: "bootstrap", category: sim.body.category, flowId: fId, blockId: pId, type: "paragraph", attrs: attributes(nextDoc.firstChild?.attrs ?? { textAlign: null }) };
    sim.apply(boot);
    ops.push(boot);
  }

  const proj = sim.project();
  if (!step.slice.openStart && !step.slice.openEnd) {
    const old = proj.blocks.find(block => block.pmPos === step.from && block.pmEnd === step.to &&
      sim.body.blocks[block.id].kind === "atom");
    const inserted = step.slice.content.childCount === 1 ? step.slice.content.firstChild : null;
    if (old && step.slice.size === 0) {
      const op: RichOp = { kind: "removeAtom", id: old.id };
      sim.apply(op);
      return [...ops, op];
    }
    if (old && isCompatibleAtom(inserted) && inserted.type.name === sim.body.blocks[old.id].type) {
      const prior = sim.body.blocks[old.id].attrs;
      const patch = attributes(Object.fromEntries(Object.entries(inserted.attrs).filter(([key, value]) => value !== prior[key])));
      const op: RichOp = { kind: "setAttrs", blockId: old.id, patch };
      sim.apply(op);
      return [...ops, op];
    }
    if (step.from === step.to && isCompatibleAtom(inserted)) {
      const op: RichOp = { kind: "insertAtom", id: newBlockId(), type: inserted.type.name,
        attrs: attributes(inserted.attrs), ...slotGap(proj, step.from) };
      sim.apply(op);
      return [...ops, op];
    }
    if (step.from === step.to && step.from === beforeDoc.content.size &&
        inserted?.type.name === "paragraph" && !inserted.content.size) {
      const gap = slotGap(proj, step.from);
      if (gap.left && gap.parent === null) {
        const blockId = newBlockId();
        const op: RichOp = { kind: "insertAfterSlot", parentId: null, afterSlot: gap.left, rightSlot: null,
          flowId: `flow:${blockId}`, blockId, blockType: "paragraph", blockAttrs: attributes(inserted.attrs) };
        sim.apply(op);
        return [...ops, op];
      }
    }
  }
  if (step.slice.size === 0 && step.from < step.to) {
    const target = proj.blocks.find(block => block.flowId &&
      (step.from === block.pmPos || step.from === block.pmPos + 1));
    if (target?.flowId && target.streamFrom !== undefined && target.streamTo !== undefined) {
      const flow = proj.flowById.get(target.flowId)!;
      const successor = flow.blockIds[flow.blockIds.indexOf(target.id) + 1];
      const next = successor && proj.blockById.get(successor);
      if (next && (step.to === next.pmPos || step.to === next.pmPos + 1)) {
        const op: RichOp = { kind: "deleteParagraph", flowId: target.flowId, blockId: target.id,
          from: target.streamFrom - 1, to: target.streamTo };
        const candidate = sim.clone();
        candidate.apply(op);
        if (candidate.project().doc.eq(nextDoc)) {
          sim.apply(op);
          return [...ops, op];
        }
      }
    }
  }

  // Check if this is an end-of-block Enter split creating a trailing sibling listItem/taskItem/paragraph (outside same-flow paragraph split)
  if (step.from === step.to && step.slice.openStart >= 1 && step.slice.openEnd >= 1) {
    const cands = toFlowOffsetCandidates(proj, step.from);
    if (cands.length === 1) {
      const { flowId, offset } = cands[0];
      const flowContent = sim.flows.get(flowId)!;
      const fSpan = proj.flowById.get(flowId)!;
      const bId = fSpan.blockIds[fSpan.blockIds.length - 1];
      const bSpan = proj.blockById.get(bId)!;
      const blockRec = sim.body.blocks[bId];

      // Check splitListItem at end of item (step.from === bSpan.pmEnd - 1, openStart === 2, openEnd === 2)
      if (bSpan.parentId && step.from === bSpan.pmEnd - 1 && step.slice.openStart === 2 && step.slice.openEnd === 2 && step.slice.content.childCount === 2) {
        const outerItem = sim.body.blocks[bSpan.parentId];
        if ((outerItem?.type === "listItem" || outerItem?.type === "taskItem") && step.slice.content.child(1).type.name === outerItem.type) {
          const itemParent = sim.parentOfSlot.get("block:" + bSpan.parentId) ?? null;
          const siblings = itemParent === null ? sim.body.root : (sim.body.blocks[itemParent] as Extract<BlockRecord, { kind: "container" }>).children;
          const afterSlot: Placement = { kind: "block", id: bSpan.parentId };
          const idx = siblings.findIndex(s => sameSlot(s, afterSlot));
          const rightSlot = siblings[idx + 1] ?? null;
          const newItemId = newBlockId();
          const newPId = newBlockId();
          const newFlowId: FlowId = `flow:${newPId}`;
          const newItemNode = step.slice.content.child(1);
          const newPNode = newItemNode.firstChild!;
          const op: RichOp = {
            kind: "insertAfterSlot",
            parentId: itemParent,
            afterSlot,
            rightSlot,
            wrapperId: newItemId,
            wrapperType: outerItem.type,
            wrapperAttrs: attributes(newItemNode.attrs),
            flowId: newFlowId,
            blockId: newPId,
            blockType: "paragraph",
            blockAttrs: attributes(newPNode.attrs),
          };
          sim.apply(op);
          ops.push(op);
          return ops;
        }
      }

      // Check Enter at end of heading/codeBlock creating a new trailing paragraph flow
      if ((blockRec.type === "heading" || blockRec.type === "codeBlock") && step.from === bSpan.pmEnd - 1 && step.slice.openStart === 1 && step.slice.openEnd === 1 && step.slice.content.childCount === 2) {
        const nextP = step.slice.content.child(1);
        if (nextP.type.name === "paragraph" && !nextP.content.size) {
          const pId = bSpan.parentId;
          const siblings = pId === null ? sim.body.root : (sim.body.blocks[pId] as Extract<BlockRecord, { kind: "container" }>).children;
          const afterSlot = bSpan.slot;
          const idx = siblings.findIndex(s => sameSlot(s, afterSlot));
          const newPId = newBlockId();
          const op: RichOp = {
            kind: "insertAfterSlot",
            parentId: pId,
            afterSlot,
            rightSlot: siblings[idx + 1] ?? null,
            flowId: `flow:${newPId}`,
            blockId: newPId,
            blockType: "paragraph",
            blockAttrs: attributes(nextP.attrs),
          };
          sim.apply(op);
          ops.push(op);
          return ops;
        }
      }
      void offset; void flowContent;
    }
  }

  // Reject cross-flow or structural edits: resolve both step.from and step.to within ONE flow.
  const fromCands = toFlowOffsetCandidates(proj, step.from);
  const toCands = toFlowOffsetCandidates(proj, step.to);
  const sharedFlows = [...new Set(fromCands.map(c => c.flowId))].filter(fid => toCands.some(t => t.flowId === fid));
  if (sharedFlows.length !== 1) {
    throw new Error("Cross-flow edit or deletion is unsupported");
  }
  const flowId = sharedFlows[0];
  const fSpan = proj.flowById.get(flowId)!;
  const beforeContent = sim.flows.get(flowId)!;
  const shift = nextDoc.content.size - beforeDoc.content.size;
  const afterInfo = readFlowContentFromPM(fSpan, nextDoc, shift);

  // Check if all resulting nodes in this flow are valid for its flow type
  const firstType = sim.body.blocks[fSpan.blockIds[0]].type;
  if (firstType === "codeBlock") {
    if (afterInfo.nodes.length !== 1 || afterInfo.nodes[0].type.name !== firstType) {
      throw new Error("Cross-flow split or node change is unsupported for " + firstType);
    }
  } else {
    for (const n of afterInfo.nodes) {
      if (n.type.name !== "paragraph" && n.type.name !== "heading") throw new Error("Cross-flow structural block insertion is unsupported");
    }
  }

  // Case A: Exact single-boundary split within the same flow (step.from === step.to, inserted 1 paragraph break)
  const validPairs: { from: number; to: number }[] = [];
  for (const f of fromCands.filter(c => c.flowId === flowId)) {
    for (const t of toCands.filter(c => c.flowId === flowId)) {
      if (t.offset >= f.offset) validPairs.push({ from: f.offset, to: t.offset });
    }
  }

  // Compute exact after-flow tokens & marks matching ProseMirror afterDoc
  const blockCountDelta = afterInfo.nodes.length - fSpan.blockIds.length;

  // Simple same-flow paragraph split (delta === +1, no character deletion/insertion)
  if (blockCountDelta === 1 && step.from === step.to && validPairs.length === 1) {
    const splitAt = validPairs[0].from;
    const insertedNode = afterInfo.nodes[step.slice.content.childCount > 1 ? fSpan.blockIds.findIndex(id => proj.blockById.get(id)!.pmEnd > step.from) + 1 : 0];
    const rightId = newBlockId();
    const attrs = attributes(insertedNode?.attrs ?? { textAlign: null });
    const candidateOp: RichOp = { kind: "splitParagraph", flowId, offset: splitAt, rightId, attrs };
    const clone = sim.clone();
    clone.apply(candidateOp);
    if (clone.project().doc.eq(nextDoc)) {
      sim.apply(candidateOp);
      ops.push(candidateOp);
      return ops;
    }
  }

  // Simple same-flow join (delta === -1, deleting only the paragraphBoundary embed)
  if (blockCountDelta === -1 && step.slice.size === 0 && validPairs.length === 1) {
    const boundaryAt = validPairs[0].from;
    const tok = beforeContent.tokens[boundaryAt];
    if (validPairs[0].to === boundaryAt + 1 && typeof tok === "object" && "next" in tok) {
      const bIdx = fSpan.blockIds.indexOf(tok.next);
      if (bIdx > 0) {
        const leftId = fSpan.blockIds[bIdx - 1];
        const joinOp: RichOp = { kind: "joinParagraph", flowId, boundaryIndex: boundaryAt, leftId, rightId: tok.next };
        sim.apply(joinOp);
        ops.push(joinOp);
        return ops;
      }
    }
  }

  // General single-flow inline replacement (typing, deleting text, hardBreak, multi-line paste, deleting inner paragraph)
  // Identify matching prefix & suffix across valid (from, to) candidates
  if (!validPairs.length) throw new Error("Replacement bounds outside single flow");

  // Flatten afterInfo.nodes using new/surviving BlockIds matched via prefix/suffix around candidate (from, to)
  const matches: RichOp[] = [];
  for (const { from, to } of validPairs) {
    // Reconstruct afterTokens using new BlockIds for added boundaries inside the replaced segment
    const allowNewline = firstType === "codeBlock";
    const segments = afterInfo.nodes.map(n => readInlineBlock(n, allowNewline));

    // Count how many paragraphBoundaries stay in unchanged prefix (< from) and unchanged suffix (> to)
    let prefixBounds = 0;
    for (let i = 0; i < from; i++) {
      const tk = beforeContent.tokens[i];
      if (typeof tk === "object" && "next" in tk) prefixBounds++;
    }
    const suffixBoundIds: BlockId[] = [];
    for (let i = to; i < beforeContent.tokens.length; i++) {
      const tk = beforeContent.tokens[i];
      if (typeof tk === "object" && "next" in tk) suffixBoundIds.push(tk.next);
    }

    const totalAfterBounds = segments.length - 1;
    if (totalAfterBounds < prefixBounds + suffixBoundIds.length) continue;

    // Boundary IDs: prefix keeps existing [1..prefixBounds], suffix keeps last suffixBoundIds, middle gets newBlockId()s
    const midCount = totalAfterBounds - prefixBounds - suffixBoundIds.length;
    const prefixIds = fSpan.blockIds.slice(1, 1 + prefixBounds);
    const midIds = Array.from({ length: midCount }, () => newBlockId());
    const boundIds = [...prefixIds, ...midIds, ...suffixBoundIds];

    const afterTokens: FlowToken[] = [];
    const afterMarks: RichMarks[] = [];
    for (let s = 0; s < segments.length; s++) {
      if (s > 0) {
        afterTokens.push({ boundary: "paragraph", next: boundIds[s - 1] });
        afterMarks.push({});
      }
      afterTokens.push(...segments[s].tokens);
      afterMarks.push(...segments[s].marks);
    }

    const end = afterTokens.length - (beforeContent.tokens.length - to);
    if (end < from || end > afterTokens.length) continue;

    const prefixMatch = inlineEqual(
      beforeContent.tokens.slice(0, from), beforeContent.marks.slice(0, from),
      afterTokens.slice(0, from), afterMarks.slice(0, from),
    );
    const suffixMatch = inlineEqual(
      beforeContent.tokens.slice(to), beforeContent.marks.slice(to),
      afterTokens.slice(end), afterMarks.slice(end),
    );
    if (!prefixMatch || !suffixMatch) continue;

    // Retire any old paragraph BlockIds removed in [from..to)
    const retiredParagraphs: { id: BlockId; survivorId: BlockId }[] = [];
    const newParagraphs: { id: BlockId; attrs: Attributes }[] = [];
    for (let i = from; i < to; i++) {
      const tk = beforeContent.tokens[i];
      if (typeof tk === "object" && "next" in tk) {
        const survivingLeft = fSpan.blockIds[Math.max(0, prefixBounds)];
        retiredParagraphs.push({ id: tk.next, survivorId: survivingLeft });
      }
    }
    for (let m = 0; m < midIds.length; m++) {
      const nodeIdx = prefixBounds + 1 + m;
      newParagraphs.push({ id: midIds[m], attrs: attributes(afterInfo.nodes[nodeIdx].attrs) });
    }

    matches.push({
      kind: "editInline",
      flowId,
      from,
      to,
      tokens: afterTokens.slice(from, end),
      marks: afterMarks.slice(from, end),
      ...(newParagraphs.length ? { newParagraphs } : {}),
      ...(retiredParagraphs.length ? { retiredParagraphs } : {}),
    });
  }

  if (matches.length !== 1) {
    throw new Error("The replacement does not identify one stable text range");
  }
  sim.apply(matches[0]);
  ops.push(matches[0]);
  return ops;
}

function planReplaceAroundStep(sim: SimState, step: ReplaceAroundStep, beforeDoc: Node, nextDoc: Node): RichOp[] {
  const ops: RichOp[] = [];
  if (sim.body.root.length === 0) {
    const pId = newBlockId();
    const fId: FlowId = `flow:${pId}`;
    const boot: RichOp = { kind: "bootstrap", category: sim.body.category, flowId: fId, blockId: pId, type: "paragraph", attrs: attributes(beforeDoc.firstChild?.attrs ?? { textAlign: null }) };
    sim.apply(boot);
    ops.push(boot);
  }

  const proj = sim.project();
  if (step.gapFrom === step.from && step.gapTo === step.to && step.slice.content.childCount === 1 &&
      step.slice.content.firstChild?.type.name === "blockquote") {
    const start = slotGap(proj, step.from);
    const end = slotGap(proj, step.to);
    const selected = completeSlots(proj, start.parent).filter(slot => slot.start >= step.from && slot.end <= step.to);
    if (start.parent !== end.parent || !selected.length) throw new Error("Quote must wrap whole sibling placements");
    const op: RichOp = { kind: "wrapQuote", id: newBlockId(), slots: selected.map(slot => slot.slot),
      parent: start.parent, left: start.left, right: end.right };
    sim.apply(op);
    return [...ops, op];
  }
  if (step.gapFrom === step.from + 1 && step.gapTo === step.to - 1 && !step.slice.size) {
    const quote = proj.blocks.find(block => block.pmPos === step.from && block.pmEnd === step.to &&
      sim.body.blocks[block.id].type === "blockquote");
    if (quote) {
      const op: RichOp = { kind: "liftQuote", id: quote.id, parent: quote.parentId,
        left: slotGap(proj, step.from).left, right: slotGap(proj, step.to).right };
      sim.apply(op);
      return [...ops, op];
    }
  }

  // Case 1: setNodeMarkup / attribute or type change (gapFrom === from + 1, gapTo === to - 1, insert === 1)
  if (step.gapFrom === step.from + 1 && step.gapTo === step.to - 1 && step.insert === 1 && step.slice.content.childCount === 1) {
    const bSpan = proj.blocks.find(b => b.pmPos === step.from);
    if (!bSpan) throw new Error("Updated block not found in projection");
    const targetNode = step.slice.content.firstChild!;
    const blockRec = sim.body.blocks[bSpan.id];
    const targetAttrs = attributes(targetNode.attrs);

    if (targetNode.type.name === blockRec.type) {
      const op: RichOp = { kind: "setAttrs", blockId: bSpan.id, patch: targetAttrs };
      sim.apply(op);
      ops.push(op);
      return ops;
    }

    // Compatible list container toggle (bulletList <-> orderedList)
    if ((blockRec.type === "bulletList" || blockRec.type === "orderedList") && (targetNode.type.name === "bulletList" || targetNode.type.name === "orderedList")) {
      const op: RichOp = { kind: "setBlockType", blockId: bSpan.id, type: targetNode.type.name, attrs: targetAttrs };
      sim.apply(op);
      ops.push(op);
      return ops;
    }

    // Paragraph <-> Heading / CodeBlock inside a flow
    if (bSpan.flowId) {
      const fSpan = proj.flowById.get(bSpan.flowId)!;
      if (fSpan.blockIds.length === 1 ||
          [blockRec.type, targetNode.type.name].every(type => type === "paragraph" || type === "heading")) {
        const op: RichOp = { kind: "setBlockType", blockId: bSpan.id, type: targetNode.type.name, attrs: targetAttrs };
        sim.apply(op);
        ops.push(op);
        return ops;
      }
      // If toggling an empty trailing paragraph at the end of a multi-paragraph flow, isolate it into its own flow without copying text.
      const idx = fSpan.blockIds.indexOf(bSpan.id);
      if (idx === fSpan.blockIds.length - 1 && bSpan.streamFrom === bSpan.streamTo) {
        const boundaryIndex = bSpan.streamFrom! - 1;
        const newFlowId: FlowId = `flow:${bSpan.id}`;
        const op: RichOp = {
          kind: "splitBlockToFlow",
          sourceFlowId: bSpan.flowId,
          boundaryIndex,
          blockId: bSpan.id,
          newFlowId,
          newType: targetNode.type.name,
          newAttrs: targetAttrs,
          afterSlot: bSpan.slot,
          parentId: fSpan.parentId,
        };
        sim.apply(op);
        ops.push(op);
        return ops;
      }
      throw new Error("Cross-flow block conversion of non-empty text in a shared flow is unsupported");
    }
    throw new Error("Unsupported node type conversion");
  }

  // Case 2: wrapInList (gapFrom === from, gapTo === to) wrapping whole slot(s) into a new list
  if (step.gapFrom === step.from && step.gapTo === step.to && step.slice.content.childCount === 1) {
    const outerNode = step.slice.content.firstChild!;
    const listType = outerNode.type.name;
    if ((listType === "bulletList" || listType === "orderedList" || listType === "taskList") && outerNode.childCount === 1) {
      const itemNode = outerNode.firstChild!;
      // Wrapped range must align exactly with complete slots inside a parent
      const matchedSlot = proj.blocks.find(b => b.pmPos === step.from && b.pmEnd === step.to && (!b.flowId || proj.flowById.get(b.flowId)!.pmFrom === step.from && proj.flowById.get(b.flowId)!.pmEnd === step.to));
      if (matchedSlot) {
        const slot = matchedSlot.slot;
        const parentId = matchedSlot.parentId;
        const siblings = parentId === null ? sim.body.root : (sim.body.blocks[parentId] as Extract<BlockRecord, { kind: "container" }>).children;
        const idx = siblings.findIndex(s => sameSlot(s, slot));
        const op: RichOp = {
          kind: "wrapInList",
          slots: [slot],
          parentId,
          left: siblings[idx - 1] ?? null,
          right: siblings[idx + 1] ?? null,
          listId: newBlockId(),
          listType,
          listAttrs: attributes(outerNode.attrs),
          itemId: newBlockId(),
          itemType: itemNode.type.name as "listItem" | "taskItem",
          itemAttrs: attributes(itemNode.attrs),
        };
        sim.apply(op);
        ops.push(op);
        return ops;
      }
      throw new Error("Wrapping a partial shared flow into a list is unsupported");
    }
  }

  // Case 3: sinkListItem (moving item inside prevSiblingItem's nested list) OR lift inside nested list
  // Identify which listItem/taskItem matches [step.gapFrom .. step.gapTo] (either full node pmPos..pmEnd or inner children pmPos+1..pmEnd-1)
  const movingItem = proj.blocks.find(b =>
    (sim.body.blocks[b.id]?.type === "listItem" || sim.body.blocks[b.id]?.type === "taskItem") &&
    ((b.pmPos === step.gapFrom && b.pmEnd === step.gapTo) || (b.pmPos + 1 === step.gapFrom && b.pmEnd - 1 === step.gapTo))
  );
  if (movingItem && movingItem.parentId) {
    const oldListId = movingItem.parentId;
    const oldListParent = sim.parentOfSlot.get("block:" + oldListId) ?? null;
    const oldSiblings = (sim.body.blocks[oldListId] as Extract<BlockRecord, { kind: "container" }>).children;
    const movingIdx = oldSiblings.findIndex(s => s.kind === "block" && s.id === movingItem.id);

    // Check if nextDoc placed movingItem inside preceding sibling's nested list (SINK)
    if (movingIdx > 0 && step.from < step.gapFrom) {
      const prevSlot = oldSiblings[movingIdx - 1];
      if (prevSlot.kind === "block") {
        const prevItem = sim.body.blocks[prevSlot.id] as Extract<BlockRecord, { kind: "container" }>;
        const lastChildOfPrev = prevItem.children[prevItem.children.length - 1];
        const expectedListType = sim.body.blocks[oldListId].type;
        if (lastChildOfPrev?.kind === "block" && sim.body.blocks[lastChildOfPrev.id].type === expectedListType) {
          const targetList = sim.body.blocks[lastChildOfPrev.id] as Extract<BlockRecord, { kind: "container" }>;
          const moveOp: RichOp = {
            kind: "moveSlot",
            slot: movingItem.slot,
            from: oldListId,
            to: lastChildOfPrev.id,
            left: targetList.children[targetList.children.length - 1] ?? null,
            right: null,
          };
          const clone = sim.clone();
          clone.apply(moveOp);
          if (clone.project().doc.eq(nextDoc)) {
            sim.apply(moveOp);
            ops.push(moveOp);
            return ops;
          }
        }
        // Else sink creating new nested list inside prevSlot.id
        const newListId = newBlockId();
        const moveOp: RichOp = {
          kind: "moveSlot",
          slot: movingItem.slot,
          from: oldListId,
          to: newListId,
          left: null,
          right: null,
          createContainer: {
            id: newListId,
            type: expectedListType,
            attrs: attributes(sim.body.blocks[oldListId].attrs),
            parent: prevSlot.id,
            left: lastChildOfPrev ?? null,
            right: null,
          },
        };
        const clone = sim.clone();
        clone.apply(moveOp);
        if (clone.project().doc.eq(nextDoc)) {
          sim.apply(moveOp);
          ops.push(moveOp);
          return ops;
        }
      }
    }

    // Check if lifting a nested item up to grandparent list (LIFT inside outerList)
    if (oldListParent !== null && (sim.body.blocks[oldListParent]?.type === "listItem" || sim.body.blocks[oldListParent]?.type === "taskItem")) {
      const grandListId = sim.parentOfSlot.get("block:" + oldListParent) ?? null;
      if (grandListId !== null) {
        const grandChildren = (sim.body.blocks[grandListId] as Extract<BlockRecord, { kind: "container" }>).children;
        const outerIdx = grandChildren.findIndex(s => s.kind === "block" && s.id === oldListParent);
        const moveOp: RichOp = {
          kind: "moveSlot",
          slot: movingItem.slot,
          from: oldListId,
          to: grandListId,
          left: grandChildren[outerIdx],
          right: grandChildren[outerIdx + 1] ?? null,
          ...(oldSiblings.length === 1 ? { retireContainers: [oldListId] } : {}),
        };
        const clone = sim.clone();
        clone.apply(moveOp);
        if (clone.project().doc.eq(nextDoc)) {
          sim.apply(moveOp);
          ops.push(moveOp);
          return ops;
        }
      }
    }
  }

  // Case 4: lift top-level listItem / taskItem out to its list's parent container (doc or blockquote)
  for (const itemSpan of proj.blocks) {
    const rec = sim.body.blocks[itemSpan.id];
    if (!rec || (rec.type !== "listItem" && rec.type !== "taskItem")) continue;
    if (step.gapFrom === itemSpan.pmPos + 1 && step.gapTo === itemSpan.pmEnd - 1 && itemSpan.parentId) {
      const listId = itemSpan.parentId;
      const listParent = sim.parentOfSlot.get("block:" + listId) ?? null;
      const listRec = sim.body.blocks[listId] as Extract<BlockRecord, { kind: "container" }>;
      const itemIdx = listRec.children.findIndex(s => s.kind === "block" && s.id === itemSpan.id);
      const trailing = itemIdx > 0 && itemIdx < listRec.children.length - 1 ? listRec.children.slice(itemIdx + 1) : [];
      const op: RichOp = {
        kind: "outdentToParent",
        itemId: itemSpan.id,
        listId,
        listParent,
        ...(trailing.length ? {
          trailingWrap: {
            listId: newBlockId(),
            listType: listRec.type as "bulletList" | "orderedList" | "taskList",
            listAttrs: attributes(listRec.attrs),
            slots: trailing,
          },
        } : {}),
      };
      const clone = sim.clone();
      clone.apply(op);
      if (clone.project().doc.eq(nextDoc)) {
        sim.apply(op);
        ops.push(op);
        return ops;
      }
    }
  }

  throw new Error("Unsupported structural ReplaceAroundStep");
}

function planSingleStep(sim: SimState, step: Step, beforeDoc: Node, nextDoc: Node): RichOp[] {
  if (step instanceof ReplaceStep) return planReplaceStep(sim, step, beforeDoc, nextDoc);
  if (step instanceof ReplaceAroundStep) return planReplaceAroundStep(sim, step, beforeDoc, nextDoc);
  if (step instanceof AttrStep) {
    const proj = sim.project();
    const bSpan = proj.blocks.find(b => b.pmPos === step.pos);
    if (!bSpan) throw new Error("AttrStep target block not found");
    const node = nextDoc.nodeAt(step.pos);
    if (!node) throw new Error("AttrStep target node missing");
    checkedLegacyDocument({ type: "doc", content: [{ type: node.type.name, attrs: node.attrs, ...(node.isTextblock ? {} : node.type.name === "taskItem" || node.type.name === "listItem" ? { content: [{ type: "paragraph" }] } : node.type.name === "taskList" ? { content: [{ type: "taskItem", content: [{ type: "paragraph" }] }] } : node.type.name === "bulletList" || node.type.name === "orderedList" ? { content: [{ type: "listItem", content: [{ type: "paragraph" }] }] } : {}) }] as JSONContent[] }).check();
    const op: RichOp = { kind: "setAttrs", blockId: bSpan.id, patch: attributes({ [step.attr]: step.value }) };
    sim.apply(op);
    return [op];
  }
  if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
    const proj = sim.project();
    const { name, value } = readPMMark(step.mark);
    const ops: RichOp[] = [];
    for (const block of proj.blocks) {
      const start = Math.max(block.pmPos + 1, step.from);
      const end = Math.min(block.pmEnd - 1, step.to);
      if (!block.flowId || block.streamFrom === undefined || start >= end ||
          !beforeDoc.nodeAt(block.pmPos)?.type.allowsMarkType(step.mark.type)) continue;
      const offset = block.streamFrom - block.pmPos - 1;
      const op: RichOp = { kind: "mark", flowId: block.flowId, from: offset + start, to: offset + end,
        name, value: step instanceof AddMarkStep ? value : null };
      sim.apply(op);
      ops.push(op);
    }
    return ops;
  }
  throw new Error("Unsupported ProseMirror step: " + step.constructor.name);
}

export function planRichTransactions(model: RichBodyDoc, transactions: readonly Transaction[]): RichPlan {
  const mat = model.state;
  const ops: RichOp[] = [];
  const sim = new SimState(mat, transactions.find(tr => tr.docChanged)?.before.type.schema ?? legacyRichSchema);

  for (const tr of transactions) {
    if (!tr.docChanged) continue;
    const expectedBefore = sim.project().doc;
    if (!expectedBefore.eq(tr.before)) {
      throw new Error("The editor projection is stale");
    }
    const [cut, insert] = tr.steps;
    if (tr.steps.length === 2 && cut instanceof ReplaceStep && !cut.slice.size &&
        insert instanceof ReplaceStep && insert.from === insert.to && !insert.slice.openStart &&
        !insert.slice.openEnd && insert.slice.content.childCount === 1) {
      const node = tr.before.nodeAt(cut.from);
      const span = sim.project().blocks.find(block => block.pmPos === cut.from && block.pmEnd === cut.to);
      if (span && isCompatibleAtom(node) && node.eq(insert.slice.content.firstChild!)) {
        const detached = sim.clone();
        detached.apply({ kind: "removeAtom", id: span.id });
        const gap = slotGap(detached.project(), insert.from);
        const move: RichOp = { kind: "moveSlot", slot: span.slot, from: span.parentId, to: gap.parent,
          left: gap.left, right: gap.right };
        sim.apply(move);
        if (!sim.project().doc.eq(tr.doc)) throw new Error("Media move changes unrelated content");
        ops.push(move);
        continue;
      }
    }
    for (const [i, step] of tr.steps.entries()) {
      const stepBefore = tr.docs[i];
      const stepAfter = tr.docs[i + 1] ?? tr.doc;
      const emitted = planSingleStep(sim, step, stepBefore, stepAfter);
      ops.push(...emitted);
      const projected = sim.project().doc;
      if (!projected.eq(stepAfter)) {
        throw new Error("Projected CRDT state diverged from ProseMirror transaction");
      }
    }
  }
  return { ops, revision: model.revision, expected: sim.project().doc };
}

export function sameEdgePosOrder(a: string, b: string): boolean {
  return betweenKeys(a, b) > a && betweenKeys(a, b) < b;
}
