import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createServer } from "node:net";
import { executeScripts } from "./run-suite.mjs";
import { portAvailable, redact, TestProcess } from "./process-support";

test("aggregate runner executes later files after a failure and detects incomplete zero-exit programs", async () => {
  const output = await mkdtemp(join(tmpdir(), "coherence-runner-check-"));
  try {
  const results = await executeScripts([
    { name: "intentional-failure", args: ["-e", 'console.log("  ✗ intentional");process.exit(3)'], minimumChecks: 1 },
    { name: "later-success", args: ["-e", 'console.log("  ✓ later check")'], minimumChecks: 1 },
    { name: "incomplete", args: ["-e", 'console.log("  ✓ only one")'], minimumChecks: 2 },
    { name: "observed-check", args: ["-e", 'console.log("  ✓ manually reported check")'] },
    { name: "zero-exit-failure", args: ["-e", 'console.log("  ✗ failed check despite zero exit")'], minimumChecks: 1 },
  ], { cwd: process.cwd(), output, timeoutMs: 5000 });
  assert.deepEqual(results.map(result => result.status), ["failed", "passed", "failed", "passed", "failed"]);
  assert.equal(results[4].reportedFailure, true);
  assert.equal(results[3].passedChecks, 1, "retain observed manual checkpoints even without a declared minimum");
  assert.equal(results[2].incomplete, true);
  const summary = JSON.parse(await readFile(join(output, "results.json"), "utf8"));
  assert.equal(summary.executed, 5); assert.equal(summary.failed, 3); assert.deepEqual(summary.unexecuted, []);
  } finally {
    assert.equal(dirname(output), tmpdir(), "remove only the owned temporary fixture directory");
    await rm(output, { recursive: true, force: true });
  }
});

test("diagnostics remove sessions, tickets, password fields and known secrets", () => {
  const text = redact('eyJabc.def.ghi /ws?doc=fixture&ticket=private-ticket {"password":"secret-pass"} Password123!', ["Password123!"]);
  for (const secret of ["eyJabc.def.ghi", "private-ticket", "secret-pass", "Password123!"]) assert.ok(!text.includes(secret));
  assert.ok(text.includes("doc=fixture"));
});

test("readiness distinguishes an exited child and captures output before cleanup", async () => {
  const child = new TestProcess("failure fixture", process.execPath, ["-e", 'console.error("startup fixture error");process.exit(7)'], { cwd: process.cwd(), env: process.env });
  try { await assert.rejects(child.ready("http://127.0.0.1:1", "never", 3000), /unexpectedly exited/); assert.ok(child.stderr.includes("startup fixture error")); }
  finally { await child.stop(); }
});

test("occupied ports fail preflight without terminating the existing listener", async () => {
  const server = createServer(); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  try { await assert.rejects(portAvailable(address.port), /unavailable/); assert.equal(server.listening, true); }
  finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
