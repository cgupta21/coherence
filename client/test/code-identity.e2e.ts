import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";
import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import "fake-indexeddb/auto";
import { codeEntries, codeText, createFile, createFolder, deletePath, importFiles, renamePath, zipProject } from "../src/lib/code/files";
import { restoreCode } from "../../server/src/codeWorkspace";

const docs: Y.Doc[] = [];
const fresh = (source?: Y.Doc) => {
  const doc = new Y.Doc();
  docs.push(doc);
  if (source) Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
  return doc;
};
const entry = (doc: Y.Doc, path: string) => {
  const found = codeEntries(doc).find((entry) => entry.path === path);
  assert.ok(found, path);
  return found;
};
const text = (doc: Y.Doc, path: string) => codeText(doc, entry(doc, path).id);
const exchange = (a: Y.Doc, b: Y.Doc) => {
  const updateA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const updateB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(a, updateB);
  Y.applyUpdate(b, updateA);
};
const check = async (name: string, run: () => void | Promise<void>) => {
  await run();
  console.log("PASS: " + name);
};

async function main() {
  await check("file rename and move preserve the shared type and relative selection", () => {
    const doc = fresh();
    assert.equal(createFile(doc, "main.c", "hello"), null);
    const id = entry(doc, "main.c").id;
    const original = text(doc, "main.c");
    const anchor = Y.createRelativePositionFromTypeIndex(original, 2);
    assert.equal(renamePath(doc, "main.c", "lib/main.ts"), null);
    assert.equal(entry(doc, "lib/main.ts").id, id);
    assert.equal(text(doc, "lib/main.ts"), original);
    assert.equal(Y.createAbsolutePositionFromRelativePosition(anchor, doc)?.type, original);
  });
  await check("nested and empty folders retain IDs, and offline nested edits merge", () => {
    const a = fresh();
    assert.equal(createFolder(a, "app/empty"), null);
    assert.equal(createFile(a, "app/lib/main.ts", "base"), null);
    const ids = codeEntries(a).map(({ id }) => id);
    const b = fresh(a);
    const bText = text(b, "app/lib/main.ts");
    bText.insert(4, "-offline");
    assert.equal(renamePath(a, "app", "src"), null);
    exchange(a, b);
    assert.deepEqual(codeEntries(b).map(({ id }) => id), ids);
    assert.equal(text(a, "src/lib/main.ts").toString(), "base-offline");
    assert.equal(text(b, "src/lib/main.ts"), bText);
    assert.equal(entry(b, "src/empty").kind, "folder");
  });
  await check("concurrent rename of one ID converges while both text edits survive", () => {
    const a = fresh();
    createFile(a, "one.txt", "base");
    const id = entry(a, "one.txt").id;
    const b = fresh(a);
    const left = codeText(a, id);
    const right = codeText(b, id);
    assert.equal(renamePath(a, "one.txt", "alpha.txt"), null);
    assert.equal(renamePath(b, "one.txt", "beta.txt"), null);
    left.insert(0, "left-");
    right.insert(4, "-right");
    exchange(a, b);
    assert.deepEqual(codeEntries(a), codeEntries(b));
    assert.equal(codeEntries(a).length, 1);
    assert.ok(["alpha.txt", "beta.txt"].includes(codeEntries(a)[0].path));
    assert.equal(left.toString(), "left-base-right");
  });
  await check("occupied paths are refused and simultaneous destination claims keep both files", async () => {
    const a = fresh();
    createFile(a, "first.md", "first");
    createFile(a, "second.md", "second");
    assert.match(renamePath(a, "first.md", "second.md") ?? "", /already exists/);
    assert.match(renamePath(a, "first.md", "second.md/nested") ?? "", /already exists/);
    const b = fresh(a);
    assert.equal(renamePath(a, "first.md", "shared.md"), null);
    assert.equal(renamePath(b, "second.md", "shared.md"), null);
    exchange(a, b);
    assert.deepEqual(codeEntries(a), codeEntries(b));
    const contents = codeEntries(b).map(({ id }) => codeText(b, id).toString()).sort();
    assert.deepEqual(contents, ["first", "second"]);
    const archive = unzipSync((await zipProject(b)).data);
    assert.deepEqual(Object.keys(archive).sort(), ["shared (conflict 1).md", "shared.md"]);
  });
  await check("delete remains effective against a concurrent rename and a reused path gets a fresh ID", () => {
    const a = fresh();
    createFile(a, "one.txt", "old");
    assert.equal(renamePath(a, "one.txt", "renamed.txt"), null);
    const old = entry(a, "renamed.txt").id;
    const b = fresh(a);
    deletePath(a, "renamed.txt");
    renamePath(b, "renamed.txt", "other.txt");
    exchange(a, b);
    assert.deepEqual(codeEntries(a), []);
    assert.deepEqual(codeEntries(b), []);
    assert.equal(createFile(a, "renamed.txt", "new"), null);
    assert.notEqual(entry(a, "renamed.txt").id, old);
    assert.equal(codeText(a, old).toString(), "old");
  });
  await check("legacy workspace projection is repeatable and replicas share the existing text slot", () => {
    const a = fresh();
    const old = new Y.Text("legacy");
    a.getMap("files").set("README.md", old);
    a.getMap("folders").set("empty", true);
    a.getMap("assets").set("file.png", { id: "m1", name: "file.png", mime: "image/png", size: 1 });
    const b = fresh(a);
    const baseline = Y.encodeStateAsUpdate(a);
    const first = codeEntries(a);
    assert.deepEqual(codeEntries(a), first);
    assert.deepEqual(codeEntries(b), first);
    assert.deepEqual(Y.encodeStateAsUpdate(a), baseline);
    assert.equal(text(a, "README.md"), old);
    renamePath(a, "README.md", "moved/README.md");
    text(b, "README.md").insert(6, " draft");
    exchange(a, b);
    assert.equal(text(b, "moved/README.md").toString(), "legacy draft");
    assert.equal(text(a, "moved/README.md"), old);
    assert.equal(codeEntries(a).filter(({ kind }) => kind === "text").length, 1);
  });
  await check("a hydrated pre-upgrade IndexedDB draft merges into the migrated slot", async () => {
    const server = fresh();
    server.getMap("files").set("README.md", new Y.Text("old"));
    const cached = fresh();
    const key = "code-migration-" + crypto.randomUUID();
    const original = new IndexeddbPersistence(key, cached);
    await original.whenSynced;
    Y.applyUpdate(cached, Y.encodeStateAsUpdate(server));
    (cached.getMap("files").get("README.md") as Y.Text).insert(3, " draft");
    await original.destroy();
    const reloaded = fresh();
    const restored = new IndexeddbPersistence(key, reloaded);
    try {
      await restored.whenSynced;
      assert.equal(text(reloaded, "README.md").toString(), "old draft");
      renamePath(server, "README.md", "RENAMED.md");
      exchange(server, reloaded);
      assert.equal(text(server, "RENAMED.md").toString(), "old draft");
    } finally {
      await restored.clearData();
    }
  });
  await check("legacy and version 2 snapshots restore without replacing existing bindings", () => {
    const legacy = fresh();
    legacy.getMap("files").set("README.md", new Y.Text("legacy"));
    const live = fresh(legacy);
    const binding = text(live, "README.md");
    const id = entry(live, "README.md").id;
    renamePath(live, "README.md", "new/README.md");
    createFile(live, "later.txt", "later");
    binding.insert(6, " updated");
    const migrated = fresh(live);
    live.transact(() => restoreCode(live, legacy));
    assert.equal(text(live, "README.md"), binding);
    assert.equal(binding.toString(), "legacy");
    assert.equal(codeEntries(live).length, 1);
    live.transact(() => restoreCode(live, migrated));
    assert.equal(text(live, "new/README.md"), binding);
    assert.equal(entry(live, "new/README.md").id, id);
    assert.equal(binding.toString(), "legacy updated");
    assert.equal(text(live, "later.txt").toString(), "later");
  });
  await check("import and ZIP export use migrated names and update an existing binding", async () => {
    const doc = fresh();
    doc.getMap("files").set("README.md", new Y.Text("old"));
    doc.getMap("folders").set("empty", true);
    const binding = text(doc, "README.md");
    renamePath(doc, "README.md", "docs/README.md");
    const result = await importFiles(doc, [
      { path: "docs/README.md", file: new File(["updated\r\n"], "README.md") },
      { path: "docs/main.ts", file: new File(["export {};"], "main.ts") },
    ]);
    assert.equal(result.updated, 1);
    assert.equal(result.added, 1);
    assert.equal(text(doc, "docs/README.md"), binding);
    const archive = unzipSync((await zipProject(doc)).data);
    assert.deepEqual(Object.keys(archive).sort(), ["docs/README.md", "docs/main.ts", "empty/"]);
    assert.equal(strFromU8(archive["docs/README.md"]), "updated\n");
  });
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => docs.forEach((doc) => doc.destroy()));

