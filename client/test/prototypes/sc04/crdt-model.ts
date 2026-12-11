import * as Y from "yjs";
import type { Node } from "@tiptap/pm/model";
import { mediaWidth } from "../../../src/lib/resizableMediaView";
import { normalizeFontSize } from "../../../src/lib/fontSize";
import { attributes, legacyRichSchema, type Attributes, type JsonValue } from "./legacy-schema";
import { planPlacementMove, type MovePlacement } from "./placements";
import {
  newBlockId,
  projectRichBody,
  type BlockId,
  type BlockRecord,
  type CanonicalRichBody,
  type FlowId,
  type FlowUnit,
  type Placement,
  type RichCategory,
  type RichMark,
  type TextFlow,
} from "./rich-body";

export const SC04B_FORMAT = "coherence-rich-body/1";
export const RETIRED_PARENT = "__RETIRED__" as const;
const RECOVERED_ID_PREFIX = "new:recovered:" as const;
const CREATED_FLOWS = Symbol("created flows");
export const RICH_MARK_NAMES = ["bold", "italic", "code", "strike", "underline", "fontSize"] as const;
export type RichMarkName = typeof RICH_MARK_NAMES[number];
export type RichMarkValue = true | number;
export type RichMarks = Partial<Record<RichMarkName, RichMarkValue>>;

export const paragraphToken = Object.freeze({ boundary: "paragraph" } as const);
export const softBreakToken = Object.freeze({ boundary: "soft" } as const);
export type FlowToken = string | { boundary: "paragraph"; next: BlockId } | typeof softBreakToken;

export type StreamCursor = {
  flowId: FlowId;
  anchor: Y.RelativePosition;
  head: Y.RelativePosition;
};
export type StreamSelection = Pick<StreamCursor, "anchor" | "head">;
type ResolvedPoint = { flowId: FlowId; offset: number };

export type EdgeOp = {
  slot: Placement;
  parent: BlockId | null | typeof RETIRED_PARENT;
  pos: string;
  fallbackParent?: BlockId | null;
  basis?: string;
  lamport: number;
  client: number;
  seq: number;
};

type FlowAnnotation = {
  flowId: FlowId;
  author?: number;
  name: RichMarkName;
  value: RichMarkValue | null;
  replaces: string[];
  start: Y.RelativePosition;
  end: Y.RelativePosition;
};
type RedoAnchors = { flowId: FlowId; start: Y.RelativePosition; end: Y.RelativePosition };
type BlockDefinition = { kind: "container" | "inline" | "atom"; type: string; attrs: Attributes };
type ContainerOrigin = { definition: BlockDefinition; edge: EdgeOp };
type RetiredContainer = { parent: BlockId | null; definition: BlockDefinition };
type FlowBirth = { client: number; from: number; to: number; edge?: EdgeOp };
export type RichPlan = { ops: RichOp[]; revision: { doc: Y.Doc; snapshot: Y.Snapshot }; expected: Node };
type ParagraphDeletion = {
  flowId: FlowId;
  blockId: BlockId;
  successorId: BlockId;
  start: Y.RelativePosition;
  end: Y.RelativePosition;
};

export type MaterializedFlow = {
  id: FlowId;
  xml: Y.XmlText;
  tokens: FlowToken[];
  marks: RichMarks[];
  rawOffsets: number[];
  rawStart: number;
  blockIds: BlockId[];
  /** Stream offset range [from, to] for each block in `blockIds`. */
  blockRanges: { id: BlockId; from: number; to: number }[];
};

export type MaterializedDoc = {
  category: RichCategory;
  body: CanonicalRichBody;
  flows: Map<FlowId, MaterializedFlow>;
  flowOfBlock: Map<BlockId, FlowId>;
  parentOfSlot: Map<string, BlockId | null>;
  posOfSlot: Map<string, string>;
  revisionOfSlot: Map<string, string>;
  childrenOfParent: Map<BlockId | null, Placement[]>;
};

export type RichOp =
  | { kind: "insertAtom"; id: BlockId; type: string; attrs: Attributes; parent: BlockId | null; left: Placement | null; right: Placement | null }
  | { kind: "removeAtom"; id: BlockId }
  | { kind: "wrapQuote"; id: BlockId; slots: Placement[]; parent: BlockId | null; left: Placement | null; right: Placement | null }
  | { kind: "liftQuote"; id: BlockId; parent: BlockId | null; left: Placement | null; right: Placement | null }
  | { kind: "bootstrap"; category: RichCategory; flowId: FlowId; blockId: BlockId; type: string; attrs: Attributes }
  | { kind: "editInline"; flowId: FlowId; from: number; to: number; tokens: (string | typeof softBreakToken | { boundary: "paragraph"; next: BlockId })[]; marks: RichMarks[]; newParagraphs?: { id: BlockId; attrs: Attributes }[]; retiredParagraphs?: { id: BlockId; survivorId: BlockId }[] }
  | { kind: "mark"; flowId: FlowId; from: number; to: number; name: RichMarkName; value: RichMarkValue | null }
  | { kind: "splitParagraph"; flowId: FlowId; offset: number; rightId: BlockId; attrs: Attributes }
  | { kind: "joinParagraph"; flowId: FlowId; boundaryIndex: number; leftId: BlockId; rightId: BlockId }
  | { kind: "deleteParagraph"; flowId: FlowId; blockId: BlockId; from: number; to: number }
  | { kind: "setAttrs"; blockId: BlockId; patch: Attributes }
  | { kind: "setBlockType"; blockId: BlockId; type: string; attrs: Attributes }
  | { kind: "splitBlockToFlow"; sourceFlowId: FlowId; boundaryIndex: number; blockId: BlockId; newFlowId: FlowId; newType: string; newAttrs: Attributes; afterSlot: Placement; parentId: BlockId | null }
  | { kind: "wrapInList"; slots: Placement[]; parentId: BlockId | null; left: Placement | null; right: Placement | null; listId: BlockId; listType: "bulletList" | "orderedList" | "taskList"; listAttrs: Attributes; itemId: BlockId; itemType: "listItem" | "taskItem"; itemAttrs: Attributes }
  | { kind: "insertAfterSlot"; parentId: BlockId | null; afterSlot: Placement; rightSlot: Placement | null; wrapperId?: BlockId; wrapperType?: string; wrapperAttrs?: Attributes; flowId: FlowId; blockId: BlockId; blockType: string; blockAttrs: Attributes }
  | { kind: "moveSlot"; slot: Placement; from: BlockId | null; to: BlockId | null; left: Placement | null; right: Placement | null; createContainer?: { id: BlockId; type: string; attrs: Attributes; parent: BlockId | null; left: Placement | null; right: Placement | null }; retireContainers?: BlockId[] }
  | { kind: "outdentToParent"; itemId: BlockId; listId: BlockId; listParent: BlockId | null; trailingWrap?: { listId: BlockId; listType: "bulletList" | "orderedList" | "taskList"; listAttrs: Attributes; slots: Placement[] } };

// Base-62 alphabet ordered in ASCII code order: 0-9 < A-Z < a-z.
const ALPHA = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export function betweenKeys(a: string, b: string): string {
  const pad = Math.max(a.length, b.length) + 1;
  let result = "";
  for (let i = 0; i < pad + 8; i++) {
    const ca = i < a.length ? ALPHA.indexOf(a[i]) : 0;
    const cb = i < b.length ? ALPHA.indexOf(b[i]) : ALPHA.length;
    if (ca < 0 || cb < 0) throw new Error("Invalid fractional key");
    if (cb - ca > 1) {
      const mid = (ca + cb) >> 1;
      return result + ALPHA[mid];
    }
    if (ca === cb) {
      result += ALPHA[ca];
      continue;
    }
    // ca + 1 === cb: descend using a as lower bound and empty upper tail.
    result += ALPHA[ca];
    for (let j = i + 1; ; j++) {
      const subA = j < a.length ? ALPHA.indexOf(a[j]) : 0;
      if (ALPHA.length - subA > 1) {
        return result + ALPHA[(subA + ALPHA.length) >> 1];
      }
      result += ALPHA[subA];
    }
  }
  return result + "V";
}

export function slotKey(slot: Placement): string {
  return slot.kind + ":" + slot.id;
}

export function sameSlot(a: Placement | null, b: Placement | null): boolean {
  return a === null || b === null ? a === b : a.kind === b.kind && a.id === b.id;
}

export function sameRichMarks(a: RichMarks, b: RichMarks): boolean {
  return RICH_MARK_NAMES.every(name => (a[name] ?? null) === (b[name] ?? null));
}

export function validateMarkValue(name: RichMarkName, rawAttrs: Attributes | undefined): RichMarkValue {
  if (name === "fontSize") {
    const size = normalizeFontSize(rawAttrs?.size);
    if (size === null) throw new Error("Unsupported fontSize value");
    return size;
  }
  return true;
}

export function validateAtom(type: string, attrs: Attributes) {
  if (type === "horizontalRule") return;
  if (!["image", "video", "audio", "attachment"].includes(type) ||
      typeof attrs.src !== "string" ||
      !/^\/api\/media\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(attrs.src)) {
    throw new Error("Media requires an existing application asset reference");
  }
  if (Object.hasOwn(attrs, "width") && attrs.width !== null && mediaWidth(attrs.width) !== attrs.width) {
    throw new Error("Invalid media display width");
  }
  if (typeof attrs.name !== "string" || typeof attrs.alt !== "string" ||
      typeof attrs.size !== "number" || !Number.isSafeInteger(attrs.size) || attrs.size < 0) {
    throw new Error("Invalid media metadata");
  }
}

const edgeOpKey = (op: EdgeOp) =>
  `${String(op.lamport).padStart(12, "0")}:${String(op.client).padStart(12, "0")}:${String(op.seq).padStart(6, "0")}`;

function compareEdgeOps(a: EdgeOp, b: EdgeOp): number {
  return a.lamport - b.lamport || a.client - b.client || a.seq - b.seq;
}

function seedForCategory(category: RichCategory): Uint8Array {
  const doc = new Y.Doc();
  try {
    // Reserved deterministic clientID outside 32-bit random IDs, matching SC-03.
    doc.clientID = 2 ** 32 + (category === "note" ? 405 : 404);
    const fmt = doc.getMap("sc04:format");
    fmt.set("version", SC04B_FORMAT);
    fmt.set("category", category);
    doc.getMap("sc04:blocks");
    doc.getMap("sc04:flows");
    doc.getMap("sc04:edges");
    doc.getMap("sc04:marks");
    doc.getMap("sc04:retired");
    // A fixture starts with one shared, non-undoable flow. Otherwise undoing the
    // first keystroke can also delete the wrapper holding a peer's later text.
    const blockId: BlockId = `new:sc04b-seed-${category}`;
    const flowId: FlowId = `flow:${blockId}`;
    const seed = new RichBodyDoc(doc, category);
    try {
      seed.apply([{ kind: "bootstrap", category, flowId, blockId, type: "paragraph", attrs: {} }]);
    } finally { seed.destroy(); }
    return Y.encodeStateAsUpdate(doc);
  } finally { doc.destroy(); }
}

const seeds = new Map<RichCategory, Uint8Array>();

export function initializeRichBody(doc: Y.Doc, category: RichCategory = "doc"): void {
  const fmt = doc.getMap("sc04:format");
  const version = fmt.get("version");
  if (version !== undefined) {
    if (version !== SC04B_FORMAT) throw new Error("Unsupported SC-04B document version");
    const existingCat = fmt.get("category");
    if (existingCat !== category) throw new Error("Document category mismatch: " + String(existingCat));
    return;
  }
  const hasLegacy = doc.getXmlFragment("default").length > 0;
  const hasExperimental = [
    "sc04:blocks", "sc04:edges", "sc04:flows", "sc04:marks", "sc04:retired",
    "sc04:container-origins", "sc04:retired-containers", "sc04:flow-births",
    "sc04:paragraph-deletions", "sc04:redo-anchors", "sc04:atom-births", "sc04:atom-removals",
  ].some(name => doc.getMap(name).size > 0);
  if (hasLegacy || hasExperimental) {
    throw new Error("The experimental editor refuses an existing document body");
  }
  const update = seeds.get(category) ?? seedForCategory(category);
  seeds.set(category, update);
  Y.applyUpdate(doc, update, "sc04b-fixture-seed");
}

function isValidChildType(parentType: string | null, childType: string): boolean {
  if (parentType === null || parentType === "blockquote") {
    return childType !== "listItem" && childType !== "taskItem";
  }
  if (parentType === "bulletList" || parentType === "orderedList") return childType === "listItem";
  if (parentType === "taskList") return childType === "taskItem";
  if (parentType === "listItem" || parentType === "taskItem") {
    return childType !== "listItem" && childType !== "taskItem";
  }
  return false;
}

function readFlowXmlMap(doc: Y.Doc): Map<FlowId, Y.XmlText> {
  const result = new Map<FlowId, Y.XmlText>();
  const fragment = doc.getXmlFragment("default");
  for (const child of fragment.toArray()) {
    if (!(child instanceof Y.XmlElement) || child.nodeName !== "sc04-flow") {
      throw new Error("Unsupported child inside default fragment");
    }
    const id = child.getAttribute("id") as FlowId | undefined;
    const inner = child.toArray();
    if (!id || inner.length !== 1 || !(inner[0] instanceof Y.XmlText)) {
      throw new Error("Malformed SC-04B flow wrapper element");
    }
    if (!result.has(id)) result.set(id, inner[0]);
  }
  return result;
}

function readFlowTokens(xml: Y.XmlText): FlowToken[] {
  const tokens: FlowToken[] = [];
  for (const { insert, attributes: attrs } of xml.toDelta()) {
    if (attrs && Object.keys(attrs).length) throw new Error("Unsupported Yjs text attributes");
    if (typeof insert === "string") {
      for (let i = 0; i < insert.length; i++) tokens.push(insert[i]);
    } else if (insert && typeof insert === "object") {
      if (insert.boundary === "soft" && Object.keys(insert).length === 1) {
        tokens.push(softBreakToken);
      } else if (insert.boundary === "paragraph" && typeof insert.next === "string" && Object.keys(insert).length === 2) {
        tokens.push({ boundary: "paragraph", next: insert.next as BlockId });
      } else {
        throw new Error("Unsupported experimental flow embed");
      }
    } else {
      throw new Error("Unsupported Yjs delta insert");
    }
  }
  return tokens;
}

function resolveInXml(xml: Y.XmlText, point: Y.RelativePosition, followLocalRedo = false): number | null {
  const normalized = Y.createRelativePositionFromJSON(point);
  const abs = Y.createAbsolutePositionFromRelativePosition(normalized, xml.doc!, followLocalRedo);
  return abs?.type === xml ? abs.index : null;
}

function visibleOffsets(xml: Y.XmlText, deletions: ParagraphDeletion[]) {
  const ranges = deletions.flatMap(deletion => {
    const start = resolveInXml(xml, deletion.start);
    const end = resolveInXml(xml, deletion.end);
    return start !== null && end !== null && start < end ? [{ start, end }] : [];
  }).sort((a, b) => a.start - b.start);
  const offsets: number[] = [];
  let next = 0;
  let hiddenUntil = 0;
  for (let i = 0; i < xml.length; i++) {
    while (next < ranges.length && ranges[next].start <= i) {
      hiddenUntil = Math.max(hiddenUntil, ranges[next++].end);
    }
    if (i >= hiddenUntil) offsets.push(i);
  }
  return offsets;
}

function rawGap(flow: MaterializedFlow, offset: number) {
  if (!Number.isInteger(offset) || offset < 0 || offset > flow.rawOffsets.length) throw new Error("Invalid flow offset");
  return offset === 0 ? flow.rawStart : flow.rawOffsets[offset - 1] + 1;
}

function rawRange(flow: MaterializedFlow, from: number, to: number) {
  const end = rawGap(flow, to);
  const start = from === to ? end : flow.rawOffsets[from];
  if (start === undefined || end - start !== to - from) throw new Error("Edit crosses a deleted paragraph");
  return { start, end };
}

function visibleGap(flow: MaterializedFlow, raw: number) {
  let from = 0, to = flow.rawOffsets.length;
  while (from < to) {
    const i = (from + to) >>> 1;
    if (flow.rawOffsets[i] < raw) from = i + 1;
    else to = i;
  }
  return from;
}

function buildFlowMarkReader(
  xml: Y.XmlText,
  flowId: FlowId,
  annotations: Y.Map<FlowAnnotation>,
  repairs: Y.Map<RedoAnchors>,
) {
  const intervals = [...annotations]
    .filter(([, op]) => op.flowId === flowId)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .flatMap(([id, op]) => {
      if (!RICH_MARK_NAMES.includes(op.name) || !Array.isArray(op.replaces)) {
        throw new Error("Invalid experimental mark operation");
      }
      if (op.value !== null) {
        if (op.name === "fontSize" ? normalizeFontSize(op.value) === null : op.value !== true) {
          throw new Error("Invalid experimental mark value");
        }
      }
      const anchors = repairs.get(id) ?? op;
      const start = resolveInXml(xml, anchors.start);
      const end = resolveInXml(xml, anchors.end);
      return start === null || end === null ? [] : [{ id, op, start, end }];
    });

  const boundaries = [...new Set(intervals.flatMap(({ start, end }) => [start, end]))].sort((a, b) => a - b);
  const segments = new Map<number, RichMarks>();
  return (index: number): RichMarks => {
    let left = 0, right = boundaries.length;
    while (left < right) {
      const mid = (left + right) >>> 1;
      if (boundaries[mid] <= index) left = mid + 1;
      else right = mid;
    }
    const cached = segments.get(left);
    if (cached) return cached;
    const active = intervals.filter(({ start, end }) => start <= index && index < end);
    const replaced = new Set(active.flatMap(({ op }) => op.replaces));
    const marks: RichMarks = {};
    // Process in reverse sorted op ID order so newer/tie-broken winner takes precedence when marks exclude each other (e.g. code vs bold).
    const surviving = active.filter(({ id, op }) => !replaced.has(id) && op.value !== null);
    for (let i = surviving.length - 1; i >= 0; i--) {
      const { op } = surviving[i];
      if (marks[op.name] !== undefined) continue;
      const spec = legacyRichSchema.marks[op.name];
      const conflicts = (Object.keys(marks) as RichMarkName[]).some(
        existing => spec.excludes(legacyRichSchema.marks[existing]) || legacyRichSchema.marks[existing].excludes(spec),
      );
      if (!conflicts) marks[op.name] = op.value!;
    }
    segments.set(left, marks);
    return marks;
  };
}

function toCanonicalMarks(marks: RichMarks): RichMark[] {
  const out: RichMark[] = [];
  for (const name of RICH_MARK_NAMES) {
    const val = marks[name];
    if (val === undefined) continue;
    out.push({ type: name, attrs: name === "fontSize" ? { size: val as number } : {} });
  }
  return out;
}

export function materializeRichDoc(doc: Y.Doc): MaterializedDoc {
  const fmt = doc.getMap("sc04:format");
  const version = fmt.get("version");
  const category = fmt.get("category") as RichCategory;
  if (version !== SC04B_FORMAT || (category !== "doc" && category !== "note")) {
    throw new Error("Invalid or uninitialized SC-04B document");
  }

  const blocksY = doc.getMap<Y.Map<unknown>>("sc04:blocks");
  const flowsY = doc.getMap<Y.Map<unknown>>("sc04:flows");
  const edgesY = doc.getMap<EdgeOp>("sc04:edges");
  const marksY = doc.getMap<FlowAnnotation>("sc04:marks");
  const repairsY = doc.getMap<RedoAnchors>("sc04:redo-anchors");
  const deletionsByFlow = new Map<FlowId, ParagraphDeletion[]>();
  for (const deletion of doc.getMap<ParagraphDeletion>("sc04:paragraph-deletions").values()) {
    const flow = deletionsByFlow.get(deletion.flowId) ?? [];
    flow.push(deletion);
    deletionsByFlow.set(deletion.flowId, flow);
  }
  const origins = doc.getMap<ContainerOrigin>("sc04:container-origins");
  const retired = doc.getMap<RetiredContainer>("sc04:retired-containers");
  const removedAtoms = new Set(doc.getMap<BlockId>("sc04:atom-removals").values());
  const births = doc.getMap<FlowBirth>("sc04:flow-births");
  const xmlMap = readFlowXmlMap(doc);
  const visibleStreams = new Map<FlowId, {
    first: BlockId; rawStart: number; rawOffsets: number[]; tokens: FlowToken[];
  }>();

  function readStream(id: FlowId, first: BlockId, xml: Y.XmlText) {
    const cached = visibleStreams.get(id);
    if (cached) return cached;
    const raw = readFlowTokens(xml);
    const deletions = deletionsByFlow.get(id) ?? [];
    const rawOffsets = visibleOffsets(xml, deletions);
    let rawStart = 0;
    if (deletions.some(deletion => deletion.blockId === first)) {
      const leading = raw[rawOffsets[0]];
      if (typeof leading === "object" && leading.boundary === "paragraph") {
        first = leading.next;
        rawStart = rawOffsets.shift()! + 1;
      } else {
        // A peer may have already joined away the successor's marker.
        // Its ID still names the survivor supplied by the deletion claim.
        const visited = new Set<BlockId>();
        while (!visited.has(first)) {
          visited.add(first);
          const successors = deletions.filter(deletion => deletion.blockId === first)
            .map(deletion => deletion.successorId).sort();
          if (!successors.length) break;
          first = successors[0];
        }
        rawStart = rawOffsets[0] ?? xml.length;
      }
    }
    const view = { first, rawStart, rawOffsets, tokens: rawOffsets.map(offset => raw[offset]) };
    visibleStreams.set(id, view);
    return view;
  }

  // 1. Snapshot block metadata (validated against schema)
  const blockDefs = new Map<BlockId, BlockDefinition>();
  for (const [blockId, map] of blocksY.entries()) {
    const id = blockId as BlockId;
    const kind = map.get("kind") as "container" | "inline" | "atom";
    const type = map.get("type") as string;
    const attrsY = map.get("attrs") as Y.Map<JsonValue> | undefined;
    const rawAttrs = attrsY ? Object.fromEntries(attrsY.entries()) : {};
    const schemaType = legacyRichSchema.nodes[type];
    if (!schemaType) throw new Error("Unknown schema node type: " + type);
    const attrs = attributes(rawAttrs);
    for (const k of Object.keys(attrs)) {
      if (!Object.hasOwn(schemaType.spec.attrs ?? {}, k)) throw new Error(`Unsupported attribute ${type}.${k}`);
    }
    blockDefs.set(id, { kind, type, attrs });
  }

  const recoveredDefs = new Map<BlockId, ContainerOrigin>();
  const recoveryId = (old: BlockId): BlockId => `${RECOVERED_ID_PREFIX}${old}`;
  const activeContainer = (original: BlockId): BlockId => {
    let id = original;
    let origin = origins.get(id) ?? recoveredDefs.get(id);
    for (let tombstone = retired.get(id); tombstone; tombstone = retired.get(id)) {
      id = recoveryId(id);
      if (origin) {
        origin = {
          definition: tombstone.definition,
          edge: { ...origin.edge, parent: tombstone.parent },
        };
        recoveredDefs.set(id, origin);
      }
      origin = origins.get(id) ?? origin;
    }
    if (origin && !blockDefs.has(id)) blockDefs.set(id, origin.definition);
    return id;
  };
  for (const id of origins.keys()) activeContainer(id as BlockId);

  // 2. Deterministic total-order EdgeOp replay. Recovery may reuse the
  // ancestry of an undone wrapper, or allocate a successor to a retired one.
  const sortedOps = [...edgesY.values()].sort(compareEdgeOps);
  type Located = { slot: Placement; parent: BlockId | null; pos: string; opKey: string };
  const placementMap = new Map<string, Located>();

  const slotExists = (slot: Placement) => {
    if (slot.kind === "block") return blockDefs.get(slot.id)?.kind !== "inline" && blockDefs.has(slot.id);
    return flowsY.has(slot.id) && xmlMap.has(slot.id);
  };

  const slotType = (slot: Placement): string | null => {
    if (slot.kind === "block") return blockDefs.get(slot.id)?.type ?? null;
    const first = flowsY.get(slot.id)?.get("first") as BlockId | undefined;
    const xml = xmlMap.get(slot.id);
    return first && xml ? blockDefs.get(readStream(slot.id, first, xml).first)?.type ?? null : null;
  };

  const wouldCreateCycle = (movingSlot: Placement, targetParent: BlockId | null): boolean => {
    if (movingSlot.kind !== "block" || targetParent === null) return false;
    let cur: BlockId | null = targetParent;
    const seen = new Set<string>();
    while (cur !== null) {
      if (cur === movingSlot.id) return true;
      if (seen.has(cur)) return true;
      seen.add(cur);
      cur = placementMap.get("block:" + cur)?.parent ?? null;
    }
    return false;
  };

  for (const op of sortedOps) {
    if (!slotExists(op.slot)) continue;
    if (op.slot.kind === "block" && removedAtoms.has(op.slot.id)) continue;
    const key = slotKey(op.slot);
    if (op.parent === RETIRED_PARENT) {
      placementMap.delete(key);
      continue;
    }
    if (op.slot.kind === "block" && retired.has(op.slot.id)) continue;
    const parent = op.parent === null ? null : activeContainer(op.parent);
    const pType = parent === null ? null : blockDefs.get(parent)?.type;
    const cType = slotType(op.slot);
    if (!cType || (parent !== null && blockDefs.get(parent)?.kind !== "container")) {
      throw new Error("Missing structural ancestry for " + key);
    }
    const origin = op.slot.kind === "block" ? origins.get(op.slot.id) ?? recoveredDefs.get(op.slot.id) : undefined;
    const prior = placementMap.get(key)?.opKey ?? (origin && edgeOpKey(origin.edge));
    if ((op.basis !== undefined && prior !== op.basis) ||
        !isValidChildType(pType ?? null, cType) || wouldCreateCycle(op.slot, parent)) continue;
    placementMap.set(key, { slot: op.slot, parent, pos: op.pos, opKey: edgeOpKey(op) });
  }

  for (const birth of births.values()) {
    const edge = birth.edge;
    if (!edge || edge.slot.kind !== "flow" || edge.parent === RETIRED_PARENT || placementMap.has(slotKey(edge.slot))) continue;
    const xml = xmlMap.get(edge.slot.id);
    const first = flowsY.get(edge.slot.id)?.get("first") as BlockId | undefined;
    if (!xml || !first || !readStream(edge.slot.id, first, xml).tokens.length) continue;
    // Undo cancelled the initial placement. Keep it cancelled while empty,
    // but a delayed peer edit can still reach the original text identity.
    const parent = edge.parent === null ? null : activeContainer(edge.parent);
    placementMap.set(slotKey(edge.slot), { slot: edge.slot, parent, pos: edge.pos, opKey: edgeOpKey(edge) });
  }

  function attachOrigin(id: BlockId, path: Set<BlockId>) {
    if (placementMap.has("block:" + id)) return;
    if (path.has(id)) throw new Error("Container recovery has cyclic ancestry");
    path.add(id);
    const origin = origins.get(id) ?? recoveredDefs.get(id);
    if (!origin || origin.edge.parent === RETIRED_PARENT) throw new Error("Container recovery has no origin");
    const parent = origin.edge.parent === null ? null : activeContainer(origin.edge.parent);
    const slot = { kind: "block", id } as const;
    if (parent !== null) attachOrigin(parent, path);
    if (wouldCreateCycle(slot, parent)) throw new Error("Container recovery would create a cycle");
    placementMap.set("block:" + id, { slot, parent, pos: origin.edge.pos, opKey: edgeOpKey(origin.edge) });
    path.delete(id);
  }
  for (const { parent } of placementMap.values()) if (parent !== null) attachOrigin(parent, new Set());

  const comparePlacement = (a: Located, b: Located) =>
    (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : a.opKey < b.opKey ? -1 : a.opKey > b.opKey ? 1 : 0);
  const itemChildren = new Map<BlockId, Located[]>();
  for (const entry of placementMap.values()) {
    if (entry.parent === null) continue;
    const type = blockDefs.get(entry.parent)?.type;
    if (type !== "listItem" && type !== "taskItem") continue;
    const children = itemChildren.get(entry.parent) ?? [];
    children.push(entry);
    itemChildren.set(entry.parent, children);
  }
  for (const [id, children] of itemChildren) {
    children.sort(comparePlacement);
    if (slotType(children[0].slot) === "paragraph") continue;
    // A concurrent conversion can remove the required leading paragraph
    // from an item. Expose the intact child flows above the orphaned wrapper.
    let enclosing = placementMap.get("block:" + id)!;
    while (enclosing.parent !== null) enclosing = placementMap.get("block:" + enclosing.parent)!;
    for (const child of children) {
      placementMap.set(slotKey(child.slot), { ...child, parent: null, pos: enclosing.pos });
    }
  }

  // An empty speculative wrapper is the losing side of a structural conflict.
  // Suppress only containers with no children, then rerun when dependencies arrive.
  const counts = new Map<BlockId, number>();
  for (const { parent } of placementMap.values()) if (parent !== null) counts.set(parent, (counts.get(parent) ?? 0) + 1);
  const removable = [...placementMap.values()].filter(({ slot }) =>
    slot.kind === "block" && blockDefs.get(slot.id)?.kind === "container" && !counts.get(slot.id));
  for (const { slot, parent } of removable) {
    placementMap.delete(slotKey(slot));
    if (parent === null) continue;
    const count = counts.get(parent)! - 1;
    counts.set(parent, count);
    const parentEntry = placementMap.get("block:" + parent);
    if (!count && parentEntry) removable.push(parentEntry);
  }

  // 4. Build children lists sorted deterministically by (pos, opKey)
  const rawChildren = new Map<BlockId | null, Located[]>();
  const parentOfSlot = new Map<string, BlockId | null>();
  const posOfSlot = new Map<string, string>();
  const revisionOfSlot = new Map<string, string>();
  for (const entry of placementMap.values()) {
    parentOfSlot.set(slotKey(entry.slot), entry.parent);
    posOfSlot.set(slotKey(entry.slot), entry.pos);
    revisionOfSlot.set(slotKey(entry.slot), entry.opKey);
    const list = rawChildren.get(entry.parent) ?? [];
    list.push(entry);
    rawChildren.set(entry.parent, list);
  }
  const childrenOfParent = new Map<BlockId | null, Placement[]>();
  for (const [parentId, items] of rawChildren) {
    items.sort(comparePlacement);
    childrenOfParent.set(parentId, items.map(x => x.slot));
  }

  // 5. Materialize active reachable flows & CanonicalRichBody (containing only reachable blocks & flows)
  const blocks: Record<BlockId, BlockRecord> = {};
  const flows: Record<FlowId, TextFlow> = {};
  const materializedFlows = new Map<FlowId, MaterializedFlow>();
  const flowOfBlock = new Map<BlockId, FlowId>();

  function visitSlot(slot: Placement) {
    if (slot.kind === "block") {
      const def = blockDefs.get(slot.id)!;
      if (def.kind === "atom") {
        blocks[slot.id] = { kind: "atom", type: def.type, attrs: def.attrs, marks: [] };
      } else {
        const kids = childrenOfParent.get(slot.id) ?? [];
        blocks[slot.id] = { kind: "container", type: def.type, attrs: def.attrs, marks: [], children: kids };
        for (const kid of kids) visitSlot(kid);
      }
      return;
    }
    const flowMeta = flowsY.get(slot.id)!;
    const xml = xmlMap.get(slot.id)!;
    const { first: firstId, tokens, rawOffsets, rawStart } = readStream(slot.id, flowMeta.get("first") as BlockId, xml);
    const markReader = buildFlowMarkReader(xml, slot.id, marksY, repairsY);
    const tokenMarks = tokens.map((t, i) => (typeof t === "string" ? markReader(rawOffsets[i]) : {}));

    const firstDef = blockDefs.get(firstId)!;
    blocks[firstId] = { kind: "inline", type: firstDef.type, attrs: firstDef.attrs, marks: [] };
    flowOfBlock.set(firstId, slot.id);

    const units: FlowUnit[] = [];
    const blockIds: BlockId[] = [firstId];
    const blockRanges: { id: BlockId; from: number; to: number }[] = [];
    let currentBlockStart = 0;

    let textBuf = "";
    let textMarks: RichMarks = {};
    const flushText = () => {
      if (!textBuf) return;
      units.push({ kind: "text", text: textBuf, marks: toCanonicalMarks(textMarks) });
      textBuf = "";
    };

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (typeof tok === "string") {
        const m = tokenMarks[i];
        if (!textBuf) { textMarks = m; textBuf = tok; }
        else if (sameRichMarks(textMarks, m)) textBuf += tok;
        else { flushText(); textMarks = m; textBuf = tok; }
      } else if ("boundary" in tok && tok.boundary === "soft") {
        flushText();
        units.push({ kind: "softBreak", attrs: {}, marks: [] });
      } else {
        flushText();
        const nextId = tok.next;
        const nextDef = blockDefs.get(nextId);
        if (!nextDef || nextDef.kind !== "inline" || (nextDef.type !== "paragraph" && nextDef.type !== "heading")) {
          throw new Error("Invalid paragraph boundary block: " + nextId);
        }
        blocks[nextId] = { kind: "inline", type: nextDef.type, attrs: nextDef.attrs, marks: [] };
        flowOfBlock.set(nextId, slot.id);
        blockRanges.push({ id: blockIds[blockIds.length - 1], from: currentBlockStart, to: i });
        blockIds.push(nextId);
        currentBlockStart = i + 1;
        units.push({ kind: "paragraphBoundary", next: nextId });
      }
    }
    flushText();
    blockRanges.push({ id: blockIds[blockIds.length - 1], from: currentBlockStart, to: tokens.length });

    flows[slot.id] = { first: firstId, units };
    materializedFlows.set(slot.id, { id: slot.id, xml, tokens, marks: tokenMarks, rawOffsets, rawStart, blockIds, blockRanges });
  }

  const rootSlots = childrenOfParent.get(null) ?? [];
  for (const slot of rootSlots) visitSlot(slot);

  const body: CanonicalRichBody = { format: SC04B_FORMAT, category, root: rootSlots, blocks, flows };
  // Enforce sc04a structural invariant on every materialization.
  projectRichBody(body);

  return { category, body, flows: materializedFlows, flowOfBlock, parentOfSlot, posOfSlot, revisionOfSlot, childrenOfParent };
}

export class RichBodyDoc {
  readonly origin = Symbol("sc04b-local-edit");
  private readonly history: Y.UndoManager;
  private readonly blocksY: Y.Map<Y.Map<unknown>>;
  private readonly flowsY: Y.Map<Y.Map<unknown>>;
  private readonly edgesY: Y.Map<EdgeOp>;
  private readonly marksY: Y.Map<FlowAnnotation>;
  private readonly repairsY: Y.Map<RedoAnchors>;
  private readonly retiredY: Y.Map<BlockId>;
  private readonly originsY: Y.Map<ContainerOrigin>;
  private readonly retiredContainers: Y.Map<RetiredContainer>;
  private readonly paragraphDeletions: Y.Map<ParagraphDeletion>;
  private readonly flowBirths: Y.Map<FlowBirth>;
  private readonly atomBirths: Y.Map<FlowBirth>;
  private readonly atomRemovals: Y.Map<BlockId>;
  private nextSeq = 0;
  private batchLamport: number | undefined;
  private allocateOpId: () => string = () => crypto.randomUUID();
  private undoBirths: FlowBirth[] = [];

  constructor(readonly doc: Y.Doc, private readonly category: RichCategory = "doc") {
    initializeRichBody(doc, category);
    const fragment = doc.getXmlFragment("default");
    this.blocksY = doc.getMap("sc04:blocks");
    this.flowsY = doc.getMap("sc04:flows");
    this.edgesY = doc.getMap("sc04:edges");
    this.marksY = doc.getMap("sc04:marks");
    this.repairsY = doc.getMap("sc04:redo-anchors");
    this.retiredY = doc.getMap("sc04:retired");
    this.originsY = doc.getMap("sc04:container-origins");
    this.retiredContainers = doc.getMap("sc04:retired-containers");
    this.paragraphDeletions = doc.getMap("sc04:paragraph-deletions");
    this.flowBirths = doc.getMap("sc04:flow-births");
    this.atomBirths = doc.getMap("sc04:atom-births");
    this.atomRemovals = doc.getMap("sc04:atom-removals");
    this.history = new Y.UndoManager(
      [fragment, this.blocksY, this.flowsY, this.edgesY, this.marksY, this.retiredY, this.paragraphDeletions, this.atomRemovals],
      {
        captureTimeout: Infinity,
        trackedOrigins: new Set([this.origin]),
        deleteFilter: ({ id }) => !this.undoBirths.some(
          birth => birth.client === id.client && birth.from <= id.clock && id.clock < birth.to,
        ),
      },
    );
  }

  get state(): MaterializedDoc { return materializeRichDoc(this.doc); }
  get isEmpty(): boolean { return this.state.body.root.length === 0; }
  get revision(): RichPlan["revision"] { return { doc: this.doc, snapshot: Y.snapshot(this.doc) }; }

  private nextLamport(): number {
    if (this.batchLamport === undefined) {
      this.batchLamport = 0;
      for (const op of this.edgesY.values()) if (op.lamport > this.batchLamport) this.batchLamport = op.lamport;
    }
    return ++this.batchLamport;
  }

  private createBlockRecord(id: BlockId, kind: "container" | "inline" | "atom", type: string, attrs: Attributes) {
    if (this.retiredContainers.has(id) || this.retiredY.has(id) || this.blocksY.has(id) || this.originsY.has(id)) {
      throw new Error("Block ID is already allocated or retired: " + id);
    }
    return this.storeBlockRecord(id, kind, type, attrs);
  }

  private storeBlockRecord(id: BlockId, kind: "container" | "inline" | "atom", type: string, attrs: Attributes) {
    const rec = new Y.Map<unknown>();
    rec.set("kind", kind);
    rec.set("type", type);
    const attrsY = new Y.Map<JsonValue>();
    for (const [k, v] of Object.entries(attrs)) attrsY.set(k, v);
    rec.set("attrs", attrsY);
    this.blocksY.set(id, rec);
    return rec;
  }

  private blockForEdit(id: BlockId) {
    const live = this.state.body.blocks[id];
    if (!live) throw new Error("Block is absent or retired: " + id);
    return this.blocksY.get(id) ?? this.storeBlockRecord(id, live.kind, live.type, live.attrs);
  }

  private createFlow(flowId: FlowId, firstId: BlockId, blockType: string, blockAttrs: Attributes): Y.XmlText {
    const client = this.doc.clientID;
    const clock = () => Y.decodeStateVector(Y.encodeStateVector(this.doc)).get(client) ?? 0;
    const from = clock();
    this.createBlockRecord(firstId, "inline", blockType, blockAttrs);
    const flowMeta = new Y.Map<unknown>();
    flowMeta.set("first", firstId);
    this.flowsY.set(flowId, flowMeta);

    const el = new Y.XmlElement("sc04-flow");
    el.setAttribute("id", flowId);
    const xml = new Y.XmlText();
    el.insert(0, [xml]);
    this.doc.getXmlFragment("default").insert(this.doc.getXmlFragment("default").length, [el]);
    this.flowBirths.set(flowId, { client, from, to: clock() });
    return xml;
  }

  private writeEdge(
    slot: Placement, parent: BlockId | null | typeof RETIRED_PARENT, pos: string,
    { fallbackParent, basis }: { fallbackParent?: BlockId | null; basis?: string } = {},
  ) {
    const op: EdgeOp = {
      slot,
      parent,
      pos,
      ...(fallbackParent !== undefined ? { fallbackParent } : {}),
      ...(basis !== undefined ? { basis } : {}),
      lamport: this.nextLamport(),
      client: this.doc.clientID,
      seq: ++this.nextSeq,
    };
    if (slot.kind === "block") {
      if (this.retiredContainers.has(slot.id)) throw new Error("Structural slot is retired: " + slot.id);
      const record = this.blocksY.get(slot.id);
      let definition = this.originsY.get(slot.id)?.definition;
      if (slot.id.startsWith(RECOVERED_ID_PREFIX)) {
        definition ??= this.retiredContainers.get(slot.id.slice(RECOVERED_ID_PREFIX.length) as BlockId)?.definition;
      }
      if (record?.get("kind") === "container") {
        const attrs = record.get("attrs") as Y.Map<JsonValue>;
        definition = {
          kind: "container", type: record.get("type") as string, attrs: attributes(Object.fromEntries(attrs)),
        };
      }
      if (definition) {
        if (parent === RETIRED_PARENT) {
          this.retiredContainers.set(slot.id, { parent: fallbackParent ?? null, definition });
        } else if (!this.originsY.has(slot.id)) {
          this.originsY.set(slot.id, { definition, edge: op });
        }
      } else if (parent === RETIRED_PARENT) {
        throw new Error("Cannot retire a container without a definition");
      }
    } else {
      const birth = this.flowBirths.get(slot.id);
      if (birth && !birth.edge) this.flowBirths.set(slot.id, { ...birth, edge: op });
    }
    this.edgesY.set(edgeOpKey(op), op);
  }

  private gapPosition(mat: MaterializedDoc, parent: BlockId | null, left: Placement | null, right: Placement | null, exclude: Placement[] = []): string {
    const kids = (mat.childrenOfParent.get(parent) ?? []).filter(k => !exclude.some(ex => sameSlot(ex, k)));
    const li = left === null ? -1 : kids.findIndex(k => sameSlot(k, left));
    if (left !== null && li < 0) throw new Error("Move destination left neighbor missing");
    if (!sameSlot(kids[li + 1] ?? null, right)) throw new Error("Move destination gap has changed");
    const leftKey = left ? mat.posOfSlot.get(slotKey(left)) ?? "" : "";
    const rightKey = right ? mat.posOfSlot.get(slotKey(right)) ?? "" : "";
    const allocated = betweenKeys(leftKey, rightKey);
    if ((left !== null && allocated <= leftKey) || (right !== null && allocated >= rightKey)) {
      throw new Error("Move destination has no order key between its neighbors");
    }
    return allocated;
  }

  private annotate(flowId: FlowId, xml: Y.XmlText, from: number, to: number, name: RichMarkName, value: RichMarkValue | null) {
    if (from >= to) return;
    this.marksY.set(this.allocateOpId(), {
      flowId,
      author: this.doc.clientID,
      name,
      value,
      replaces: [...this.marksY]
        .filter(([, op]) => op.flowId === flowId && op.name === name && op.value !== null)
        .map(([id]) => id),
      start: Y.createRelativePositionFromTypeIndex(xml, from, 0),
      end: Y.createRelativePositionFromTypeIndex(xml, to, 0),
    });
  }

  private getFlow(flowId: FlowId): MaterializedFlow {
    const flow = this.state.flows.get(flowId);
    if (!flow) throw new Error("Unknown flow " + flowId);
    return flow;
  }

  private applyInlineEdit(op: Extract<RichOp, { kind: "editInline" }>) {
    if (op.newParagraphs) {
      for (const p of op.newParagraphs) this.createBlockRecord(p.id, "inline", "paragraph", p.attrs);
    }
    if (op.retiredParagraphs) {
      for (const r of op.retiredParagraphs) this.retiredY.set(r.id, r.survivorId);
    }
    const flow = this.getFlow(op.flowId);
    const { xml } = flow;
    const { start: base, end: rawEnd } = rawRange(flow, op.from, op.to);
    if (base < rawEnd) xml.delete(base, rawEnd - base);
    let at = base;
    let pending = "";
    for (const tok of op.tokens) {
      if (typeof tok === "string") { pending += tok; continue; }
      if (pending) { xml.insert(at, pending); at += pending.length; pending = ""; }
      xml.insertEmbed(at++, tok);
    }
    if (pending) xml.insert(at, pending);

    const inherited = buildFlowMarkReader(xml, op.flowId, this.marksY, this.repairsY);
    for (const name of RICH_MARK_NAMES) {
      let start = 0;
      while (start < op.marks.length) {
        const value = op.marks[start][name] ?? null;
        let end = start + 1;
        while (end < op.marks.length && (op.marks[end][name] ?? null) === value) end++;
        let run = start;
        while (run < end) {
          if (typeof op.tokens[run] !== "string" || (inherited(base + run)[name] ?? null) === value) { run++; continue; }
          let limit = run + 1;
          while (limit < end && typeof op.tokens[limit] === "string" && (inherited(base + limit)[name] ?? null) !== value) limit++;
          this.annotate(op.flowId, xml, base + run, base + limit, name, value);
          run = limit;
        }
        start = end;
      }
    }
  }

  private executeOp(op: RichOp) {
    if (op.kind === "insertAtom") {
      validateAtom(op.type, op.attrs);
      const pos = this.gapPosition(this.state, op.parent, op.left, op.right);
      const client = this.doc.clientID;
      const clock = () => Y.decodeStateVector(Y.encodeStateVector(this.doc)).get(client) ?? 0;
      const from = clock();
      this.createBlockRecord(op.id, "atom", op.type, op.attrs);
      this.atomBirths.set(op.id, { client, from, to: clock() });
      this.writeEdge({ kind: "block", id: op.id }, op.parent, pos);
      return;
    }
    if (op.kind === "removeAtom") {
      if (this.state.body.blocks[op.id]?.kind !== "atom") throw new Error("Atomic block is absent or retired");
      this.atomRemovals.set(this.allocateOpId(), op.id);
      return;
    }
    if (op.kind === "wrapQuote" || op.kind === "liftQuote") {
      const mat = this.state;
      const quote = { kind: "block", id: op.id } as const;
      if (op.kind === "wrapQuote") {
        const pos = this.gapPosition(mat, op.parent, op.left, op.right, op.slots);
        this.createBlockRecord(op.id, "container", "blockquote", {});
        this.writeEdge(quote, op.parent, pos);
        let order = "";
        for (const slot of op.slots) {
          if (mat.parentOfSlot.get(slotKey(slot)) !== op.parent) throw new Error("Quote source has moved");
          order = betweenKeys(order, "");
          this.writeEdge(slot, op.id, order, { basis: mat.revisionOfSlot.get(slotKey(slot)) });
        }
      } else {
        const record = mat.body.blocks[op.id];
        if (record?.kind !== "container" || record.type !== "blockquote" ||
            mat.parentOfSlot.get(slotKey(quote)) !== op.parent) throw new Error("Quote source has moved");
        let pos = this.gapPosition(mat, op.parent, op.left, op.right, [quote]);
        const right = op.right ? mat.posOfSlot.get(slotKey(op.right))! : "";
        for (const slot of record.children) {
          this.writeEdge(slot, op.parent, pos, { basis: mat.revisionOfSlot.get(slotKey(slot)) });
          pos = betweenKeys(pos, right);
        }
        this.writeEdge(quote, RETIRED_PARENT, "", { fallbackParent: op.parent });
      }
      return;
    }
    if (op.kind === "bootstrap") {
      const mat = this.state;
      if (mat.body.root.length !== 0) return;
      this.createFlow(op.flowId, op.blockId, op.type, op.attrs);
      this.writeEdge({ kind: "flow", id: op.flowId }, null, betweenKeys("", ""));
      return;
    }
    if (op.kind === "editInline") { this.applyInlineEdit(op); return; }
    if (op.kind === "mark") {
      const flow = this.getFlow(op.flowId);
      const { start, end } = rawRange(flow, op.from, op.to);
      this.annotate(op.flowId, flow.xml, start, end, op.name, op.value);
      return;
    }
    if (op.kind === "splitParagraph") {
      this.createBlockRecord(op.rightId, "inline", "paragraph", op.attrs);
      const flow = this.getFlow(op.flowId);
      flow.xml.insertEmbed(rawGap(flow, op.offset), { boundary: "paragraph", next: op.rightId });
      return;
    }
    if (op.kind === "joinParagraph") {
      const flow = this.getFlow(op.flowId);
      const token = flow.tokens[op.boundaryIndex];
      if (typeof token !== "object" || token.boundary !== "paragraph" || token.next !== op.rightId) {
        throw new Error("Join target has changed");
      }
      this.retiredY.set(op.rightId, op.leftId);
      flow.xml.delete(flow.rawOffsets[op.boundaryIndex], 1);
      return;
    }
    if (op.kind === "deleteParagraph") {
      const flow = this.getFlow(op.flowId);
      const token = flow.tokens[op.from];
      const range = flow.blockRanges.find(block => block.id === op.blockId);
      const last = flow.tokens[op.to];
      const leading = op.from === -1 && flow.blockIds[0] === op.blockId;
      const boundary = typeof token === "object" && token.boundary === "paragraph" && token.next === op.blockId;
      if ((!leading && !boundary) || range?.from !== op.from + 1 || range.to !== op.to ||
          typeof last !== "object" || last.boundary !== "paragraph") {
        throw new Error("Deleted paragraph boundary has changed");
      }
      // Keep the boundary and payload in the stream. Its anchored interval
      // masks late insertions and splits, and the owner's undo unmasks them.
      this.paragraphDeletions.set(this.allocateOpId(), {
        flowId: op.flowId,
        blockId: op.blockId,
        successorId: last.next,
        start: leading && flow.rawStart === 0
          ? Y.createRelativePositionFromTypeIndex(flow.xml, 0, -1)
          : Y.createRelativePositionFromTypeIndex(flow.xml, leading ? flow.rawStart - 1 : flow.rawOffsets[op.from]),
        end: Y.createRelativePositionFromTypeIndex(flow.xml, flow.rawOffsets[op.to]),
      });
      return;
    }
    if (op.kind === "setAttrs") {
      const live = this.state.body.blocks[op.blockId];
      if (live?.kind === "atom") {
        if (Object.hasOwn(op.patch, "src") && op.patch.src !== live.attrs.src) {
          throw new Error("An existing media reference is immutable");
        }
        validateAtom(live.type, { ...live.attrs, ...op.patch });
      }
      const rec = this.blockForEdit(op.blockId);
      const attrsY = rec.get("attrs") as Y.Map<JsonValue>;
      for (const [k, v] of Object.entries(op.patch)) attrsY.set(k, v);
      return;
    }
    if (op.kind === "setBlockType") {
      const rec = this.blockForEdit(op.blockId);
      rec.set("type", op.type);
      const attrsY = rec.get("attrs") as Y.Map<JsonValue>;
      for (const key of [...attrsY.keys()]) if (!Object.hasOwn(op.attrs, key)) attrsY.delete(key);
      for (const [k, v] of Object.entries(op.attrs)) attrsY.set(k, v);
      return;
    }
    if (op.kind === "splitBlockToFlow") {
      const flow = this.getFlow(op.sourceFlowId);
      flow.xml.delete(flow.rawOffsets[op.boundaryIndex], 1);
      const oldRec = this.blocksY.get(op.blockId);
      if (!oldRec) throw new Error("Unknown block " + op.blockId);
      oldRec.set("type", op.newType);
      const attrsY = oldRec.get("attrs") as Y.Map<JsonValue>;
      for (const key of [...attrsY.keys()]) if (!Object.hasOwn(op.newAttrs, key)) attrsY.delete(key);
      for (const [k, v] of Object.entries(op.newAttrs)) attrsY.set(k, v);

      const flowMeta = new Y.Map<unknown>();
      flowMeta.set("first", op.blockId);
      this.flowsY.set(op.newFlowId, flowMeta);
      const el = new Y.XmlElement("sc04-flow");
      el.setAttribute("id", op.newFlowId);
      el.insert(0, [new Y.XmlText()]);
      this.doc.getXmlFragment("default").insert(this.doc.getXmlFragment("default").length, [el]);

      const mat = this.state;
      const kids = mat.childrenOfParent.get(op.parentId) ?? [];
      const afterIdx = kids.findIndex(k => sameSlot(k, op.afterSlot));
      const nextSlot = kids[afterIdx + 1] ?? null;
      const pos = this.gapPosition(mat, op.parentId, op.afterSlot, nextSlot);
      this.writeEdge({ kind: "flow", id: op.newFlowId }, op.parentId, pos);
      return;
    }
    if (op.kind === "wrapInList") {
      const mat = this.state;
      const pos = this.gapPosition(mat, op.parentId, op.left, op.right, op.slots);
      this.createBlockRecord(op.listId, "container", op.listType, op.listAttrs);
      this.createBlockRecord(op.itemId, "container", op.itemType, op.itemAttrs);
      this.writeEdge({ kind: "block", id: op.listId }, op.parentId, pos);
      this.writeEdge({ kind: "block", id: op.itemId }, op.listId, betweenKeys("", ""));
      let prevPos = "";
      for (const slot of op.slots) {
        const slotPos = betweenKeys(prevPos, "");
        this.writeEdge(slot, op.itemId, slotPos, { basis: mat.revisionOfSlot.get(slotKey(slot)) });
        prevPos = slotPos;
      }
      return;
    }
    if (op.kind === "insertAfterSlot") {
      const mat = this.state;
      const pos = this.gapPosition(mat, op.parentId, op.afterSlot, op.rightSlot);
      this.createFlow(op.flowId, op.blockId, op.blockType, op.blockAttrs);
      if (op.wrapperId && op.wrapperType) {
        this.createBlockRecord(op.wrapperId, "container", op.wrapperType, op.wrapperAttrs ?? {});
        this.writeEdge({ kind: "block", id: op.wrapperId }, op.parentId, pos);
        this.writeEdge({ kind: "flow", id: op.flowId }, op.wrapperId, betweenKeys("", ""));
      } else {
        this.writeEdge({ kind: "flow", id: op.flowId }, op.parentId, pos);
      }
      return;
    }
    if (op.kind === "moveSlot") {
      const mat = this.state;
      if (mat.parentOfSlot.get(slotKey(op.slot)) !== op.from) throw new Error("Move source has changed");
      let pos: string;
      if (op.createContainer) {
        const c = op.createContainer;
        const cPos = this.gapPosition(mat, c.parent, c.left, c.right);
        this.createBlockRecord(c.id, "container", c.type, c.attrs);
        this.writeEdge({ kind: "block", id: c.id }, c.parent, cPos);
        pos = betweenKeys("", "");
      } else {
        pos = this.gapPosition(mat, op.to, op.left, op.right, op.from === op.to ? [op.slot] : []);
      }
      this.writeEdge(op.slot, op.to, pos, { basis: mat.revisionOfSlot.get(slotKey(op.slot)) });
      if (op.retireContainers) {
        for (const cid of op.retireContainers) {
          const curParent = mat.parentOfSlot.get("block:" + cid) ?? null;
          this.writeEdge({ kind: "block", id: cid }, RETIRED_PARENT, "", { fallbackParent: curParent });
        }
      }
      return;
    }
    if (op.kind === "outdentToParent") {
      let mat = this.state;
      const listParent = op.listParent;
      const siblings = mat.childrenOfParent.get(listParent) ?? [];
      const listSlot: Placement = { kind: "block", id: op.listId };
      const listIdx = siblings.findIndex(s => sameSlot(s, listSlot));
      if (listIdx < 0) throw new Error("Enclosing list has moved");
      const listItems = mat.childrenOfParent.get(op.listId) ?? [];
      const itemIdx = listItems.findIndex(s => s.kind === "block" && s.id === op.itemId);
      if (itemIdx < 0) throw new Error("List item has moved");
      const itemChildren = [...(mat.childrenOfParent.get(op.itemId) ?? [])];

      const beforeList = itemIdx === 0;
      let leftNeighbor: Placement | null = beforeList ? (siblings[listIdx - 1] ?? null) : listSlot;
      const rightNeighbor: Placement | null = beforeList ? listSlot : (siblings[listIdx + 1] ?? null);

      if (op.trailingWrap && op.trailingWrap.slots.length > 0) {
        const tw = op.trailingWrap;
        this.createBlockRecord(tw.listId, "container", tw.listType, tw.listAttrs);
        const twPos = this.gapPosition(mat, listParent, listSlot, siblings[listIdx + 1] ?? null);
        this.writeEdge({ kind: "block", id: tw.listId }, listParent, twPos);
        let prev = "";
        for (const s of tw.slots) {
          const nextP = betweenKeys(prev, "");
          this.writeEdge(s, tw.listId, nextP);
          prev = nextP;
        }
        mat = this.state;
        const updSiblings = mat.childrenOfParent.get(listParent) ?? [];
        const lIdx = updSiblings.findIndex(s => sameSlot(s, listSlot));
        leftNeighbor = listSlot;
        const rSlot: Placement | null = updSiblings[lIdx + 1] ?? null;
        let prevSlot: Placement = leftNeighbor;
        for (const child of itemChildren) {
          const p = this.gapPosition(this.state, listParent, prevSlot, rSlot);
          this.writeEdge(child, listParent, p);
          prevSlot = child;
        }
      } else {
        let prevSlot: Placement | null = leftNeighbor;
        for (const child of itemChildren) {
          const p = this.gapPosition(this.state, listParent, prevSlot, rightNeighbor);
          this.writeEdge(child, listParent, p);
          prevSlot = child;
        }
      }

      this.writeEdge({ kind: "block", id: op.itemId }, RETIRED_PARENT, "", { fallbackParent: op.listId });
      if (listItems.length === 1) {
        this.writeEdge(listSlot, RETIRED_PARENT, "", { fallbackParent: listParent });
      }
    }
  }

  apply(plan: RichOp[] | RichPlan, continueUndoGroup = false, allocateId: () => string = () => crypto.randomUUID()): void {
    const ops = Array.isArray(plan) ? plan : plan.ops;
    if (!Array.isArray(plan)) this.checkRevision(plan.revision);
    if (!ops.length) return;
    // Yjs publishes mutations even when a transaction callback throws.
    // Execute against the same integrated state in isolation before touching
    // the live document, its undo stack, or any update observers.
    const stagingDoc = new Y.Doc();
    const operationIds: string[] = [];
    try {
      Y.applyUpdate(stagingDoc, Y.encodeStateAsUpdate(this.doc));
      stagingDoc.clientID = this.doc.clientID;
      const staging = new RichBodyDoc(stagingDoc, this.category);
      try {
        staging.nextSeq = this.nextSeq;
        staging.executeBatch(ops, () => {
          const id = allocateId();
          operationIds.push(id);
          return id;
        });
        if (!Array.isArray(plan)) {
          const projected = projectRichBody(staging.state.body);
          if (!plan.expected.eq(plan.expected.type.schema.nodeFromJSON(projected.toJSON()))) {
            throw new Error("The structural command no longer matches its editor result");
          }
        }
      } finally { staging.destroy(); }
    } finally { stagingDoc.destroy(); }
    if (!continueUndoGroup) this.history.stopCapturing();
    let next = 0;
    this.executeBatch(ops, () => operationIds[next++]);
    const entry = this.history.undoStack.at(-1);
    if (!entry) return;
    const created = new Map<FlowId, number>(entry.meta.get(CREATED_FLOWS));
    for (const op of ops) {
      if (op.kind === "splitBlockToFlow") created.set(op.newFlowId, this.doc.clientID);
    }
    if (created.size) entry.meta.set(CREATED_FLOWS, created);
  }

  private executeBatch(ops: RichOp[], operationId: () => string): void {
    const previousAllocator = this.allocateOpId;
    this.allocateOpId = operationId;
    try {
      this.doc.transact(() => {
        for (const op of ops) this.executeOp(op);
        materializeRichDoc(this.doc);
      }, this.origin);
    } finally {
      this.allocateOpId = previousAllocator;
      this.batchLamport = undefined;
    }
  }

  private checkRevision(revision: RichPlan["revision"]) {
    if (revision.doc !== this.doc || !Y.equalSnapshots(revision.snapshot, Y.snapshot(this.doc))) {
      throw new Error("Structural revision has changed");
    }
  }

  moveSlot(move: MovePlacement, revision = this.revision): void {
    this.checkRevision(revision);
    const expected = projectRichBody(planPlacementMove(this.state.body, move));
    this.apply({ ops: [{ kind: "moveSlot", ...move }], revision, expected });
  }

  cursor(flowId: FlowId, anchorOffset: number, headOffset: number): StreamCursor {
    const flow = this.getFlow(flowId);
    return {
      flowId,
      anchor: Y.createRelativePositionFromTypeIndex(flow.xml, rawGap(flow, anchorOffset), anchorOffset <= headOffset ? 0 : -1),
      head: Y.createRelativePositionFromTypeIndex(flow.xml, rawGap(flow, headOffset), headOffset <= anchorOffset ? 0 : -1),
    };
  }

  resolveCursor(cursor: StreamCursor): { flowId: FlowId; anchor: number; head: number } | null {
    const flow = this.state.flows.get(cursor.flowId);
    if (!flow) return null;
    const anchor = resolveInXml(flow.xml, cursor.anchor);
    const head = resolveInXml(flow.xml, cursor.head);
    return anchor === null || head === null ? null : {
      flowId: cursor.flowId, anchor: visibleGap(flow, anchor), head: visibleGap(flow, head),
    };
  }

  selection(anchor: ResolvedPoint, head: ResolvedPoint, backward: boolean): StreamSelection {
    const { flows } = this.state;
    const a = flows.get(anchor.flowId), h = flows.get(head.flowId);
    if (!a || !h) throw new Error("Selection flow is missing");
    const collapsed = anchor.flowId === head.flowId && anchor.offset === head.offset;
    return {
      anchor: Y.createRelativePositionFromTypeIndex(a.xml, rawGap(a, anchor.offset), backward ? -1 : 0),
      head: Y.createRelativePositionFromTypeIndex(h.xml, rawGap(h, head.offset), backward || collapsed ? 0 : -1),
    };
  }

  resolveSelection(stateCursor: { anchor?: unknown; head?: unknown }): {
    anchor: ResolvedPoint; head: ResolvedPoint;
  } | null {
    if (!stateCursor?.anchor || !stateCursor?.head) return null;
    const aNorm = Y.createRelativePositionFromJSON(stateCursor.anchor);
    const hNorm = Y.createRelativePositionFromJSON(stateCursor.head);
    const aAbs = Y.createAbsolutePositionFromRelativePosition(aNorm, this.doc);
    const hAbs = Y.createAbsolutePositionFromRelativePosition(hNorm, this.doc);
    if (!aAbs || !hAbs || !(aAbs.type instanceof Y.XmlText) || !(hAbs.type instanceof Y.XmlText)) return null;
    let anchor: ResolvedPoint | undefined, head: ResolvedPoint | undefined;
    for (const [flowId, flow] of this.state.flows) {
      if (flow.xml === aAbs.type) anchor = { flowId, offset: visibleGap(flow, aAbs.index) };
      if (flow.xml === hAbs.type) head = { flowId, offset: visibleGap(flow, hAbs.index) };
      if (anchor && head) return { anchor, head };
    }
    return null;
  }

  undo(): boolean {
    const created: Map<FlowId, number> | undefined = this.history.undoStack.at(-1)?.meta.get(CREATED_FLOWS);
    if (created?.size) {
      const raw = readFlowXmlMap(this.doc);
      for (const [id, owner] of created) {
        const xml = raw.get(id);
        if (!xml) continue;
        for (let offset = 0; offset < xml.length; offset++) {
          const item = Y.createRelativePositionFromTypeIndex(xml, offset).item;
          if (item && item.client !== owner) throw new Error("Undo would remove a flow edited by another author");
        }
        for (const mark of this.marksY.values()) {
          if (mark.flowId === id && mark.author !== undefined && mark.author !== owner) {
            throw new Error("Undo would remove a flow edited by another author");
          }
        }
      }
    }
    this.undoBirths = [...this.flowBirths.values(), ...this.atomBirths.values()];
    let item;
    try { item = this.history.undo(); }
    finally { this.undoBirths = []; }
    if (item && created?.size) this.history.redoStack.at(-1)?.meta.set(CREATED_FLOWS, created);
    return Boolean(item);
  }

  redo(): boolean {
    const wasActive = new Set(this.marksY.keys());
    const created = this.history.redoStack.at(-1)?.meta.get(CREATED_FLOWS);
    this.undoBirths = [...this.flowBirths.values(), ...this.atomBirths.values()];
    let item;
    try { item = this.history.redo(); }
    finally { this.undoBirths = []; }
    if (!item) return false;
    if (created) this.history.undoStack.at(-1)?.meta.set(CREATED_FLOWS, created);
    const flows = this.state.flows;
    this.doc.transact(() => {
      for (const [id, op] of this.marksY) {
        if (wasActive.has(id)) continue;
        const flow = flows.get(op.flowId);
        if (!flow) continue;
        const anchors = this.repairsY.get(id) ?? op;
        const from = resolveInXml(flow.xml, anchors.start, true);
        const to = resolveInXml(flow.xml, anchors.end, true);
        if (from === null || to === null || (from === resolveInXml(flow.xml, anchors.start) && to === resolveInXml(flow.xml, anchors.end))) {
          continue;
        }
        this.repairsY.set(id, {
          flowId: op.flowId,
          start: Y.createRelativePositionFromTypeIndex(flow.xml, from, anchors.start.assoc),
          end: Y.createRelativePositionFromTypeIndex(flow.xml, to, anchors.end.assoc),
        });
      }
    }, "sc04b-redo-anchors");
    return true;
  }

  destroy() { this.history.destroy(); }
}

export const sc04bDraftName = (account: string, id: string) =>
  "coherence-sc04b-fixtures:" + encodeURIComponent(account) + ":" + encodeURIComponent(id);
