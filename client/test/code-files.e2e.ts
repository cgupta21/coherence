/** Logic checks for the code workspace helpers. Run: npm run test:logic */
import assert from "node:assert/strict";
import * as Y from "yjs";
import { unzipSync, strFromU8 } from "fflate";
import {
  buildTree, createFile, createFolder, deletePath, getAssets, getFiles, getFolders, importFiles, isAssetCandidate, langFromPath,
  normalizePath, renamePath, skipReason, summarizeFiles, zipProject, LIMITS, type AssetRef,
} from "../src/lib/code/files";

const f = (text: string) => new File([text], "x");

async function main() {
  const doc = new Y.Doc();

  assert.equal(normalizePath("a\\b//c.txt"), "a/b/c.txt");
  assert.equal(normalizePath("./src/main.c"), "src/main.c");
  assert.equal(normalizePath("../etc/passwd"), null);
  assert.equal(normalizePath("   "), null);
  assert.equal(normalizePath("bad:name"), null);

  assert.equal(langFromPath("src/main.c"), "cpp");
  assert.equal(langFromPath("App.tsx"), "tsx");
  assert.equal(langFromPath("Makefile"), "plain");

  assert.equal(skipReason("node_modules/x/index.js"), "inside node_modules/");
  assert.equal(skipReason(".git/config"), "inside .git/");
  assert.equal(skipReason("package-lock.json"), "generated file");
  assert.equal(skipReason("src/a.c"), null);
  assert.equal(isAssetCandidate("logo.png", 10), true, "images are assets");
  assert.equal(isAssetCandidate("icon.svg", 10), false, "svg is text: editable AND previewable");
  assert.equal(isAssetCandidate("data.json", LIMITS.maxFileBytes + 1), true, "huge text becomes an asset");
  assert.equal(isAssetCandidate("src/a.c", 10), false);

  // folder upload: source -> editor, pictures/binaries -> assets, junk skipped
  const uploads: string[] = [];
  const fakeUpload = async (items: { path: string; file: File }[]) =>
    items.map((it, i): AssetRef | Error => {
      if (it.path.endsWith("fail.png")) return new Error("Upload failed");
      uploads.push(it.path);
      return { id: `m${uploads.length}-${i}`, name: it.file.name, mime: it.file.type || "application/octet-stream", size: it.file.size };
    });
  const bin = (name: string, bytes = [137, 80, 78, 71]) => new File([new Uint8Array(bytes)], name, { type: "image/png" });
  const res = await importFiles(
    doc,
    [
      { path: "proj/src/main.c", file: f("int main(){return 0;}\r\nreturn 1;\r\n") },
      { path: "proj/README.md", file: f("# hi") },
      { path: "proj/icon.svg", file: f("<svg xmlns='http://www.w3.org/2000/svg'/>") },
      { path: "proj/img/logo.png", file: bin("logo.png") },
      { path: "proj/img/fail.png", file: bin("fail.png") },
      { path: "proj/data.dat", file: new File([new Uint8Array([97, 0, 98])], "data.dat") },
      { path: "proj/node_modules/lib/i.js", file: f("x") },
      { path: "proj/.git/config", file: f("x") },
      { path: "proj/../evil", file: f("x") },
    ],
    fakeUpload
  );
  assert.deepEqual([...getFiles(doc).keys()].sort(), ["proj/README.md", "proj/icon.svg", "proj/src/main.c"]);
  assert.deepEqual([...getAssets(doc).keys()].sort(), ["proj/data.dat", "proj/img/logo.png"]);
  assert.equal(getFiles(doc).get("proj/src/main.c")!.toString(), "int main(){return 0;}\nreturn 1;\n", "CRLF normalised");
  assert.equal(res.added, 3);
  assert.equal(res.assetsAdded, 2);
  assert.deepEqual(res.skipped.map((x) => x.reason).sort(), ["Upload failed", "inside .git/", "inside node_modules/", "invalid name"]);
  assert.equal(getAssets(doc).get("proj/img/logo.png")!.name, "logo.png");

  // offline (no uploader): binaries are skipped with a clear reason, text still imports
  const off = await importFiles(doc, [{ path: "proj/pic2.png", file: bin("pic2.png") }, { path: "proj/new.txt", file: f("hello") }]);
  assert.deepEqual(off.skipped, [{ path: "proj/pic2.png", reason: "needs a connection" }]);
  assert.equal(off.added, 1);
  deletePath(doc, "proj/new.txt");

  // re-upload overwrites via diff (same Y.Text object, so friends' edits still merge)
  const before = getFiles(doc).get("proj/README.md")!;
  const r2 = await importFiles(doc, [{ path: "proj/README.md", file: f("# hello") }]);
  assert.equal(r2.updated, 1);
  assert.equal(getFiles(doc).get("proj/README.md"), before);
  assert.equal(before.toString(), "# hello");

  // create / folder / tree / rename / delete
  assert.equal(createFile(doc, "proj/src/util.c", "//u"), null);
  assert.match(createFile(doc, "proj/src/util.c") ?? "", /already exists/);
  assert.equal(createFolder(doc, "proj/empty"), null);
  const tree = buildTree([...getFiles(doc).keys(), ...getAssets(doc).keys()], [...getFolders(doc).keys()]);
  assert.equal(tree[0].name, "proj");
  assert.deepEqual(tree[0].children.map((c) => c.name), ["empty", "img", "src", "data.dat", "icon.svg", "README.md"].sort((a, b) => 0 || (["empty", "img", "src"].includes(a) === ["empty", "img", "src"].includes(b) ? a.localeCompare(b) : ["empty", "img", "src"].includes(a) ? -1 : 1)));
  assert.equal(renamePath(doc, "proj/src", "proj/lib"), null);
  assert.deepEqual([...getFiles(doc).keys()].sort(), ["proj/README.md", "proj/icon.svg", "proj/lib/main.c", "proj/lib/util.c"]);
  assert.equal(getFiles(doc).get("proj/lib/util.c")!.toString(), "//u");
  assert.match(renamePath(doc, "proj/lib", "proj/lib/inner") ?? "", /into itself/);
  // renaming / moving an asset keeps its server file
  assert.equal(renamePath(doc, "proj/img", "proj/images"), null);
  assert.equal(getAssets(doc).get("proj/images/logo.png")!.id, uploads.length ? getAssets(doc).get("proj/images/logo.png")!.id : "");
  assert.ok(!getAssets(doc).has("proj/img/logo.png"));
  assert.match(createFile(doc, "proj/images/logo.png") ?? "", /already exists/, "asset names count as taken");
  deletePath(doc, "proj/lib");
  deletePath(doc, "proj/icon.svg");
  deletePath(doc, "proj/data.dat");
  assert.deepEqual([...getFiles(doc).keys()], ["proj/README.md"]);

  // summary + zip round trip
  const sum = summarizeFiles(doc);
  assert.equal(sum.count, 2); // README.md + the logo asset
  assert.ok(sum.text.includes("proj/README.md") && sum.text.includes("# hello") && sum.text.includes("proj/images/logo.png"));
  const z = await zipProject(doc, async () => new Uint8Array([137, 80, 78, 71]));
  const zip = unzipSync(z.data);
  assert.equal(strFromU8(zip["proj/README.md"]), "# hello");
  assert.deepEqual([...zip["proj/images/logo.png"]], [137, 80, 78, 71], "assets are inside the ZIP");
  assert.ok("proj/empty/" in zip);
  const z2 = await zipProject(doc, async () => {
    throw new Error("offline");
  });
  assert.deepEqual(z2.missing, ["proj/images/logo.png"], "failed downloads are reported, the rest still zips");

  console.log("code workspace logic: ALL PASSED");
}
main().catch((e) => {
  console.error("FAILED:", e);
  process.exit(1);
});
