import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { Doc } from "yjs";
import { inflateRawSync } from "node:zlib";

const root = process.env.PGLITE_DATA_DIR;
const native = process.env.TEST_DATABASE_URL && new URL(process.env.TEST_DATABASE_URL);
if (process.env.NODE_ENV !== "test" || process.env.DATABASE_URL || !root ||
    dirname(resolve(root)) !== resolve(tmpdir()) || !basename(root).startsWith("coherence-sc05a-history-") ||
    (native && (native.protocol !== "postgresql:" || native.hostname !== "127.0.0.1" ||
      !/^\/coherence_sc05b_[a-z0-9_]+$/.test(native.pathname)))) throw new Error("Expected an isolated history fixture");

const { db, closeDatabase } = await import("../src/db");
const { loadAuthorityCompiler } = await import("../src/authorityCompiler");
const {
  acknowledgeCommandWriter, commandAdmissionDiagnostics, commandCheckpoint, commandHistory, CommandAuthorityError, readCommandArchive,
  registerCommandWriter, restoreCommandArchive, sealCommandGeneration, submitCommand, trashCommandDocument, permanentlyDeleteDocument,
} = await import("../src/commandAuthority");
const { onCommandEvent } = await import("../src/commandEvents");
type Fence = Awaited<ReturnType<typeof registerCommandWriter>>["base"];
type Account = Awaited<Parameters<typeof registerCommandWriter>[1]>;
type Request = { writerId: string; id: string; base: Fence; command: object };
type Receipt = Fence & { id: string };
type State = { initial: Fence; closedWriter: string; offlineWriter: string; first: Request; firstReceipt: Receipt;
  final: Fence; finalText: string; commits: number };
const expect = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const fence = ({ format, generation, revision, digest }: Fence): Fence => ({ format, generation, revision, digest });
const insert = (text: string) => ({ stepType: "replace", from: 2, to: 2, slice: { content: [{ type: "text", text }] } });
const intent = (text: string) => ({ kind: "intent", steps: [insert(text)] });
const mark = (type: string) => ({ kind: "steps", steps: [{ stepType: "addMark", from: 1, to: 2, mark: { type } }] });
const offline = (text: string, ordinal = 1) => ({ kind: "offline", parent: null, ordinal, edit: { kind: "steps", steps: [insert(text)] } });
async function rejects(work: () => Promise<unknown>, code: string) {
  try { await work(); }
  catch (error) {
    if (error instanceof CommandAuthorityError && error.code === code) return;
    throw error;
  }
  throw new Error("Expected rejection " + code);
}
async function syntheticAccount(userId: string): Promise<Account> {
  const user = await db.get<{ token_version: number }>("SELECT token_version FROM users WHERE id = $1", [userId]);
  return { userId, tokenVersion: user!.token_version, credentialBinding: "history-" + userId, expiresAt: Date.now() + 3600_000 };
}
const doc = "sc05b-doc-5";
const note = "sc05b-note-5";
const owner = await syntheticAccount("matrix-user-0");
const peer = await syntheticAccount("matrix-user-1");
const disconnected = await syntheticAccount("matrix-user-2");
const outsider = await syntheticAccount("matrix-user-6");
const live = () => commandCheckpoint(doc, owner);
const content = async (id = doc) => (await db.get<{ content_text: string }>("SELECT content_text FROM documents WHERE id = $1", [id]))!.content_text;
const register = (account: Account, base: Fence, clientId: string, id = doc) =>
  registerCommandWriter(id, account, { base, clientId });
const command = (writerId: string, requestId: string, base: Fence, command: object) => ({ writerId, id: requestId, base, command });

async function sizes() {
  return (await db.get<{ checkpoint_bytes: number | null; journal_bytes: number; unique_raw_bytes: number;
    archive_bytes: number; unique_checkpoints: number; receipts: number }>(`SELECT
    (SELECT OCTET_LENGTH(document_state) FROM documents WHERE id = $1) AS checkpoint_bytes,
    (SELECT COALESCE(SUM(OCTET_LENGTH(action)),0) FROM document_command_entries WHERE doc_id = $1) AS journal_bytes,
    (SELECT COALESCE(SUM(size_bytes),0) FROM document_command_checkpoint_blobs WHERE doc_id = $1) AS unique_raw_bytes,
    (SELECT COALESCE(SUM(OCTET_LENGTH(payload)),0) FROM document_command_checkpoint_blobs WHERE doc_id = $1) AS archive_bytes,
    (SELECT COUNT(*) FROM document_command_checkpoint_blobs WHERE doc_id = $1) AS unique_checkpoints,
    (SELECT COUNT(*) FROM document_command_receipts WHERE doc_id = $1) AS receipts`, [doc]))!;
}

async function verifyBatchRollback() {
  const id = "sc05b-note-2";
  const before = await commandCheckpoint(id, owner);
  const [left, right] = await Promise.all([register(owner, fence(before), "atomic-0", id), register(peer, fence(before), "atomic-1", id)]);
  const journals = () => db.get<{ entries: number; receipts: number; authored: number }>(`SELECT
    (SELECT COUNT(*) FROM document_command_entries WHERE doc_id = $1) AS entries,
    (SELECT COUNT(*) FROM document_command_receipts WHERE doc_id = $1) AS receipts,
    (SELECT COUNT(*) FROM document_offline_authorship WHERE doc_id = $1) AS authored`, [id]);
  const published: number[] = [];
  onCommandEvent(event => {
    if (event.kind === "revision" && event.docId === id) published.push(event.fence.revision);
  });
  const current = (account: Account, writer: string, request: string, value: string) =>
    submitCommand(id, account, command(writer, request, fence(before), offline(value)));
  const results = await Promise.allSettled([
    current(owner, left.writerId, "atomic-first", "x"),
    current(peer, right.writerId, "rollback-fixture", "y"),
  ]);
  expect(results.every(result => result.status === "rejected"), "A grouped command resolved despite a failed receipt insert");
  expect(published.length === 0, "A grouped revision was published before commit");
  const after = await commandCheckpoint(id, owner);
  expect(after.update === before.update && after.digest === before.digest && after.revision === before.revision &&
    await content(id) === "Alpha\nBravo", "Failed transaction changed the checkpoint");
  expect(JSON.stringify(await journals()) === JSON.stringify({ entries: 0, receipts: 0, authored: 0 }),
    "Atomic rollback left a journal entry, receipt or private predecessor");
  const committed = await Promise.all([
    current(owner, left.writerId, "atomic-first", "x"),
    current(peer, right.writerId, "atomic-second", "y"),
  ]);
  expect(commandAdmissionDiagnostics().maxBatch >= 2 && committed.map(item => item.reply.receipt.revision).join(",") === "1,2" &&
    published.join(",") === "1,2", "The durable batch did not preserve individual revision order");
  expect(/^A(?:xy|yx)lpha\nBravo$/.test(await content(id)), "The two persisted typing contributions differ from the authored intent");
  expect(JSON.stringify(await journals()) === JSON.stringify({ entries: 2, receipts: 2, authored: 2 }),
    "The batch did not persist both complete proofs");
  const duplicate = await current(owner, left.writerId, "atomic-first", "x");
  expect(duplicate.reply.duplicate && JSON.stringify(duplicate.reply.receipt) === JSON.stringify(committed[0].reply.receipt),
    "A retry of a grouped command changed its receipt");
  expect(published.join(",") === "1,2", "Duplicate receipt published another edit");

  const saved = await commandCheckpoint(id, owner);
  const state = (await db.get<{ live: Buffer; base: Buffer }>(
    "SELECT d.document_state AS live, h.base_state AS base FROM documents d JOIN document_command_heads h ON h.doc_id=d.id WHERE d.id=$1", [id]))!;
  await db.run("UPDATE documents SET document_state=$2 WHERE id=$1", [id, Buffer.from("damaged checkpoint")]);
  await rejects(() => commandCheckpoint(id, owner), "checkpoint-integrity");
  await db.run("UPDATE documents SET document_state=$2 WHERE id=$1", [id, state.live]);
  await db.run("UPDATE document_command_heads SET base_state=$2 WHERE doc_id=$1", [id, Buffer.from("damaged base")]);
  await rejects(() => register(owner, fence(saved), "cache-proof", id), "checkpoint-integrity");
  await db.run("UPDATE document_command_heads SET base_state=$2 WHERE doc_id=$1", [id, state.base]);
  // Warm journal and live checkpoint exactly as a preceding admission would.
  const third = await submitCommand(id, owner, command(left.writerId, "cache-warm", fence(saved), offline("z", 2)));
  const base = fence(third.reply.receipt);
  await db.run("UPDATE document_command_entries SET actor=actor+100 WHERE doc_id=$1 AND generation=$2 AND revision=1", [id, base.generation]);
  const beforeProof = commandAdmissionDiagnostics();
  let refused = false;
  try { await submitCommand(id, owner, command(left.writerId, "cache-proof", base, offline("w", 3))); }
  catch { refused = true; }
  const afterProof = commandAdmissionDiagnostics();
  expect(afterProof.journalReads === beforeProof.journalReads + 1 && afterProof.journalHits === beforeProof.journalHits,
    "The durable journal proof did not detect the modified row");
  expect(refused && published.join(",") === "1,2,3", "A cached journal hid a modified durable entry");
  expect(await journals().then(value => value?.entries) === 3, "A refused journal mutation left another entry");
  await db.run("UPDATE document_command_entries SET actor=actor-100 WHERE doc_id=$1 AND generation=$2 AND revision=1", [id, base.generation]);
  expect((await submitCommand(id, owner, command(left.writerId, "cache-proof", base, offline("w", 3)))).reply.receipt.revision === 4,
    "Repairing the stored journal did not allow recovery from the exact durable fence");
}

async function exercise(): Promise<State> {
  await verifyBatchRollback();
  const initial = fence(await live());
  const { writerId: undrained } = await register(disconnected, initial, "offline");
  const { writerId: closedWriter } = await register(peer, initial, "planned-close");
  await acknowledgeCommandWriter(doc, peer, { base: initial, writerId: closedWriter, pending: 0, undoThrough: 0 });
  await rejects(() => submitCommand(doc, peer, command(closedWriter, "already-closed", initial, intent("invalid"))), "undo-horizon");
  const compiler = await loadAuthorityCompiler();
  expect(compiler.authorityDoc === Doc, "Compiler resolved another Yjs identity");
  let base = initial, writer = (await register(owner, base, "sustained")).writerId;
  const first = command(writer, "root-operation", base, offline("o"));
  let firstReceipt: Receipt | undefined;
  const stats: { admission: number; replay: number }[] = [];
  const snapshots: unknown[] = [];
  const before = process.memoryUsage();
  let peakRss = before.rss;
  await db.exec(`CREATE FUNCTION fixture_fail_auto_seal() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.reason = 'capacity' THEN RAISE EXCEPTION 'halt at the rollover transaction'; END IF; RETURN NEW; END; $$;
    CREATE TRIGGER fixture_fail_auto_seal BEFORE INSERT ON document_command_seals
    FOR EACH ROW EXECUTE FUNCTION fixture_fail_auto_seal();`);
  for (let i = 0; i < 264; i++) {
    const edit = i === 0 ? first : command(writer, "sustained-" + i, base,
      // Representative bursts, authored source slices, and anchored marks.
      i % 16 === 0 ? mark(i % 32 === 0 ? "bold" : "italic") : i % 7 === 0 ? offline(String(i % 10), i + 1) : intent(String(i % 10)));
    if (i === 127) {
      let failed = false;
      try { await submitCommand(doc, owner, edit); } catch (error) {
        failed = error instanceof Error && error.message.includes("halt at the rollover transaction");
      }
      expect(failed, "Injected rollover failure did not occur");
      expect(JSON.stringify(fence(await live())) === JSON.stringify(base), "A failed rollover advanced the head");
      expect((await sizes()).receipts === 127 && (await sizes()).unique_checkpoints === 0, "A failed rollover left durable records");
      await db.exec("DROP TRIGGER fixture_fail_auto_seal ON document_command_seals");
    }
    const accepted = await submitCommand(doc, owner, edit);
    stats.push({ admission: accepted.admissionMs, replay: accepted.replayMs });
    peakRss = Math.max(peakRss, process.memoryUsage.rss());
    firstReceipt ??= accepted.reply.receipt;
    base = fence(accepted.reply.receipt);
    if (accepted.reply.nextBase) {
      const oldWriter = writer;
      const old = base;
      base = accepted.reply.nextBase;
      expect(old.revision === 128 && base.revision === 0 && old.digest === base.digest && old.generation !== base.generation,
        "Capacity did not roll to an identical generation checkpoint");
      expect(JSON.stringify(fence(await live())) === JSON.stringify(base), "Published head disagrees");
      const duplicate = await submitCommand(doc, owner, edit);
      expect(duplicate.reply.duplicate && duplicate.reply.receipt.digest === old.digest, "Boundary retry was not idempotent");
      await rejects(() => submitCommand(doc, owner, command(oldWriter, "stale-undo", old, { kind: "undo" })), "generation-mismatch");
      writer = (await register(owner, base, "sustained")).writerId;
      await rejects(() => submitCommand(doc, owner, command(writer, "fresh-undo", base, { kind: "undo" })), "invalid-command");
      snapshots.push(await sizes());
    }
  }
  const retained = await commandHistory(doc, owner);
  expect(retained.generations.length === 2 && retained.current.revision === 8, "Expected two sealed generations plus a writable head");
  expect((await sizes()).unique_checkpoints === 3, "Adjacent generation checkpoints were not deduplicated");
  expect(retained.generations.every(row => row.reason === "capacity" && row.acknowledged_writers === 0),
    "Capacity rollover claimed that disconnected writers had acknowledged");
  const finalText = await content();
  const percentile = (key: "admission" | "replay", factor: number) =>
    +(stats.map(row => row[key]).sort((a, b) => a - b)[Math.ceil(stats.length * factor) - 1].toFixed(2));
  console.info("History profile " + JSON.stringify({ commands: stats.length, admissionP50: percentile("admission", 0.50),
    admissionP95: percentile("admission", 0.95), replayP50: percentile("replay", 0.50), replayP95: percentile("replay", 0.95),
    processPeakRssMiB: +(peakRss / 1024 ** 2).toFixed(1), rssGrowthMiB: +((peakRss - before.rss) / 1024 ** 2).toFixed(1),
    sealedMeasurements: snapshots, end: await sizes(), retainedBudgetBytes: retained.usage.retainedBytes }));
  return { initial, closedWriter, offlineWriter: undrained, first, firstReceipt: firstReceipt!, final: base, finalText, commits: stats.length };
}

async function recover(state: State) {
  const current = await live();
  expect(JSON.stringify(fence(current)) === JSON.stringify(state.final) && digest(Buffer.from(current.update, "base64")) === state.final.digest,
    "Restart changed the persisted checkpoint");
  expect(await content() === state.finalText, "Restart changed live content");
  const duplicate = await submitCommand(doc, owner, state.first);
  expect(duplicate.reply.duplicate && JSON.stringify(duplicate.reply.receipt) === JSON.stringify(state.firstReceipt), "Old receipt missing after restart");
  await rejects(() => submitCommand(doc, disconnected, command(state.offlineWriter, "stale-offline", state.initial, offline("LOCAL DRAFT"))), "generation-mismatch");
  expect(await content() === state.finalText, "Offline retry overwrote newer accepted edits");
  await rejects(() => readCommandArchive(doc, state.initial.generation, outsider), "document-not-found");
  const historical = await readCommandArchive(doc, state.initial.generation, peer);
  expect(historical.summary.text.length < state.finalText.length, "Historical projection did not reopen the sealed checkpoint");
  const oldCapDoc = "sc05b-doc-2";
  const [closed] = await db.query<{ revision: number; digest: string; base_digest: string; final: Uint8Array; origin: Uint8Array }>(`
    SELECT a.revision, a.digest, a.base_digest, f.payload AS final, b.payload AS origin
    FROM document_command_archives a JOIN document_command_checkpoint_blobs f ON f.doc_id = a.doc_id AND f.digest = a.digest
    JOIN document_command_checkpoint_blobs b ON b.doc_id = a.doc_id AND b.digest = a.base_digest
    WHERE a.doc_id = $1 AND a.generation = $2`, [doc, state.initial.generation]);
  const oldBytes = inflateRawSync(closed.final);
  const oldBase = inflateRawSync(closed.origin);
  const oldCap = { ...state.initial, revision: closed.revision, digest: closed.digest };
  await db.transaction(async query => {
    await query("UPDATE documents SET document_state=$2, content_text=$3 WHERE id=$1", [oldCapDoc, oldBytes, historical.summary.text]);
    await query(`UPDATE document_command_heads SET generation=$2, revision=$3, digest=$4, base_digest=$5, base_state=$6 WHERE doc_id=$1`,
      [oldCapDoc, oldCap.generation, oldCap.revision, oldCap.digest, closed.base_digest, oldBase]);
    await query(`INSERT INTO document_command_entries(doc_id, generation, revision, actor, action)
      SELECT $1, generation, revision, actor, action FROM document_command_entries WHERE doc_id=$2 AND generation=$3`,
    [oldCapDoc, doc, oldCap.generation]);
    // Simulate a raw archive from the previous storage layout.
    await query(`INSERT INTO document_command_archives(doc_id, generation, revision, digest, checkpoint, base_digest, base_state)
      VALUES ($1, 'old-raw', 0, $2, $3, $2, $3)`, [oldCapDoc, closed.base_digest, oldBase]);
  });
  expect((await readCommandArchive(oldCapDoc, "old-raw", owner)).summary.text === "Alpha\nBravo", "Old raw archive stopped decoding");
  const oldLease = await register(owner, oldCap, "full", oldCapDoc);
  await rejects(() => submitCommand(oldCapDoc, owner, command(oldLease.writerId, "force-cap", oldCap, intent("REJECTED"))), "generation-mismatch");
  const nextCap = fence(await commandCheckpoint(oldCapDoc, owner));
  expect(nextCap.generation !== oldCap.generation && nextCap.revision === 0 && nextCap.digest === oldCap.digest,
    "A pre-existing full generation did not reopen with identical content");
  const nextLease = await register(owner, nextCap, "full", oldCapDoc);
  const afterCap = await submitCommand(oldCapDoc, owner, command(nextLease.writerId, "after-cap", nextCap, offline("NEW EDIT")));
  expect(afterCap.reply.receipt.revision === 1 && (await content(oldCapDoc)).includes("NEW EDIT"), "Editing could not resume in the new generation");
  await rejects(() => restoreCommandArchive(doc, state.initial.generation, peer, { base: state.final, revokeOutstanding: true }), "owner-only");
  await rejects(() => restoreCommandArchive(doc, state.initial.generation, owner, { base: state.initial, revokeOutstanding: true }), "generation-mismatch");
  await rejects(() => restoreCommandArchive(doc, state.initial.generation, owner, { base: state.final }), "frontier-incomplete");
  const lastWriter = (await register(owner, state.final, "sustained")).writerId;
  await acknowledgeCommandWriter(doc, owner, { base: state.final, writerId: lastWriter, pending: 0, undoThrough: state.final.revision });
  const restored = await restoreCommandArchive(doc, state.initial.generation, owner, { base: state.final });
  expect(await content() === historical.summary.text, "Restore did not match the selected historical content");
  const backup = await db.get<{ text: string; document_state: Uint8Array }>("SELECT text, document_state FROM snapshots WHERE id = $1", [restored.backupId]);
  expect(backup?.text === state.finalText && digest(backup.document_state) === state.final.digest,
    "Recovery discarded subsequent accepted edits");
  const retired = (await commandHistory(doc, owner)).generations.find(item => item.generation === state.final.generation);
  expect(retired?.acknowledged_writers === 1 && retired.reason === "restore", "Acknowledged writer frontier was not retained with the seal");

  // Deliberate storage failure in a disposable fixture. A valid archive
  // digest and exact compressed bytes are required on every read or restore.
  const [retained] = await db.query<{ digest: string; payload: Uint8Array }>(
    `SELECT b.digest,b.payload FROM document_command_checkpoint_blobs b JOIN document_command_seals s
     ON b.doc_id=s.doc_id AND b.digest=s.checkpoint_digest WHERE s.doc_id=$1 AND s.generation=$2`, [doc, state.initial.generation]);
  await db.run("UPDATE document_command_checkpoint_blobs SET payload=$3 WHERE doc_id=$1 AND digest=$2", [doc, retained.digest, Buffer.from([0, 255])]);
  try {
    await rejects(() => readCommandArchive(doc, state.initial.generation, owner), "checkpoint-integrity");
    await rejects(() => restoreCommandArchive(doc, state.initial.generation, owner, { base: fence(restored), revokeOutstanding: true }), "checkpoint-integrity");
    expect((await live()).digest === restored.digest, "Corrupt archive changed the current head");
  } finally {
    await db.run("UPDATE document_command_checkpoint_blobs SET payload=$3 WHERE doc_id=$1 AND digest=$2", [doc, retained.digest, retained.payload]);
  }

  const noteBase = fence(await commandCheckpoint(note, owner));
  const former = await register(disconnected, noteBase, "revoked", note);
  const noteEdit = command(former.writerId, "private-authorship", noteBase, offline("Private source"));
  await submitCommand(note, disconnected, noteEdit);
  const mediaId = "11b44031-7c07-4716-a21e-74b4266e0005";
  await db.run("UPDATE media SET created_by = $2 WHERE id = $1 AND doc_id = $3", [mediaId, disconnected.userId, note]);
  const noteCheckpoint = fence(await commandCheckpoint(note, owner));
  const position = (await content(note)).split("\n").reduce((sum, line) => sum + line.length + 2, 0);
  const withMedia = await submitCommand(note, disconnected, command(former.writerId, "published-asset", noteCheckpoint,
    { kind: "steps", steps: [{ stepType: "replace", from: position, to: position, slice: { content: [{ type: "attachment",
      attrs: { src: "/api/media/" + mediaId, name: "fixture.txt", alt: "", size: 1 } }] } }] }));
  const sealedNote = await sealCommandGeneration(note, owner, { base: fence(withMedia.reply.receipt), revokeOutstanding: true });
  expect((await readCommandArchive(note, noteBase.generation, owner)).media.length === 1, "Authorized media disappeared from archived content");
  await db.run("DELETE FROM users WHERE id = $1", [disconnected.userId]);
  await rejects(() => submitCommand(note, disconnected, noteEdit), "session-ended");
  const wiped = await db.get<{ count: number }>("SELECT COUNT(*) AS count FROM document_offline_authorship WHERE doc_id = $1 AND writer_id = $2", [note, former.writerId]);
  expect(wiped?.count === 0 && (await content(note)).includes("Private source"), "Account erasure applied the wrong history retention policy");
  await rejects(() => readCommandArchive(note, noteBase.generation, owner), "media-not-in-document");
  await rejects(() => restoreCommandArchive(note, noteBase.generation, owner, { base: sealedNote, revokeOutstanding: true }), "media-not-in-document");
  expect((await commandCheckpoint(note, owner)).digest === sealedNote.digest, "Revoked media changed the current checkpoint");
  await trashCommandDocument(doc, owner);
  await permanentlyDeleteDocument(doc, owner);
  const erased = await sizes();
  expect(erased.unique_checkpoints === 0 && erased.journal_bytes === 0 && erased.receipts === 0, "Deleted document retained lifecycle data");
  console.info("History qualification completed after restart");
}

try {
  if (process.argv[2] === "exercise") console.log("STATE " + JSON.stringify(await exercise()));
  else if (process.argv[2] === "recover") await recover(JSON.parse(process.argv[3]));
  else throw new Error("Unknown history fixture operation");
} finally { await closeDatabase(); }
