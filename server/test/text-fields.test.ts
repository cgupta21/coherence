import { expect, test } from "bun:test";
import * as Y from "yjs";
import { readTextField, replaceContent, summarize } from "../src/kinds";

test("referenced text is indexed and restored without linking a snapshot to its original roots", () => {
  const doc = new Y.Doc();
  doc.getText("cell:A1").insert(0, "saved value");
  doc.getText("title").insert(0, "Shared title");
  doc.getMap("meta").set("title", { sharedText: "title" });
  doc.getArray("sheets").push([new Y.Map([
    ["name", "Sheet1"], ["cells", new Y.Map([["A1", { sharedText: "cell:A1" }]])],
  ] as [string, unknown][])]);
  expect(readTextField(doc.getMap("meta"), "title")).toBe("Shared title");
  expect(summarize(doc, "sheet")).toEqual({ text: "Sheet1: A1=saved value", count: 1 });
  const restored = new Y.Doc();
  replaceContent(restored, doc, "sheet");
  expect(summarize(restored, "sheet")).toEqual(summarize(doc, "sheet"));
  doc.getText("cell:A1").insert(0, "changed ");
  expect(summarize(restored, "sheet").text).toBe("Sheet1: A1=saved value");
  restored.destroy(); doc.destroy();
});
