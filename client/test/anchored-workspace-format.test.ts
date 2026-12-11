import assert from "node:assert/strict";
import test from "node:test";
import { workspaceEditor } from "../src/lib/anchored/format";

test("the workspace opens only advertised experimental rich formats", t => {
  const previous = process.env.NODE_ENV;
  Object.assign(process.env, { NODE_ENV: "test" });
  t.after(() => {
    if (previous === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
    else Object.assign(process.env, { NODE_ENV: previous });
  });
  for (const category of ["doc", "note", "code", "slides", "sheet"] as const) {
    assert.equal(workspaceEditor({ category }), "legacy");
  }
  assert.equal(workspaceEditor({ category: "doc", contentFormat: "legacy-yjs", experimentalAuthority: true }), "legacy");
  assert.equal(workspaceEditor({ category: "doc", contentFormat: "anchored-slices/1" }), "unavailable");
  assert.equal(workspaceEditor({ category: "doc", contentFormat: "anchored-slices/1", experimentalAuthority: true }), "anchored");
  assert.equal(workspaceEditor({ category: "note", contentFormat: "anchored-slices/1", experimentalAuthority: true }), "anchored");
  assert.equal(workspaceEditor({ category: "code", contentFormat: "anchored-slices/1", experimentalAuthority: true }), "unavailable");
  Object.assign(process.env, { NODE_ENV: "production" });
  assert.equal(workspaceEditor({ category: "note", contentFormat: "anchored-slices/1", experimentalAuthority: true }), "unavailable");
});
