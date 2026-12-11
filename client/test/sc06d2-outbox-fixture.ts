import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { Outbox } from "./prototypes/sc05c/outbox";

// The native package test restarts this client separately from the Bun server.
// A file implements the single atomic Storage key normally held by the browser.
const dir = resolve(process.argv[2]);
assert.equal(dirname(dir), resolve(tmpdir()));
assert.ok(basename(dir).startsWith("coherence-sc06d2-package-"));
const file = join(dir, "device-outbox.json");
const input = JSON.parse(readFileSync(0, "utf8"));
const box = new Outbox("fixture-account:package-note", {
  getItem: () => existsSync(file) ? readFileSync(file, "utf8") : null,
  setItem: (_key, value) => { writeFileSync(file + ".tmp", value); renameSync(file + ".tmp", file); },
});
try {
  if (input.action === "stage") {
    box.start(input.base, input.update, input.writer);
    box.enqueue({ kind: "steps", steps: [{ stepType: "replace", from: 1, to: 1,
      slice: { content: [{ type: "text", text: "Saved " }] } }] });
    assert.equal(box.branch?.model.document.textContent, "Saved Alpha");
  } else if (input.action === "ack") {
    box.acknowledge(input.id);
    assert.equal(box.settle(), true);
  } else assert.equal(input.action, "read");
  console.log(JSON.stringify({ clientId: box.clientId, pending: box.pending() ?? null, count: box.pendingCount }));
} finally { box.close(); }
