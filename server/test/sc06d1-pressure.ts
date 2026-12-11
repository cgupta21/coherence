import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { cohorts, loadId, loadUser, seedRows } from "./sc06c-workload";

const url = new URL(process.env.TEST_DATABASE_URL ?? "");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.DATABASE_URL || "", "");
assert.equal(url.protocol, "postgresql:");
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/coherence_sc06c_load");
const { closeDatabase, db } = await import("../src/db");
const { commandAdmissionDiagnostics: diagnostics, CommandAuthorityError, commandCheckpoint, registerCommandWriter, submitCommand } =
  await import("../src/commandAuthority");
const { onCommandEvent } = await import("../src/commandEvents");
const sessions = Array.from({ length: 10 }, (_, index) => ({ userId: loadUser(index), tokenVersion: 0,
  expiresAt: Date.now() + 3600000, credentialBinding: "pressure-" + index }));
const live = new pg.Client({ connectionString: url.toString() }), hold = new pg.Client({ connectionString: url.toString() });
const counts = [16, 16, 16, 8, 4, 4];
const ids = cohorts.flatMap(count => [loadId("doc", count), loadId("note", count)]);
const events: string[] = [];
onCommandEvent(event => { if (event.kind === "revision") events.push(event.docId + "/" + event.fence.revision); });
const pressure = (error: unknown) => error instanceof CommandAuthorityError && error.status === 429 &&
  error.code === "authority-busy" && error.retryAfterMs === 1000;
async function until(predicate: () => boolean) {
  const end = Date.now() + 10000;
  while (!predicate()) { assert.ok(Date.now() < end, "scheduler progress deadline"); await sleep(10); }
}
try {
  await Promise.all([live.connect(), hold.connect()]);
  type Base = Awaited<ReturnType<typeof registerCommandWriter>>["base"];
  const rooms: { id: string; writers: string[]; base: Base; expected: string[] }[] = [];
  for (const id of ids) {
    const { format, generation, revision, digest } = await commandCheckpoint(id, sessions[0]);
    const base = { format, generation, revision, digest };
    assert.equal(revision, 0);
    const writers = [];
    for (const session of sessions) {
      if (session !== sessions[0]) await db.run(`INSERT INTO document_collaborators(doc_id,user_id,role,created_at)
        VALUES ($1,$2,'editor',0) ON CONFLICT DO NOTHING`, [id, session.userId]);
      writers.push((await registerCommandWriter(id, session, { base, clientId: "load-tab" })).writerId);
    }
    rooms.push({ id, writers, base, expected: [] as string[] });
  }
  const scenario = (room: number, actor: number, ordinal: number) => {
    const { writers, base, id } = rooms[room];
    const marker = "[r" + room + "w" + actor + "e" + ordinal + "]";
    const request = { base, writerId: writers[actor], id: marker.slice(1, -1),
      command: { kind: "offline", ordinal, parent: null, edit: { kind: "steps", steps: [
        { stepType: "replace", from: 2, to: 2, slice: { content: [{ type: "text", text: marker }] } },
      ] } } };
    return { marker, request, run: () => submitCommand(id, sessions[actor], request) };
  };
  const refused = [scenario(0, 0, 3), scenario(0, 8, 1), scenario(5, 0, 1), scenario(5, 9, 1)];
  await live.query("BEGIN");
  await live.query("SELECT id FROM documents WHERE id=$1 FOR UPDATE", [ids[0]]);
  await hold.query("BEGIN");
  await hold.query("SELECT id FROM documents WHERE id=ANY($1) ORDER BY id FOR UPDATE", [ids.slice(1, 4)]);
  const work: Promise<unknown>[] = [];
  for (const [room, count] of counts.entries()) {
    for (let n = 0; n < count; n++) {
      const perWriter = count === 16 ? 2 : 1;
      const actor = Math.floor(n / perWriter) + (room === 5 ? 4 : 0);
      const edit = scenario(room, actor, 1 + n % perWriter);
      rooms[room].expected.push(edit.marker);
      work.push(edit.run());
      if (room === 0 && n === 1) await assert.rejects(refused[0].run, pressure);
    }
    if (room === 0) await assert.rejects(refused[1].run, pressure);
    if (room === 4) await assert.rejects(refused[2].run, pressure);
  }
  await assert.rejects(refused[3].run, pressure);
  await until(() => diagnostics().activeWrites === 4 && diagnostics().waitingWrites === 2);
  const full = diagnostics();
  assert.equal(full.queued, 64);
  assert.equal(full.peakDocumentQueue, 16);
  assert.equal(full.backpressure, 4);
  assert.equal(events.length, 0);
  assert.equal((await live.query("SELECT COUNT(*)::int AS n FROM document_command_receipts")).rows[0].n, 0);
  await live.query("COMMIT"); // Only one write slot can make progress; two smaller rooms are waiting for it.
  await until(() => events.includes(ids[0] + "/16"));
  for (const quiet of ids.slice(4)) assert.ok(events.indexOf(quiet + "/1") >= 0 &&
    events.indexOf(quiet + "/1") < events.indexOf(ids[0] + "/9"), "another room must progress before the hot room's next batch");
  await hold.query("COMMIT");
  await Promise.all(work);
  for (const [index, edit] of refused.entries()) {
    const room = index < 2 ? 0 : 5;
    const retry = await edit.run();
    assert.equal(retry.reply.duplicate, false);
    rooms[room].expected.push(edit.marker);
    const duplicate = await edit.run();
    assert.equal(duplicate.reply.duplicate, true);
    assert.deepEqual(duplicate.reply.receipt, retry.reply.receipt);
  }
  for (const [index, { id, expected }] of rooms.entries()) {
    const actual = (await live.query(`SELECT content_text, document_state, digest FROM documents
      JOIN document_command_heads ON doc_id=id WHERE id=$1`, [id])).rows[0];
    const receipts = (await live.query("SELECT request_id FROM document_command_receipts WHERE doc_id=$1 ORDER BY revision", [id]))
      .rows.map(row => "[" + row.request_id + "]");
    assert.deepEqual([...receipts].sort(), [...expected].sort());
    if (counts[index] === 16) {
      assert.ok(receipts.slice(0, 8).every(marker => marker.endsWith("e1]")));
      assert.ok(receipts.slice(8, 16).every(marker => marker.endsWith("e2]")));
    }
    const markers = actual.content_text.match(/\[r\d+w\d+e\d+\]/g) as string[];
    assert.deepEqual([...markers].sort(), [...expected].sort());
    const original = seedRows(index % 2 ? "note" : "doc", cohorts[Math.floor(index / 2)]).join("\n");
    assert.equal(actual.content_text, original[0] + markers.join("") + original.slice(1));
    assert.equal(createHash("sha256").update(actual.document_state).digest("hex"), actual.digest);
  }
  const { format, generation, revision, digest } = await commandCheckpoint(ids[0], sessions[0]);
  const base = { format, generation, revision, digest };
  const registrations = await Promise.allSettled(Array.from({ length: 17 }, () =>
    registerCommandWriter(ids[0], sessions[0], { base, clientId: "load-tab" })));
  assert.equal(registrations.filter(r => r.status === "fulfilled").length, 16);
  assert.ok(registrations[16].status === "rejected" && pressure(registrations[16].reason));
  const probes = await Promise.allSettled(Array.from({ length: 37 }, () => commandCheckpoint(ids[0], sessions[0])));
  assert.equal(probes.filter(r => r.status === "fulfilled").length, 36);
  assert.ok(probes[36].status === "rejected" && pressure(probes[36].reason));
  // Large stale positional edits should fill the byte budget before any count
  // limit. Those that enter validation must still fail the original SQL fence.
  const largeText = "a".repeat(60 * 1024);
  const large = Array.from({ length: 48 }, (_, i) => {
    const room = rooms[i % rooms.length], actor = Math.floor(i / rooms.length);
    return submitCommand(room.id, sessions[actor], { base: room.base, writerId: room.writers[actor], id: "large-" + i,
      command: { kind: "steps", steps: [{ stepType: "replace", from: 2, to: 2, slice: { content: [{ type: "text", text: largeText }] } }] } });
  });
  const bytePeak = diagnostics();
  assert.ok(bytePeak.queued < large.length && bytePeak.queuedBytes <= 2 * 1024 ** 2);
  assert.ok(2 * 1024 ** 2 - bytePeak.queuedBytes < 64 * 1024);
  const largeResults = await Promise.allSettled(large);
  assert.equal(largeResults.filter(r => r.status === "rejected" && pressure(r.reason)).length, large.length - bytePeak.queued);
  assert.equal(largeResults.filter(r => r.status === "rejected" && r.reason.code === "stale-revision").length, bytePeak.queued);
  await until(() => diagnostics().queued === 0);
  const end = diagnostics();
  assert.equal(end.queuedBytes + end.registering + end.activeWrites + end.controlReads + end.waitingWrites + end.controlWaiters, 0);
  assert.equal(events.length, 68);
  assert.equal((await live.query("SELECT count(*)::int AS n FROM document_command_receipts")).rows[0].n, 68);
  console.info(JSON.stringify({ full, bytePeak: { jobs: bytePeak.queued, bytes: bytePeak.queuedBytes }, end, commits: events.length, quietRoomTurns: ids.slice(4).map(id => events.indexOf(id + "/1") + 1),
    hotSecondBatch: events.indexOf(ids[0] + "/9") + 1 }));
} finally {
  await Promise.allSettled([hold.end(), live.end()]);
  await closeDatabase();
}
