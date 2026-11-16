import * as Y from "yjs";
import { digest } from "lib0/hash/sha256";

type TextReference = { sharedText: string };
const reference = (v: unknown): v is TextReference =>
  !!v && typeof v === "object" && "sharedText" in v && typeof v.sharedText === "string";

export function readTextField(map: Y.Map<unknown>, key: string): string {
  const value = map.get(key);
  if (reference(value)) return map.doc!.getText(value.sharedText).toString();
  return typeof value === "string" ? value : value instanceof Y.Text ? value.toString() : "";
}

/** Named root types give simultaneous first edits to an empty field the SAME text identity. */
export function textField(map: Y.Map<unknown>, key: string): Y.Text {
  const value = map.get(key);
  if (value instanceof Y.Text) return value;
  const doc = map.doc!;
  if (reference(value)) return doc.getText(value.sharedText);
  const position = Y.createRelativePositionFromTypeIndex(map, 0);
  const owner = position.type ? [position.type.client, position.type.clock] : position.tname;
  const name = `coherence:text:${JSON.stringify([owner, key])}`;
  const text = doc.getText(name);
  doc.transact((tr) => {
    if (typeof value === "string" && value) {
      // Old caches contain strings. Give their common baseline identical CRDT ids even
      // when two devices upgrade offline. Never reuse this id for actual user edits.
      const bytes = digest(new TextEncoder().encode(JSON.stringify([name, value])));
      let id = bytes[0] & 15;
      for (let i = 1; i < 7; i++) id = id * 256 + bytes[i];
      const seed = new Y.Doc();
      seed.clientID = id + 0x100000000; // outside Yjs's randomly generated 32-bit client ids
      seed.getText(name).insert(0, value);
      const local = tr.local;
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed));
      tr.local = local;
      seed.destroy();
    }
    map.set(key, { sharedText: name });
  }, "text-field-upgrade");
  return text;
}

export function replaceText(text: Y.Text, next: string) {
  const prev = text.toString();
  let start = 0, end = prev.length, nextEnd = next.length;
  while (start < end && start < nextEnd && prev[start] === next[start]) start++;
  while (end > start && nextEnd > start && prev[end - 1] === next[nextEnd - 1]) { end--; nextEnd--; }
  // Do not split a UTF-16 surrogate pair at a diff boundary.
  if (start > 0 && /[\uD800-\uDBFF]/.test(prev[start - 1])) start--;
  if (end < prev.length && end > 0 && /[\uD800-\uDBFF]/.test(prev[end - 1])) { end++; nextEnd++; }
  if (end > start) text.delete(start, end - start);
  if (nextEnd > start) text.insert(start, next.slice(start, nextEnd));
}

/** An editing buffer with its own CRDT history: committing it cannot delete unseen remote edits. */
export class TextDraft {
  readonly doc = new Y.Doc();
  readonly text: Y.Text;
  constructor(readonly shared: Y.Text) {
    Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(shared.doc!));
    const position = Y.createRelativePositionFromTypeIndex(shared, 0);
    if (position.tname) this.doc.getText(position.tname);
    this.text = Y.createAbsolutePositionFromRelativePosition(position, this.doc)!.type as Y.Text;
  }
  get value() { return this.text.toString(); }
  set(value: string) { this.doc.transact(() => replaceText(this.text, value)); }
  commit(origin: unknown) {
    Y.applyUpdate(this.shared.doc!, Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(this.shared.doc!)), origin);
  }
  refresh() { Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(this.shared.doc!, Y.encodeStateVector(this.doc))); }
  destroy() { this.doc.destroy(); }
}

/** String facade for spreadsheet operations. Empty cells retain their text identity for offline peers. */
export class TextFields {
  constructor(readonly map: Y.Map<unknown>) {}
  get(key: string) { return readTextField(this.map, key) || undefined; }
  set(key: string, value: string) { replaceText(textField(this.map, key), value); }
  delete(key: string) { if (this.map.has(key)) this.set(key, ""); }
  *keys() { for (const key of this.map.keys()) if (this.get(key) !== undefined) yield key; }
  forEach(fn: (value: string, key: string) => void) { for (const key of this.keys()) fn(this.get(key)!, key); }
  get size() { return [...this.keys()].length; }
  clear() { for (const key of this.keys()) this.delete(key); }
  *texts() {
    for (const value of this.map.values()) {
      if (reference(value)) yield this.map.doc!.getText(value.sharedText);
      else if (value instanceof Y.Text) yield value;
    }
  }
}
