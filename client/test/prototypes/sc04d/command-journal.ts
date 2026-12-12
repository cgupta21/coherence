import { createHash } from "node:crypto";
import { Step } from "@tiptap/pm/transform";
import * as Y from "yjs";
import { AnchoredSlices, type Block, type Point, type ProjectedCheckpoint } from "./anchored-slices";
import { applySliceSteps } from "./slice-steps";
import { legacyRichSchema } from "../sc04/legacy-schema";
import { applyIntent, captureIntent, type ResolvedIntent } from "./rebase-intent";
import { OfflineBranch, offlineAllocator, offlineClient, type OfflineAction, type OfflineCommand } from "./offline-branch";

type DirectCommand = { kind: "steps" | "intent"; steps: unknown[] } | { kind: "undo" | "redo" };
export type Command = DirectCommand | OfflineCommand;
type Action = DirectCommand | OfflineAction | { kind: "resolved"; intent: ResolvedIntent };
export type JournalEntry = { actor: number; revision: number; action: Action };
class EmptyCommandHistoryError extends Error {}

/** Replay stack depth for one writer's ordered journal. Admission still checks the effect on peer edits. */
export function commandHistoryEligibility(actions: string[]) {
  let undo = 0;
  let redo = 0;
  for (const kind of actions) {
    if (kind === "undo") {
      if (undo === 0) throw new Error("Invalid accepted undo history");
      undo--;
      redo++;
    } else if (kind === "redo") {
      if (redo === 0) throw new Error("Invalid accepted redo history");
      redo--;
      undo++;
    } else {
      undo++;
      redo = 0;
    }
  }
  return { undo: undo > 0, redo: redo > 0 };
}
type Writer = { model: AnchoredSlices; undo: number[]; redo: number[] };
type Replay = {
  doc: Y.Doc;
  writers: Map<number, Writer>;
  offlineRevisions: Map<number, number>;
  checkpoints: Map<number, ProjectedCheckpoint>;
};
type WarmReplay = Replay & {
  generation: string; baseDigest: string; headDigest: string; historyDigest: string; encodedBytes: number;
  baseCheckpoint: ProjectedCheckpoint; checkpoint: ProjectedCheckpoint; references: Set<string>;
  projector: AnchoredSlices;
};
type PrivateReplay = { docId: string; generation: string; baseDigest: string; historyDigest: string; branch: OfflineBranch; bytes: number };
const warmReplays = new Map<string, WarmReplay>();
const privateReplays = new Map<string, PrivateReplay>();
const WARM_DOCUMENTS = 4;
const WARM_AUTHOR_REVISIONS = 4;
// Share the previous worst-case encoded allowance across active documents.
// It covers each live checkpoint estimate and the retained author checkpoints.
const WARM_ENCODED_BYTES = WARM_DOCUMENTS * (1 + WARM_AUTHOR_REVISIONS) * 128 * 1024;
const WARM_HISTORY_BYTES = 256 * 1024;
const PRIVATE_WRITERS = 4;
const PRIVATE_BYTES = 512 * 1024;

function disposeReplay(state: Replay) {
  for (const writer of state.writers.values()) writer.model.destroy();
  state.doc.destroy();
}

export function evictCommandReplay(docId?: string) {
  for (const [key, replay] of privateReplays) {
    if (docId !== undefined && replay.docId !== docId) continue;
    replay.branch.destroy();
    privateReplays.delete(key);
  }
  if (docId === undefined) {
    for (const replay of warmReplays.values()) disposeReplay(replay);
    warmReplays.clear();
  } else {
    const replay = warmReplays.get(docId);
    if (replay) disposeReplay(replay);
    warmReplays.delete(docId);
  }
}

const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) =>
  item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : item);
function matchesDecoded(value: unknown, decoded: unknown): boolean {
  if (Array.isArray(value)) {
    return Array.isArray(decoded) && decoded.length === value.length &&
      value.every((item, index) => matchesDecoded(item, decoded[index]));
  }
  if (value && typeof value === "object") {
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) return false;
    const record = decoded as Record<string, unknown>;
    return Object.entries(value).every(([key, child]) => Object.hasOwn(record, key) && matchesDecoded(child, record[key]));
  }
  return value === decoded;
}

export function seedAnchoredCheckpoint(root: Block[], content: Record<string, string>) {
  const doc = new Y.Doc({ gc: false });
  try {
    AnchoredSlices.seed(doc, root, content);
    return Y.encodeStateAsUpdate(doc);
  } finally { doc.destroy(); }
}

function checkFormat(doc: Y.Doc) {
  if (!AnchoredSlices.hasFormat(doc) || doc.getXmlFragment("default").length || doc.getMap("sc04:format").size) {
    throw new Error("Invalid anchored-slice checkpoint format");
  }
}

export function validateAnchoredCheckpoint(update: Uint8Array) {
  const doc = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(doc, update);
    checkFormat(doc);
    const model = new AnchoredSlices(doc);
    try { return model.layout().rejected.length === 0; }
    finally { model.destroy(); }
  } catch { return false; }
  finally { doc.destroy(); }
}

export function openAnchoredPresence(update: Uint8Array) {
  const doc = new Y.Doc({ gc: false });
  try { Y.applyUpdate(doc, update); checkFormat(doc); }
  catch (error) { doc.destroy(); throw error; }
  const model = new AnchoredSlices(doc);
  return {
    advance(delta: Uint8Array) { Y.applyUpdate(doc, delta); },
    resolve(point: { source: string; cut: unknown }) {
      try { return model.editorPosition(point as Point) !== null; }
      catch { return false; }
    },
    close() { model.destroy(); doc.destroy(); },
  };
}

function checkSteps(steps: unknown[]) {
  for (const serialized of steps) {
    const decoded = Step.fromJSON(legacyRichSchema, serialized).toJSON();
    // Schema defaults may appear on decode. Unused caller fields must not
    // enter a shared, durable journal as private client metadata.
    if (!matchesDecoded(serialized, decoded)) throw new Error("The editor step contains unsupported fields");
  }
}

function applyAnchoredCommand(model: AnchoredSlices, command: Exclude<Action, OfflineAction>, allocate: () => string) {
  if (command.kind === "steps" || command.kind === "intent") {
    checkSteps(command.steps);
    applySliceSteps(model, command.steps, allocate, command.kind === "intent");
  }
  else if (command.kind === "resolved") applyIntent(model, command.intent, allocate);
  else if (!(command.kind === "undo" ? model.undo() : model.redo())) throw new Error("There is no eligible change to undo or redo");
}

/** Server entry point. Both runtimes exchange bytes and plain data, never Yjs objects. */
export function admitAnchoredCommand(input: {
  generation: string;
  base: Uint8Array;
  entries: JournalEntry[];
  headDigest: string;
  author?: { revision: number; digest: string };
  next: Omit<JournalEntry, "action"> & { action: Command };
  offlineHistory?: OfflineCommand[];
  cacheId?: string;
}) {
  const replayStarted = performance.now();
  const cacheId = input.cacheId;
  const baseDigest = cacheId ? digest(input.base) : "";
  const history = cacheId ? canonical(input.entries) : "";
  const lastRevision = input.entries.length;
  let warm = cacheId ? warmReplays.get(cacheId) : undefined;
  const knownBase = warm?.headDigest === baseDigest ? warm.checkpoint
    : warm?.baseDigest === baseDigest ? warm.baseCheckpoint : undefined;
  if (cacheId) warmReplays.delete(cacheId);
  if (warm && (warm.generation !== input.generation || warm.headDigest !== input.headDigest ||
      warm.baseDigest !== baseDigest || warm.historyDigest !== digest(history) ||
      (input.author && input.author.revision !== 0 && input.author.revision !== lastRevision &&
        !warm.checkpoints.has(input.author.revision)))) {
    disposeReplay(warm);
    warm = undefined;
  }
  const state: Replay = warm ?? {
    doc: new Y.Doc({ gc: false }), writers: new Map(), offlineRevisions: new Map(), checkpoints: new Map(),
  };
  const { doc, writers, offlineRevisions, checkpoints } = state;
  let projector = warm?.projector;
  let retained = false;
  const modelFor = (actor: number) => {
    if (!Number.isSafeInteger(actor) || actor < 2 ** 32) throw new Error("Invalid durable writer identity");
    doc.clientID = actor;
    let writer = writers.get(actor);
    if (!writer) {
      writer = { model: new AnchoredSlices(doc, undefined, true), undo: [], redo: [] };
      writers.set(actor, writer);
    }
    if (projector && projector !== writer.model) writer.model.reuseProjection(projector);
    return writer;
  };
  function changeHistory(writer: Writer, undo: boolean) {
    const sources = [...writer.model.index().bySource.keys()];
    if (!(undo ? writer.model.undo() : writer.model.redo())) throw new Error("There is no eligible change to undo or redo");
    if (writer.model.layout().rejected.length || writer.model.hidSourceWithLaterText(sources)) {
      throw new Error("This history operation would hide a later contribution");
    }
  }
  function run(entry: JournalEntry) {
    const writer = modelFor(entry.actor);
    let sequence = 0;
    if (entry.action.kind === "offline-resolved") {
      const action = entry.action;
      doc.clientID = offlineClient(entry.actor, action.ordinal);
      if (action.edit === "steps") {
        applyIntent(writer.model, action.intent, offlineAllocator(entry.actor, action.ordinal));
        writer.undo.push(entry.revision);
        offlineRevisions.set(entry.revision, action.ordinal);
        writer.redo.length = 0;
      } else {
        const undo = action.edit === "undo";
        const stack = undo ? writer.undo : writer.redo;
        const change = stack.at(-1);
        if (change === undefined || offlineRevisions.get(change) !== action.target) {
          throw new Error("The intended offline undo target is unavailable");
        }
        changeHistory(writer, undo);
        stack.pop();
        (undo ? writer.redo : writer.undo).push(change);
      }
    } else if (entry.action.kind !== "undo" && entry.action.kind !== "redo") {
      applyAnchoredCommand(writer.model, entry.action, () => input.generation + ":" + entry.revision + ":" + ++sequence);
      writer.undo.push(entry.revision);
      writer.redo.length = 0;
    } else {
      const undo = entry.action.kind === "undo";
      const stack = undo ? writer.undo : writer.redo;
      const change = stack.at(-1);
      if (change === undefined) throw new EmptyCommandHistoryError("No eligible command in this generation");
      changeHistory(writer, undo);
      stack.pop();
      (undo ? writer.redo : writer.undo).push(change);
    }
    return projector = writer.model;
  }
  const media = (model: AnchoredSlices) => {
    const refs = new Set<string>();
    model.document.descendants(node => {
      if (["image", "video", "audio", "attachment"].includes(node.type.name)) refs.add(String(node.attrs.src));
    });
    return refs;
  };
  try {
    let probe: AnchoredSlices | undefined;
    if (!warm) {
      if (knownBase) probe = knownBase.open(doc);
      else {
        Y.applyUpdate(doc, input.base);
        probe = new AnchoredSlices(doc);
      }
      projector = probe;
    }
    try {
      checkFormat(doc);
      const baseCheckpoint = warm?.baseCheckpoint ?? knownBase ?? probe!.captureCheckpoint();
      let authoredCheckpoint = input.author?.revision === 0 ? baseCheckpoint : undefined;
      if (!warm) {
        for (const [index, entry] of input.entries.entries()) {
          if (entry.revision !== index + 1) throw new Error("Noncontiguous authority journal");
          const model = run(entry);
          if (entry.revision === input.author?.revision && entry.revision !== lastRevision) {
            authoredCheckpoint = model.captureCheckpoint();
          }
        }
      } else if (input.author && input.author.revision !== 0) {
        authoredCheckpoint = checkpoints.get(input.author.revision);
      }
      const before = warm?.checkpoint ?? (lastRevision ? projector!.captureCheckpoint() : baseCheckpoint);
      if (input.author?.revision === lastRevision) authoredCheckpoint = before;
      const authored = authoredCheckpoint?.bytes;
      if (input.next.revision !== lastRevision + 1 || (!warm && digest(before.bytes) !== input.headDigest)) {
        throw new Error("Authority journal differs from the saved checkpoint");
      }
      const previous = warm?.references ?? media(projector!);
      const vector = Y.encodeStateVector(doc);
      let replayMs = performance.now() - replayStarted;
      let model: AnchoredSlices;
      let entry: JournalEntry;
      let offlineAuthored = false;
      try {
        const { action } = input.next;
        if (input.author && (!authored || digest(authored) !== input.author.digest || action.kind === "steps")) {
          return { rejection: "The command authoring checkpoint does not match retained history", conflict: true } as const;
        }
        if (action.kind === "offline") {
          if (!authored || !input.author) throw new Error("Missing offline authorship checkpoint");
          const authorReplayStarted = performance.now();
          const history = input.offlineHistory ?? [];
          const privateKey = cacheId ? cacheId + ":" + input.next.actor : undefined;
          let saved = privateKey ? privateReplays.get(privateKey) : undefined;
          if (privateKey) privateReplays.delete(privateKey);
          if (saved && (saved.generation !== input.generation || saved.baseDigest !== input.author.digest ||
              saved.historyDigest !== digest(canonical(history)))) {
            saved.branch.destroy();
            saved = undefined;
          }
          const branch = saved?.branch ?? new OfflineBranch(authoredCheckpoint ?? authored, input.next.actor);
          let keepBranch = false;
          try {
            if (!saved) for (const predecessor of history) branch.perform(predecessor.edit, predecessor.ordinal);
            replayMs += performance.now() - authorReplayStarted;
            if (action.edit.kind === "steps") checkSteps(action.edit.steps);
            const planned = branch.perform(action.edit, action.ordinal);
            entry = { ...input.next, action: JSON.parse(canonical(planned)) };
            offlineAuthored = true;
            // Reuse the exact private parent chain, including commands that
            // were authored successfully but conflicted on the live document.
            if (cacheId && privateKey) {
              const bytes = Y.encodeStateAsUpdate(branch.doc).length;
              if (bytes <= PRIVATE_BYTES) {
                let resident = [...privateReplays.values()].reduce((sum, replay) => sum + replay.bytes, 0);
                while (privateReplays.size >= PRIVATE_WRITERS || resident + bytes > PRIVATE_BYTES) {
                  const key = privateReplays.keys().next().value!;
                  const replay = privateReplays.get(key)!;
                  resident -= replay.bytes;
                  replay.branch.destroy();
                  privateReplays.delete(key);
                }
                privateReplays.set(privateKey, { docId: cacheId, generation: input.generation, baseDigest: input.author.digest,
                  historyDigest: digest(canonical([...history, action])), branch, bytes });
                keepBranch = true;
              }
            }
          } finally { if (!keepBranch) branch.destroy(); }
        } else if (input.author && action.kind === "intent" && authored) {
          checkSteps(action.steps);
          let seq = 0;
          const planned = captureIntent(authoredCheckpoint ?? authored, input.next.actor, action.steps,
            () => input.generation + ":" + input.next.revision + ":intent:" + ++seq);
          // Yjs serializes map values in key order. Apply the same order
          // that a replay will receive from the persisted journal.
          entry = { ...input.next, action: JSON.parse(canonical({ kind: "resolved", intent: planned })) };
        } else entry = { ...input.next, action };
        model = run(entry);
        if (model.layout().rejected.length) throw new Error("The command would hide a structural contribution");
      }
      catch (error) {
        return { rejection: error instanceof Error ? error.message : String(error),
          conflict: input.next.action.kind === "offline" ? offlineAuthored : Boolean(input.author), offlineAuthored,
          historyEmpty: error instanceof EmptyCommandHistoryError } as const;
      }
      const lines: string[] = [];
      model.document.descendants(node => {
        if (["paragraph", "heading", "codeBlock"].includes(node.type.name)) {
          lines.push(node.textBetween(0, node.content.size, "", "\n"));
        }
      });
      const text = lines.join("\n");
      const currentMedia = media(model);
      const references = [...currentMedia].filter(ref => !previous.has(ref));
      const checkpoint = model.captureCheckpoint();
      const update = checkpoint.bytes;
      if (cacheId && update.length <= WARM_ENCODED_BYTES) {
        const nextHistory = canonical([...input.entries, entry]);
        if (Buffer.byteLength(nextHistory) <= WARM_HISTORY_BYTES) {
          const remember = (revision: number, saved: ProjectedCheckpoint) => {
            if (revision === 0 || saved.byteLength + update.length > WARM_ENCODED_BYTES) return;
            checkpoints.delete(revision);
            checkpoints.set(revision, saved);
          };
          if (authoredCheckpoint && input.author) remember(input.author.revision, authoredCheckpoint);
          remember(lastRevision, before);
          let encodedBytes = update.length + baseCheckpoint.byteLength +
            [...checkpoints.values()].reduce((total, saved) => total + saved.byteLength, 0);
          while (checkpoints.size > WARM_AUTHOR_REVISIONS || encodedBytes > WARM_ENCODED_BYTES) {
            const oldestRevision = checkpoints.keys().next().value!;
            encodedBytes -= checkpoints.get(oldestRevision)!.byteLength;
            checkpoints.delete(oldestRevision);
          }
          let residentBytes = [...warmReplays.values()].reduce((total, saved) => total + saved.encodedBytes, 0);
          while (warmReplays.size >= WARM_DOCUMENTS || residentBytes + encodedBytes > WARM_ENCODED_BYTES) {
            const oldest = warmReplays.keys().next().value!;
            const saved = warmReplays.get(oldest)!;
            residentBytes -= saved.encodedBytes;
            disposeReplay(saved);
            warmReplays.delete(oldest);
          }
          warmReplays.set(cacheId, { ...state, generation: input.generation, baseDigest, headDigest: digest(update),
            historyDigest: digest(nextHistory), encodedBytes, baseCheckpoint, checkpoint, references: currentMedia, projector: model });
          retained = true;
        }
      }
      return { update, delta: Y.encodeStateAsUpdate(doc, vector), journal: entry.action, replayMs,
        text, wordCount: text.trim() ? text.trim().split(/\s+/).length : 0, references } as const;
    } finally { probe?.destroy(); }
  } finally {
    if (!retained) disposeReplay(state);
  }
}
