import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { JSONContent } from "@tiptap/core";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { checkedLegacyDocument, legacyRichSchema } from "./legacy-schema";
import { planPlacementMove } from "./placements";
import { convertLegacyBody, encodeLegacyBodyFixture, newBlockId, projectRichBody, type CanonicalRichBody, type FlowId, type RichCategory } from "./rich-body";

const text = (value: string, marks: JSONContent["marks"] = []): JSONContent => ({ type: "text", text: value, marks });
const p = (value: string): JSONContent => ({ type: "paragraph", ...(value ? { content: [text(value)] } : {}) });
const item = (label: string, ...nested: JSONContent[]): JSONContent => ({ type: "listItem", content: [p(label), ...nested] });
const media = (type: string, id: string, extras: Record<string, unknown> = {}): JSONContent => ({
  type, attrs: { src: "/api/media/" + id, name: id, size: 234, alt: "alt-" + id, ...extras },
});
const docJSON = (...content: JSONContent[]): JSONContent => ({ type: "doc", content });

function doc(t: TestContext) {
  const result = new Y.Doc();
  t.after(() => result.destroy());
  return result;
}

function legacy(t: TestContext, json: JSONContent) {
  const original = doc(t);
  const pm = checkedLegacyDocument(json);
  prosemirrorToYXmlFragment(pm, original.getXmlFragment("default"));
  // Load from a binary snapshot before conversion, the same entry data as a
  // legacy document or snapshot. Keep its writer's Yjs IDs for the checks.
  const loaded = doc(t);
  Y.applyUpdate(loaded, Y.encodeStateAsUpdate(original));
  return { root: loaded.getXmlFragment("default"), original: loaded, pm };
}

function transplant(t: TestContext, body: CanonicalRichBody, category: RichCategory) {
  const target = doc(t);
  Y.applyUpdate(target, encodeLegacyBodyFixture(body));
  return convertLegacyBody(target.getXmlFragment("default"), category);
}

const documentExample = docJSON(
  { type: "heading", attrs: { level: 3, textAlign: "center" }, content: [text("Heading", [{ type: "bold" }])] },
  { type: "paragraph", attrs: { textAlign: "justify" }, content: [
    text("😺 bold italic", [{ type: "bold" }, { type: "italic" }, { type: "fontSize", attrs: { size: 28 } }]),
    { type: "hardBreak" },
    text("underlined", [{ type: "underline" }]),
    text(" deleted", [{ type: "strike" }]),
    text("a < b", [{ type: "code" }]),
  ] },
  p("Following paragraph"),
  { type: "blockquote", content: [p("A quote"), p("Another line")] },
  { type: "orderedList", attrs: { start: 4, type: "A" }, content: [
    item("Outer item", { type: "bulletList", content: [item("Nested bullet")] }),
    item("Next item"),
  ] },
  { type: "codeBlock", attrs: { language: "ts" }, content: [text("const n = 1;\n\nconsole.log(n);")] },
  { type: "horizontalRule" },
  media("image", "image-file", { width: 320 }),
  media("video", "video-file", { width: 480 }),
  media("audio", "audio-file"),
  media("attachment", "file.pdf"),
);

const noteExample = docJSON(
  p("Quick note"),
  { type: "taskList", content: [
    { type: "taskItem", attrs: { checked: true }, content: [
      p("Checked"),
      { type: "taskList", content: [{ type: "taskItem", attrs: { checked: false }, content: [p("Nested")] }] },
    ] },
    { type: "taskItem", attrs: { checked: false }, content: [p("")] },
  ] },
  p(""),
  p("ท้าย"),
);

for (const [category, json] of [["doc", documentExample], ["note", noteExample]] as const) {
  test(category + " round-trips its production schema through both serialized formats", t => {
    const { root, original, pm } = legacy(t, json);
    const metadata = original.getMap("meta");
    metadata.set("title", "Unchanged title");
    metadata.set("tags", ["fixture"]);
    const before = Y.encodeStateAsUpdate(original);
    const body = convertLegacyBody(root, category);
    const saved = JSON.parse(JSON.stringify(body)) as CanonicalRichBody;
    assert.deepEqual(projectRichBody(saved).toJSON(), pm.toJSON());
    assert.deepEqual(projectRichBody(transplant(t, saved, category)).toJSON(), pm.toJSON());
    assert.deepEqual(convertLegacyBody(root, category), body);
    assert.deepEqual(Y.encodeStateAsUpdate(original), before, "conversion cannot write the source body or metadata");
  });
}

test("a soft break, a paragraph boundary, and literal code newlines remain distinct", t => {
  const { root } = legacy(t, documentExample);
  const body = convertLegacyBody(root, "doc");
  const [headingSlot, paragraphSlot] = body.root;
  assert.equal(headingSlot.kind, "flow");
  assert.equal(paragraphSlot.kind, "flow");
  const flow = body.flows[paragraphSlot.id as FlowId];
  assert.equal(flow.units.filter(unit => unit.kind === "paragraphBoundary").length, 1);
  assert.deepEqual(flow.units.find(unit => unit.kind === "softBreak"), {
    kind: "softBreak", attrs: {}, marks: [],
  });
  const code = Object.values(body.flows).find(flow => body.blocks[flow.first].type === "codeBlock")!;
  assert.deepEqual(code.units, [{ kind: "text", text: "const n = 1;\n\nconsole.log(n);", marks: [] }]);
});

test("canonical soft-break marks project intact and refuse a lossy legacy fixture encoding", t => {
  const { root } = legacy(t, documentExample);
  const body = convertLegacyBody(root, "doc");
  const slot = body.root[1];
  assert.equal(slot.kind, "flow");
  const flow = body.flows[slot.id];
  const markedFlow = {
    ...flow,
    units: flow.units.map(unit => unit.kind === "softBreak"
      ? { ...unit, marks: [{ type: "italic", attrs: {} }] }
      : unit),
  };
  const marked = { ...body, flows: { ...body.flows, [slot.id]: markedFlow } };
  const projectedBreak = projectRichBody(marked).child(1).child(1);
  assert.equal(projectedBreak.type.name, "hardBreak");
  assert.deepEqual(projectedBreak.marks.map(mark => mark.type.name), ["italic"]);
  assert.throws(() => encodeLegacyBodyFixture(marked), /Legacy fixture encoding would change projected content/);
});

test("empty legacy storage stays empty and differs from an explicit empty paragraph", t => {
  const empty = doc(t).getXmlFragment("default");
  const explicit = legacy(t, docJSON(p(""))).root;
  const a = convertLegacyBody(empty, "note"), b = convertLegacyBody(explicit, "note");
  assert.deepEqual(a.root, []);
  assert.equal(b.root.length, 1);
  assert.deepEqual(projectRichBody(a).toJSON(), projectRichBody(b).toJSON());
  assert.deepEqual(transplant(t, a, "note").root, []);
  assert.equal(transplant(t, b, "note").root.length, 1);
});

test("identical paragraphs have distinct IDs and surviving IDs follow edits and sibling changes", t => {
  const { root, original } = legacy(t, docJSON(p("same"), p("same"), p("same")));
  const a = convertLegacyBody(root, "doc");
  const initialIds = Object.keys(a.blocks);
  assert.equal(new Set(initialIds).size, 3);
  const retained = root.get(1) as Y.XmlElement;
  const retainedText = retained.get(0) as Y.XmlText;
  retainedText.insert(4, " edit");
  retained.setAttribute("textAlign", "right");
  root.delete(0);
  const inserted = new Y.XmlElement("paragraph");
  root.insert(0, [inserted]);
  const b = convertLegacyBody(root, "doc");
  const afterIds = Object.keys(b.blocks);
  assert.ok(!initialIds.includes(afterIds[0]));
  assert.deepEqual(afterIds.slice(1), initialIds.slice(1));
  assert.equal(projectRichBody(b).child(1).textContent, "same edit");

  const replay = doc(t);
  Y.applyUpdate(replay, Y.encodeStateAsUpdate(original));
  assert.deepEqual(convertLegacyBody(replay.getXmlFragment("default"), "doc"), b);
  assert.notEqual(newBlockId(), newBlockId());
});

function listFixture(t: TestContext) {
  const { root } = legacy(t, docJSON(
    { type: "bulletList", content: [
      item("move", { type: "bulletList", content: [item("nested")] }),
      item("stay"),
    ] },
    { type: "orderedList", attrs: { start: 9 }, content: [item("destination")] },
  ));
  const body = convertLegacyBody(root, "doc");
  const [a, b] = body.root;
  assert.equal(a.kind, "block");
  assert.equal(b.kind, "block");
  const source = body.blocks[a.id], destination = body.blocks[b.id];
  assert.equal(source.kind, "container");
  assert.equal(destination.kind, "container");
  return { body, from: a.id, to: b.id, moving: source.children[0], neighbor: destination.children[0] };
}

test("a nested list-item move preserves the subtree, its IDs, and the destination numbering", t => {
  const { body, from, to, moving, neighbor } = listFixture(t);
  const before = projectRichBody(body);
  const after = planPlacementMove(body, { from, to, slot: moving, left: neighbor, right: null });
  const pm = projectRichBody(after);
  assert.deepEqual(pm.child(1).child(1).toJSON(), before.child(0).child(0).toJSON());
  assert.equal(pm.child(1).attrs.start, 9);
  assert.equal(pm.child(0).child(0).textContent, "stay");
  assert.equal(after.flows, body.flows);
  assert.deepEqual(Object.keys(after.blocks), Object.keys(body.blocks));
  assert.ok(moving.kind === "block");
  assert.equal(after.blocks[moving.id], body.blocks[moving.id]);
  assert.equal(projectRichBody(body).child(0).childCount, 2);
});

test("a media move keeps its block ID and every stored attribute", t => {
  const { root } = legacy(t, docJSON(p("Before"), media("image", "asset", { width: 345 }), p("After")));
  const body = convertLegacyBody(root, "note");
  const [first, picture, last] = body.root;
  assert.equal(picture.kind, "block");
  const after = planPlacementMove(body, { from: null, to: null, slot: picture, left: last, right: null });
  assert.deepEqual(after.root, [first, last, picture]);
  assert.equal(after.blocks[picture.id], body.blocks[picture.id]);
  const rendered = projectRichBody(after);
  assert.deepEqual({ ...rendered.child(2).attrs }, { src: "/api/media/asset", name: "asset", size: 234, alt: "alt-asset", width: 345 });
});

test("moving a paragraph flow preserves its boundary and IDs beside an independent flow", t => {
  const fixture = docJSON(p("First"), p("Second"), media("attachment", "a"), p("Third"));
  const { root } = legacy(t, fixture);
  const body = convertLegacyBody(root, "doc");
  const [moving, attachment, other] = body.root;
  assert.equal(moving.kind, "flow");
  assert.equal(other.kind, "flow");
  const moved = planPlacementMove(body, { from: null, to: null, slot: moving, left: other, right: null });
  assert.deepEqual(moved.root, [attachment, other, moving]);
  assert.equal(moved.flows, body.flows);
  assert.deepEqual(projectRichBody(moved).toJSON(), checkedLegacyDocument(docJSON(
    media("attachment", "a"), p("Third"), p("First"), p("Second"),
  )).toJSON());
});

test("stale and illegal moves fail without changing the input", t => {
  const { body, from, to, moving, neighbor } = listFixture(t);
  const before = JSON.stringify(body);
  assert.throws(() => planPlacementMove(body, { from: to, to: from, slot: moving, left: null, right: null }), /source has changed/);
  assert.throws(() => planPlacementMove(body, { from, to, slot: moving, left: null, right: null }), /gap has changed/);
  assert.throws(() => planPlacementMove(body, { from, to: null, slot: moving, left: null, right: body.root[0] }), /Invalid content/);
  assert.ok(moving.kind === "block");
  assert.throws(() => planPlacementMove(body, { from: null, to: moving.id, slot: body.root[0], left: null, right: null }), /gap has changed/);
  const destination = body.blocks[moving.id];
  assert.equal(destination.kind, "container");
  const child = destination.children[0];
  assert.throws(() => planPlacementMove(body, { from: null, to: moving.id, slot: body.root[0], left: null, right: child }), /Unreachable/);
  assert.throws(() => planPlacementMove(body, { from, to, slot: moving, left: neighbor, right: neighbor }), /gap has changed/);
  assert.equal(JSON.stringify(body), before);
});

test("legacy conversion rejects unknown nodes, marks, embeds and unsupported attributes", t => {
  const make = (tag: string) => {
    const root = doc(t).getXmlFragment("default");
    const node = new Y.XmlElement(tag);
    root.insert(0, [node]);
    return { root, node };
  };
  assert.equal(legacyRichSchema.nodes.table, undefined);
  assert.throws(() => convertLegacyBody(make("table").root, "doc"), /Unsupported legacy node at doc\/0: table/);
  const unknown = make("paragraph");
  unknown.node.setAttribute("foreign", "do not silently discard");
  assert.throws(() => convertLegacyBody(unknown.root, "note"), /Unsupported attribute doc\/0\.foreign/);
  const marked = make("paragraph"), run = new Y.XmlText();
  marked.node.insert(0, [run]);
  run.insert(0, "unsupported mark", { link: { href: "https://example.test/" } });
  assert.throws(() => convertLegacyBody(marked.root, "doc"), /Unsupported legacy mark at doc\/0\/0: link/);
  const embedded = make("paragraph"), embed = new Y.XmlText();
  embedded.node.insert(0, [embed]);
  embed.insertEmbed(0, { boundary: "soft" });
  assert.throws(() => convertLegacyBody(embedded.root, "note"), /Unexpected legacy text embed/);
});

test("the inverse rejects repeated placements and unreachable records", t => {
  const { root } = legacy(t, docJSON(p("Hello"), media("audio", "a")));
  const body = convertLegacyBody(root, "doc");
  assert.throws(() => encodeLegacyBodyFixture({ ...body, root: [...body.root, body.root[0]] }), /repeated flow/);
  assert.throws(() => encodeLegacyBodyFixture({ ...body, root: [body.root[0]] }), /Unreachable/);
});
