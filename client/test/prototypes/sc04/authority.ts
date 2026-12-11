import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { EditorState } from "@tiptap/pm/state";
import { Step } from "@tiptap/pm/transform";
import * as Y from "yjs";
import { RichBodyDoc, type RichOp, type RichPlan } from "./crdt-model";
import { planPlacementMove, type MovePlacement } from "./placements";
import { projectRichBody, type RichCategory } from "./rich-body";
import { planRichTransactions, projectRichDoc } from "./transactions";
import { AnchoredSlices, type Block } from "../sc04d/anchored-slices";
import { applySliceSteps } from "../sc04d/slice-steps";
import { readDocumentSnapshot } from "../sc04e/read-document";

type Database = {
  exec(sql: string): void;
  prepare(sql: string): {
    get(): { state: string } | undefined;
    run(state: string): unknown;
  };
  close(): void;
};
const { DatabaseSync } = createRequire(resolve("package.json"))("node:sqlite") as {
  DatabaseSync: new (filename: string) => Database;
};

export type Fence = { generation: string; revision: number; digest: string };
type Checkpoint = Fence & { update: string };
type Command =
  | { kind: "steps"; steps: unknown[] }
  | { kind: "move"; move: MovePlacement }
  | { kind: "undo" | "redo" };
export type Submission = { id: string; base: Fence; command: Command };
type Action = { kind: "apply"; ops: RichOp[] } | { kind: "slice-steps"; steps: unknown[] } | { kind: "undo" | "redo" };
type Receipt = Fence & { id: string };
type RecordedReceipt = { writer: string; fingerprint: string; receipt: Receipt };
type Entry = { writer: string; action: Action };
type Lease = { writer: string; acknowledged?: Fence; undoThrough: number };
type Writer = { name: string; actor: number };
type Sealed = { head: Checkpoint; frontier: Lease[]; revoked: string[] };
type HistorySnapshot = { id: string; name: string; update: string; digest: string; from?: Fence };
type Persisted = {
  category: RichCategory;
  format?: "anchored-slices";
  writers: Writer[];
  base: Checkpoint;
  head: Checkpoint;
  entries: Entry[];
  leases: Lease[];
  sealed: Sealed[];
  receipts: RecordedReceipt[];
  snapshots?: HistorySnapshot[];
};
type Limits = { commands: number; requestBytes: number; checkpointBytes: number; storageBytes: number };
const defaults: Limits = {
  commands: 128, requestBytes: 64 * 1024, checkpointBytes: 1024 * 1024, storageBytes: 8 * 1024 * 1024,
};

export class AuthorityError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

function reject(code: string, message: string): never { throw new AuthorityError(code, message); }

const fingerprint = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const canonicalJson = (value: unknown) => JSON.stringify(value, (_key, nested: unknown) =>
  nested && typeof nested === "object" && !Array.isArray(nested)
    ? Object.fromEntries(Object.entries(nested).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : nested);
const fence = ({ generation, revision, digest }: Fence): Fence => ({ generation, revision, digest });
const sameFence = (a: Fence | undefined, b: Fence) =>
  a?.generation === b.generation && a.revision === b.revision && a.digest === b.digest;

const snapshotName = (name: string) => name.trim().slice(0, 80) || "Saved fixture version";
const snapshotInfo = ({ id, name, from }: HistorySnapshot) => ({ id, name, from });

function closedFrontier(state: Persisted, revoke: string[]): Sealed {
  const revoked = new Set(revoke);
  if (revoke.some(writer => !state.leases.some(lease => lease.writer === writer))) {
    reject("invalid-frontier", "Only attached writers can be revoked");
  }
  for (const lease of state.leases) {
    if (!revoked.has(lease.writer) && (!sameFence(lease.acknowledged, state.head) || lease.undoThrough !== state.head.revision)) {
      reject("frontier-incomplete", "A writer has not acknowledged this checkpoint and closed its undo horizon");
    }
  }
  return { head: state.head, frontier: state.leases, revoked: [...revoked] };
}

function advanceGeneration(state: Persisted, next: Checkpoint, frontier: Sealed) {
  state.sealed.push(frontier);
  state.base = state.head = next;
  state.leases = [];
  state.entries = [];
}

function objectWith(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) reject("invalid-command", "Expected a command object");
  const obj = value as Record<string, unknown>;
  if (Object.keys(obj).length !== keys.length || keys.some(key => !Object.hasOwn(obj, key))) {
    reject("invalid-command", "Unexpected command fields");
  }
  return obj;
}

export function readFence(value: unknown): Fence {
  const { generation, revision, digest } = objectWith(value, ["generation", "revision", "digest"]);
  if (typeof generation !== "string" || !/^[a-f0-9-]{36}$/.test(generation) ||
      typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0 ||
      typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) reject("invalid-command", "Invalid checkpoint");
  return { generation, revision, digest };
}

function readPlacement(value: unknown): MovePlacement["slot"] {
  const { kind, id } = objectWith(value, ["kind", "id"]);
  if (kind === "flow" && typeof id === "string" && /^flow:(?:new:|legacy:)[\w:-]{1,512}$/.test(id)) {
    return { kind, id: id as Extract<MovePlacement["slot"], { kind: "flow" }>["id"] };
  }
  if (kind === "block" && typeof id === "string" && /^(?:new:|legacy:)[\w:-]{1,512}$/.test(id)) {
    return { kind, id: id as Exclude<MovePlacement["from"], null> };
  }
  return reject("invalid-command", "Invalid placement or block identity");
}

function readSubmission(value: unknown): Submission {
  const { id, base, command } = objectWith(value, ["id", "base", "command"]);
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) reject("invalid-command", "Invalid request ID");
  if (!command || typeof command !== "object") reject("invalid-command", "Missing editor command");
  const kind = (command as { kind?: unknown }).kind;
  const normalizedBase = readFence(base);
  if (kind === "undo" || kind === "redo") {
    objectWith(command, ["kind"]);
    return { id, base: normalizedBase, command: { kind } };
  }
  if (kind === "steps") {
    const { steps } = objectWith(command, ["kind", "steps"]);
    if (!Array.isArray(steps)) reject("invalid-command", "Expected an array of serialized steps");
    return { id, base: normalizedBase, command: { kind, steps } };
  }
  if (kind !== "move") reject("invalid-command", "Unknown editor command");
  const { move } = objectWith(command, ["kind", "move"]);
  const { slot, from, to, left, right } = objectWith(move, ["slot", "from", "to", "left", "right"]);
  const parent = (id: unknown) => id === null ? null : readPlacement({ kind: "block", id }).id as Exclude<MovePlacement["from"], null>;
  return {
    id, base: normalizedBase, command: {
      kind, move: {
        slot: readPlacement(slot), from: parent(from), to: parent(to),
        left: left === null ? null : readPlacement(left),
        right: right === null ? null : readPlacement(right),
      },
    },
  };
}

function checkpoint(generation: string, revision: number, bytes: Buffer): Checkpoint {
  return { generation, revision, digest: fingerprint(bytes), update: bytes.toString("base64") };
}

type SliceSeed = { root: Block[]; content: Record<string, string> };
type LegacySnapshotSeed = { name: string; update: Uint8Array };
function initialize(category: RichCategory, writers: string[], slices?: SliceSeed): Persisted {
  if (!writers.length || new Set(writers).size !== writers.length ||
      writers.some(writer => !/^[a-zA-Z0-9_-]{1,64}$/.test(writer))) {
    throw new Error("A unique roster of synthetic writers is required");
  }
  const doc = new Y.Doc();
  try {
    if (slices) AnchoredSlices.seed(doc, slices.root, slices.content);
    else new RichBodyDoc(doc, category).destroy();
    const base = checkpoint(randomUUID(), 0, Buffer.from(Y.encodeStateAsUpdate(doc)));
    return {
      category, ...(slices ? { format: "anchored-slices" as const } : {}),
      writers: writers.map((name, index) => ({ name, actor: 2 ** 32 + 4096 + index })),
      base, head: base, entries: [], leases: [], sealed: [], receipts: [],
    };
  } finally { doc.destroy(); }
}

// Replaying only admitted actions reconstructs Yjs's per-writer UndoManagers
// and local redo links. Restoring a state update alone does not restore them.
function replay(state: Persisted) {
  const doc = new Y.Doc({ gc: state.format !== "anchored-slices" });
  const models = new Map<string, RichBodyDoc | AnchoredSlices>();
  const undo = new Map<string, number[]>();
  const redo = new Map<string, number[]>();
  const destroy = () => {
    for (const model of models.values()) model.destroy();
    doc.destroy();
  };
  function writerHistory(writer: string) {
    const actor = state.writers.find(value => value.name === writer);
    if (!actor) reject("unknown-writer", "Unknown synthetic writer");
    doc.clientID = actor.actor;
    const model = models.get(writer) ?? (state.format === "anchored-slices" ? new AnchoredSlices(doc) : new RichBodyDoc(doc, state.category));
    models.set(writer, model);
    if (!undo.has(writer)) undo.set(writer, []);
    if (!redo.has(writer)) redo.set(writer, []);
    return { model, undo: undo.get(writer)!, redo: redo.get(writer)! };
  }
  function run(entry: Entry, revision: number, plan?: RichPlan) {
    const history = writerHistory(entry.writer);
    let sequence = 0;
    const allocate = () => `${state.base.generation}:${revision}:${++sequence}`;
    if (entry.action.kind === "apply" || entry.action.kind === "slice-steps") {
      if (entry.action.kind === "apply" && history.model instanceof RichBodyDoc) {
        history.model.apply(plan ?? entry.action.ops, false, allocate);
      } else if (entry.action.kind === "slice-steps" && history.model instanceof AnchoredSlices) {
        applySliceSteps(history.model, entry.action.steps, allocate);
      } else throw new Error("Journal action does not match the document format");
      history.undo.push(revision);
      history.redo.length = 0;
    } else {
      const changed = entry.action.kind === "undo" ? history.model.undo() : history.model.redo();
      if (!changed) reject("empty-history", "There is no eligible change to undo or redo");
      const source = entry.action.kind === "undo" ? history.undo : history.redo;
      const destination = entry.action.kind === "undo" ? history.redo : history.undo;
      const target = source.pop();
      if (target === undefined) throw new Error("Authority history is inconsistent");
      destination.push(target);
    }
  }
  try {
    Y.applyUpdate(doc, Buffer.from(state.base.update, "base64"));
    for (const [index, entry] of state.entries.entries()) run(entry, index + 1);
    if (fingerprint(Y.encodeStateAsUpdate(doc)) !== state.head.digest) {
      throw new Error("Replayed state differs from its durable checkpoint");
    }
    return { doc, destroy, run, writerHistory };
  } catch (error) {
    destroy();
    throw error;
  }
}

function compile(model: RichBodyDoc, command: Command): RichPlan {
  if (command.kind === "move") {
    const expected = projectRichBody(planPlacementMove(model.state.body, command.move));
    return { revision: model.revision, expected, ops: [{ kind: "moveSlot", ...command.move }] };
  }
  if (command.kind !== "steps" || !Array.isArray(command.steps) || !command.steps.length || command.steps.length > 32) {
    reject("invalid-command", "Expected a bounded batch of ProseMirror steps");
  }
  const { doc } = projectRichDoc(model);
  const transaction = EditorState.create({ doc }).tr;
  for (const step of command.steps) transaction.step(Step.fromJSON(doc.type.schema, step));
  const plan = planRichTransactions(model, [transaction]);
  if (!plan.ops.length) reject("invalid-command", "The command has no document changes");
  return plan;
}

export type OfflineDraft = { document: string; base: Fence; update: string; pending: Submission[] };

/**
 * Synthetic, single-document authority. Callers supply an already authenticated
 * fixture identity. The database contains no production application tables.
 */
export class RichFixtureAuthority {
  private readonly database: Database;
  private readonly limits: Limits;

  constructor(filename: string, options: {
    category: RichCategory;
    writers: string[];
    limits?: Partial<Limits>;
    slices?: SliceSeed;
    legacySnapshots?: LegacySnapshotSeed[];
  }) {
    this.limits = { ...defaults, ...options.limits };
    if (Object.values(this.limits).some(limit => !Number.isSafeInteger(limit) || limit < 1)) {
      throw new Error("History limits must be positive integers");
    }
    const existing = existsSync(filename);
    this.database = new DatabaseSync(filename);
    try {
      this.database.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;");
      this.database.exec("BEGIN IMMEDIATE");
      const owned = this.database.prepare(
        "SELECT name AS state FROM sqlite_schema WHERE type = 'table' AND name = 'sc04b_synthetic_authority'",
      ).get();
      if (existing && !owned) throw new Error("Refusing a database outside the SC-04B fixture format");
      this.database.exec("CREATE TABLE IF NOT EXISTS sc04b_synthetic_authority (id INTEGER PRIMARY KEY CHECK(id = 1), state TEXT NOT NULL)");
      const saved = this.database.prepare("SELECT state FROM sc04b_synthetic_authority WHERE id = 1").get();
      if (!saved) {
        const state = initialize(options.category, options.writers, options.slices);
        if (options.legacySnapshots?.length) state.snapshots = options.legacySnapshots.map(snapshot => {
          const update = Buffer.from(snapshot.update);
          if (update.length > this.limits.checkpointBytes) reject("history-limit", "The imported snapshot is too large");
          if (readDocumentSnapshot(update, state.category).format === "anchored-slices") throw new Error("Expected a legacy fixture snapshot");
          return { id: randomUUID(), name: snapshotName(snapshot.name), update: update.toString("base64"), digest: fingerprint(update) };
        });
        const json = this.encode(state);
        this.database.prepare("INSERT INTO sc04b_synthetic_authority VALUES (1, ?)").run(json);
      } else {
        const state: Persisted = JSON.parse(saved.state);
        if (state.category !== options.category || (state.format === "anchored-slices") !== Boolean(options.slices) ||
            JSON.stringify(state.writers.map(value => value.name)) !== JSON.stringify(options.writers)) {
          throw new Error("The synthetic fixture configuration differs from its journal");
        }
        replay(state).destroy();
      }
      this.database.exec("COMMIT");
    } catch (error) {
      try { this.database.exec("ROLLBACK"); } finally { this.database.close(); }
      throw error;
    }
  }

  close() { this.database.close(); }

  private encode(state: Persisted) {
    const json = JSON.stringify(state);
    if (Buffer.byteLength(json) > this.limits.storageBytes) {
      reject("history-limit", "The durable archive budget is exhausted. The command was not accepted.");
    }
    return json;
  }

  private read(): Persisted {
    return JSON.parse(this.database.prepare("SELECT state FROM sc04b_synthetic_authority WHERE id = 1").get()!.state);
  }

  private write<T>(edit: (state: Persisted) => T): T {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const state = this.read();
      const outcome = edit(state);
      this.database.prepare("UPDATE sc04b_synthetic_authority SET state = ? WHERE id = 1").run(this.encode(state));
      this.database.exec("COMMIT");
      return outcome;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  private writer(state: Persisted, writer: string) {
    if (!state.writers.some(value => value.name === writer)) reject("unknown-writer", "Unknown synthetic writer");
  }

  private requireHead(state: Persisted, base: Fence) {
    if (base.generation !== state.head.generation) {
      reject("generation-mismatch", "The write generation is closed or unknown. Retain the draft for explicit recovery.");
    }
    if (!sameFence(base, state.head)) reject("stale-revision", "The document has changed. Review the draft against the latest checkpoint.");
  }

  attach(writer: string): Checkpoint {
    return this.write(state => {
      this.writer(state, writer);
      if (!state.leases.some(value => value.writer === writer)) state.leases.push({ writer, undoThrough: 0 });
      return state.head;
    });
  }

  view(writer: string): Checkpoint {
    const state = this.read();
    this.writer(state, writer);
    return state.head;
  }

  acknowledge(writer: string, base: Fence, pending: number, undoThrough: number): Fence {
    return this.write(state => {
      this.requireHead(state, base);
      const lease = state.leases.find(value => value.writer === writer);
      if (!lease) reject("unattached", "Attach this writer to the active generation first");
      if (pending !== 0 || !Number.isSafeInteger(undoThrough) || undoThrough < lease.undoThrough || undoThrough > base.revision) {
        reject("invalid-frontier", "A checkpoint acknowledgment requires a drained queue and a monotonic undo horizon");
      }
      lease.acknowledged = fence(base);
      lease.undoThrough = undoThrough;
      return fence(state.head);
    });
  }

  submit(writer: string, input: unknown): { receipt: Receipt; duplicate: boolean } {
    const request = readSubmission(input);
    const json = canonicalJson(request);
    if (Buffer.byteLength(json) > this.limits.requestBytes) reject("request-limit", "The request exceeds the fixture limit");
    const digest = fingerprint(json);
    return this.write(state => {
      this.writer(state, writer);
      const previous = state.receipts.find(value => value.writer === writer && value.receipt.id === request.id);
      if (previous) {
        if (previous.fingerprint !== digest) reject("request-collision", "This request ID has already been used for a different command");
        return { receipt: previous.receipt, duplicate: true };
      }
      this.requireHead(state, request.base);
      const lease = state.leases.find(value => value.writer === writer);
      if (!lease) reject("unattached", "Attach this writer to the active generation first");
      if (state.entries.length >= this.limits.commands) {
        reject("history-limit", "The active journal is full. Retain the draft and seal an eligible checkpoint.");
      }
      const active = replay(state);
      try {
        const own = active.writerHistory(writer);
        const command = request.command;
        let plan: RichPlan | undefined;
        let action: Action;
        if (command?.kind === "undo" || command?.kind === "redo") {
          const target = (command.kind === "undo" ? own.undo : own.redo).at(-1);
          if (target === undefined || target <= lease.undoThrough) reject("undo-horizon", "This writer has no eligible change beyond the undo horizon");
          action = { kind: command.kind };
        } else if (own.model instanceof AnchoredSlices) {
          if (command.kind !== "steps") reject("invalid-command", "Anchored documents admit editor steps");
          action = { kind: "slice-steps", steps: command.steps };
        } else {
          plan = compile(own.model, command);
          action = { kind: "apply", ops: plan.ops };
        }
        const entry = { writer, action };
        const revision = state.head.revision + 1;
        active.run(entry, revision, plan);
        const bytes = Buffer.from(Y.encodeStateAsUpdate(active.doc));
        if (bytes.length > this.limits.checkpointBytes) {
          reject("history-limit", "The retained Yjs state reached its size limit. No history was pruned.");
        }
        const next = checkpoint(state.head.generation, revision, bytes);
        const receipt = { ...fence(next), id: request.id };
        state.head = next;
        state.entries.push(entry);
        state.receipts.push({ writer, fingerprint: digest, receipt });
        return { receipt, duplicate: false };
      } catch (error) {
        if (error instanceof AuthorityError) throw error;
        reject("invalid-command", error instanceof Error ? error.message : String(error));
      } finally { active.destroy(); }
    });
  }

  /** Operator-only. Every lease must explicitly finish or be revoked before sealing. */
  seal(base: Fence, revoke: string[] = []): Checkpoint {
    return this.write(state => {
      this.requireHead(state, base);
      const frontier = closedFrontier(state, revoke);
      const next = { ...state.head, generation: randomUUID(), revision: 0 };
      advanceGeneration(state, next, frontier);
      return next;
    });
  }

  captureSnapshot(base: Fence, name: string) {
    return this.write(state => {
      this.requireHead(state, base);
      const { update, digest } = state.head;
      const snapshot = { id: randomUUID(), name: snapshotName(name), update, digest, from: fence(state.head) };
      this.decodeSnapshot(state, snapshot);
      (state.snapshots ??= []).push(snapshot);
      return snapshotInfo(snapshot);
    });
  }

  history(writer: string) {
    const state = this.read();
    this.writer(state, writer);
    return (state.snapshots ?? []).map(snapshotInfo);
  }

  projectedDocument(writer: string) {
    const state = this.read();
    this.writer(state, writer);
    return this.decodeSnapshot(state, state.head);
  }

  historical(writer: string, id: string) {
    const state = this.read();
    this.writer(state, writer);
    const snapshot = this.snapshot(state, id);
    return { ...snapshotInfo(snapshot), document: this.decodeSnapshot(state, snapshot) };
  }

  /** Operator-only, after closing the frontier. The old live state remains archived for review. */
  restoreSnapshot(base: Fence, id: string, revoke: string[] = []): Checkpoint {
    return this.write(state => {
      this.requireHead(state, base);
      if (state.format !== "anchored-slices") reject("invalid-command", "The live fixture must use anchored slices to restore snapshots");
      const frontier = closedFrontier(state, revoke);
      const source = this.decodeSnapshot(state, this.snapshot(state, id));
      const latest = replay(state);
      const model = new AnchoredSlices(latest.doc);
      try {
        const generation = randomUUID();
        let sequence = 0;
        model.restoreContent(source.content, () => generation + ":restore:" + ++sequence);
        const meta = latest.doc.getMap("meta");
        const title = meta.get("title");
        latest.doc.transact(() => {
          if (title && typeof title === "object" && "sharedText" in title && typeof title.sharedText === "string") {
            const text = latest.doc.getText(title.sharedText);
            text.delete(0, text.length);
            if (source.title) text.insert(0, source.title);
          } else meta.set("title", source.title);
        });
        const bytes = Buffer.from(Y.encodeStateAsUpdate(latest.doc));
        if (bytes.length > this.limits.checkpointBytes) reject("history-limit", "The restored checkpoint reached the retained state limit");
        const next = checkpoint(generation, 0, bytes);
        advanceGeneration(state, next, frontier);
        return next;
      } catch (error) {
        if (error instanceof AuthorityError) throw error;
        reject("invalid-command", error instanceof Error ? error.message : String(error));
      } finally { model.destroy(); latest.destroy(); }
    });
  }

  private snapshot(state: Persisted, id: string) {
    const snapshot = state.snapshots?.find(value => value.id === id);
    if (!snapshot) reject("snapshot-not-found", "Saved fixture snapshot not found");
    return snapshot;
  }

  private decodeSnapshot(state: Persisted, snapshot: Pick<HistorySnapshot, "update" | "digest">) {
    const bytes = Buffer.from(snapshot.update, "base64");
    if (fingerprint(bytes) !== snapshot.digest) reject("snapshot-integrity", "The saved snapshot failed its integrity check");
    return readDocumentSnapshot(bytes, state.category);
  }

  /** Leaves the original draft byte-for-byte in the caller-owned recovery bundle. */
  recovery(writer: string, draft: OfflineDraft) {
    const state = this.read();
    this.writer(state, writer);
    const sealed = state.sealed.find(value => value.head.generation === draft.base.generation);
    if (sealed && fingerprint(Buffer.from(sealed.head.update, "base64")) !== sealed.head.digest) {
      throw new Error("The sealed checkpoint has failed its integrity check");
    }
    return {
      format: "coherence-sc04b-recovery/1" as const,
      original: draft,
      active: state.head,
      sealed: sealed?.head ?? null,
      disposition: "review-required" as const,
    };
  }
}
