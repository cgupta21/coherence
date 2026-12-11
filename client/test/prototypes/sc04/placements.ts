import { projectRichBody, type BlockId, type CanonicalRichBody, type Placement } from "./rich-body";

type Parent = BlockId | null;
export type MovePlacement = {
  slot: Placement;
  from: Parent;
  to: Parent;
  // Destination neighbors in the list after removing the moving slot.
  left: Placement | null;
  right: Placement | null;
};

function sameSlot(a: Placement | null, b: Placement | null) {
  return a === null || b === null ? a === b : a.kind === b.kind && a.id === b.id;
}

/** Pure reference planner. A caller must still serialize commits against a revision. */
export function planPlacementMove(body: CanonicalRichBody, move: MovePlacement): CanonicalRichBody {
  projectRichBody(body);
  const children = (parent: Parent) => {
    if (parent === null) return body.root;
    const record = Object.hasOwn(body.blocks, parent) ? body.blocks[parent] : undefined;
    if (record?.kind !== "container") throw new Error("Move parent is not a canonical container");
    return record.children;
  };

  const source = children(move.from);
  const position = source.findIndex(slot => sameSlot(slot, move.slot));
  if (position < 0) throw new Error("Move source has changed");
  const slot = source[position];
  const remaining = [...source.slice(0, position), ...source.slice(position + 1)];
  const destination = move.from === move.to ? remaining : children(move.to);
  const left = move.left === null ? -1 : destination.findIndex(slot => sameSlot(slot, move.left));
  if ((move.left !== null && left === -1) || !sameSlot(destination[left + 1] ?? null, move.right)) {
    throw new Error("Move destination gap has changed");
  }
  const next = { ...body, blocks: { ...body.blocks } };
  const place = (parent: Parent, slots: Placement[]) => {
    if (parent === null) next.root = slots;
    else {
      const record = next.blocks[parent];
      if (record.kind !== "container") throw new Error("Move parent is not a canonical container");
      next.blocks[parent] = { ...record, children: slots };
    }
  };
  if (move.from !== move.to) place(move.from, remaining);
  place(move.to, [...destination.slice(0, left + 1), slot, ...destination.slice(left + 1)]);
  // Reject orphaned descendants, self moves and invalid parent/child shapes.
  projectRichBody(next);
  return next;
}
