import type { JSONContent } from "@tiptap/core";
import type { Mark, Node } from "@tiptap/pm/model";
import * as Y from "yjs";
import { validateAtom } from "../sc04/crdt-model";
import { attributes as jsonAttributes, checkedLegacyBlock, checkedLegacyDocument, legacyRichSchema } from "../sc04/legacy-schema";

type Cut = Y.RelativePosition;
export type Slice = { source: string; start: Cut | null; end: Cut | null };
export type Atom = { id: string; type: "image" | "video" | "audio" | "attachment" | "horizontalRule"; attrs?: JSONContent["attrs"] };
export type TextBlock = { id: string; type: "paragraph" | "heading" | "codeBlock"; attrs?: JSONContent["attrs"]; slices: Slice[] };
export type Container = { id: string; type: "blockquote" | "bulletList" | "orderedList" | "listItem" | "taskList" | "taskItem"; attrs?: JSONContent["attrs"]; children: Block[] };
export type Block = TextBlock | Container | Atom;
export type Point = { source: string; cut: Cut };
export type Operation =
  | { kind: "split"; id: string; right: string; slice: number; at: Point; type?: TextBlock["type"]; attrs?: JSONContent["attrs"] }
  | { kind: "splitItem"; id: string; right: string; before: string; attrs?: JSONContent["attrs"] }
  | { kind: "join"; siblings: string[]; acrossContainers?: true; mask: string[]; edges?: { left: Point; right: Point };
      insertion?: { first: Slice[]; left: Slice[]; right: Slice[]; text: Slice } }
  | { kind: "inline"; at: Point; input: Slice; mask: string[] }
  | { kind: "wrap"; siblings: string[]; id: string; type: "blockquote" | "bulletList" | "orderedList" | "taskList"; attrs?: JSONContent["attrs"]; itemIds?: string[] }
  | { kind: "lift"; container: string; siblings: string[]; suffix: string; suffixAttrs?: JSONContent["attrs"] }
  | { kind: "insertAtom"; before?: string; after?: string; atom: Atom }
  | { kind: "insertBlock"; before?: string; after?: string; block: TextBlock }
  | { kind: "move"; id: string; before?: string; after?: string }
  | { kind: "convert"; id: string; type: "paragraph" | "heading" | "bulletList" | "orderedList"; attrs?: JSONContent["attrs"] }
  | { kind: "attrs"; id: string; patch: NonNullable<JSONContent["attrs"]> }
  | { kind: "mark"; name: string; attrs: JSONContent["attrs"] | null; ranges: Slice[] }
  | { kind: "mask"; items: string[] }
  | { kind: "remove"; id: string }
  | { kind: "restore"; root: Block[] };
type Entry = { clock: number; client: number; id: string; operations: Operation[] };
type Draft = { root: Block[]; mask: Set<string>; used: Set<string>; removed: Block[]; marks: Extract<Operation, {kind: "mark"}>[] };
type Layout = Draft & { rejected: (Entry & { reason: string })[] };
type Evaluation = {
  layout: Layout; document: Node; entries: Entry[]; sources: Set<string>; allocations: Set<string>; inline: InlineCache;
};
type Token = { id: string; text: string; lineBreak: boolean; marks: NonNullable<JSONContent["marks"]>; source: string; index: number };
type SourceRun = { start: number; end: number; text?: string; marks: NonNullable<JSONContent["marks"]> };
type InlineCache = Map<string, { key: string; content: JSONContent[]; checked?: { signature: string; node: Node } }>;
export type Input = { text: string; marks?: JSONContent["marks"] } | { hardBreak: true; marks?: JSONContent["marks"] };
type InputSource = { id: string; content: Input[] };
export type SliceChange =
  | { kind: "layout"; operations: Operation[]; sources?: InputSource | InputSource[] }
  | { kind: "insert"; at: Point; text: string; marks: NonNullable<JSONContent["marks"]> };
export type RecordChange = (change: SliceChange, model: AnchoredSlices) => void;
export type ProjectedCheckpoint = {
  readonly byteLength: number; readonly bytes: Uint8Array;
  open(target: Y.Doc, recordChange?: RecordChange, disposable?: boolean): AnchoredSlices;
};
export type BlockSpan = { id: string; block: Block; from: number; to: number; parent: string | null };
type Window = { id: string; index: number; slice: Slice; start: number; end: number; offset: number; length: number; visible?: Token[] };

const namespace = "sc04d:isolated-layout";
const sourceKey = "sc04d:isolated-sources";
const operationKey = "sc04d:isolated-operations";
const allocationsKey = "sc04d:isolated-allocations";
const inlineOriginsKey = "sc04d:inline-origins";
const printId = (id: { client: number; clock: number }) => id.client + ":" + id.clock;

function find(blocks: Block[], id: string): { siblings: Block[]; index: number; block: Block } | undefined {
  for (const [index, block] of blocks.entries()) {
    if (block.id === id) return { siblings: blocks, index, block };
    if ("children" in block) {
      const nested = find(block.children, id);
      if (nested) return nested;
    }
  }
}

function identifiers(blocks: Block[]): string[] {
  return blocks.flatMap(block => "children" in block ? [block.id, ...identifiers(block.children)] : [block.id]);
}

function locate(draft: Draft, id: string) {
  const found = find(draft.root, id);
  if (!found) throw new Error("Placement is absent or retired");
  return found;
}

function siblingsAt(draft: Draft, ids: string[]) {
  if (!ids.length) throw new Error("Expected a nonempty block range");
  const { siblings, index } = locate(draft, ids[0]);
  if (ids.some((id, offset) => siblings[index + offset]?.id !== id)) throw new Error("Block range changed");
  return { siblings, index, selected: siblings.slice(index, index + ids.length) };
}

function textRange(draft: Draft, ids: string[], acrossContainers?: true): TextBlock[] {
  let selected: Block[];
  if (acrossContainers) {
    const leaves = (blocks: Block[]): Block[] => blocks.flatMap(block => "children" in block ? leaves(block.children) : [block]);
    const ordered = leaves(draft.root);
    const start = ordered.findIndex(block => block.id === ids[0]);
    if (start < 0 || ids.some((id, index) => ordered[start + index]?.id !== id)) throw new Error("Leaf range changed");
    selected = ordered.slice(start, start + ids.length);
  } else selected = siblingsAt(draft, ids).selected;
  if (!selected.length || !selected.every((block): block is TextBlock => "slices" in block)) {
    throw new Error("Join requires a contiguous range of text placements");
  }
  return selected;
}

function reserve(draft: Draft, ids: string[]) {
  for (const id of ids) {
    if (!id || draft.used.has(id)) throw new Error("Block identity has already been allocated");
    draft.used.add(id);
  }
}

function locateGap(draft: Draft, op: { before?: string; after?: string }) {
  if (Boolean(op.before) === Boolean(op.after)) throw new Error("Expected one anchored placement neighbor");
  const { siblings, index } = locate(draft, (op.before ?? op.after)!);
  return { siblings, index: index + (op.after ? 1 : 0) };
}

function sameSlices(expected: Slice[], current: Slice[]) {
  return expected.length === current.length && expected.every((slice, index) => {
    const other = current[index];
    return slice.source === other.source && Y.compareRelativePositions(slice.start, other.start) &&
      Y.compareRelativePositions(slice.end, other.end);
  });
}

function replacePlacedBlock(blocks: Block[], target: TextBlock, next: TextBlock): Block[] {
  const at = blocks.indexOf(target);
  if (at >= 0) {
    const updated = blocks.slice();
    updated[at] = next;
    return updated;
  }
  for (const [index, block] of blocks.entries()) {
    if (!("children" in block)) continue;
    const children = replacePlacedBlock(block.children, target, next);
    if (children === block.children) continue;
    const updated = blocks.slice();
    updated[index] = { ...block, children };
    return updated;
  }
  return blocks;
}

function applyLayout(draft: Draft, op: Operation, locateAnchor: (blocks: Block[], point: Point) =>
  { block: TextBlock; slice: number; at: Point } | undefined) {
  switch (op.kind) {
    case "split": {
      const { siblings, index, block } = locate(draft, op.id);
      if (!("slices" in block) || block.slices[op.slice]?.source !== op.at.source) throw new Error("Split source changed");
      reserve(draft, [op.right]);
      const slice = block.slices[op.slice];
      const right: TextBlock = { id: op.right, type: op.type ?? "paragraph", attrs: op.attrs,
        slices: [{ ...slice, start: op.at.cut }, ...block.slices.slice(op.slice + 1)] };
      block.slices = [...block.slices.slice(0, op.slice), { ...slice, end: op.at.cut }];
      siblings.splice(index + 1, 0, right);
      return;
    }
    case "inline": {
      const target = locateAnchor(draft.root, op.at);
      if (!target) throw new Error("Insertion source changed");
      const { block, slice: index, at } = target;
      const slice = block.slices[index];
      const slices = block.slices.slice();
      slices.splice(index, 1, { ...slice, end: at.cut }, op.input, { ...slice, start: at.cut });
      draft.root = replacePlacedBlock(draft.root, block, { ...block, slices });
      if (op.mask.length) draft.mask = new Set([...draft.mask, ...op.mask]);
      return;
    }
    case "join": {
      const selected = textRange(draft, op.siblings, op.acrossContainers);
      // The command journal can reorder object keys during serialization.
      if (op.insertion && !sameSlices(op.insertion.first, selected[0].slices)) {
        throw new Error("Replacement source changed");
      }
      const slices = op.insertion
        ? [...op.insertion.left, op.insertion.text, ...op.insertion.right, ...selected.slice(1).flatMap(block => block.slices)]
        : selected.flatMap(block => block.slices);
      for (const id of op.mask) draft.mask.add(id);
      const first = locate(draft, selected[0].id);
      first.siblings[first.index] = { ...selected[0], slices };
      if (op.acrossContainers) {
        const consumed = new Set(op.siblings.slice(1));
        const strip = (blocks: Block[]): Block[] => blocks.flatMap<Block>(block => {
          if (consumed.has(block.id)) return [];
          if (!("children" in block)) return [block];
          const children = strip(block.children);
          // Blank wrappers created by the splice retire along with their
          // consumed leaves. The original leaf sources now belong to first.
          return children.length ? [{ ...block, children }] : [];
        });
        draft.root = strip(draft.root);
      } else first.siblings.splice(first.index + 1, selected.length - 1);
      return;
    }
    case "splitItem": {
      const { siblings, index, block } = locate(draft, op.id);
      if (block.type !== "listItem" && block.type !== "taskItem") throw new Error("Split requires a list item");
      const start = block.children.findIndex(child => child.id === op.before);
      if (start <= 0) throw new Error("List item split boundary changed");
      reserve(draft, [op.right]);
      siblings.splice(index + 1, 0, { ...block, id: op.right, attrs: op.attrs, children: block.children.splice(start) });
      return;
    }
    case "wrap": {
      const { siblings, index, selected } = siblingsAt(draft, op.siblings);
      const items = op.itemIds ?? [];
      reserve(draft, [op.id, ...items]);
      if (op.type !== "blockquote" && items.length !== 1 && items.length !== selected.length) throw new Error("Invalid list item allocation");
      const itemType = op.type === "taskList" ? "taskItem" : "listItem";
      const children: Block[] = op.type === "blockquote" ? selected : items.length === 1
        ? [{ id: items[0], type: itemType, children: selected }]
        : selected.map((block, i) => ({ id: items[i], type: itemType, children: [block] }));
      siblings.splice(index, selected.length, { id: op.id, type: op.type, attrs: op.attrs, children });
      return;
    }
    case "lift": {
      const { siblings, index, block } = locate(draft, op.container);
      if (!("children" in block) || !["blockquote", "bulletList", "orderedList", "taskList"].includes(block.type)) {
        throw new Error("Lift requires a quote or list");
      }
      const range = siblingsAt(draft, op.siblings);
      if (range.siblings !== block.children) throw new Error("Lift source moved");
      const prefix = block.children.slice(0, range.index), suffix = block.children.slice(range.index + range.selected.length);
      const replacement: Block[] = [];
      if (prefix.length) replacement.push({ ...block, children: prefix });
      replacement.push(...range.selected.flatMap(child => child.type === "listItem" || child.type === "taskItem" ? child.children : [child]));
      if (suffix.length) {
        if (prefix.length) reserve(draft, [op.suffix]);
        const attrs = op.suffixAttrs ?? (block.type === "orderedList"
          ? { ...block.attrs, start: (Number(block.attrs?.start) || 1) + range.index + range.selected.length }
          : block.attrs);
        replacement.push({ ...block, attrs, id: prefix.length ? op.suffix : block.id, children: suffix });
      }
      siblings.splice(index, 1, ...replacement);
      return;
    }
    case "insertAtom":
    case "insertBlock": {
      const { siblings, index } = locateGap(draft, op);
      const item = op.kind === "insertAtom" ? op.atom : op.block;
      if (op.kind === "insertAtom") validateAtom(op.atom.type, op.atom.attrs ?? {});
      reserve(draft, [item.id]);
      siblings.splice(index, 0, structuredClone(item));
      return;
    }
    case "move": {
      const neighbor = (op.before ?? op.after)!;
      const source = locate(draft, op.id), target = locate(draft, neighbor);
      if (source.block === target.block || ("children" in source.block && find(source.block.children, neighbor))) {
        throw new Error("Move cannot target its own subtree");
      }
      source.siblings.splice(source.index, 1);
      const gap = locateGap(draft, op);
      gap.siblings.splice(gap.index, 0, source.block);
      return;
    }
    case "convert": {
      const { siblings, index, block } = locate(draft, op.id);
      if ("slices" in block && (op.type === "paragraph" || op.type === "heading")) {
        siblings[index] = { ...block, type: op.type, attrs: op.attrs };
      } else if ((block.type === "bulletList" || block.type === "orderedList") &&
          (op.type === "bulletList" || op.type === "orderedList")) {
        siblings[index] = { ...block, type: op.type, attrs: op.attrs };
      } else throw new Error("Unsupported structural conversion");
      return;
    }
    case "remove": {
      const { siblings, index, block } = locate(draft, op.id);
      draft.removed.push(block);
      siblings.splice(index, 1);
      return;
    }
    case "restore": {
      reserve(draft, identifiers(op.root));
      draft.removed.push(...draft.root);
      draft.root = structuredClone(op.root);
      return;
    }
    case "attrs": {
      const { block } = locate(draft, op.id);
      const attrs = { ...block.attrs, ...op.patch };
      if (!("slices" in block) && !("children" in block)) {
        if (attrs.src !== block.attrs?.src) throw new Error("Media references are immutable");
        validateAtom(block.type, attrs);
      }
      block.attrs = attrs;
      return;
    }
    case "mark": draft.marks.push(op);
      return;
    case "mask": for (const item of op.items) draft.mask.add(item);
  }
}

/**
 * Storage and replay for the synthetic command editor. Generation checkpoints
 * retain source items and tombstones referenced by saved relative positions.
 */
export class AnchoredSlices {
  private readonly operations: Y.Map<Entry>;
  private readonly sources: Y.Map<Y.XmlText>;
  private readonly history: Y.UndoManager;
  private readonly origin = Symbol("SC-04D fixture");
  private readonly sourceTokens = new Map<string, Token[]>();
  private readonly sourceRuns = new Map<string, SourceRun[]>();
  private readonly sourceIds = new WeakMap<Y.XmlText, string>();
  private current?: Evaluation;
  private prefix?: Evaluation;
  private evaluatedBatch?: Y.Transaction;
  private currentIndex?: {
    spans: BlockSpan[];
    text: BlockSpan[];
    byId: Map<string, BlockSpan>;
    windows: Map<string, Window[]>;
    bySource: Map<string, Window[]>;
  };
  readonly timings = { projections: 0, projectionMs: 0, lookups: 0, lookupMs: 0 };
  private readonly invalidate = () => { this.current = undefined; this.currentIndex = undefined; };
  private invalidateSource(id: string) {
    this.sourceTokens.delete(id);
    this.sourceRuns.delete(id);
  }
  private readonly changed = (tr: Y.Transaction) => {
    if (tr === this.evaluatedBatch) {
      // This isolated replica evaluated the post-write layout and updated
      // its source caches inside the same transaction.
      this.evaluatedBatch = undefined;
      return;
    }
    const origins = this.doc.getMap<Point>(inlineOriginsKey);
    const allocations = this.doc.getMap<string>(allocationsKey);
    for (const [type, keys] of tr.changed) {
      if (Object.is(type, this.sources)) {
        for (const key of keys) if (key !== null) this.invalidateSource(key);
      } else if (type instanceof Y.XmlText) {
        const id = this.sourceIds.get(type);
        if (id !== undefined) this.invalidateSource(id);
      }
      // Old layouts only remain valid when their sources, allocations and
      // anchor fallbacks cannot change. evaluate also checks operation order.
      const prefix = this.prefix;
      if (prefix && !Object.is(type, this.operations)) {
        const known = Object.is(type, this.sources) || Object.is(type, origins) ? prefix.sources
          : Object.is(type, allocations) ? prefix.allocations : undefined;
        if (!known || [...keys].some(key => key === null || known.has(key))) this.prefix = undefined;
      }
    }
    if (tr.changed.size) this.invalidate();
  };
  private allocate: () => string = () => crypto.randomUUID();
  private grouping = false;

  static seed(doc: Y.Doc, root: Block[], content: Record<string, string>) {
    const layout = doc.getMap(namespace);
    const sources = doc.getMap<Y.XmlText>(sourceKey);
    if (layout.size || sources.size || doc.getMap(operationKey).size ||
        doc.getMap(allocationsKey).size ||
        doc.getXmlFragment("default").length || doc.getMap("sc04:format").size) {
      throw new Error("Anchored slices require an empty isolated fixture");
    }
    const seed = new Y.Doc();
    const staging = new AnchoredSlices(seed);
    try {
      seed.transact(() => {
        for (const [id, value] of Object.entries(content)) {
          const source = new Y.XmlText();
          seed.getMap<Y.XmlText>(sourceKey).set(id, source);
          source.insert(0, value);
        }
        seed.getMap(namespace).set("root", structuredClone(root));
      });
      staging.layout();
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed));
    } finally {
      staging.destroy();
      seed.destroy();
    }
  }

  constructor(readonly doc: Y.Doc, private readonly recordChange?: RecordChange, private readonly disposable = false) {
    doc.gc = false;
    this.operations = doc.getMap(operationKey);
    this.sources = doc.getMap(sourceKey);
    this.history = new Y.UndoManager(this.operations, {
      trackedOrigins: new Set([this.origin]), captureTimeout: 0,
    });
    doc.on("afterTransaction", this.changed);
  }

  static hasFormat(doc: Y.Doc) { return doc.getMap(namespace).has("root"); }

  // The workspace may supply the exact bytes it just verified and applied.
  captureCheckpoint(bytes: Uint8Array = Y.encodeStateAsUpdate(this.doc)): ProjectedCheckpoint {
    const projection = this.evaluate();
    return { byteLength: bytes.length, get bytes() { return bytes.slice(); }, open(target, recordChange, disposable) {
      if (target.share.size || target.store.clients.size) throw new Error("A projected checkpoint requires an empty replica");
      Y.applyUpdate(target, bytes);
      const model = new AnchoredSlices(target, recordChange, disposable);
      model.current = model.prefix = { ...projection, entries: model.orderedOperations() };
      return model;
    } };
  }

  reuseProjection(source: AnchoredSlices) {
    if (this.doc !== source.doc) throw new Error("The projection belongs to another replica");
    const projection = source.evaluate();
    if (this.current !== projection) this.currentIndex = undefined;
    this.current = this.prefix = projection;
  }

  batch<T>(allocate: () => string, run: () => T) {
    const previous = this.allocate;
    this.allocate = allocate;
    this.grouping = true;
    this.history.stopCapturing();
    try {
      return this.doc.transact(tr => {
        const result = run();
        if (this.disposable && this.current && tr.origin === this.origin) this.evaluatedBatch = tr;
        return result;
      }, this.origin);
    }
    finally { this.allocate = previous; this.grouping = false; }
  }

  private source(id: string) {
    const source = this.sources.get(id);
    if (!source) throw new Error("Referenced source is absent");
    this.sourceIds.set(source, id);
    return source;
  }

  private absolute(id: string, cut: Cut) {
    const match = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(cut), this.doc, false);
    if (!match || match.type !== this.source(id)) throw new Error("Slice anchor does not resolve to its source");
    return match.index;
  }

  private bounds(slice: Slice) {
    const source = this.source(slice.source);
    const start = slice.start ? this.absolute(slice.source, slice.start) : 0;
    const end = slice.end ? this.absolute(slice.source, slice.end) : source.length;
    if (start > end) throw new Error("Reversed slice interval");
    return { start, end };
  }

  private runs(id: string): SourceRun[] {
    const cached = this.sourceRuns.get(id);
    if (cached) return cached;
    let start = 0;
    const delta: { insert: string | { kind?: unknown; marks?: unknown }; attributes?: Record<string, unknown> }[] =
      this.source(id).toDelta();
    const result = delta.map(({ insert, attributes }): SourceRun => {
      const marks = Object.entries(attributes ?? {}).map(([type, attrs]) => {
        if (!attrs || typeof attrs !== "object" || Array.isArray(attrs)) throw new Error("Invalid source mark attributes");
        return { type, attrs: jsonAttributes(attrs) };
      });
      if (typeof insert !== "string" && (!insert || insert.kind !== "hardBreak")) throw new Error("Unsupported source token");
      if (typeof insert !== "string" && insert.marks !== undefined) {
        if (!Array.isArray(insert.marks)) throw new Error("Invalid break marks");
        for (const mark of insert.marks) marks.push(legacyRichSchema.markFromJSON(mark).toJSON());
      }
      const end = start + (typeof insert === "string" ? insert.length : 1);
      const run = { start, end, text: typeof insert === "string" ? insert : undefined, marks };
      start = end;
      return run;
    });
    this.sourceRuns.set(id, result);
    return result;
  }

  private splitsScalar(id: string, at: number) {
    const run = this.runs(id).find(run => run.start <= at && at < run.end);
    return !!run?.text && /[\uDC00-\uDFFF]/.test(run.text[at - run.start]);
  }

  private indexedTokens(id: string): Token[] {
    const cached = this.sourceTokens.get(id);
    if (cached) return cached;
    const source = this.source(id);
    // Yjs stores contiguous UTF-16 items in linked runs. Read that chain
    // once instead of scanning it from the start for each character.
    const identities: string[] = [];
    for (let item = source._start; item; item = item.right) {
      if (item.deleted || !item.countable) continue;
      for (let offset = 0; offset < item.length; offset++) {
        identities.push(printId({ client: item.id.client, clock: item.id.clock + offset }));
      }
    }
    const result: Token[] = [];
    let index = 0;
    for (const { text, marks } of this.runs(id)) {
      if (text === undefined) {
        result.push({ id: identities[index], text: "", marks, source: id, index: index++, lineBreak: true });
        continue;
      }
      for (const character of text.split("")) {
        result.push({ id: identities[index], text: character, marks, source: id, index: index++, lineBreak: false });
      }
    }
    if (index !== identities.length) throw new Error("Yjs source index is inconsistent");
    this.sourceTokens.set(id, result);
    return result;
  }

  private tokens(slice: Slice) {
    const { start, end } = this.bounds(slice);
    return this.indexedTokens(slice.source).slice(start, end);
  }

  private sourceMask(mask: Set<string>) {
    const clocksByClient = new Map<number, number[]>();
    for (const id of mask) {
      const separator = id.indexOf(":");
      const client = Number(id.slice(0, separator));
      const clock = Number(id.slice(separator + 1));
      if (separator < 1 || !Number.isSafeInteger(client) || !Number.isSafeInteger(clock)) continue;
      const clocks = clocksByClient.get(client) ?? [];
      clocks.push(clock);
      clocksByClient.set(client, clocks);
    }
    for (const clocks of clocksByClient.values()) clocks.sort((a, b) => a - b);
    const affected = new Map<string, boolean>();
    return (id: string) => {
      if (!clocksByClient.size) return false;
      const cached = affected.get(id);
      if (cached !== undefined) return cached;
      for (let item = this.source(id)._start; item; item = item.right) {
        if (item.deleted || !item.countable) continue;
        const clocks = clocksByClient.get(item.id.client);
        if (!clocks) continue;
        let start = 0, end = clocks.length;
        while (start < end) {
          const middle = (start + end) >>> 1;
          if (clocks[middle] < item.id.clock) start = middle + 1;
          else end = middle;
        }
        if (clocks[start] < item.id.clock + item.length) {
          affected.set(id, true);
          return true;
        }
      }
      affected.set(id, false);
      return false;
    };
  }

  private projection(blocks: Block[], mask: Set<string>, changes: Draft["marks"], cache: InlineCache = new Map()) {
    type Interval = { start: number; end: number };
    type Format = Interval & { change: Draft["marks"][number] };
    const placed = new Map<string, Interval[]>();
    const formats = new Map<string, Format[]>();
    const used = new Set<string>();
    for (const change of changes) for (const slice of change.ranges) {
      const source = formats.get(slice.source) ?? [];
      source.push({ ...this.bounds(slice), change });
      formats.set(slice.source, source);
    }
    const formatted = (marks: SourceRun["marks"], applicable: Format[]) => applicable.length
      ? applicable.reduce<readonly Mark[]>((set, { change }) => {
        const type = legacyRichSchema.marks[change.name];
        return change.attrs === null ? type.removeFromSet(set) : type.create(change.attrs).addToSet(set);
      }, marks.map(mark => legacyRichSchema.markFromJSON(mark))).map(mark => mark.toJSON())
      : marks;
    function append(content: JSONContent[], text: string, marks: SourceRun["marks"]) {
      const last = content.at(-1);
      if (last?.text && (last.marks === marks || JSON.stringify(last.marks) === JSON.stringify(marks))) last.text += text;
      else content.push({ type: "text", text, marks });
    }
    const maskKey = mask.size ? JSON.stringify([...mask]) : "";
    const maskedSource = this.sourceMask(mask);
    const convert = (block: Block): JSONContent => {
      const node: JSONContent = { type: block.type, ...(block.attrs ? { attrs: block.attrs } : {}) };
      if ("children" in block) node.content = block.children.map(convert);
      if ("slices" in block) {
        used.add(block.id);
        const slices = block.slices.flatMap(slice => {
          const { start, end } = this.bounds(slice);
          if (start === end) return [];
          if (this.splitsScalar(slice.source, start) || this.splitsScalar(slice.source, end)) {
            throw new Error("Cut splits a Unicode scalar");
          }
          const previous = placed.get(slice.source) ?? [];
          previous.push({ start, end });
          placed.set(slice.source, previous);
          return [{ source: slice.source, start, end,
            masked: maskedSource(slice.source),
            styles: (formats.get(slice.source) ?? []).filter(style => style.start < end && style.end > start) }];
        });
        const key = JSON.stringify(slices.map(({ source, start, end, masked, styles }) => [source, start, end,
          masked ? maskKey : "", styles.map(style => [style.start, style.end, style.change.name, style.change.attrs])]));
        const cached = cache.get(block.id);
        if (cached?.key === key) return { ...node, content: cached.content };
        node.content = [];
        for (const { source, start, end, masked, styles } of slices) {
          if (masked) {
            for (const token of this.indexedTokens(source).slice(start, end)) {
              if (mask.has(token.id)) continue;
              if (token.lineBreak) node.content.push({ type: "hardBreak", marks: token.marks });
              else append(node.content, token.text, formatted(token.marks, styles.filter(style => style.start <= token.index && token.index < style.end)));
            }
            continue;
          }
          for (const run of this.runs(source)) {
            const from = Math.max(start, run.start), to = Math.min(end, run.end);
            if (from >= to) continue;
            if (run.text === undefined) { node.content.push({ type: "hardBreak", marks: run.marks }); continue; }
            const active = styles.filter(style => style.start < to && style.end > from);
            if (!active.length) {
              append(node.content, run.text.slice(from - run.start, to - run.start), run.marks);
              continue;
            }
            const cuts = [...new Set([from, to, ...active.flatMap(style =>
              [Math.max(style.start, from), Math.min(style.end, to)])])].sort((a, b) => a - b);
            for (let i = 1; i < cuts.length; i++) {
              const a = cuts[i - 1], b = cuts[i];
              append(node.content, run.text.slice(a - run.start, b - run.start),
                formatted(run.marks, active.filter(style => style.start <= a && a < style.end)));
            }
          }
        }
        cache.set(block.id, { key, content: node.content });
      }
      return node;
    };
    const content = blocks.map(block => {
      const json = convert(block);
      const cached = "slices" in block ? cache.get(block.id) : undefined;
      if (!cached) return checkedLegacyBlock(json);
      const signature = JSON.stringify([block.type, block.attrs]);
      if (cached.checked?.signature === signature) return cached.checked.node;
      const node = checkedLegacyBlock(json);
      cache.set(block.id, { ...cached, checked: { signature, node } });
      return node;
    });
    for (const id of cache.keys()) if (!used.has(id)) cache.delete(id);
    for (const intervals of placed.values()) {
      intervals.sort((a, b) => a.start - b.start);
      for (let i = 1; i < intervals.length; i++) {
        if (intervals[i - 1].end > intervals[i].start) throw new Error("Source text is placed more than once");
      }
    }
    // Each child has passed the same schema validation. Recheck that the
    // current sequence of children is valid for the document root.
    return legacyRichSchema.topNodeType.createChecked(null, content);
  }

  private orderedOperations() {
    return [...this.operations.values()].sort((a, b) =>
      a.clock - b.clock || a.client - b.client || (a.id < b.id ? -1 : 1));
  }

  private evaluate(): Evaluation {
    if (this.current) return this.current;
    const begun = performance.now();
    const entries = this.orderedOperations();
    const cached = this.prefix;
    const prefix = cached && !cached.layout.rejected.length &&
      cached.entries.every((entry, index) => entry === entries[index]) ? cached : undefined;
    // The prefix is only reusable when its source data and order still match.
    const cache: InlineCache = new Map(prefix?.inline);
    let draft: Draft;
    let document: Node;
    if (prefix) {
      draft = prefix.layout;
      document = prefix.document;
    } else {
      const initial = this.doc.getMap(namespace).get("root") as Block[] | undefined;
      if (!initial) throw new Error("Missing isolated layout");
      const used = identifiers(initial);
      draft = { root: structuredClone(initial), mask: new Set(), used: new Set(used), removed: [], marks: [] };
      if (draft.used.size !== used.length) throw new Error("Duplicate initial block identity");
      document = this.projection(draft.root, draft.mask, draft.marks, cache);
    }
    const rejected: Layout["rejected"] = [];
    const allocations = this.doc.getMap<string>(allocationsKey);
    for (const entry of entries.slice(prefix?.entries.length ?? 0)) {
      const candidate = entry.operations.every(operation => operation.kind === "mark" || operation.kind === "inline")
        ? { ...draft, marks: entry.operations.some(operation => operation.kind === "mark") ? [...draft.marks] : draft.marks }
        : structuredClone(draft);
      try {
        for (const operation of entry.operations) {
          if (allocatedIds(operation).some(id => allocations.get(id) !== entry.id)) throw new Error("Block allocation conflicted");
          applyLayout(candidate, operation, (root, anchors) => this.inlineTarget(root, anchors));
        }
        document = this.projection(candidate.root, candidate.mask, candidate.marks, cache);
        draft = candidate;
      } catch (error) {
        rejected.push({ ...entry, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    this.timings.projections++;
    this.timings.projectionMs += performance.now() - begun;
    return this.current = this.prefix = { layout: { ...draft, rejected }, document, entries,
      sources: new Set(this.sources.keys()), allocations: new Set(allocations.keys()), inline: cache };
  }

  layout(): Layout {
    return this.evaluate().layout;
  }

  private inlineTarget(root: Block[], point: Point) {
    const locate = (blocks: Block[], at: Point, raw: number): { block: TextBlock; slice: number; at: Point } | undefined => {
      for (const block of blocks) {
        if ("children" in block) {
          const nested = locate(block.children, at, raw);
          if (nested) return nested;
        }
        if (!("slices" in block)) continue;
        const slice = block.slices.findIndex(range => {
          if (range.source !== at.source) return false;
          const { start, end } = this.bounds(range);
          return raw >= start && (raw < end || (raw === end && (!range.end || at.cut.assoc < 0)));
        });
        if (slice !== -1) return { block, slice, at };
      }
    };
    const origins = this.doc.getMap<Point>(inlineOriginsKey);
    const visited = new Set<string>();
    for (let anchor: Point | undefined = point; anchor && !visited.has(anchor.source); anchor = origins.get(anchor.source)) {
      visited.add(anchor.source);
      if (!this.sources.has(anchor.source)) return;
      const target = locate(root, anchor, this.absolute(anchor.source, anchor.cut));
      if (target) return target;
    }
  }

  hasInlineTarget(at: Point) {
    // A rejected predecessor never admitted its source. An undone
    // predecessor retains its source and the recorded surrounding anchor.
    return Boolean(this.inlineTarget(this.layout().root, at));
  }

  get document() {
    return this.evaluate().document;
  }

  index() {
    if (this.currentIndex) return this.currentIndex;
    const { layout: { root, mask }, document } = this.evaluate();
    const maskedSource = this.sourceMask(mask);
    const spans: BlockSpan[] = [], windows = new Map<string, Window[]>(), bySource = new Map<string, Window[]>();
    const walk = (blocks: Block[], node: Node, start: number, parent: string | null) => {
      let pos = start;
      for (const [i, block] of blocks.entries()) {
        const child = node.child(i);
        spans.push({ id: block.id, block, from: pos, to: pos + child.nodeSize, parent });
        if ("children" in block) walk(block.children, child, pos + 1, block.id);
        if ("slices" in block) {
          let offset = 0;
          windows.set(block.id, block.slices.map((slice, index) => {
            const bounds = this.bounds(slice);
            const visible = maskedSource(slice.source) ? this.tokens(slice).filter(token => !mask.has(token.id)) : undefined;
            const length = visible?.length ?? bounds.end - bounds.start;
            const window = { ...bounds, id: block.id, index, slice, offset, length, visible };
            offset += length;
            const source = bySource.get(slice.source) ?? [];
            source.push(window);
            bySource.set(slice.source, source);
            return window;
          }));
        }
        pos += child.nodeSize;
      }
    };
    walk(root, document, 0, null);
    for (const source of bySource.values()) source.sort((a, b) => a.start - b.start);
    return this.currentIndex = {
      spans, text: spans.filter(span => "slices" in span.block),
      byId: new Map(spans.map(span => [span.id, span])), windows, bySource,
    };
  }

  blockPoint(id: string, offset: number, assoc = 0): { at: Point; slice: number } {
    const windows = this.index().windows.get(id);
    if (!windows?.length) throw new Error("Text block source is missing");
    const last = windows.at(-1)!;
    if (!Number.isInteger(offset) || offset < 0 || offset > last.offset + last.length) {
      throw new Error("Invalid block offset");
    }
    const window = windows.find(range => offset < range.offset + range.length ||
      (assoc < 0 && offset === range.offset + range.length)) ?? last;
    const relative = offset - window.offset;
    const raw = !window.visible ? window.start + relative : assoc < 0 && relative > 0
      ? window.visible[relative - 1].index + 1 : window.visible[relative]?.index ?? window.end;
    return { at: this.sourcePoint(window.slice.source, raw, assoc), slice: window.index };
  }

  pointAt(position: number, assoc = 0): Point | null {
    const { text } = this.index();
    let start = 0, end = text.length;
    while (start < end) {
      const middle = (start + end) >>> 1;
      if (text[middle].to <= position) start = middle + 1;
      else end = middle;
    }
    const block = text[start];
    return block && position > block.from ? this.blockPoint(block.id, position - block.from - 1, assoc).at : null;
  }

  editorPosition(point: Point) {
    const pos = this.position(point);
    const span = pos && this.index().byId.get(pos.block);
    return span && pos ? span.from + 1 + pos.offset : null;
  }

  mark(from: number, to: number, name: string, attrs: JSONContent["attrs"] | null) {
    const ranges: Slice[] = [];
    for (const span of this.index().spans) {
      if (!("slices" in span.block)) continue;
      const first = Math.max(from, span.from + 1) - span.from - 1;
      const last = Math.min(to, span.to - 1) - span.from - 1;
      if (first >= last) continue;
      for (const window of this.index().windows.get(span.id) ?? []) {
        const from = Math.max(0, first - window.offset);
        const to = Math.min(window.length, last - window.offset);
        if (from >= to) continue;
        const selected = window.visible?.slice(from, to) ??
          this.indexedTokens(window.slice.source).slice(window.start + from, window.start + to);
        let start: Token | undefined, end: Token | undefined;
        const record = () => {
          if (!start || !end) return;
          ranges.push({ source: start.source, start: this.sourcePoint(start.source, start.index).cut,
            end: this.sourcePoint(end.source, end.index + 1).cut });
        };
        for (const token of selected) {
          if (token.lineBreak || (end && end.index + 1 !== token.index)) {
            record();
            start = end = undefined;
          }
          if (token.lineBreak) continue;
          start ??= token;
          end = token;
        }
        record();
      }
    }
    if (ranges.length) this.apply([{ kind: "mark", name, attrs, ranges }]);
  }

  recover(id: string) {
    const { removed, mask, marks } = this.layout();
    const entry = removed.find(block => block.id === id);
    if (!entry) return null;
    return this.projection([entry], mask, marks);
  }

  detachedDrafts() {
    const { root, removed } = this.layout();
    const placed = new Set<string>();
    function visit(block: Block) {
      if ("slices" in block) for (const slice of block.slices) placed.add(slice.source);
      if ("children" in block) for (const child of block.children) visit(child);
    }
    for (const block of [...root, ...removed]) visit(block);
    return [...this.sources].filter(([id]) => !placed.has(id))
      .map(([id, value]) => ({ id, text: value.toString() }));
  }

  hidSourceWithLaterText(previous: Iterable<string>) {
    const live = this.index().bySource;
    for (const id of previous) {
      if (live.has(id)) continue;
      const source = this.source(id);
      const initial = source._item?.id.client;
      for (let item = source._start; item; item = item.right) {
        if (!item.deleted && item.countable && item.id.client !== initial) return true;
      }
    }
    return false;
  }

  apply(operations: Operation[], newSources?: InputSource | InputSource[], expected?: Node) {
    if (!operations.length) throw new Error("Empty structural transaction");
    let clock = 0;
    for (const entry of this.operations.values()) clock = Math.max(clock, entry.clock);
    clock++;
    const entry: Entry = { clock, client: this.doc.clientID, id: this.allocate(), operations };
    const write = (target: AnchoredSlices) => {
      const allocations = target.doc.getMap<string>(allocationsKey);
      for (const id of operations.flatMap(allocatedIds)) {
        if (allocations.has(id)) throw new Error("Block identity is already allocated");
        allocations.set(id, entry.id);
      }
      for (const newSource of newSources ? [newSources].flat() : []) {
        if (target.sources.has(newSource.id)) throw new Error("Source identity is already allocated");
        const xml = new Y.XmlText();
        target.sources.set(newSource.id, xml);
        let at = 0;
        for (const piece of newSource.content) {
          if ("hardBreak" in piece) xml.insertEmbed(at++, { kind: "hardBreak", ...(piece.marks?.length ? { marks: piece.marks } : {}) });
          else {
            xml.insert(at, piece.text, Object.fromEntries((piece.marks ?? []).map(mark => [mark.type, mark.attrs ?? {}])));
            at += piece.text.length;
          }
        }
      }
      for (const operation of operations) {
        if (operation.kind === "inline") {
          target.doc.getMap<Point>(inlineOriginsKey).set(operation.input.source, operation.at);
        }
      }
      target.operations.set(entry.id, structuredClone(entry));
      target.invalidate();
    };
    const validate = (stage: AnchoredSlices) => {
      const rejection = stage.layout().rejected.find(rejected => rejected.id === entry.id);
      if (rejection) throw new Error("Structural candidate is invalid or stale: " + rejection.reason);
      if (expected && !stage.document.eq(expected)) throw new Error("Snapshot restore would change canonical content");
    };
    if (!this.disposable) {
      const detached = new Y.Doc({ gc: false });
      const stage = new AnchoredSlices(detached);
      try {
        Y.applyUpdate(detached, Y.encodeStateAsUpdate(this.doc));
        stage.prefix = { ...this.evaluate(), entries: stage.orderedOperations() };
        detached.transact(() => write(stage));
        validate(stage);
      } finally {
        stage.destroy();
        detached.destroy();
      }
    }
    // Newly authored replacement text stays available to delayed peers even
    // when its placement is undone. The command itself is locally undoable.
    if (!this.grouping) this.history.stopCapturing();
    this.recordChange?.({ kind: "layout", operations, sources: newSources }, this);
    this.doc.transact(() => write(this), this.origin);
    if (this.disposable) validate(this);
  }

  restoreContent(content: JSONContent, allocate: () => string) {
    const expected = checkedLegacyDocument(content);
    const sources: InputSource[] = [];
    function placement(node: Node): Block {
      const type = node.type.name;
      const id = allocate();
      const attrs = jsonAttributes(node.attrs);
      if (type === "paragraph" || type === "heading" || type === "codeBlock") {
        const source = allocate();
        const input: Input[] = [];
        node.forEach(child => {
          const marks = child.marks.map(mark => mark.toJSON());
          if (child.isText && child.text) input.push({ text: child.text, marks });
          else if (child.type.name === "hardBreak") input.push({ hardBreak: true, marks });
          else throw new Error("Unsupported snapshot inline content");
        });
        sources.push({ id: source, content: input });
        return { id, type, attrs, slices: [{ source, start: null, end: null }] };
      }
      if (type === "blockquote" || type === "bulletList" || type === "orderedList" ||
          type === "taskList" || type === "listItem" || type === "taskItem") {
        return { id, type, attrs, children: node.content.content.map(placement) };
      }
      if (type === "image" || type === "video" || type === "audio" || type === "attachment" || type === "horizontalRule") {
        validateAtom(type, attrs);
        return { id, type, attrs };
      }
      throw new Error("Unsupported snapshot block: " + type);
    }
    this.batch(allocate, () => this.apply([{ kind: "restore", root: expected.content.content.map(placement) }], sources, expected));
  }

  sourcePoint(source: string, index: number, assoc = 0): Point {
    const xml = this.source(source);
    if (!Number.isInteger(index) || index < 0 || index > xml.length) throw new Error("Invalid source offset");
    if (index > 0 && this.splitsScalar(source, index)) {
      throw new Error("Cut splits a Unicode scalar");
    }
    return { source, cut: Y.createRelativePositionFromTypeIndex(xml, index, assoc) };
  }

  insert(point: Point, value: string, marks: NonNullable<JSONContent["marks"]> = []) {
    const source = this.source(point.source);
    const index = this.absolute(point.source, point.cut);
    this.recordChange?.({ kind: "insert", at: point, text: value, marks }, this);
    this.history.addToScope(source);
    if (!this.grouping) this.history.stopCapturing();
    this.doc.transact(() => source.insert(index, value, Object.fromEntries(marks.map(mark => [mark.type, mark.attrs ?? {}]))), this.origin);
    this.invalidateSource(point.source);
    this.prefix = undefined;
    this.invalidate();
  }

  replace(ids: string[], from: number, to: number, value: string | Input[] = "", acrossContainers?: true, offline = false) {
    const layout = this.layout();
    const selected = textRange(layout, ids, acrossContainers);
    const rows = selected.map(block => block.slices.flatMap(slice => this.tokens(slice)).filter(token => !layout.mask.has(token.id)));
    const last = rows.at(-1)!;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 ||
        from > rows[0].length || to > last.length || (rows.length === 1 && from > to)) throw new Error("Invalid replacement range");
    if ([rows[0][from], last[to]].some(token => /[\uDC00-\uDFFF]/.test(token?.text ?? ""))) {
      throw new Error("Replacement splits a Unicode scalar");
    }
    const masked = rows.length === 1 ? rows[0].slice(from, to) :
      [...rows[0].slice(from), ...rows.slice(1, -1).flat(), ...last.slice(0, to)];
    const operation: Extract<Operation, { kind: "join" }> = { kind: "join", siblings: ids,
      ...(acrossContainers ? { acrossContainers } : {}), mask: masked.map(token => token.id) };
    const content = typeof value === "string" ? (value ? [{ text: value }] : []) : value;
    if (!content.length) {
      if (offline && !acrossContainers && ids.length === 2 && from === rows[0].length && to === 0) {
        operation.edges = { left: this.blockPoint(ids[0], from, -1).at, right: this.blockPoint(ids[1], to, 1).at };
      }
      this.apply([operation]);
      return;
    }
    const first = selected[0];
    const token = rows[0][from];
    const source = "input-" + this.allocate();
    if (offline && ids.length === 1) {
      // At the start of a split paragraph the right side owns the first
      // character. At interior seams, keep the insertion with its left text.
      const { at } = this.blockPoint(first.id, from, from === 0 ? 1 : -1);
      this.apply([{ kind: "inline", at, input: { source, start: null, end: null },
        mask: operation.mask }], { id: source, content });
      return;
    }
    let left = first.slices, right: Slice[] = [];
    if (token) {
      const slice = first.slices.findIndex(range => range.source === token.source &&
        this.tokens(range).some(item => item.id === token.id));
      const { cut } = this.sourcePoint(token.source, token.index);
      left = [...first.slices.slice(0, slice), { ...first.slices[slice], end: cut }];
      right = [{ ...first.slices[slice], start: cut }, ...first.slices.slice(slice + 1)];
    }
    operation.insertion = { first: first.slices, left, right, text: { source, start: null, end: null } };
    this.apply([operation], { id: source, content });
  }

  position(point: Point) {
    const begun = performance.now();
    try {
      const raw = this.absolute(point.source, point.cut);
      const ranges = this.index().bySource.get(point.source) ?? [];
      const window = ranges.find(range => raw >= range.start && (raw < range.end ||
        (raw === range.end && (!range.slice.end || point.cut.assoc < 0))));
      if (!window) return null;
      if (!window.visible) return { block: window.id, offset: window.offset + raw - window.start };
      let start = 0, end = window.visible.length;
      while (start < end) {
        const middle = (start + end) >>> 1;
        if (window.visible[middle].index < raw) start = middle + 1;
        else end = middle;
      }
      return { block: window.id, offset: window.offset + start };
    } finally {
      this.timings.lookups++;
      this.timings.lookupMs += performance.now() - begun;
    }
  }

  hasTextItem(id: string) {
    const [client, clock] = id.split(":").map(Number);
    const items = this.doc.store.clients.get(client);
    if (!items?.length || clock < 0 || clock >= items.at(-1)!.id.clock + items.at(-1)!.length) return false;
    const item = Y.getItem(this.doc.store, Y.createID(client, clock));
    return item.content instanceof Y.ContentString || item.content instanceof Y.ContentEmbed;
  }

  undo() { return Boolean(this.history.undo()); }
  redo() { return Boolean(this.history.redo()); }
  destroy() { this.doc.off("afterTransaction", this.changed); this.history.destroy(); }
}

function allocatedIds(op: Operation): string[] {
  if (op.kind === "split" || op.kind === "splitItem") return [op.right];
  if (op.kind === "wrap") return [op.id, ...op.itemIds ?? []];
  if (op.kind === "insertAtom") return [op.atom.id];
  if (op.kind === "insertBlock") return [op.block.id];
  if (op.kind === "restore") return identifiers(op.root);
  // Reserve the prospective suffix even if one side of the lift is empty.
  if (op.kind === "lift") return [op.suffix];
  return [];
}
