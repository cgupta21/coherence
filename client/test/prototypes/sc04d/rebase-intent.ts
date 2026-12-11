import * as Y from "yjs";
import { AnchoredSlices, type BlockSpan, type Operation, type ProjectedCheckpoint, type SliceChange } from "./anchored-slices";
import { applySliceSteps } from "./slice-steps";

type Guard = {
  id: string;
  parent: string | null;
  type: string;
  attrs?: string;
  neighbors?: (string | null)[];
};
export type ResolvedIntent = { change: SliceChange; guards: Guard[]; observed?: string[] }[];

function neighbors(model: AnchoredSlices, placement: BlockSpan) {
  const siblings = model.index().spans.filter(span => span.parent === placement.parent);
  const index = siblings.indexOf(placement);
  return [siblings[index - 1]?.id ?? null, siblings[index + 1]?.id ?? null];
}

function preconditions(model: AnchoredSlices, operations: Operation[]) {
  const anchors = new Map<string, Guard>();
  const expect = (id: string | undefined, attrs = false, position = false) => {
    const placement = id && model.index().byId.get(id);
    // A preceding operation in the same layout record can allocate this ID.
    if (!placement) return;
    const previous = anchors.get(placement.id);
    anchors.set(placement.id, {
      ...previous, id: placement.id, parent: placement.parent, type: placement.block.type,
      ...(attrs ? { attrs: JSON.stringify(placement.block.attrs ?? {}) } : {}),
      ...(position ? { neighbors: neighbors(model, placement) } : {}),
    });
  };
  for (const op of operations) {
    switch (op.kind) {
      case "split":
      case "splitItem":
      case "remove": expect(op.id); break;
      case "attrs":
      case "convert": expect(op.id, true); break;
      case "join":
        if (!op.edges) op.siblings.forEach(id => expect(id));
        break;
      case "wrap": op.siblings.forEach(id => expect(id)); break;
      case "lift": expect(op.container); op.siblings.forEach(id => expect(id)); break;
      case "move": expect(op.id, false, true);
        expect(op.before ?? op.after); break;
      case "insertAtom":
      case "insertBlock": expect(op.before ?? op.after); break;
    }
  }
  return [...anchors.values()];
}

export function intentRecorder(intent: ResolvedIntent, strictSources = false) {
  return (change: SliceChange, current: AnchoredSlices) => {
    if (change.kind === "layout" && change.operations.length === 1 && !change.sources) {
      const op = change.operations[0];
      if (op.kind === "join" && op.siblings.length === 1 && !op.insertion) {
        intent.push({ change: { kind: "layout", operations: [{ kind: "mask", items: op.mask }] }, guards: [],
          ...(strictSources ? { observed: op.mask } : {}) });
        return;
      }
    }
    intent.push({ change, guards: change.kind === "layout" ? preconditions(current, change.operations) : [] });
  };
}

/** Resolve numeric positions only in the original, digest-checked checkpoint. */
export function captureIntent(update: Uint8Array | ProjectedCheckpoint, actor: number, steps: unknown[], allocate: () => string): ResolvedIntent {
  const doc = new Y.Doc({ gc: false });
  const intent: ResolvedIntent = [];
  let model: AnchoredSlices | undefined;
  try {
    if (update instanceof Uint8Array) {
      Y.applyUpdate(doc, update);
      model = new AnchoredSlices(doc, intentRecorder(intent), true);
    } else model = update.open(doc, intentRecorder(intent), true);
    doc.clientID = actor;
    applySliceSteps(model, steps, allocate, true);
    return intent;
  } finally { model?.destroy(); doc.destroy(); }
}

export function applyIntent(model: AnchoredSlices, intent: ResolvedIntent, allocate: () => string) {
  model.batch(allocate, () => {
    for (const { change, guards, observed } of intent) {
      if (observed?.some(item => !model.hasTextItem(item))) throw new Error("An observed item was never admitted");
      for (const guard of guards) {
        const current = model.index().byId.get(guard.id);
        if (!current || current.parent !== guard.parent || current.block.type !== guard.type ||
            (guard.attrs !== undefined && JSON.stringify(current.block.attrs ?? {}) !== guard.attrs) ||
            (guard.neighbors && JSON.stringify(neighbors(model, current)) !== JSON.stringify(guard.neighbors))) {
          throw new Error("The original structural placement changed");
        }
      }
      if (change.kind === "insert") {
        if (!model.position(change.at)) throw new Error("The original text anchor is no longer live");
        model.insert(change.at, change.text, change.marks);
        continue;
      }
      const operations = change.operations.map(operation => {
        if (operation.kind === "join" && operation.edges) {
          const left = model.position(operation.edges.left);
          const right = model.position(operation.edges.right);
          if (!left || !right || left.block === right.block) throw new Error("The original join edges no longer meet");
          return { ...operation, siblings: [left.block, right.block] };
        }
        if (operation.kind === "inline") {
          if (!model.hasInlineTarget(operation.at) ||
              operation.mask.some(item => !model.hasTextItem(item))) {
            throw new Error("The original insertion source or observed item was never admitted");
          }
          return operation;
        }
        if (operation.kind !== "split") return operation;
        const point = model.position(operation.at);
        if (!point || point.block !== operation.id) throw new Error("The original split boundary moved");
        const { slice } = model.blockPoint(point.block, point.offset, operation.at.cut.assoc);
        return { ...operation, slice };
      });
      model.apply(operations, change.sources);
    }
  });
}
