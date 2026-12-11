import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import type { Socket } from "node:net";
import { resolve } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import pg from "pg";
import * as Y from "yjs";
import { loadId, seedRows } from "./sc06c-workload";

const target = new URL(process.env.TEST_DATABASE_URL ?? "");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.DATABASE_URL || "", "");
assert.equal(target.protocol, "postgresql:");
assert.equal(target.hostname, "127.0.0.1");
assert.match(target.pathname, /^\/coherence_sc06c_[a-z0-9_]+$/);
const label = process.env.SC06C_EVIDENCE ?? "";
assert.match(label, /^[a-z0-9-]+$/);
const { db, closeDatabase } = await import("../src/db");
const { loadAuthorityCompiler } = await import("../src/authorityCompiler");
const { captureCommandSnapshot, commandCheckpoint, commandHistory, CommandAuthorityError, historySnapshot,
  registerCommandWriter, submitCommand } = await import("../src/commandAuthority");
const compiler = await loadAuthorityCompiler() as {
  seedAnchoredCheckpoint(root: unknown[], content: Record<string, string>): Uint8Array;
  admitAnchoredCommand(input: {
    cacheId?: string; generation: string; base: Uint8Array; headDigest: string;
    entries: { actor: number; revision: number; action: unknown }[];
    author: { revision: number; digest: string };
    next: { actor: number; revision: number; action: unknown };
  }): { update: Uint8Array; journal: unknown; replayMs: number; text: string } | { rejection: string };
  evictCommandReplay(id: string): void;
};
const checkpointLimit = 2 ** 20, retentionLimit = 8 * checkpointLimit;
const sha = (source: Buffer) => createHash("sha256").update(source).digest("hex");
const owner = { userId: "sc06c-storage-owner", tokenVersion: 0, credentialBinding: "storage-benchmark",
  expiresAt: Date.now() + 3_600_000 };
const fence = ({ format, generation, revision, digest }: Pick<Awaited<ReturnType<typeof commandCheckpoint>>,
  "format" | "generation" | "revision" | "digest">) =>
  ({ format, generation, revision, digest });
const paragraphs = seedRows("doc", 10).slice(10);

function reversibleCompression(bytes: Buffer) {
  const start = performance.now();
  const compressed = deflateRawSync(bytes, { level: 3 });
  const encodeMs = performance.now() - start;
  const reopened = inflateRawSync(compressed, { maxOutputLength: bytes.length });
  assert.deepEqual(reopened, bytes);
  return { rawBytes: bytes.length, deflateBytes: compressed.length, encodeMs: +encodeMs.toFixed(2),
    decodeMs: +(performance.now() - start - encodeMs).toFixed(2) };
}

function checkpointCodecs(bytes: Buffer) {
  const v2 = Y.convertUpdateFormatV1ToV2(bytes);
  const replay = new Y.Doc({ gc: false });
  try {
    Y.applyUpdateV2(replay, v2);
    return { ...reversibleCompression(bytes), updateV2Bytes: v2.length,
      v2ReplayKeepsV1Digest: sha(Buffer.from(Y.encodeStateAsUpdate(replay))) === sha(bytes) };
  } finally { replay.destroy(); }
}

async function postgresCompression(ids: string[]) {
  const client = new pg.Client({ connectionString: target.toString(), application_name: "sc06c-compression-probe" });
  await client.connect();
  try {
    const stream = (client as pg.Client & { connection: { stream: Socket } }).connection.stream;
    async function measure<T>(work: () => Promise<T>) {
      const input = stream.bytesRead, output = stream.bytesWritten;
      const started = performance.now(), before = process.cpuUsage();
      const result = await work();
      const cpu = process.cpuUsage(before);
      return { result, wireIn: stream.bytesRead - input, wireOut: stream.bytesWritten - output,
        elapsedMs: +(performance.now() - started).toFixed(2), cpuMs: (cpu.user + cpu.system) / 1000 };
    }
    const { rows: checkpoints } = await client.query<{ doc_id: string; kind: string; digest: string; payload: Buffer }>(`
      SELECT d.id AS doc_id, 'live' AS kind, h.digest, d.document_state AS payload
        FROM documents d JOIN document_command_heads h ON h.doc_id = d.id WHERE d.id = ANY($1::text[])
      UNION ALL
      SELECT doc_id, 'base', base_digest, base_state FROM document_command_heads WHERE doc_id = ANY($1::text[])
      ORDER BY doc_id, kind`, [ids]);
    const { rows: privateRows } = await client.query<{
      doc_id: string; writer_id: string; request_id: string; ordinal: number; base_revision: number;
      base_digest: string; fingerprint: string; authored: string; rejection: string | null;
    }>(`SELECT * FROM document_offline_authorship WHERE doc_id = ANY($1::text[])
      ORDER BY doc_id, writer_id, ordinal`, [ids]);
    assert.ok(checkpoints.length > 0 && privateRows.length > 0);

    await client.query(`
      CREATE TEMP TABLE plain_checkpoint (doc_id text, kind text, digest text, payload bytea, PRIMARY KEY(doc_id, kind));
      CREATE TEMP TABLE packed_checkpoint (LIKE plain_checkpoint INCLUDING INDEXES, raw_size integer);
      CREATE TEMP TABLE plain_author (LIKE document_offline_authorship INCLUDING INDEXES);
      CREATE TEMP TABLE packed_author (LIKE plain_author INCLUDING INDEXES, raw_size integer);
      ALTER TABLE packed_author ALTER COLUMN authored TYPE bytea USING convert_to(authored, 'UTF8')
    `);
    const authorParams = (row: typeof privateRows[number]) => [row.doc_id, row.writer_id, row.request_id,
      row.ordinal, row.base_revision, row.base_digest, row.fingerprint];
    const { result: packed, ...encode } = await measure(async () => ({
      checkpoints: checkpoints.map(({ payload }) => deflateRawSync(payload, { level: 3 })),
      privateRows: privateRows.map(({ authored }) => deflateRawSync(Buffer.from(authored), { level: 3 })),
    }));

    const variants = ["plain", "packed"] as const;
    const measurements: Record<string, unknown> = {};
    for (const mode of variants) {
      const compressed = mode === "packed";
      const checkpointTable = mode + "_checkpoint", authorTable = mode + "_author";
      const writeCheckpoint = await measure(async () => {
        for (const [index, row] of checkpoints.entries()) {
          await client.query(`INSERT INTO ${checkpointTable} VALUES ($1,$2,$3,$4${compressed ? ",$5" : ""})`,
            [row.doc_id, row.kind, row.digest, compressed ? packed.checkpoints[index] : row.payload,
              ...(compressed ? [row.payload.length] : [])]);
        }
      });
      const writeAuthors = await measure(async () => {
        for (const [index, row] of privateRows.entries()) {
          await client.query(`INSERT INTO ${authorTable} VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9${compressed ? ",$10" : ""})`,
            [...authorParams(row), compressed ? packed.privateRows[index] : row.authored, row.rejection,
              ...(compressed ? [Buffer.byteLength(row.authored)] : [])]);
        }
      });
      const { result: loaded, ...readCheckpoint } = await measure(async () =>
        (await client.query<typeof checkpoints[number] & { raw_size?: number }>(`SELECT * FROM ${checkpointTable} ORDER BY doc_id, kind`)).rows);
      const { result: authors, ...readAuthors } = await measure(async () =>
        (await client.query<Omit<typeof privateRows[number], "authored"> & { authored: Buffer | string; raw_size?: number }>(
          `SELECT * FROM ${authorTable} ORDER BY doc_id, writer_id, ordinal`)).rows);
      const { result: predecessor, ...readPredecessor } = await measure(async () =>
        (await client.query(`SELECT authored FROM ${authorTable} WHERE doc_id=$1 AND writer_id=$2 AND ordinal=$3`,
          [privateRows[0].doc_id, privateRows[0].writer_id, privateRows[0].ordinal])).rows);
      assert.equal(predecessor.length, 1);
      const recoverCheckpoint = await measure(async () => {
        for (const [index, { digest, payload, raw_size }] of loaded.entries()) {
          const raw = compressed ? inflateRawSync(payload, { maxOutputLength: raw_size }) : payload;
          assert.equal(raw.length, checkpoints[index].payload.length);
          assert.deepEqual(raw, checkpoints[index].payload);
          assert.equal(sha(raw), digest);
          const doc = new Y.Doc({ gc: false });
          try { Y.applyUpdate(doc, raw); assert.equal(sha(Buffer.from(Y.encodeStateAsUpdate(doc))), digest); }
          finally { doc.destroy(); }
        }
      });
      const recoverAuthors = await measure(async () => {
        for (const [index, { authored, raw_size, ...metadata }] of authors.entries()) {
          const original = typeof authored === "string" ? authored :
            inflateRawSync(authored, { maxOutputLength: raw_size }).toString("utf8");
          assert.deepEqual({ ...metadata, authored: original }, privateRows[index]);
          assert.equal(JSON.parse(original).ordinal, metadata.ordinal);
        }
      });
      async function physical(table: string, column: string) {
        const { rows: [sizes] } = await client.query(`SELECT count(*)::int AS rows, sum(octet_length(${column}))::int AS payload,
          sum(pg_column_size(${column}))::int AS physicalPayload, pg_table_size($1::regclass)::int AS tableBytes,
          pg_total_relation_size($1::regclass)::int AS totalBytes FROM ${table}`, [table]);
        return sizes;
      }
      measurements[mode] = {
        checkpoints: { sizes: await physical(checkpointTable, "payload"), read: readCheckpoint, write: writeCheckpoint, recover: recoverCheckpoint },
        authorship: { sizes: await physical(authorTable, "authored"), read: readAuthors, write: writeAuthors,
          predecessor: readPredecessor, recover: recoverAuthors },
      };
    }
    // Repeat the codec in the hot-write size range; include the existing raw
    // SHA-256 proof in both read paths. SQL relation probes above include TOAST.
    const repeats = 128;
    const hotPath = [];
    for (const [index, row] of checkpoints.entries()) {
      if (row.kind !== "live") continue;
      const compressed = packed.checkpoints[index];
      assert.deepEqual(inflateRawSync(compressed, { maxOutputLength: row.payload.length }), row.payload);
      const { cpuMs: encodeCpu } = await measure(async () => {
        for (let i = 0; i < repeats; i++) assert.equal(deflateRawSync(row.payload, { level: 3 }).length, compressed.length);
      });
      const { cpuMs: rawProofCpu } = await measure(async () => {
        for (let i = 0; i < repeats; i++) assert.equal(sha(row.payload), row.digest);
      });
      const { cpuMs: decodeProofCpu } = await measure(async () => {
        for (let i = 0; i < repeats; i++)
          assert.equal(sha(inflateRawSync(compressed, { maxOutputLength: row.payload.length })), row.digest);
      });
      hotPath.push({ doc: row.doc_id, repeats, rawBytes: row.payload.length, packedBytes: compressed.length,
        encodeCpuMs: encodeCpu / repeats, rawProofCpuMs: rawProofCpu / repeats, decodeProofCpuMs: decodeProofCpu / repeats });
    }
    return { encode, measurements, hotPath };
  } finally { await client.end(); }
}

function encode(textUnits: number) {
  const chunks: string[] = [];
  let left = textUnits;
  for (let index = 0; left > 0; index++) {
    const source = paragraphs[index % paragraphs.length].slice(0, left);
    chunks.push(source);
    left -= source.length;
  }
  const root = chunks.map((_, index) => {
    const id = "storage-" + index;
    return { id, type: "paragraph", slices: [{ source: id, start: null, end: null }] };
  });
  const text = chunks.join("\n");
  const bytes = Buffer.from(compiler.seedAnchoredCheckpoint(root, Object.fromEntries(root.map(({ id }, i) => [id, chunks[i]]))));
  return { text, bytes };
}

function fit(target: number, size: (seed: ReturnType<typeof encode>) => number) {
  // A seed's random client ID is repeated in its encoded structs. Hold its
  // varint width constant so binary search compares the same byte-size curve.
  const comparable = (units: number) => {
    for (let i = 0; i < 16; i++) {
      const candidate = encode(units);
      const ids = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(candidate.bytes));
      if (ids.size === 1 && ids.keys().next().value! >= 2 ** 28) return candidate;
    }
    throw new Error("Could not sample a five-byte checkpoint seed ID");
  };
  let units = size(comparable(10_000)) > 50_000 ? Math.floor(target / 11) : Math.floor(target * .82);
  let low = 1, high = checkpointLimit;
  let best = comparable(low);
  while (low <= high) {
    const candidate = comparable(units);
    const value = size(candidate);
    if (value <= target) {
      best = candidate;
      if (target - value < 1024) break;
      low = units + 1;
    } else high = units - 1;
    units = Math.floor((high + low) / 2);
  }
  assert.ok(target - size(best) < 2048, "Seed must fit close to the intended boundary");
  return best;
}

async function seed(id: string, source: ReturnType<typeof encode>) {
  const digest = sha(source.bytes);
  await db.transaction(async query => {
    await query(`INSERT INTO documents
      (id,owner_id,category,title,content_format,document_state,content_text,word_count,created_at,updated_at)
      VALUES ($1,$2,'doc','SC-06C storage','anchored-slices/1',$3,$4,$5,0,0)`,
    [id, owner.userId, source.bytes, source.text, source.text.split(/\s+/).length]);
    await query(`INSERT INTO document_command_heads(doc_id,generation,revision,digest,base_digest,base_state)
      VALUES ($1,$2,0,$3,$3,$4)`, [id, id + "-initial", digest, source.bytes]);
  });
}

async function read(id: string) {
  const stored = (await db.get<{ document_state: Buffer; digest: string; revision: number; content_text: string;
    entries: number; receipts: number; authorship: number; snapshots: number }>(
    `SELECT d.document_state, d.content_text, h.digest, h.revision,
    (SELECT count(*) FROM document_command_entries WHERE doc_id=d.id) AS entries,
    (SELECT count(*) FROM document_command_receipts WHERE doc_id=d.id) AS receipts,
    (SELECT count(*) FROM document_offline_authorship WHERE doc_id=d.id) AS authorship,
    (SELECT count(*) FROM snapshots WHERE doc_id=d.id) AS snapshots
    FROM documents d JOIN document_command_heads h ON h.doc_id=d.id WHERE d.id=$1`, [id]))!;
  assert.equal(sha(stored.document_state), stored.digest);
  return stored;
}

function insertion(text: string) {
  return { stepType: "replace", from: 2, to: 2, slice: { content: [{ type: "text", text }] } };
}

async function rejected(work: () => Promise<unknown>, message: RegExp) {
  const start = performance.now();
  await assert.rejects(work, error => error instanceof CommandAuthorityError && error.status === 413 &&
    error.code === "history-limit" && message.test(error.message));
  return +(performance.now() - start).toFixed(2);
}

function measureReplay() {
  const fixture = fit(170 * 1024, ({ bytes }) => bytes.length);
  const cacheId = "sc06c-replay-profile";
  assert.ok(fixture.bytes.length > 128 * 1024);
  function profile(warm: boolean) {
    const entries: { actor: number; revision: number; action: unknown }[] = [];
    const actor = 2 ** 32 + 104;
    let checkpoint = fixture.bytes;
    let expected = fixture.text;
    const elapsed: number[] = [], replay: number[] = [], authored: unknown[] = [];
    const cpu = process.cpuUsage();
    for (let revision = 1; revision <= 32; revision++) {
      const text = " Draft " + revision + ".";
      const digest = sha(checkpoint);
      const start = performance.now();
      const action = { kind: "offline", ordinal: revision, parent: null, edit: { kind: "steps", steps: [insertion(text)] } };
      authored.push(action);
      const accepted = compiler.admitAnchoredCommand({
        cacheId: warm ? cacheId : undefined, generation: "profile-generation", base: fixture.bytes, headDigest: digest,
        entries, author: { revision: revision - 1, digest }, next: { actor, revision, action },
      });
      elapsed.push(performance.now() - start);
      if ("rejection" in accepted) throw new Error(accepted.rejection);
      replay.push(accepted.replayMs);
      entries.push({ actor, revision, action: accepted.journal });
      checkpoint = Buffer.from(accepted.update);
      expected = expected.slice(0, 1) + text + expected.slice(1);
      assert.equal(accepted.text, expected);
    }
    function percentiles(samples: number[]) {
      samples.sort((a, b) => a - b);
      return { p50: +samples[15].toFixed(2), p95: +samples[30].toFixed(2), p99: +samples[31].toFixed(2) };
    }
    const used = process.cpuUsage(cpu);
    return { digest: sha(checkpoint), commandMs: percentiles(elapsed), replayMs: percentiles(replay),
      cpuMs: (used.user + used.system) / 1000, bytes: checkpoint.length,
      ...(warm ? { codecs: checkpointCodecs(checkpoint), authoredSample: reversibleCompression(Buffer.from(JSON.stringify(authored))) } : {}) };
  }
  try {
    // A state above 128 KiB always used cold replay with the former cutoff.
    const cold = profile(false);
    const cached = profile(true);
    assert.equal(cached.digest, cold.digest);
    return { initialBytes: fixture.bytes.length, commands: 32, cold, cached };
  } finally { compiler.evictCommandReplay(cacheId); }
}

try {
  await db.run("INSERT INTO users(id,name,email,created_at) VALUES ($1,$1,$2,0)", [owner.userId, owner.userId + "@example.test"]);
  const checkpointId = "sc06c-checkpoint-cap";
  const nearCheckpoint = fit(checkpointLimit - 2304, ({ bytes }) => bytes.length);
  await seed(checkpointId, nearCheckpoint);
  const base = fence(await commandCheckpoint(checkpointId, owner));
  const writer = (await registerCommandWriter(checkpointId, owner, { base, clientId: "checkpoint-test" })).writerId;
  const pass = " Recorded handoff decisions and action items.";
  const accepted = await submitCommand(checkpointId, owner, { base, writerId: writer, id: "before-checkpoint-cap",
    command: { kind: "intent", steps: [insertion(pass)] } });
  const last = await read(checkpointId);
  assert.equal(last.content_text, nearCheckpoint.text.slice(0, 1) + pass + nearCheckpoint.text.slice(1));
  assert.equal(last.receipts, 1);
  const attempted = paragraphs[0].repeat(11);
  const checkpointRejectMs = await rejected(() => submitCommand(checkpointId, owner, {
    base: fence(accepted.reply.receipt), writerId: writer, id: "over-checkpoint-cap", command: {
      kind: "offline", parent: null, ordinal: 1, edit: { kind: "steps", steps: [insertion(attempted)] },
    },
  }), /retained checkpoint exceeds/);
  assert.deepEqual(await read(checkpointId), last);
  assert.equal((await commandCheckpoint(checkpointId, owner)).digest, last.digest);
  const checkpoint = { baseBytes: nearCheckpoint.bytes.length, lastBytes: last.document_state.length, rejectedTextUnits: attempted.length,
    admissionMs: +accepted.admissionMs.toFixed(2), replayMs: +accepted.replayMs.toFixed(2), rejectedMs: checkpointRejectMs,
    codecs: checkpointCodecs(Buffer.from(last.document_state)) };
  console.log("SC-06C checkpoint limit", JSON.stringify(checkpoint));

  const historyId = "sc06c-retention-cap";
  const almostFull = fit(retentionLimit - 27_000,
    ({ bytes, text }) => 2 * bytes.length + 4 * (bytes.length + Buffer.byteLength(text) + 512));
  await seed(historyId, almostFull);
  const historyBase = fence(await commandCheckpoint(historyId, owner));
  const historyWriter = (await registerCommandWriter(historyId, owner, { base: historyBase, clientId: "history-test" })).writerId;
  const captures: { id: string; retained: number; elapsedMs: number }[] = [];
  for (let index = 0; index < 4; index++) {
    const start = performance.now();
    const id = await captureCommandSnapshot(historyId, owner, "Review " + (index + 1));
    const elapsedMs = +(performance.now() - start).toFixed(2);
    const { usage } = await commandHistory(historyId, owner);
    captures.push({ id, retained: usage.retainedBytes, elapsedMs });
  }
  const prior = await read(historyId);
  const edit = paragraphs[1].repeat(62);
  assert.ok(prior.document_state.length + Buffer.byteLength(edit) < checkpointLimit);
  const historyRejectMs = await rejected(() => submitCommand(historyId, owner, {
    base: historyBase, writerId: historyWriter, id: "over-retention-cap", command: {
      kind: "offline", parent: null, ordinal: 1, edit: { kind: "steps", steps: [insertion(edit)] },
    },
  }), /archive budget/);
  await rejected(() => captureCommandSnapshot(historyId, owner, "Over quota"), /archive budget/);
  assert.deepEqual(await read(historyId), prior);
  const retained = await historySnapshot(historyId, captures[0].id, owner);
  assert.equal(retained.summary.text, almostFull.text);
  const usage = (await commandHistory(historyId, owner)).usage;
  assert.equal(usage.retainedBytes, captures.at(-1)!.retained);
  const retention = { ...usage, snapshots: captures.map(({ retained, elapsedMs }) => ({ retained, elapsedMs })),
    rejectedTextUnits: edit.length, rejectedMs: historyRejectMs, entries: prior.entries, receipts: prior.receipts,
    authored: prior.authorship, savedSnapshots: prior.snapshots };
  console.log("SC-06C retention limit", JSON.stringify(retention));
  const replayProfile = measureReplay();
  console.log("SC-06C replay profile", JSON.stringify(replayProfile));
  const sampled = Number((process.env.SC06C_COUNTS ?? "10").split(",").at(-1));
  const compression = await postgresCompression([checkpointId, historyId, loadId("doc", sampled), loadId("note", sampled)]);
  console.log("SC-06C native storage compression", JSON.stringify(compression));
  writeFileSync(resolve("../.cache", "sc06c-" + label + "-storage.json"),
    JSON.stringify({ checkpoint, retention, replayProfile, compression,
      resources: { memory: process.memoryUsage(), cpu: process.cpuUsage() } }, null, 2));
} finally { await closeDatabase(); }
