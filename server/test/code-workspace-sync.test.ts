import { expect, test } from "bun:test";
import * as Y from "yjs";
import { compatibleCodeUpdate } from "../src/codeWorkspaceSync";
import { CODE_PATHS, codeText } from "../src/codeWorkspace";

test("retains legacy character edits after a path change while refusing a legacy replacement", () => {
  const server = new Y.Doc();
  const cached = new Y.Doc();
  try {
    server.getMap("files").set("README.md", new Y.Text("legacy"));
    Y.applyUpdate(cached, Y.encodeStateAsUpdate(server));
    server.getMap(CODE_PATHS).set("legacy:text:README.md", "RENAMED.md");
    codeText(cached, "legacy:text:README.md").insert(6, " draft");
    const update = Y.encodeStateAsUpdate(cached, Y.encodeStateVector(server));
    expect(compatibleCodeUpdate(server, update)).toBe(true);
    Y.applyUpdate(server, update);
    expect(codeText(server, "legacy:text:README.md").toString()).toBe("legacy draft");

    cached.getMap("files").delete("README.md");
    cached.getMap("files").set("old-rename.md", new Y.Text("legacy draft"));
    expect(compatibleCodeUpdate(server, Y.encodeStateAsUpdate(cached, Y.encodeStateVector(server)))).toBe(false);
    expect(codeText(server, "legacy:text:README.md").toString()).toBe("legacy draft");
  } finally { cached.destroy(); server.destroy(); }
});

test("refuses text addressed to a legacy slot deleted before the upgrade", () => {
  const server = new Y.Doc();
  const cached = new Y.Doc();
  try {
    server.getMap("files").set("empty.md", new Y.Text());
    server.getMap("files").set("README.md", new Y.Text("legacy"));
    Y.applyUpdate(cached, Y.encodeStateAsUpdate(server));
    server.getMap("files").delete("empty.md");
    server.getMap("files").delete("README.md");
    server.getMap("files").set("old-rename.md", new Y.Text("legacy"));

    codeText(cached, "legacy:text:empty.md").insert(0, "empty file draft");
    expect(compatibleCodeUpdate(server, Y.encodeStateAsUpdate(cached, Y.encodeStateVector(server)))).toBe(false);
    codeText(cached, "legacy:text:README.md").insert(6, " draft");
    expect(compatibleCodeUpdate(server, Y.encodeStateAsUpdate(cached, Y.encodeStateVector(server)))).toBe(false);
  } finally { cached.destroy(); server.destroy(); }
});

