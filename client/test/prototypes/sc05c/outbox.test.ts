import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { EditorState } from "@tiptap/pm/state";
import * as Y from "yjs";
import { AnchoredSlices } from "../sc04d/anchored-slices";
import { admitAnchoredCommand, seedAnchoredCheckpoint, type JournalEntry, type Command } from "../sc04d/command-journal";
import { MAX_OFFLINE_COMMANDS, type OfflineCommand } from "../sc04d/offline-branch";
import { Outbox, writeUpdate } from "./outbox";

const digest = (update: Uint8Array) => createHash("sha256").update(update).digest("hex");
const seed = () => seedAnchoredCheckpoint(
  [{ id: "a", type: "paragraph", slices: [{ source: "a", start: null, end: null }] }], { a: "Alpha" });
const actor = 4294976000;
const placement = { id: "fixture-writer", actor };
const insert = (from: number, text: string) => ({ kind: "steps" as const, steps: [
  { stepType: "replace", from, to: from, slice: { content: [{ type: "text", text }] } },
] });
function fixture() {
  const records = new Map<string, string>();
  const gate = { deny: false };
  const storage = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (gate.deny) throw new Error("Storage quota exceeded");
      records.set(key, value);
    },
  };
  const base = seed();
  const fence = { format: "anchored-slices/1", generation: "generation-one", revision: 0, digest: digest(base) };
  const outbox = new Outbox("account-a:doc", storage);
  outbox.start(fence, writeUpdate(base), placement);
  return { outbox, records, base, fence, gate, storage };
}

test("outbox reload retains exactly bounded dependent commands and the immutable head request", t => {
  const { outbox, storage, records, gate } = fixture();
  const initial = performance.now();
  const memory = process.memoryUsage.rss();
  for (let i = 0; i < MAX_OFFLINE_COMMANDS; i++) outbox.enqueue(insert(2 + i, "x"));
  const time = performance.now() - initial;
  const original = outbox.pending()!;
  const stored = records.get("account-a:doc");
  t.diagnostic(`${MAX_OFFLINE_COMMANDS} staged commands in ${time.toFixed(1)} ms, ${outbox.size} bytes, worker RSS delta ${((process.memoryUsage.rss() - memory) / 1024 ** 2).toFixed(1)} MiB`);
  assert.throws(() => outbox.enqueue(insert(2, "overflow")), /command limit/);
  assert.equal(records.get("account-a:doc"), stored);
  assert.equal(outbox.branch!.model.document.textContent, "A" + "x".repeat(32) + "lpha");
  outbox.close();
  const reopened = new Outbox("account-a:doc", storage);
  try {
    assert.deepEqual(reopened.pending(), original);
    assert.equal(reopened.branch!.model.document.textContent, "A" + "x".repeat(32) + "lpha");
    gate.deny = true;
    assert.throws(() => reopened.acknowledge(original.id), /quota/);
    assert.deepEqual(reopened.pending(), original);
    gate.deny = false;
    reopened.acknowledge(original.id, "Conflict");
    assert.equal((reopened.pending()!.command as OfflineCommand).parent, original.id);
    const exported = reopened.export()!;
    assert.equal(exported.items.length, 32);
    assert.deepEqual(exported.authoredDocument, reopened.branch!.model.document.toJSON());
    const unrelatedAccount = new Outbox("account-b:doc", storage);
    assert.equal(unrelatedAccount.export(), null);
  } finally { reopened.close(); }
});

test("a server undo survives reload and a terminal result retains every dependent edit for explicit recovery", () => {
  const { outbox, records, gate, storage } = fixture();
  const fresh = records.get("account-a:doc");
  gate.deny = true;
  assert.throws(() => outbox.enqueueHistory("undo"), /quota/);
  assert.equal(records.get("account-a:doc"), fresh);
  gate.deny = false;
  outbox.enqueueHistory("undo");
  assert.equal(JSON.parse(records.get("account-a:doc")!).version, 2);
  const history = outbox.pending()!;
  assert.equal(history.command.kind, "undo");
  for (let i = 0; i < MAX_OFFLINE_COMMANDS - 1; i++) outbox.enqueue(insert(2 + i, "x"));
  assert.equal(outbox.pendingCount, MAX_OFFLINE_COMMANDS);
  assert.throws(() => outbox.enqueue(insert(2, "overflow")), /command limit/);
  outbox.close();
  const reopened = new Outbox("account-a:doc", storage);
  try {
    assert.deepEqual(reopened.pending(), history);
    const saved = records.get("account-a:doc");
    reopened.acknowledge("unrelated-receipt");
    assert.equal(records.get("account-a:doc"), saved);
    reopened.acknowledge(history.id, "Generation closed", true);
    assert.equal(reopened.pending(), undefined);
    assert.equal(reopened.hasRecovery, true);
    reopened.freeze("A later access check ended");
    assert.equal(reopened.export()?.blocked, "Generation closed");
    assert.equal(reopened.export()?.history?.id, history.id);
    assert.equal(reopened.export()?.items.length, MAX_OFFLINE_COMMANDS - 1);
    assert.equal(reopened.archiveClosedGeneration("successor"), true);
    assert.equal(reopened.export()?.history?.id, history.id);
    assert.equal(JSON.parse(records.get("account-a:doc")!).version, 2);
    reopened.clearRecovered();
    assert.equal(JSON.parse(records.get("account-a:doc")!).version, 1);
    const unknown = JSON.stringify({ version: 3, clientId: "future" });
    records.set("future", unknown);
    assert.throws(() => new Outbox("future", storage), /version requires recovery/);
    assert.equal(records.get("future"), unknown);
  } finally { reopened.close(); }
});

test("only a saved history receipt exposes the next private edit to a version-one reader", () => {
  const { outbox, storage, records, gate } = fixture();
  outbox.enqueueHistory("redo");
  outbox.enqueue(insert(2, "!"));
  const id = outbox.pending()!.id;
  const before = records.get("account-a:doc");
  gate.deny = true;
  assert.throws(() => outbox.acknowledge(id), /quota/);
  assert.equal(records.get("account-a:doc"), before);
  outbox.close();
  const reopened = new Outbox("account-a:doc", storage);
  try {
    gate.deny = false;
    assert.equal(reopened.pending()!.id, id);
    reopened.acknowledge(id);
    assert.equal(JSON.parse(records.get("account-a:doc")!).version, 1);
    assert.equal(reopened.pending()?.command.kind, "offline");
    assert.equal(reopened.pendingCount, 1);
  } finally { reopened.close(); }
});

test("a stale empty history request retires independently of queued edits and archived recovery", () => {
  const { outbox, records, base, fence, storage } = fixture();
  outbox.enqueue(insert(2, "?"));
  outbox.acknowledge(outbox.pending()!.id, "Generation closed", true);
  assert.equal(outbox.archiveClosedGeneration("successor"), true);
  const recovered = records.get("account-a:doc");
  outbox.start({ ...fence, generation: "successor" }, writeUpdate(base), placement);
  outbox.enqueueHistory("redo");
  const history = outbox.pending()!;
  outbox.enqueue(insert(2, "!"));
  const saved = records.get("account-a:doc");
  assert.equal(outbox.retireEmptyHistory("unrelated"), false);
  assert.equal(records.get("account-a:doc"), saved);
  assert.equal(outbox.retireEmptyHistory(history.id), true);
  const edit = outbox.pending()!;
  assert.equal(edit.command.kind, "offline");
  assert.equal(outbox.pendingCount, 1);
  outbox.close();
  const reopened = new Outbox("account-a:doc", storage);
  try {
    assert.deepEqual(reopened.pending(), edit);
    assert.equal(reopened.branch!.model.document.textContent, "A!lpha");
    assert.equal(reopened.hasRecovery, true);
    assert.deepEqual(JSON.parse(records.get("account-a:doc")!).recovery, JSON.parse(recovered!).recovery);
  } finally { reopened.close(); }
});

test("storage and compound failures preserve both the last visible state and the last durable envelope", () => {
  const { outbox, records, gate } = fixture();
  try {
    outbox.enqueue(insert(2, "!"));
    const saved = records.get("account-a:doc");
    gate.deny = true;
    assert.throws(() => outbox.enqueue(insert(2, "uncommitted")), /quota/);
    gate.deny = false;
    assert.throws(() => outbox.enqueue({ kind: "steps", steps: [...insert(2, "partial").steps, { stepType: "unknown" }] }));
    assert.equal(records.get("account-a:doc"), saved);
    assert.equal(outbox.branch!.model.document.textContent, "A!lpha");
    outbox.freeze("A newer generation sealed this branch");
    assert.equal(outbox.pending(), undefined);
    assert.equal(outbox.export()!.blocked, "A newer generation sealed this branch");
  } finally { outbox.close(); }
});

test("a sealed branch stays downloadable while fresh editing continues", () => {
  const { outbox, storage, base, fence } = fixture();
  outbox.enqueue(insert(2, "FIRST"));
  outbox.enqueue(insert(3, "DEPENDENT"));
  const first = outbox.pending()!;
  outbox.acknowledge(first.id, "The generation was sealed", true);
  assert.equal(outbox.archiveClosedGeneration(fence.generation), false);
  assert.equal(outbox.archiveClosedGeneration("successor"), true);
  outbox.start({ ...fence, generation: "successor" }, writeUpdate(base), { ...placement, id: "new-writer" });
  outbox.enqueue(insert(2, "FRESH"));
  outbox.close();
  const reopened = new Outbox("account-a:doc", storage);
  try {
    const bundle = reopened.export()!;
    assert.equal(bundle.items.length, 2);
    assert.equal(bundle.items[0].outcome, "recover");
    assert.match(JSON.stringify(bundle.authoredDocument), /DEPENDENT/);
    assert.equal(reopened.pending()?.base.generation, "successor");
    assert.equal(reopened.branch?.model.document.textContent, "AFRESHlpha");
  } finally { reopened.close(); }
});

test("selective undo reattaches a peer's dependent insertion, and redo restores the original source", () => {
  const base = seed();
  const entries: JournalEntry[] = [];
  let head = base;
  const apply = (writer: number, command: Command, original = head, history: OfflineCommand[] = [], originalRevision = entries.length) => {
    const revision = entries.length + 1;
    const accepted = admitAnchoredCommand({
      generation: "temporary-generation", headDigest: digest(head), base, entries,
      author: { revision: originalRevision, digest: digest(original) }, offlineHistory: history,
      next: { actor: writer, revision, action: command },
    });
    if ("rejection" in accepted) throw new Error(accepted.rejection);
    entries.push({ actor: writer, revision, action: accepted.journal });
    head = new Uint8Array(accepted.update);
    return accepted;
  };
  const first: OfflineCommand = { kind: "offline", ordinal: 1, parent: null, edit: insert(2, "XY") };
  assert.equal(apply(actor, first).text, "AXYlpha");
  assert.equal(apply(actor + 1, { kind: "offline", ordinal: 1, parent: null, edit: insert(3, "P") }).text, "AXPYlpha");
  const undo: OfflineCommand = { kind: "offline", ordinal: 2, parent: "insert-xy", edit: { kind: "undo" } };
  assert.equal(apply(actor, undo, base, [first], 0).text, "APlpha");
  const redo: OfflineCommand = { kind: "offline", ordinal: 3, parent: "undo-xy", edit: { kind: "redo" } };
  assert.equal(apply(actor, redo, base, [first, undo], 0).text, "AXPYlpha");
  const reopened = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(reopened, head);
    const model = new AnchoredSlices(reopened);
    try {
      assert.equal(EditorState.create({ doc: model.document }).doc.textContent, "AXPYlpha");
      assert.equal(model.layout().rejected.length, 0);
    } finally { model.destroy(); }
  } finally { reopened.destroy(); }
});
