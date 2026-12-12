import * as Y from "yjs";
import { AnchoredSlices, type ProjectedCheckpoint, type RecordChange } from "./anchored-slices";
import { intentRecorder, type ResolvedIntent } from "./rebase-intent";
import { applySliceSteps } from "./slice-steps";

export type OfflineEdit = { kind: "steps"; steps: unknown[] } | { kind: "undo" | "redo" };
export type OfflineCommand = { kind: "offline"; ordinal: number; parent: string | null; edit: OfflineEdit };
export type OfflineAction = { kind: "offline-resolved"; ordinal: number } &
  ({ edit: "steps"; intent: ResolvedIntent } | { edit: "undo" | "redo"; target: number });

export const MAX_OFFLINE_COMMANDS = 32;
export function offlineClient(actor: number, ordinal: number) {
  // Fresh source structs must have identical Yjs IDs on the author branch
  // and the authority. Keep this namespace separate from ordinary writers.
  const index = actor - 2 ** 32;
  if (!Number.isSafeInteger(index) || index < 0 || index >= 2 ** 40 ||
      !Number.isInteger(ordinal) || ordinal < 1 || ordinal >= 4096) throw new Error("Invalid offline identity");
  return 2 ** 52 + index * 4096 + ordinal;
}

export function offlineAllocator(actor: number, ordinal: number) {
  let sequence = 0;
  return () => `offline:${actor}:${ordinal}:${++sequence}`;
}

/** Private authorship state. Only translated, validated intents leave it. */
export class OfflineBranch {
  readonly doc = new Y.Doc({ gc: false });
  readonly model: AnchoredSlices;
  private readonly undo: number[] = [];
  private readonly redo: number[] = [];
  private intent: ResolvedIntent = [];

  constructor(update: Uint8Array | ProjectedCheckpoint, private readonly actor: number) {
    const record: RecordChange = (change, model) => intentRecorder(this.intent, true)(change, model);
    try {
      if (update instanceof Uint8Array) {
        Y.applyUpdate(this.doc, update);
        if (!AnchoredSlices.hasFormat(this.doc)) throw new Error("Invalid offline author checkpoint");
        this.model = new AnchoredSlices(this.doc, record, true);
      } else {
        this.model = update.open(this.doc, record, true);
      }
    } catch (error) {
      this.doc.destroy();
      throw error;
    }
  }

  perform(edit: OfflineEdit, ordinal: number): OfflineAction {
    this.doc.clientID = offlineClient(this.actor, ordinal);
    this.intent = [];
    if (edit.kind === "steps") {
      applySliceSteps(this.model, edit.steps, offlineAllocator(this.actor, ordinal), "offline");
      const empty = !this.intent.length;
      if (empty) throw new Error("The edit has no durable change");
      this.undo.push(ordinal);
      this.redo.length = 0;
      return { kind: "offline-resolved", ordinal, edit: "steps", intent: this.intent };
    }
    const undo = edit.kind === "undo";
    const from = undo ? this.undo : this.redo, to = undo ? this.redo : this.undo;
    const target = from.at(-1);
    if (target === undefined || !(undo ? this.model.undo() : this.model.redo())) {
      throw new Error("No eligible local change in this offline branch");
    }
    from.pop();
    to.push(target);
    return { kind: "offline-resolved", ordinal, edit: edit.kind, target };
  }

  historyEligibility() { return { undo: this.undo.length > 0, redo: this.redo.length > 0 }; }

  destroy() { this.model.destroy(); this.doc.destroy(); }
}
