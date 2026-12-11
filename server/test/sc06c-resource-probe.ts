import { appendFileSync } from "node:fs";
import type { Socket } from "node:net";
import pg from "pg";
import { commandAdmissionDiagnostics } from "../src/commandAuthority";
import { databaseDiagnostics } from "../src/db";
import { commandSocketDiagnostics } from "../src/commandSocket";

const path = process.env.SC06C_METRICS_PATH;
if (!path || process.env.NODE_ENV !== "test") throw new Error("SC-06C requires an explicit test metrics file");
const constrained = process.env.SC06D1_CONSTRAINED === "1" ?
  (await import("./sc06d1-resource-limit")).limitTestAuthority() : undefined;

const postgresSockets = new Set<Socket>();
const postgres = { statements: 0, transactions: 0, rollbacks: 0, closedIn: 0, closedOut: 0 };
const queries: Record<string, { count: number; received: number; sent: number; elapsedMs: number }> = {};
function family(sql: string) {
  if (/SELECT d\.\*, u\.name|SELECT d\.id, d\.title, d\.category/.test(sql)) return "workspaceDocuments";
  if (sql.includes("OCTET_LENGTH(base_state) +")) return "retention";
  if (sql.includes("scoped_command_view")) return "controlView";
  if (sql.includes("scoped_command_head") || sql.includes("SELECT generation, revision, digest, base_digest, base_state")) return "head";
  if (sql.includes("deleted_at, content_format, document_state")) return "documentState";
  if (sql.includes("document_offline_authorship") && sql.includes("ORDER BY ordinal")) return "privatePredecessors";
  if (sql.includes("document_command_entries") && sql.includes("ORDER BY revision")) return "journal";
  if (sql.includes("receipt_fingerprint")) return "writerReceipt";
  if (sql.includes("UPDATE documents") && sql.includes("SET document_state")) return "writeCheckpoint";
  if (sql.includes("document_command_") || sql.includes("document_offline_authorship")) return "otherAuthority";
  return "other";
}
const query = pg.Client.prototype.query;
pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
  const stream = (this as pg.Client & { connection?: { stream: Socket } }).connection?.stream;
  if (stream && !postgresSockets.has(stream)) {
    postgresSockets.add(stream);
    stream.once("close", () => {
      postgres.closedIn += stream.bytesRead;
      postgres.closedOut += stream.bytesWritten;
      postgresSockets.delete(stream);
    });
  }
  postgres.statements++;
  if (args[0] === "BEGIN") postgres.transactions++;
  if (args[0] === "ROLLBACK") postgres.rollbacks++;
  if (!stream) return Reflect.apply(query, this, args);
  const category = family(typeof args[0] === "string" ? args[0] : String((args[0] as { text?: string })?.text ?? ""));
  const total = queries[category] ??= { count: 0, received: 0, sent: 0, elapsedMs: 0 };
  const start = performance.now(), received = stream.bytesRead, sent = stream.bytesWritten;
  const record = () => {
    total.count++;
    total.received += stream.bytesRead - received;
    total.sent += stream.bytesWritten - sent;
    total.elapsedMs += performance.now() - start;
  };
  const callback = args.at(-1);
  if (typeof callback === "function") {
    args[args.length - 1] = (...values: unknown[]) => { record(); callback(...values); };
    return Reflect.apply(query, this, args);
  }
  const result = Reflect.apply(query, this, args);
  if (result instanceof Promise) void result.then(record, record);
  return result;
};

let expected = performance.now() + 25;
let eventLoopSamples: number[] = [];
setInterval(() => {
  const now = performance.now();
  eventLoopSamples.push(Math.max(0, now - expected));
  expected = now + 25;
}, 25).unref();
setInterval(() => {
  const databaseTraffic = { statements: postgres.statements, transactions: postgres.transactions, rollbacks: postgres.rollbacks,
    receivedBytes: postgres.closedIn, sentBytes: postgres.closedOut };
  for (const stream of postgresSockets) {
    databaseTraffic.receivedBytes += stream.bytesRead;
    databaseTraffic.sentBytes += stream.bytesWritten;
  }
  const eventLoopLagMs = eventLoopSamples;
  eventLoopSamples = [];
  appendFileSync(path, JSON.stringify({
    at: Date.now(), memory: process.memoryUsage(), cpu: process.cpuUsage(),
    database: databaseDiagnostics(), command: commandSocketDiagnostics(), admission: commandAdmissionDiagnostics(),
    databaseTraffic, queries, eventLoopLagMs,
    resourceLimit: constrained && { ...constrained.limits, peakCommitBytes: constrained.peakCommitBytes() },
  }) + "\n");
}, 500).unref();
