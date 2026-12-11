import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { lift, wrapIn } from "@tiptap/pm/commands";
import * as Y from "yjs";
import { AuthorityError, RichFixtureAuthority, type Fence, type Submission } from "./authority";
import { RichBodyDoc } from "./crdt-model";
import { legacyRichSchema as schema } from "./legacy-schema";
import { planRichTransactions, projectRichDoc } from "./transactions";

const src = "/api/media/1a558b16-d555-4000-8000-000000000001";
function model(t: TestContext, source?: RichBodyDoc) {
  const doc = new Y.Doc();
  if (source) Y.applyUpdate(doc, Y.encodeStateAsUpdate(source.doc));
  const result = new RichBodyDoc(doc);
  t.after(() => { result.destroy(); doc.destroy(); });
  return result;
}
const state = (model: RichBodyDoc) => EditorState.create({ doc: projectRichDoc(model).doc });
const apply = (model: RichBodyDoc, tr: Transaction) => model.apply(planRichTransactions(model, [tr]));
const media = (type: string) => schema.nodes[type].create(type === "horizontalRule" ? {} : { src, name: type, size: 12, alt: "" });

test("all four media atoms and rules keep their references, order and IDs after reopening", t => {
  const editor = model(t);
  for (const type of ["image", "video", "audio", "attachment", "horizontalRule"]) {
    apply(editor, state(editor).tr.insert(0, media(type)));
  }
  const body = editor.state.body;
  const reopened = model(t, editor);
  assert.deepEqual(reopened.state.body, body);
  assert.equal(new Set(body.root.map(slot => slot.id)).size, 6);
  assert.deepEqual(body.root.slice(0, 5).map(slot => body.blocks[slot.id as keyof typeof body.blocks].type),
    ["horizontalRule", "attachment", "audio", "video", "image"]);
  const original = Y.encodeStateAsUpdate(editor.doc);
  assert.throws(() => apply(editor, state(editor).tr.setNodeAttribute(4, "src", "https://example.test/asset")), /immutable/);
  assert.deepEqual(Y.encodeStateAsUpdate(editor.doc), original);
  for (const position of [1, 2, 3, 4]) {
    apply(editor, state(editor).tr.setNodeAttribute(position, "alt", "Updated"));
  }
  apply(editor, state(editor).tr.setNodeAttribute(3, "width", 560));
  for (const atom of projectRichDoc(model(t, editor)).doc.content.content.slice(1, 5)) {
    assert.equal(atom.attrs.src, src);
    assert.equal(atom.attrs.alt, "Updated");
    if (atom.type.name === "video") assert.equal(atom.attrs.width, 560);
  }
});

for (const order of ["actor-first", "peer-first"] as const) {
  test(`removal wins over a delayed move and resize without hiding peer text (${order})`, t => {
    const actor = model(t);
    apply(actor, state(actor).tr.insertText("Keep", 1));
    apply(actor, state(actor).tr.insert(0, media("horizontalRule")));
    apply(actor, state(actor).tr.insert(0, media("image")));
    const [image, rule] = actor.state.body.root;
    assert.equal(image.kind, "block");
    const peer = model(t, actor);
    const receiver = model(t, actor);
    apply(actor, state(actor).tr.delete(0, 1));
    const tr = state(peer).tr;
    const imageNode = tr.doc.child(0);
    apply(peer, tr.delete(0, 1).insert(1, imageNode));
    assert.deepEqual(peer.state.body.root.slice(0, 2), [rule, image]);
    apply(peer, state(peer).tr.setNodeMarkup(1, undefined, { ...imageNode.attrs, width: 480 }));
    apply(peer, state(peer).tr.insertText("!", 7));
    for (const source of order === "actor-first" ? [actor, peer, peer] : [peer, actor, actor]) {
      Y.applyUpdate(receiver.doc, Y.encodeStateAsUpdate(source.doc));
    }
    const reopened = model(t, receiver);
    assert.equal(reopened.state.body.blocks[image.id], undefined);
    assert.equal(projectRichDoc(reopened).doc.textContent, "Keep!");
    Y.applyUpdate(actor.doc, Y.encodeStateAsUpdate(receiver.doc));
    assert.equal(actor.undo(), true);
    assert.equal(actor.state.body.blocks[image.id].attrs.width, 480);
    assert.equal(projectRichDoc(actor).doc.textContent, "Keep!");
    assert.equal(actor.redo(), true);
    assert.equal(actor.state.body.blocks[image.id], undefined);
  });
}

test("wrapping and lifting a whole quote preserves text identity and peer edits", t => {
  const actor = model(t);
  apply(actor, state(actor).tr.insertText("Quote", 1));
  const [slot] = actor.state.body.root;
  assert.equal(slot.kind, "flow");
  assert.equal(wrapIn(schema.nodes.blockquote)(state(actor), tr => apply(actor, tr)), true);
  const [wrapper] = actor.state.body.root;
  assert.equal(wrapper.kind, "block");
  const peer = model(t, actor);
  const cursor = peer.cursor(slot.id, 2, 4);
  assert.equal(lift(EditorState.create({ doc: projectRichDoc(actor).doc }), tr => apply(actor, tr)), true);
  apply(peer, state(peer).tr.insertText("!", 4));
  Y.applyUpdate(actor.doc, Y.encodeStateAsUpdate(peer.doc));
  assert.deepEqual(actor.state.body.root, [slot]);
  assert.equal(projectRichDoc(actor).doc.textContent, "Qu!ote");
  assert.equal(actor.resolveCursor(cursor)?.head, 5);
  assert.equal(actor.state.body.blocks[wrapper.id], undefined);
  assert.equal(actor.undo(), true);
  assert.equal(projectRichDoc(actor).doc.child(0).type.name, "blockquote");
  assert.equal(projectRichDoc(actor).doc.textContent, "Qu!ote");
});

test("undoing one removal does not clear another author's removal", t => {
  const a = model(t);
  apply(a, state(a).tr.insert(0, media("attachment")));
  const [atom] = a.state.body.root;
  assert.equal(atom.kind, "block");
  const b = model(t, a);
  apply(a, state(a).tr.delete(0, 1));
  apply(b, state(b).tr.delete(0, 1));
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  assert.equal(a.undo(), true);
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  assert.equal(model(t, b).state.body.blocks[atom.id], undefined);
  assert.equal(b.undo(), true);
  assert.equal(model(t, b).state.body.blocks[atom.id].attrs.src, src);
});

test("putting media between paragraphs of one anchored flow rejects atomically", t => {
  const editor = model(t);
  apply(editor, state(editor).tr.insertText("LeftRight", 1));
  apply(editor, state(editor).tr.split(5));
  const before = Y.encodeStateAsUpdate(editor.doc);
  const gap = projectRichDoc(editor).doc.child(0).nodeSize;
  assert.throws(() => apply(editor, state(editor).tr.insert(gap, media("audio"))), /Cross-flow/);
  assert.deepEqual(Y.encodeStateAsUpdate(editor.doc), before);
});

test("the authority admits media steps and preserves the removal claim across sealing", t => {
  const authority = new RichFixtureAuthority(":memory:", { category: "doc", writers: ["a", "b"] });
  t.after(() => authority.close());
  const initial = authority.attach("a");
  authority.attach("b");
  const fence = ({ generation, revision, digest }: Fence): Fence => ({ generation, revision, digest });
  const snapshot = (update: string) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(update, "base64"));
    const result = new RichBodyDoc(doc);
    t.after(() => { result.destroy(); doc.destroy(); });
    return result;
  };
  const command = (head: Fence, id: string, tr: Transaction): Submission => ({
    id, base: fence(head), command: { kind: "steps", steps: tr.steps.map(step => step.toJSON()) },
  });
  authority.submit("a", command(initial, "image", state(snapshot(initial.update)).tr.insert(0, media("image"))));
  const inserted = authority.view("a");
  const editor = snapshot(inserted.update);
  const [image] = editor.state.body.root;
  assert.equal(image.kind, "block");
  const stale = command(inserted, "late-resize", state(editor).tr.setNodeAttribute(0, "width", 480));
  authority.submit("a", command(inserted, "remove", state(editor).tr.delete(0, 1)));
  const removed = authority.view("a");
  authority.acknowledge("a", fence(removed), 0, removed.revision);
  const sealed = authority.seal(fence(removed), ["b"]);
  assert.equal(sealed.update, removed.update);
  assert.throws(() => authority.submit("b", stale),
    error => error instanceof AuthorityError && error.code === "generation-mismatch");
  assert.equal(snapshot(sealed.update).state.body.blocks[image.id], undefined);
});
