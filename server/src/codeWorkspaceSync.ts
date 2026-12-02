import * as Y from "yjs";
import { LEGACY_CODE_ROOTS } from "./codeWorkspace";

/**
 * Legacy path-map slots are immutable on the wire. Character edits inside their
 * existing Y.Text objects are allowed. Reject the complete update before applying
 * it so an old offline rename cannot remove a slot or be acknowledged.
 */
export function compatibleCodeUpdate(doc: Y.Doc, update: Uint8Array): boolean {
  const { structs, ds } = Y.decodeUpdate(update);
  const roots = new Set<unknown>(LEGACY_CODE_ROOTS.map((name) => doc.getMap(name)));
  const state = (client: number) => Y.getState(doc.store, client);
  const introduced = new Map<number, Array<(typeof structs)[number]>>();
  for (const struct of structs) {
    if (struct.id.clock + struct.length <= state(struct.id.client)) continue;
    const sequence = introduced.get(struct.id.client);
    if (sequence) sequence.push(struct);
    else introduced.set(struct.id.client, [struct]);
  }

  const known = (id: Y.ID) => id.clock < state(id.client);
  const incoming = (id: Y.ID) => {
    const sequence = introduced.get(id.client);
    if (!sequence) return undefined;
    let lo = 0;
    let hi = sequence.length;
    while (lo < hi) {
      const middle = (lo + hi) >>> 1;
      const struct = sequence[middle];
      if (id.clock < struct.id.clock) hi = middle;
      else if (id.clock >= struct.id.clock + struct.length) lo = middle + 1;
      else return struct;
    }
  };

  const checked = new Set<Y.Item>();
  for (const [client, sequence] of introduced) {
    let clock = state(client);
    for (const struct of sequence) {
      if (struct.id.clock > clock || struct instanceof Y.Skip) return false;
      clock = struct.id.clock + struct.length;
      let item = struct instanceof Y.Item ? struct : undefined;
      while (item && !checked.has(item)) {
        checked.add(item);
        const parent: unknown = item.parent;
        if (LEGACY_CODE_ROOTS.some((name) => name === parent)) return false;

        // Updates omit parent information when it can be inferred from a neighboring item.
        for (const anchor of [item.origin, item.rightOrigin]) {
          if (anchor && !known(anchor) && !(incoming(anchor) instanceof Y.Item)) return false;
        }
        const neighbor: Y.ID | null = item.origin ?? item.rightOrigin;
        if (!neighbor) {
          if (parent instanceof Y.ID) {
            const container = known(parent) ? Y.getItem(doc.store, parent) : incoming(parent);
            // A legacy client may have replaced this entire text before the rollout.
            // Applying text edits to that dead container would otherwise appear to save.
            if (!(container instanceof Y.Item) || container.deleted) return false;
          }
          break;
        }
        if (known(neighbor)) {
          const original = Y.getItem(doc.store, neighbor);
          if (!(original instanceof Y.Item) || roots.has(original.parent) ||
            (original.parent instanceof Y.AbstractType && original.parent._item?.deleted)) return false;
          break;
        }
        const next = incoming(neighbor);
        if (!(next instanceof Y.Item)) return false;
        item = next;
      }
    }
  }

  for (const name of LEGACY_CODE_ROOTS) {
    // Y.Map's integrated slot IDs distinguish deleting a path from edits inside its Y.Text.
    for (const item of doc.getMap(name)._map.values()) {
      if (item.deleted) continue;
      const deleted = ds.clients.get(item.id.client);
      if (deleted?.some(({ clock, len }) => item.id.clock >= clock && item.id.clock < clock + len)) return false;
    }
  }
  return true;
}

