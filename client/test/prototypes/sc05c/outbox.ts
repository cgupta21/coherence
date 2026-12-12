import { MAX_OFFLINE_COMMANDS, OfflineBranch, type OfflineCommand, type OfflineEdit } from "../sc04d/offline-branch";
import type { ProjectedCheckpoint } from "../sc04d/anchored-slices";
import { decodeCheckpoint, type Fence, type Pending } from "../sc05b/command-client";

const MAX_ENVELOPE_BYTES = 1536 * 1024;
const MAX_EDITS_BYTES = 96 * 1024;
const MAX_SINGLE_EDIT_BYTES = 60 * 1024;
const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
export const readUpdate = decodeCheckpoint;
export function writeUpdate(update: Uint8Array) {
  const native = (update as Uint8Array & { toBase64?(): string }).toBase64;
  if (native) return native.call(update);
  let text = "";
  for (let offset = 0; offset < update.length; offset += 8192) text += String.fromCharCode(...update.subarray(offset, offset + 8192));
  return btoa(text);
}
type Item = OfflineCommand & { id: string; outcome?: "accepted" | "recover"; reason?: string };
type HistoryRequest = { id: string; command: { kind: "undo" | "redo" } };
type Branch = { base: Fence; checkpoint: string; writerId: string; actor: number; items: Item[]; blocked?: string; history?: HistoryRequest };
type Stored = { version: 1 | 2; clientId: string; lastOrdinal: number; writer?: string; branch?: Branch; recovery?: Branch };

/** One atomic browser storage envelope. The caller must hold the scope lock. */
export class Outbox {
  private stored: Stored;
  private loaded?: OfflineBranch;
  private prepared?: ProjectedCheckpoint;

  constructor(private readonly key: string, private readonly storage: Pick<Storage, "getItem" | "setItem">) {
    const raw = storage.getItem(key);
    if (raw && bytes(raw) > MAX_ENVELOPE_BYTES) throw new Error("The stored offline draft exceeds the supported size");
    this.stored = raw ? JSON.parse(raw) : { version: 1, clientId: crypto.randomUUID(), lastOrdinal: 0 };
    if (this.stored.version !== 1 && this.stored.version !== 2) throw new Error("The offline draft version requires recovery");
    if (this.stored.branch) this.loaded = this.rebuild(this.stored.branch);
  }

  get clientId() { return this.stored.clientId; }
  get active() { return this.stored.branch; }
  get hasEdits() { return Boolean(this.active?.history || this.active?.items.length); }
  get pendingCount() { return Number(Boolean(this.active?.history)) + (this.active?.items.filter(item => !item.outcome).length ?? 0); }
  get branch() {
    if (this.active) this.loaded ??= this.prepared ? new OfflineBranch(this.prepared, this.active.actor) : this.rebuild(this.active);
    return this.loaded;
  }
  get hasRecovery() { return Boolean(this.stored.recovery || this.active?.blocked || this.active?.items.some(item => item.outcome === "recover")); }
  get size() { return bytes(JSON.stringify(this.stored)); }

  private save(next: Stored) {
    // A v1 reader ignores unknown branch fields. Fence it out while an
    // active or archived online history request depends on the new field.
    const version = next.branch?.history || next.recovery?.history ? 2 : 1;
    if (next.version !== version) next = { ...next, version };
    const serialized = JSON.stringify(next);
    // UTF-8 needs at most three bytes per UTF-16 code unit. Large envelopes
    // still use the exact byte count, including any Unicode edits.
    if (serialized.length * 3 > MAX_ENVELOPE_BYTES && bytes(serialized) > MAX_ENVELOPE_BYTES) {
      throw new Error("Offline storage limit reached. Save the recovery draft before continuing.");
    }
    this.storage.setItem(this.key, serialized);
    this.stored = next;
  }

  private rebuild(record: Branch) {
    const branch = new OfflineBranch(readUpdate(record.checkpoint), record.actor);
    try {
      for (const item of record.items) branch.perform(item.edit, item.ordinal);
      return branch;
    } catch (error) {
      branch.destroy();
      throw error;
    }
  }

  start(base: Fence, checkpoint: string | (() => ProjectedCheckpoint), writer: { id: string; actor: number }) {
    if (this.hasEdits || this.active?.blocked) return;
    if (this.active?.base.digest === base.digest && this.active.base.revision === base.revision &&
        this.active.base.generation === base.generation && this.active.writerId === writer.id) return;
    const prepared = typeof checkpoint === "function" ? checkpoint() : undefined;
    const record = { base, checkpoint: typeof checkpoint === "string" ? checkpoint : writeUpdate(prepared!.bytes),
      writerId: writer.id, actor: writer.actor, items: [] };
    const staged = prepared ? undefined : this.rebuild(record);
    try {
      this.save({ ...this.stored, writer: writer.id,
        lastOrdinal: writer.id === this.stored.writer ? this.stored.lastOrdinal : 0, branch: record });
    } catch (error) { staged?.destroy(); throw error; }
    this.close();
    this.loaded = staged;
    this.prepared = prepared;
  }

  enqueue(edit: OfflineEdit) {
    const record = this.active;
    if (!record || record.blocked) throw new Error("Review the existing offline recovery draft");
    if (record.items.length + Number(Boolean(record.history)) >= MAX_OFFLINE_COMMANDS) throw new Error("Offline command limit reached. Reconnect or download the draft.");
    if (bytes(JSON.stringify(edit)) > MAX_SINGLE_EDIT_BYTES) throw new Error("This edit exceeds the offline payload limit");
    const ordinal = this.stored.lastOrdinal + 1;
    const item: Item = { id: crypto.randomUUID(), kind: "offline", ordinal, parent: record.items.at(-1)?.id ?? null, edit };
    const next = { ...record, items: [...record.items, item] };
    if (bytes(JSON.stringify(next.items)) > MAX_EDITS_BYTES) throw new Error("Offline edit storage limit reached. Reconnect or download the draft.");
    // The view suspends projection until storage commits. Reconstruct the
    // previous version only if a compound edit or the storage write fails.
    const branch = this.branch!;
    try {
      branch.perform(edit, ordinal);
      this.save({ ...this.stored, lastOrdinal: ordinal, branch: next });
    } catch (error) {
      branch.destroy();
      this.loaded = this.rebuild(record);
      throw error;
    }
  }

  // Online history addresses the registered writer's committed undo stack.
  // A fresh private branch only has undo targets for its own offline edits.
  historyEligibility() {
    if (!this.active?.items.length || this.active.blocked || this.active.history) return;
    return this.branch?.historyEligibility();
  }

  enqueueHistory(kind: "undo" | "redo") {
    const branch = this.active;
    if (!branch || branch.blocked || this.hasEdits) throw new Error("Wait for synchronization before using history.");
    this.save({ ...this.stored, branch: { ...branch, history: { id: crypto.randomUUID(), command: { kind } } } });
  }

  pending(): Pending | undefined {
    const record = this.active;
    if (!record || record.blocked) return;
    if (record.history) return { ...record.history, base: record.base, writerId: record.writerId };
    const item = record.items.find(entry => !entry.outcome);
    if (!item) return;
    const { ordinal, parent, edit, id } = item;
    return { id, writerId: record.writerId, base: record.base, command: { kind: "offline", ordinal, parent, edit } };
  }

  acknowledge(id: string, reason?: string, blocked = false) {
    const branch = this.active;
    if (!branch || this.pending()?.id !== id) return;
    if (branch.history?.id === id) {
      this.save({ ...this.stored, branch: reason ? { ...branch, blocked: reason } : { ...branch, history: undefined } });
      return;
    }
    const items = branch.items.map((item): Item => item.id === id
      ? { ...item, outcome: reason ? "recover" : "accepted", ...(reason ? { reason } : {}) } : item);
    this.save({ ...this.stored, branch: { ...branch, items, ...(blocked ? { blocked: reason } : {}) } });
  }

  retireEmptyHistory(id: string) {
    if (this.active?.history?.id !== id || this.pending()?.id !== id) return false;
    this.acknowledge(id);
    return true;
  }

  freeze(reason: string) {
    const branch = this.active;
    if (branch && !branch.blocked && (branch.history || branch.items.some(item => item.outcome !== "accepted"))) {
      this.save({ ...this.stored, branch: { ...branch, blocked: reason } });
    }
  }

  settle() {
    const branch = this.active;
    if (!branch?.items.length || branch.blocked || this.pending()) return false;
    const conflicts = branch.items.some(item => item.outcome === "recover");
    if (conflicts && this.stored.recovery) {
      this.freeze("Two offline branches now require recovery. Download them before continuing.");
      return false;
    }
    const recovery = conflicts ? branch : this.stored.recovery;
    this.save({ ...this.stored, branch: undefined, recovery });
    this.close();
    return true;
  }

  archiveClosedGeneration(generation: string) {
    const branch = this.active;
    if (!branch?.blocked || branch.base.generation === generation || this.stored.recovery) return false;
    // Retain the complete authored branch, including any dependent edits
    // behind the terminal rejection, before opening the new generation.
    this.save({ ...this.stored, branch: undefined, recovery: branch });
    this.close();
    return true;
  }

  export() {
    const active = this.hasEdits ? { ...this.active!, authoredDocument: this.branch?.model.document.toJSON() } : null;
    if (!this.stored.recovery) return active;
    const saved = this.rebuild(this.stored.recovery);
    try {
      return { ...this.stored.recovery, authoredDocument: saved.model.document.toJSON(), ...(active ? { active } : {}) };
    } finally { saved.destroy(); }
  }

  clearRecovered() {
    if (!this.hasRecovery) return;
    const dropActive = Boolean(this.active?.blocked || (this.active?.items.length && !this.pending()));
    this.save({ ...this.stored, recovery: undefined, ...(dropActive ? { branch: undefined } : {}) });
    if (dropActive) this.close();
  }

  close() {
    this.loaded?.destroy();
    this.loaded = undefined;
    this.prepared = undefined;
  }
}
