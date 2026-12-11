import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { splitBlock } from "@tiptap/pm/commands";
import { splitListItem, wrapInList } from "@tiptap/pm/schema-list";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import * as Y from "yjs";
import { RichBodyDoc } from "./crdt-model";
import { legacyRichSchema } from "./legacy-schema";
import { planRichTransactions, projectRichDoc } from "./transactions";

function model(t: TestContext, source?: RichBodyDoc) {
  const doc = new Y.Doc();
  const result = new RichBodyDoc(doc);
  t.after(() => { result.destroy(); doc.destroy(); });
  if (source) copy(source, result);
  return result;
}

const copy = (from: RichBodyDoc, to: RichBodyDoc) => Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc));

function state(model: RichBodyDoc, at = 1) {
  const { doc } = projectRichDoc(model);
  return EditorState.create({ doc, selection: TextSelection.create(doc, at) });
}

const apply = (model: RichBodyDoc) => (tr: Transaction) => model.apply(planRichTransactions(model, [tr]));

for (const order of ["actor-first", "peer-first"] as const) {
  test(`a concurrent heading conversion and paragraph split remain projectable (${order})`, t => {
    const a = model(t);
    apply(a)(state(a).tr.insertText("LeftRight", 1));
    const b = model(t, a);
    apply(a)(state(a).tr.setNodeMarkup(0, legacyRichSchema.nodes.heading, { level: 2, textAlign: null }));
    assert.equal(splitBlock(state(b, 5), apply(b)), true);
    const sync = model(t);
    for (const replica of order === "actor-first" ? [a, b] : [b, a]) copy(replica, sync);
    const { doc } = projectRichDoc(sync);
    assert.equal(doc.childCount, 2);
    assert.equal(doc.child(0).type.name, "heading");
    assert.equal(doc.child(0).attrs.level, 2);
    assert.equal(doc.child(0).textContent, "Left");
    assert.equal(doc.child(1).type.name, "paragraph");
    assert.equal(doc.child(1).textContent, "Right");
  });

  test(`different lists wrapping the same paragraph do not leave an invalid orphan (${order})`, t => {
    const a = model(t);
    apply(a)(state(a).tr.insertText("Keep", 1));
    const [original] = a.state.body.root;
    assert.equal(original.kind, "flow");
    const b = model(t, a);
    assert.equal(wrapInList(legacyRichSchema.nodes.bulletList)(state(a, 2), apply(a)), true);
    assert.equal(wrapInList(legacyRichSchema.nodes.orderedList)(state(b, 2), apply(b)), true);
    const sync = model(t);
    for (const replica of order === "actor-first" ? [a, b] : [b, a]) copy(replica, sync);
    const { doc } = projectRichDoc(sync);
    assert.equal(doc.childCount, 1);
    assert.match(doc.child(0).type.name, /^(bulletList|orderedList)$/);
    assert.equal(doc.child(0).childCount, 1);
    assert.equal(doc.textContent, "Keep");
    assert.equal(sync.state.flows.size, 1);
    assert.equal(sync.state.flows.has(original.id), true);
  });
}

test("undo of a list wrap does not hide a sibling item added by another user", t => {
  const owner = model(t);
  apply(owner)(state(owner).tr.insertText("Keep", 1));
  assert.equal(wrapInList(legacyRichSchema.nodes.bulletList)(state(owner, 2), apply(owner)), true);
  const peer = model(t, owner);
  assert.equal(splitListItem(legacyRichSchema.nodes.listItem)(state(peer, 7), apply(peer)), true);
  const { doc } = projectRichDoc(peer);
  const peerAt = 3 + doc.firstChild!.firstChild!.nodeSize;
  apply(peer)(state(peer, peerAt).tr.insertText("Peer", peerAt));
  copy(peer, owner);
  assert.equal(projectRichDoc(owner).doc.textContent, "KeepPeer");
  assert.equal(owner.undo(), true);
  const reopened = model(t, owner);
  assert.equal(projectRichDoc(reopened).doc.textContent, "KeepPeer");
});

test("deleting the leading paragraph promotes the original successor and keeps new input visible", t => {
  const actor = model(t);
  apply(actor)(state(actor).tr.insertText("Drop", 1));
  assert.equal(splitBlock(state(actor, 5), apply(actor)), true);
  apply(actor)(state(actor).tr.insertText("Keep", 7));
  const [first, successor] = projectRichDoc(actor).blocks;
  const peer = model(t, actor);
  apply(actor)(state(actor).tr.delete(first.pmPos + 1, successor.pmPos + 1));
  apply(peer)(state(peer).tr.insertText("!", 1));
  copy(peer, actor);
  assert.equal(projectRichDoc(actor).blocks[0].id, successor.id);
  apply(actor)(state(actor).tr.insertText("Still ", 1));
  const reopened = model(t, actor);
  assert.equal(projectRichDoc(reopened).doc.textContent, "Still Keep");
  assert.equal(projectRichDoc(reopened).blocks[0].id, successor.id);
});

test("undo retains a foreign edit whether it arrives before or after the item is undone", t => {
  for (const arrivesFirst of [true, false]) {
    const owner = model(t);
    apply(owner)(state(owner).tr.insertText("Keep", 1));
    assert.equal(wrapInList(legacyRichSchema.nodes.bulletList)(state(owner, 2), apply(owner)), true);
    assert.equal(splitListItem(legacyRichSchema.nodes.listItem)(state(owner, 7), apply(owner)), true);
    const peer = model(t, owner);
    const peerItem = projectRichDoc(peer).blocks.filter(block => block.flowId)[1];
    const start = peerItem.pmPos + 1;
    apply(peer)(state(peer, start).tr.insertText("Peer", start));
    if (arrivesFirst) copy(peer, owner);
    assert.equal(owner.undo(), true);
    if (!arrivesFirst) {
      assert.equal(projectRichDoc(owner).doc.textContent, "Keep");
      copy(peer, owner);
    }
    const reopened = model(t, owner);
    assert.equal(projectRichDoc(reopened).doc.textContent, "KeepPeer");
    assert.equal(projectRichDoc(reopened).blocks.filter(block => block.flowId)[1].id, peerItem.id);
  }
});

test("encoded Yjs checkpoints preserve offline anchors that visible document snapshots cannot carry", t => {
  const owner = model(t);
  apply(owner)(state(owner).tr.insertText("LeftRight", 1));
  const offline = model(t, owner);
  const offlineBase = Y.encodeStateVector(offline.doc);
  apply(offline)(state(offline, 7).tr.insertText("!", 7));
  const delayed = Y.encodeStateAsUpdate(offline.doc, offlineBase);
  assert.equal(splitBlock(state(owner, 5), apply(owner)), true);
  assert.equal(owner.undo(), true);

  const reopened = model(t, owner);
  Y.applyUpdate(reopened.doc, delayed);
  assert.equal(projectRichDoc(reopened).doc.textContent, "LeftRi!ght");

  // A visibly equivalent rewrite allocates different Yjs item identities.
  const rewritten = model(t);
  apply(rewritten)(state(rewritten).tr.insertText("LeftRight", 1));
  Y.applyUpdate(rewritten.doc, delayed);
  assert.equal(projectRichDoc(rewritten).doc.textContent, "LeftRight");
});

for (const order of ["actor-first", "peer-first"] as const) {
  test(`whole-paragraph deletion masks delayed edits and splits until local undo (${order})`, t => {
    const actor = model(t);
    apply(actor)(state(actor).tr.insertText("Head", 1));
    for (const text of ["Drop", "Sentinel"]) {
      const end = projectRichDoc(actor).doc.content.size - 1;
      assert.equal(splitBlock(state(actor, end), apply(actor)), true);
      const at = projectRichDoc(actor).doc.content.size - 1;
      apply(actor)(state(actor, at).tr.insertText(text, at));
    }
    const { blocks, flows } = projectRichDoc(actor);
    const [head, removed, sentinel] = blocks;
    const flowId = flows[0].id;
    const viewer = model(t, actor);
    const peer = model(t, actor);
    const anchor = viewer.cursor(flowId, sentinel.streamFrom! + 4, sentinel.streamFrom! + 1);
    const baseline = Y.encodeStateVector(actor.doc);
    apply(actor)(state(actor).tr.delete(removed.pmPos + 1, sentinel.pmPos + 1));
    const deletion = Y.encodeStateAsUpdate(actor.doc, baseline);
    assert.equal(splitBlock(state(peer, removed.pmPos + 3), apply(peer)), true);
    const split = Y.encodeStateAsUpdate(peer.doc, baseline);
    const afterSplit = Y.encodeStateVector(peer.doc);
    const insertAt = projectRichDoc(peer).blocks[2].pmPos + 1;
    apply(peer)(state(peer).tr.insertText("!", insertAt));
    const edit = Y.encodeStateAsUpdate(peer.doc, afterSplit);
    const updates = order === "actor-first" ? [deletion, edit, split] : [edit, split, deletion];
    for (const update of [...updates, edit, deletion]) Y.applyUpdate(viewer.doc, update);
    const reopened = model(t, viewer);
    const visible = projectRichDoc(reopened);
    assert.deepEqual(visible.blocks.map(block => block.id), [head.id, sentinel.id]);
    assert.deepEqual([visible.doc.child(0).textContent, visible.doc.child(1).textContent], ["Head", "Sentinel"]);
    const resolved = viewer.resolveCursor(anchor)!;
    const surviving = visible.blocks[1].streamFrom!;
    assert.deepEqual([resolved.anchor, resolved.head], [surviving + 4, surviving + 1]);

    copy(viewer, actor);
    assert.equal(actor.undo(), true);
    assert.equal(projectRichDoc(actor).doc.child(1).textContent, "Dr");
    assert.equal(projectRichDoc(actor).doc.child(2).textContent, "!op");
    assert.equal(actor.redo(), true);
    assert.deepEqual(projectRichDoc(model(t, actor)).doc.toJSON(), visible.doc.toJSON());
  });
}
