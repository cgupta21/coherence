import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { captureChild, stopChild, waitForExit } from "./process-helper";
import { Doc } from "yjs";
import { loadAuthorityCompiler } from "../src/authorityCompiler";

test("the backend Yjs runtime replays a checkpoint and journal emitted by the client version", async () => {
  const script = `
    import { createHash } from "node:crypto";
    import { admitAnchoredCommand, seedAnchoredCheckpoint } from "./test/prototypes/sc04d/command-journal.ts";
    const hash = update => createHash("sha256").update(update).digest("hex");
    const insert = text => ({ stepType: "replace", from: 2, to: 2, slice: { content: [{ type: "text", text }] } });
    const base = seedAnchoredCheckpoint([{ id: "a", type: "paragraph", slices: [{ source: "a", start: null, end: null }] }], { a: "Alpha" });
    const generation = "client-version";
    const actor = 4294975511;
    const entries = [];
    let head = base;
    const write = (action, author, offlineHistory) => {
      const revision = entries.length + 1;
      const result = admitAnchoredCommand({ generation, base, entries, headDigest: hash(head), author, offlineHistory, next: { actor, revision, action } });
      if ("rejection" in result) throw new Error(result.rejection);
      entries.push({ actor, revision, action: result.journal });
      head = result.update;
    };
    write({ kind: "intent", steps: [insert("B")] });
    const checkpoint = { revision: entries.length, digest: hash(head) };
    const offline = { kind: "offline", ordinal: 1, parent: null, edit: { kind: "steps", steps: [insert("draft")] } };
    write(offline, checkpoint);
    write({ kind: "offline", ordinal: 2, parent: "first", edit: { kind: "undo" } }, checkpoint, [offline]);
    write({ kind: "steps", steps: [{ stepType: "addMark", from: 1, to: 2, mark: { type: "bold" } }] });
    console.log(JSON.stringify({ generation, actor, entries, base: Buffer.from(base).toString("base64"), headDigest: hash(head) }));
  `;
  const child = Bun.spawn([process.execPath, "-e", script], { cwd: resolve(import.meta.dir, "../../client"), stdout: "pipe", stderr: "pipe" });
  const logs = captureChild(child);
  try {
    if (await waitForExit(child, "client Yjs fixture") !== 0) throw new Error(logs.stderr);
    const fixture = JSON.parse(logs.stdout);
    const compiler = await loadAuthorityCompiler() as { authorityDoc: typeof Doc; admitAnchoredCommand(input: unknown): { text?: string; rejection?: string } };
    expect(compiler.authorityDoc).toBe(Doc);
    const replayed = compiler.admitAnchoredCommand({ ...fixture, base: Buffer.from(fixture.base, "base64"),
      next: { actor: fixture.actor, revision: fixture.entries.length + 1,
        action: { kind: "intent", steps: [{ stepType: "replace", from: 3, to: 3, slice: { content: [{ type: "text", text: "!" }] } }] } } });
    if (replayed.rejection) throw new Error(replayed.rejection);
    expect(replayed.text).toBe("AB!lpha");
  } finally { await stopChild(child); }
});

async function lifecycle(native = "") {
  if (native) {
    const url = new URL(native);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || !/^\/coherence_sc05b_[a-z0-9_]+$/.test(url.pathname)) {
      throw new Error("Expected an isolated PostgreSQL history fixture");
    }
  }
  const root = mkdtempSync(join(tmpdir(), "coherence-sc05a-history-"));
  const cwd = resolve(import.meta.dir, "..");
  const env = { ...process.env, NODE_ENV: "test", DATABASE_URL: "", TEST_DATABASE_URL: native, PGLITE_DATA_DIR: root,
    CLIENT_ORIGIN: "http://localhost:3000", SINGLE_INSTANCE_LOCK: "on", PG_SESSION_URL: "",
    COHERENCE_EXPERIMENTAL_AUTHORITY: "1" };
  async function run(file: string, ...args: string[]) {
    const child = Bun.spawn([process.execPath, file, ...args], { cwd, env, stdout: "pipe", stderr: "pipe" });
    const logs = captureChild(child);
    try {
      if (await waitForExit(child, file + " " + args[0], 160_000) !== 0) throw new Error(logs.stderr);
      expect(logs.stderr).not.toContain("Yjs was already imported");
      return logs.stdout;
    } finally { await stopChild(child); }
  }
  try {
    await run("test/command-fixture.ts", "realtime");
    const exercise = await run("test/history-lifecycle-fixture.ts", "exercise");
    const profile = exercise.split(/\r?\n/).find(line => line.startsWith("History profile "));
    if (profile) console.info(profile);
    const encoded = exercise.split(/\r?\n/).find(line => line.startsWith("STATE "))?.slice("STATE ".length);
    expect(encoded).toBeTruthy();
    const recovery = await run("test/history-lifecycle-fixture.ts", "recover", encoded!);
    expect(recovery).toContain("History qualification completed after restart");
  } finally {
    expect(dirname(resolve(root))).toBe(resolve(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  }
}

test("PGlite editing, automatic seals, recorded frontiers, restart and recovery", () => lifecycle(), 180_000);
const native = process.env.SC05E_PG_TEST_URL?.trim();
test.skipIf(!native)("native PostgreSQL editing, automatic seals, recorded frontiers, restart and recovery", () => lifecycle(native), 180_000);
