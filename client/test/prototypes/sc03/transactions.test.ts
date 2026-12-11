import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { getSchema } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { splitBlock } from "@tiptap/pm/commands";
import StarterKit from "@tiptap/starter-kit";
import * as Y from "yjs";
import { hardBreak, initializeFixture, paragraph, readFixture, TypedStream } from "./typed-stream";
import { planTransactions, project, readPM, toPM, toStream } from "./transactions";

const schema = getSchema([StarterKit]);

function fixture(t: TestContext, text = "") {
  const doc = new Y.Doc();
  initializeFixture(doc);
  const stream = new TypedStream(doc);
  t.after(() => { stream.destroy(); doc.destroy(); });
  if (text) stream.apply([{ from: 0, to: 0, tokens: text.split(""), marks: text.split("").map(() => ({})) }]);
  return stream;
}

function editor(stream: TypedStream) {
  return EditorState.create({ doc: schema.nodeFromJSON(project(stream.state)) });
}

function apply(model: TypedStream, ...transactions: Transaction[]) {
  model.apply(planTransactions(model.state, transactions));
}

test("repeat initialization across independent clients produces one typed stream, and rejects legacy bodies", t => {
  const a = fixture(t, "written");
  const b = fixture(t);
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  initializeFixture(b.doc);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  assert.equal(b.doc.getXmlFragment("default").length, 1);
  assert.deepEqual(a.state, b.state);
  assert.equal(a.state.tokens.join(""), "written");

  const legacy = new Y.Doc();
  t.after(() => legacy.destroy());
  legacy.getXmlFragment("default").insert(0, [new Y.XmlElement("paragraph")]);
  const before = Y.encodeStateAsUpdate(legacy);
  assert.throws(() => initializeFixture(legacy), /existing document body/);
  assert.deepEqual(Y.encodeStateAsUpdate(legacy), before);
});

test("soft break and paragraph split have distinct binary tokens, projection and positions", t => {
  const model = fixture(t, "abba");
  const state = editor(model);
  apply(model, state.tr.insert(3, schema.nodes.hardBreak.create()));
  const doc = editor(model).doc;
  const selected = EditorState.create({ doc, selection: TextSelection.create(doc, 5) });
  assert.equal(splitBlock(selected, tr => apply(model, tr)), true);
  const reopened = new Y.Doc();
  t.after(() => reopened.destroy());
  Y.applyUpdate(reopened, Y.encodeStateAsUpdate(model.doc));
  assert.deepEqual(readFixture(reopened).tokens, ["a", "b", hardBreak, "b", paragraph, "a"]);
  const projected = editor(model).doc;
  assert.equal(projected.childCount, 2);
  assert.equal(projected.firstChild!.child(1).type.name, "hardBreak");
  for (let i = 0; i <= model.state.tokens.length; i++) assert.equal(toStream(projected, toPM(projected, i)), i);
});

test("compound edits are one local undo group and preserve anchored marks", t => {
  const model = fixture(t, "aaaa");
  const state = editor(model);
  apply(model, state.tr.insertText("Z", 2).addMark(2, 3, schema.marks.bold.create()).insertText("Q", 5));
  assert.deepEqual(model.state.tokens, "aZaaQa".split(""));
  assert.deepEqual(model.state.marks[1], { bold: true });
  model.undo();
  assert.deepEqual(model.state.tokens, "aaaa".split(""));
  model.redo();
  assert.deepEqual(model.state.tokens, "aZaaQa".split(""));
  assert.deepEqual(model.state.marks[1], { bold: true });
  const replica = fixture(t);
  Y.applyUpdate(replica.doc, Y.encodeStateAsUpdate(model.doc));
  assert.deepEqual(replica.state, model.state);
});

test("undo and redo of a split preserve text inserted by a peer after the split", t => {
  const model = fixture(t, "Leftmoving text");
  const state = editor(model);
  assert.equal(splitBlock(EditorState.create({ doc: state.doc, selection: TextSelection.create(state.doc, 5) }),
    tr => apply(model, tr)), true);
  const peer = fixture(t);
  Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(model.doc));
  apply(peer, editor(peer).tr.insertText("!", 9));
  Y.applyUpdate(model.doc, Y.encodeStateAsUpdate(peer.doc));
  assert.deepEqual(model.state.tokens, [..."Left", paragraph, ..."mo!ving text"]);
  model.undo();
  assert.equal(model.state.tokens.join(""), "Leftmo!ving text");
  model.redo();
  assert.deepEqual(model.state.tokens, [..."Left", paragraph, ..."mo!ving text"]);
  Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(model.doc));
  assert.deepEqual(peer.state, model.state);
});

test("compact rich awareness positions resolve through a split on a peer", t => {
  const model = fixture(t, "Leftmoving text");
  const remote = fixture(t);
  Y.applyUpdate(remote.doc, Y.encodeStateAsUpdate(model.doc));
  const original = remote.selection(remote.state.tokens.length, 6);
  const compact = {
    anchor: Y.relativePositionToJSON(original.anchor),
    head: Y.relativePositionToJSON(original.head),
  };
  const state = editor(model);
  assert.equal(splitBlock(EditorState.create({ doc: state.doc, selection: TextSelection.create(state.doc, 5) }),
    tr => apply(model, tr)), true);
  assert.deepEqual(model.resolve(compact), { anchor: 16, head: 7 });
});

test("repeated text edits are anchored to the step position across a peer insertion", t => {
  const model = fixture(t, "aaaa");
  const base = Y.encodeStateAsUpdate(model.doc);
  const peer = fixture(t);
  Y.applyUpdate(peer.doc, base);
  apply(model, editor(model).tr.insertText("X", 2, 3));
  apply(peer, editor(peer).tr.insertText("!", 4));
  Y.applyUpdate(model.doc, Y.encodeStateAsUpdate(peer.doc));
  Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(model.doc));
  assert.equal(model.state.tokens.join(""), "aXa!a");
  assert.deepEqual(model.state, peer.state);
});

test("a rejected step leaves the earlier steps in its transaction unapplied", t => {
  const model = fixture(t, "abcd");
  const state = editor(model);
  const before = Y.encodeStateAsUpdate(model.doc);
  assert.throws(() => apply(model, state.tr.insertText("ignored", 2).setBlockType(1, 2, schema.nodes.heading)), /Unsupported block/);
  assert.deepEqual(Y.encodeStateAsUpdate(model.doc), before);
});

test("custom mark attributes are rejected rather than silently discarded", t => {
  const model = fixture(t, "abcd");
  const state = editor(model);
  const before = Y.encodeStateAsUpdate(model.doc);
  const link = schema.marks.link.create({ href: "https://example.test/fixture", target: "_self" });
  assert.throws(() => apply(model, state.tr.addMark(1, 3, link)), /Unsupported inline mark/);
  assert.deepEqual(Y.encodeStateAsUpdate(model.doc), before);
});

test("a multiline paste into a paragraph retains both typed constructs and allowed link marks", t => {
  const model = fixture(t, "lefttail");
  const state = editor(model);
  const block = schema.nodes.paragraph;
  const link = schema.marks.link.create({ href: "https://example.test/fixture" });
  const paste = new Slice(Fragment.fromArray([
    block.create(null, [schema.text("bold", [schema.marks.bold.create()]), schema.nodes.hardBreak.create()]),
    block.create(null, schema.text("link", [link])),
  ]), 1, 1);
  apply(model, state.tr.replace(5, 5, paste));
  const projected = editor(model).doc;
  assert.equal(projected.childCount, 2);
  assert.ok(model.state.tokens.includes(hardBreak));
  assert.ok(model.state.tokens.includes(paragraph));
  assert.deepEqual(readPM(projected), model.state);
  assert.ok(model.state.marks.some(mark => mark.link === "https://example.test/fixture"));
});
