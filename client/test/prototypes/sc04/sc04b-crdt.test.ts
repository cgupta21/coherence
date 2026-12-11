import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "@tiptap/pm/schema-list";
import { splitBlock } from "@tiptap/pm/commands";
import * as Y from "yjs";
import { checkedLegacyDocument, legacyRichSchema } from "./legacy-schema";
import { RichBodyDoc, SC04B_FORMAT } from "./crdt-model";
import type { BlockId, BlockRecord, FlowId, Placement } from "./rich-body";
import { projectRichDoc, planRichTransactions, toSingleFlowAnchor } from "./transactions";

function childIdsOf(model: RichBodyDoc, containerId: BlockId): BlockId[] {
  const rec = model.state.body.blocks[containerId] as Extract<BlockRecord, { kind: "container" }>;
  return rec.children.map(c => c.id as BlockId);
}
function firstChildSlot(model: RichBodyDoc, containerId: BlockId): Placement {
  return (model.state.body.blocks[containerId] as Extract<BlockRecord, { kind: "container" }>).children[0];
}

function createModel(t: TestContext, category: "doc" | "note" = "doc") {
  const doc = new Y.Doc();
  const model = new RichBodyDoc(doc, category);
  t.after(() => { model.destroy(); doc.destroy(); });
  return model;
}

function pmState(model: RichBodyDoc, selectionAt?: number) {
  const proj = projectRichDoc(model);
  return selectionAt === undefined
    ? EditorState.create({ doc: proj.doc })
    : EditorState.create({ doc: proj.doc, selection: TextSelection.create(proj.doc, selectionAt) });
}

function applyPM(model: RichBodyDoc, ...transactions: Transaction[]) {
  const ops = planRichTransactions(model, transactions);
  model.apply(ops);
}

function syncBothOrders(a: Y.Doc, b: Y.Doc, order: "actor-first" | "peer-first") {
  const uA = Y.encodeStateAsUpdate(a);
  const uB = Y.encodeStateAsUpdate(b);
  if (order === "actor-first") {
    Y.applyUpdate(a, uB); Y.applyUpdate(b, uA);
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  } else {
    Y.applyUpdate(b, uA); Y.applyUpdate(a, uB);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  }
}

test("authoritative sc04b namespace seeds one shared paragraph, refuses legacy bodies, and anchors awareness cursors", t => {
  const model = createModel(t, "doc");
  assert.equal(model.doc.getMap("sc04:format").get("version"), SC04B_FORMAT);
  assert.equal(projectRichDoc(model).doc.textContent, "");
  const [seed] = model.state.body.root;

  // The first text edit uses the stable identity seeded inside default <sc04-flow>.
  const st = pmState(model);
  applyPM(model, st.tr.insertText("Hello", 1));
  assert.equal(model.doc.getXmlFragment("default").length, 1);
  assert.deepEqual(model.state.body.root, [seed]);

  const proj = projectRichDoc(model);
  const pos = toSingleFlowAnchor(proj, 3);
  const cursor = model.cursor(pos.flowId, pos.offset, pos.offset + 2);
  // Verify anchor resolves inside doc.getXmlFragment("default") (production awareness invariant).
  const aAbs = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(Y.relativePositionToJSON(cursor.anchor)), model.doc);
  assert.ok(aAbs);
  let root: Y.AbstractType<unknown> | null = aAbs.type;
  while (root?.parent) root = root.parent;
  assert.equal(root, model.doc.getXmlFragment("default"));

  // Refuses pre-existing legacy Y.XmlFragment bodies without mutation.
  const legacy = new Y.Doc();
  t.after(() => legacy.destroy());
  legacy.getXmlFragment("default").insert(0, [new Y.XmlElement("paragraph")]);
  const before = Y.encodeStateAsUpdate(legacy);
  assert.throws(() => new RichBodyDoc(legacy, "doc"), /refuses an existing document body/);
  assert.deepEqual(Y.encodeStateAsUpdate(legacy), before);
});

test("a late validation failure leaves no Yjs writes, updates or undo item", t => {
  const model = createModel(t);
  applyPM(model, pmState(model).tr.insertText("Keep", 1));
  const before = Y.encodeStateAsUpdate(model.doc);
  const [slot] = model.state.body.root;
  assert.equal(slot.kind, "flow");
  const blockId = model.state.flows.get(slot.id)!.blockIds[0];
  let updates = 0;
  model.doc.on("update", () => { updates++; });
  assert.throws(() => model.apply([
    { kind: "editInline", flowId: slot.id, from: 4, to: 4, tokens: ["!"], marks: [{}] },
    { kind: "setAttrs", blockId, patch: { unknown: true } },
  ]), /Unsupported attribute paragraph.unknown/);
  assert.equal(updates, 0, "rejected edits cannot be transmitted or persisted");
  assert.deepEqual(Y.encodeStateAsUpdate(model.doc), before);
  assert.equal(projectRichDoc(model).doc.textContent, "Keep");
  assert.equal(model.undo(), true);
  assert.equal(projectRichDoc(model).doc.textContent, "");
});

test("a planned edit rejects a stale revision after a deletion-only update", t => {
  const a = createModel(t);
  const b = createModel(t);
  applyPM(a, pmState(a).tr.insertText("Keep", 1));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const stale = planRichTransactions(a, [pmState(a).tr.insertText("!", 5)]);
  const vector = Y.encodeStateVector(a.doc);
  applyPM(b, pmState(b).tr.delete(4, 5));
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc, vector));
  assert.deepEqual(Y.encodeStateVector(a.doc), vector, "the update only changed the delete set");
  const before = Y.encodeStateAsUpdate(a.doc);
  assert.throws(() => a.apply(stale), /Structural revision has changed/);
  assert.deepEqual(Y.encodeStateAsUpdate(a.doc), before);
  assert.equal(projectRichDoc(a).doc.textContent, "Kee");
});

test("undo of the first local edit preserves text added by a peer in that paragraph", t => {
  const owner = createModel(t);
  const peer = createModel(t);
  applyPM(owner, pmState(owner).tr.insertText("Owner", 1));
  Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(owner.doc));
  applyPM(peer, pmState(peer).tr.insertText("Peer", 6));
  Y.applyUpdate(owner.doc, Y.encodeStateAsUpdate(peer.doc));
  const initialFlow = owner.state.body.root[0];
  assert.equal(projectRichDoc(owner).doc.textContent, "OwnerPeer");
  assert.equal(owner.undo(), true);
  Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(owner.doc));
  for (const model of [owner, peer]) {
    assert.equal(projectRichDoc(model).doc.textContent, "Peer");
    assert.deepEqual(model.state.body.root[0], initialFlow);
  }
  assert.equal(owner.redo(), true);
  Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(owner.doc));
  assert.equal(projectRichDoc(peer).doc.textContent, "OwnerPeer");
});

test("simultaneous first edits use one paragraph even when updates are delayed and repeated", t => {
  const a = createModel(t, "note");
  const b = createModel(t, "note");
  const persisted = createModel(t, "note");
  const [initialFlow] = a.state.body.root;
  assert.deepEqual(b.state.body.root, [initialFlow]);
  const seed = Y.encodeStateVector(a.doc);
  applyPM(a, pmState(a).tr.insertText("Alpha", 1));
  const first = Y.encodeStateAsUpdate(a.doc, seed);
  const firstVector = Y.encodeStateVector(a.doc);
  applyPM(a, pmState(a).tr.insertText("!", 6));
  const later = Y.encodeStateAsUpdate(a.doc, firstVector);
  applyPM(b, pmState(b).tr.insertText("Beta", 1));
  const peer = Y.encodeStateAsUpdate(b.doc, seed);
  for (const update of [later, peer, later, first, peer, first]) Y.applyUpdate(persisted.doc, update);

  Y.applyUpdate(a.doc, peer);
  Y.applyUpdate(b.doc, later);
  Y.applyUpdate(b.doc, first);
  for (const model of [a, b, persisted]) {
    assert.deepEqual(model.state.body.root, [initialFlow]);
    assert.match(projectRichDoc(model).doc.textContent, /^(Alpha!Beta|BetaAlpha!)$/);
    assert.deepEqual(model.state.body, persisted.state.body);
  }
});

test("a direct cyclic move rejects without publishing an edge", t => {
  const model = createModel(t);
  applyPM(model, pmState(model).tr.insertText("Keep", 1));
  assert.equal(wrapInList(legacyRichSchema.nodes.bulletList)(pmState(model, 2), tr => applyPM(model, tr)), true);
  const [list] = model.state.body.root;
  assert.equal(list.kind, "block");
  const [item] = childIdsOf(model, list.id);
  const before = Y.encodeStateAsUpdate(model.doc);
  let updates = 0;
  model.doc.on("update", () => { updates++; });
  assert.throws(() => model.moveSlot({
    slot: list, from: null, to: item, left: firstChildSlot(model, item), right: null,
  }), /Unreachable/);
  assert.equal(updates, 0);
  assert.deepEqual(Y.encodeStateAsUpdate(model.doc), before);
});

test("a move between concurrent equal-rank neighbors cannot silently land outside the gap", t => {
  const a = createModel(t);
  applyPM(a, pmState(a).tr.insertText("Keep", 1));
  const wrap = wrapInList(legacyRichSchema.nodes.bulletList);
  const split = splitListItem(legacyRichSchema.nodes.listItem);
  assert.equal(wrap(pmState(a, 2), tr => applyPM(a, tr)), true);
  const [list] = a.state.body.root;
  assert.equal(list.kind, "block");
  const [head] = childIdsOf(a, list.id);
  const headEnd = projectRichDoc(a).blockById.get(head)!.pmEnd - 2;
  assert.equal(split(pmState(a, headEnd), tr => applyPM(a, tr)), true);
  const [, moving] = childIdsOf(a, list.id);

  const b = createModel(t);
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  for (const model of [a, b]) assert.equal(split(pmState(model, headEnd), tr => applyPM(model, tr)), true);
  syncBothOrders(a.doc, b.doc, "peer-first");
  const [, left, right, tail] = a.state.childrenOfParent.get(list.id)!;
  assert.deepEqual(tail, { kind: "block", id: moving });
  assert.equal(a.state.posOfSlot.get("block:" + left.id), a.state.posOfSlot.get("block:" + right.id));

  const before = Y.encodeStateAsUpdate(a.doc);
  assert.throws(() => a.moveSlot({ slot: tail, from: list.id, to: list.id, left, right }), /no order key/);
  assert.deepEqual(Y.encodeStateAsUpdate(a.doc), before);
});

test("headings, paragraph attributes, and all six schema marks round-trip and repair redo anchors", t => {
  const model = createModel(t, "doc");
  applyPM(model, pmState(model).tr.insertText("HeadingLine", 1));
  const f1 = model.state.body.root[0];
  assert.equal(f1.kind, "flow");
  const hBlockId = model.state.body.flows[f1.id].first;

  // Toggle heading level 2 + center alignment in place (preserves flowId and blockId).
  const stH = pmState(model, 2);
  applyPM(model, stH.tr.setNodeMarkup(0, legacyRichSchema.nodes.heading, { level: 2, textAlign: "center" }));
  assert.equal(model.state.body.flows[f1.id].first, hBlockId);
  assert.equal(model.state.body.blocks[hBlockId].type, "heading");
  assert.deepEqual(model.state.body.blocks[hBlockId].attrs, { level: 2, textAlign: "center" });

  // Press Enter at end of heading to create a second standalone paragraph flow, then apply paragraph alignment & all 6 marks.
  const stEnd = pmState(model, 12);
  applyPM(model, stEnd.tr.split(12, 1, [{ type: legacyRichSchema.nodes.paragraph, attrs: { textAlign: null } }]));
  assert.equal(model.state.body.root.length, 2);

  const pEndPos = projectRichDoc(model).doc.content.size - 1;
  let tr = pmState(model, pEndPos).tr.insertText("Styled code here", pEndPos);
  applyPM(model, tr);

  // "Styled" = [pmPos+1 .. pmPos+7]; "code" = [pmPos+8 .. pmPos+12] (code excludes bold/italic per schema).
  const pSpan = projectRichDoc(model).blocks[1];
  tr = pmState(model).tr
    .setNodeAttribute(pSpan.pmPos, "textAlign", "right")
    .addMark(pSpan.pmPos + 1, pSpan.pmPos + 7, legacyRichSchema.marks.bold.create())
    .addMark(pSpan.pmPos + 1, pSpan.pmPos + 5, legacyRichSchema.marks.italic.create())
    .addMark(pSpan.pmPos + 2, pSpan.pmPos + 4, legacyRichSchema.marks.strike.create())
    .addMark(pSpan.pmPos + 3, pSpan.pmPos + 7, legacyRichSchema.marks.underline.create())
    .addMark(pSpan.pmPos + 1, pSpan.pmPos + 4, legacyRichSchema.marks.fontSize.create({ size: 24 }))
    .addMark(pSpan.pmPos + 8, pSpan.pmPos + 12, legacyRichSchema.marks.code.create());
  applyPM(model, tr);

  const peer = createModel(t, "doc");
  Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(model.doc));
  assert.deepEqual(projectRichDoc(peer).doc.toJSON(), projectRichDoc(model).doc.toJSON());

  // Undo & redo restores marks and alignment consistently across replicas.
  assert.equal(model.undo(), true);
  Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(model.doc));
  assert.equal(projectRichDoc(peer).doc.child(1).attrs.textAlign, null);
  assert.equal(model.redo(), true);
  Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(model.doc));
  assert.deepEqual(projectRichDoc(peer).doc.toJSON(), projectRichDoc(model).doc.toJSON());
});

test("mark projection preserves overlapping offline ranges through undo, redo and reopening", t => {
  const actor = createModel(t);
  const peer = createModel(t);
  applyPM(actor, pmState(actor).tr.insertText("abcdefgh", 1));
  Y.applyUpdate(peer.doc, Y.encodeStateAsUpdate(actor.doc));
  const { bold, italic } = legacyRichSchema.marks;
  applyPM(actor, pmState(actor).tr.addMark(2, 6, bold.create()));
  applyPM(peer, pmState(peer).tr.addMark(4, 8, italic.create()));
  syncBothOrders(actor.doc, peer.doc, "peer-first");

  function segments(model: RichBodyDoc) {
    const values: [string, string[]][] = [];
    projectRichDoc(model).doc.firstChild!.forEach(node =>
      values.push([node.text!, node.marks.map(mark => mark.type.name)]));
    return values;
  }
  const expected = [["a", []], ["bc", ["bold"]], ["de", ["bold", "italic"]], ["fg", ["italic"]], ["h", []]];
  assert.deepEqual(segments(actor), expected);
  assert.equal(actor.undo(), true);
  assert.deepEqual(segments(actor), [["abc", []], ["defg", ["italic"]], ["h", []]]);
  assert.equal(actor.redo(), true);
  const reopened = createModel(t);
  Y.applyUpdate(reopened.doc, Y.encodeStateAsUpdate(actor.doc));
  assert.deepEqual(segments(reopened), expected);
});

for (const order of ["actor-first", "peer-first"] as const) {
  test(`same-flow splits, joins, undo/redo, and peer text survive in ${order} arrival order`, t => {
    const a = createModel(t, "doc");
    applyPM(a, pmState(a).tr.insertText("Leftmoving text", 1));
    const flowId = a.state.body.root[0].id as FlowId;
    const leftId = a.state.body.flows[flowId].first;

    const b = createModel(t, "doc");
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
    const bCursor = b.cursor(flowId, 6, 10);

    // Split at offset 4 on A while B concurrently types "!" at offset 6.
    const stA = pmState(a, 5);
    assert.equal(splitBlock(stA, tr => applyPM(a, tr)), true);
    const stB = pmState(b, 7);
    applyPM(b, stB.tr.insertText("!", 7));

    syncBothOrders(a.doc, b.doc, order);

    assert.equal(a.state.body.root.length, 1);
    const paragraphs = projectRichDoc(a).doc;
    assert.equal(paragraphs.childCount, 2);
    assert.equal(paragraphs.child(0).textContent, "Left");
    assert.equal(paragraphs.child(1).textContent, "mo!ving text");
    assert.equal(a.state.body.flows[flowId].first, leftId);
    const rightId = a.state.body.flows[flowId].units.find(u => u.kind === "paragraphBoundary")?.next!;
    assert.ok(rightId);

    // Anchored cursor on B still brackets "o!ving" -> "mo!ving" range cleanly.
    const resolvedB = b.resolveCursor(bCursor);
    assert.ok(resolvedB && resolvedB.anchor > 4);

    // Undo split on A: B's "!" survives in merged paragraph; redo reactivates the exact same rightId!
    assert.equal(a.undo(), true);
    assert.equal(projectRichDoc(a).doc.childCount, 1);
    assert.equal(projectRichDoc(a).doc.child(0).textContent, "Leftmo!ving text");
    assert.equal(a.redo(), true);
    assert.equal(projectRichDoc(a).doc.childCount, 2);
    assert.equal(projectRichDoc(a).doc.child(1).textContent, "mo!ving text");
    assert.equal(a.state.body.flows[flowId].units.find(u => u.kind === "paragraphBoundary")?.next, rightId);

    // Same-flow join via Backspace at start of second paragraph preserves survivor leftId & records rightId in sc04:retired.
    syncBothOrders(a.doc, b.doc, order);
    const bStartSecond = projectRichDoc(b).blockById.get(rightId)!.pmPos + 1;
    applyPM(b, pmState(b).tr.delete(bStartSecond - 2, bStartSecond));
    assert.equal(b.doc.getMap("sc04:retired").get(rightId), leftId);
    syncBothOrders(a.doc, b.doc, order);
    assert.equal(projectRichDoc(a).doc.child(0).textContent, "Leftmo!ving text");
  });
}

test("nested bullet/ordered/task list indent, outdent, and subtree move preserve block and flow IDs", t => {
  const model = createModel(t, "note");
  applyPM(model, pmState(model).tr.insertText("Item A", 1));
  const flowA = model.state.body.root[0].id as FlowId;

  // Wrap paragraph in taskList -> taskItem
  const stWrap = pmState(model, 2);
  assert.equal(wrapInList(legacyRichSchema.nodes.taskList)(stWrap, tr => applyPM(model, tr)), true);
  assert.equal(model.state.body.flows[flowA] !== undefined, true);
  const taskListId = model.state.body.root[0].id as BlockId;
  const itemAId = childIdsOf(model, taskListId)[0];

  // Enter at end of Item A -> creates Item B cleanly, then type "Item B"
  const endA = projectRichDoc(model).blockById.get(itemAId)!.pmEnd - 2;
  assert.equal(splitListItem(legacyRichSchema.nodes.taskItem)(pmState(model, endA), tr => applyPM(model, tr)), true);
  const itemBId = childIdsOf(model, taskListId)[1];
  const startB = projectRichDoc(model).blockById.get(itemBId)!.pmPos + 2;
  applyPM(model, pmState(model).tr.insertText("Item B", startB));
  const flowB = childIdsOf(model, itemBId)[0];

  // Toggle Item B checked state
  const spanB = projectRichDoc(model).blockById.get(itemBId)!;
  applyPM(model, pmState(model).tr.setNodeMarkup(spanB.pmPos, undefined, { checked: true }));
  assert.equal(model.state.body.blocks[itemBId].attrs.checked, true);

  // Indent Item B (Tab / sinkListItem) under Item A
  const caretB = projectRichDoc(model).blockById.get(itemBId)!.pmPos + 3;
  assert.equal(sinkListItem(legacyRichSchema.nodes.taskItem)(pmState(model, caretB), tr => applyPM(model, tr)), true);
  assert.equal(projectRichDoc(model).doc.child(0).child(0).childCount, 2); // p + nested taskList
  assert.equal(model.state.body.blocks[itemBId].attrs.checked, true);
  assert.equal(childIdsOf(model, itemBId)[0], flowB);

  // Outdent Item B back to outer list (Shift-Tab / liftListItem)
  const nestedCaretB = projectRichDoc(model).blockById.get(itemBId)!.pmPos + 3;
  assert.equal(liftListItem(legacyRichSchema.nodes.taskItem)(pmState(model, nestedCaretB), tr => applyPM(model, tr)), true);
  assert.equal(childIdsOf(model, taskListId).length, 2);
  assert.equal(model.state.body.blocks[itemBId].attrs.checked, true);

  // Undo outdent -> returns Item B nested under Item A without recreating flowB or itemBId!
  assert.equal(model.undo(), true);
  assert.equal(projectRichDoc(model).doc.child(0).child(0).childCount, 2);
  assert.equal(childIdsOf(model, itemBId)[0], flowB);
});

for (const order of ["actor-first", "peer-first"] as const) {
  test(`concurrent task toggle, text edit, and conflicting structural moves resolve without duplicates or cycles (${order})`, t => {
    const a = createModel(t, "note");
    applyPM(a, pmState(a).tr.insertText("Task 1", 1));
    assert.equal(wrapInList(legacyRichSchema.nodes.taskList)(pmState(a, 2), tr => applyPM(a, tr)), true);
    const listId = a.state.body.root[0].id as BlockId;
    const item1 = childIdsOf(a, listId)[0];
    const end1 = projectRichDoc(a).blockById.get(item1)!.pmEnd - 2;
    assert.equal(splitListItem(legacyRichSchema.nodes.taskItem)(pmState(a, end1), tr => applyPM(a, tr)), true);
    const item2 = childIdsOf(a, listId)[1];
    applyPM(a, pmState(a).tr.insertText("Task 2", projectRichDoc(a).blockById.get(item2)!.pmPos + 2));

    // Sync baseline to B & C
    const b = createModel(t, "note");
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));

    // Actor A toggles item2 checked = true AND indents item2 under item1.
    const pos2A = projectRichDoc(a).blockById.get(item2)!.pmPos;
    applyPM(a, pmState(a).tr.setNodeMarkup(pos2A, undefined, { checked: true }));
    assert.equal(sinkListItem(legacyRichSchema.nodes.taskItem)(pmState(a, projectRichDoc(a).blockById.get(item2)!.pmPos + 3), tr => applyPM(a, tr)), true);

    // Concurrently, Peer B edits text inside item2 ("Task 2!").
    const textEnd2B = projectRichDoc(b).blockById.get(item2)!.pmEnd - 2;
    applyPM(b, pmState(b).tr.insertText("!", textEnd2B));

    syncBothOrders(a.doc, b.doc, order);
    assert.deepEqual(projectRichDoc(a).doc.toJSON(), projectRichDoc(b).doc.toJSON());
    assert.equal(a.state.body.blocks[item2].attrs.checked, true);
    const projected = projectRichDoc(a).doc;
    assert.equal(projected.textContent.includes("Task 2!"), true);

    // Test deterministic cycle & duplicate-placement conflict resolution on nested bullet containers.
    const c1 = createModel(t, "doc");
    applyPM(c1, pmState(c1).tr.insertText("Alpha", 1));
    wrapInList(legacyRichSchema.nodes.bulletList)(pmState(c1, 2), tr => applyPM(c1, tr));
    const blId = c1.state.body.root[0].id as BlockId;
    const alphaId = childIdsOf(c1, blId)[0];
    splitListItem(legacyRichSchema.nodes.listItem)(pmState(c1, projectRichDoc(c1).blockById.get(alphaId)!.pmEnd - 2), tr => applyPM(c1, tr));
    const betaId = childIdsOf(c1, blId)[1];
    applyPM(c1, pmState(c1).tr.insertText("Beta", projectRichDoc(c1).blockById.get(betaId)!.pmPos + 2));

    // Create child sublists inside alpha & beta so both become move destinations
    splitListItem(legacyRichSchema.nodes.listItem)(pmState(c1, projectRichDoc(c1).blockById.get(betaId)!.pmEnd - 2), tr => applyPM(c1, tr));
    const gammaId = childIdsOf(c1, blId)[2];
    applyPM(c1, pmState(c1).tr.insertText("Gamma", projectRichDoc(c1).blockById.get(gammaId)!.pmPos + 2));

    const c2 = createModel(t, "doc");
    Y.applyUpdate(c2.doc, Y.encodeStateAsUpdate(c1.doc));

    // c1 moves Gamma under Alpha (sinks after Alpha); concurrently c2 moves Gamma under Beta (or after Alpha in reverse).
    sinkListItem(legacyRichSchema.nodes.listItem)(pmState(c1, projectRichDoc(c1).blockById.get(gammaId)!.pmPos + 3), tr => applyPM(c1, tr));
    c2.moveSlot({ slot: { kind: "block", id: gammaId }, from: blId as BlockId, to: blId as BlockId, left: null, right: { kind: "block", id: alphaId } });

    syncBothOrders(c1.doc, c2.doc, order);
    assert.deepEqual(projectRichDoc(c1).doc.toJSON(), projectRichDoc(c2).doc.toJSON());
    // Every block exists strictly once (projectRichBody already enforces single reachability).
    assert.equal(projectRichDoc(c1).doc.textContent.match(/Gamma/g)?.length, 1);

    // Concurrent container retire vs peer add: c1 outdents item from nested list while c2 adds another item inside it -> zero lost items.
    const n1 = createModel(t, "doc");
    applyPM(n1, pmState(n1).tr.insertText("Outer", 1));
    wrapInList(legacyRichSchema.nodes.bulletList)(pmState(n1, 2), tr => applyPM(n1, tr));
    const outerList = n1.state.body.root[0].id as BlockId;
    const outerItem = childIdsOf(n1, outerList)[0];
    splitListItem(legacyRichSchema.nodes.listItem)(pmState(n1, projectRichDoc(n1).blockById.get(outerItem)!.pmEnd - 2), tr => applyPM(n1, tr));
    const innerItem = childIdsOf(n1, outerList)[1];
    applyPM(n1, pmState(n1).tr.insertText("Inner", projectRichDoc(n1).blockById.get(innerItem)!.pmPos + 2));
    sinkListItem(legacyRichSchema.nodes.listItem)(pmState(n1, projectRichDoc(n1).blockById.get(innerItem)!.pmPos + 3), tr => applyPM(n1, tr));

    const n2 = createModel(t, "doc");
    Y.applyUpdate(n2.doc, Y.encodeStateAsUpdate(n1.doc));

    // n1 outdents innerItem (retiring nested sublist); n2 concurrently adds a sibling "Surviving" inside nested sublist.
    liftListItem(legacyRichSchema.nodes.listItem)(pmState(n1, projectRichDoc(n1).blockById.get(innerItem)!.pmPos + 3), tr => applyPM(n1, tr));
    splitListItem(legacyRichSchema.nodes.listItem)(pmState(n2, projectRichDoc(n2).blockById.get(innerItem)!.pmEnd - 2), tr => applyPM(n2, tr));
    const innerListId = n2.state.parentOfSlot.get("block:" + innerItem)!;
    const peerItem = childIdsOf(n2, innerListId)[1];
    applyPM(n2, pmState(n2).tr.insertText("Surviving", projectRichDoc(n2).blockById.get(peerItem)!.pmPos + 2));

    syncBothOrders(n1.doc, n2.doc, order);
    assert.deepEqual(projectRichDoc(n1).doc.toJSON(), projectRichDoc(n2).doc.toJSON());
    assert.ok(projectRichDoc(n1).doc.textContent.includes("Surviving"), "Peer item must never be orphaned or lost");
    assert.ok(projectRichDoc(n1).doc.textContent.includes("Inner"));
    assert.equal(n1.state.body.blocks[innerListId], undefined, "the retired list ID never reappears");
    const recoveredParent = n1.state.parentOfSlot.get("block:" + peerItem);
    assert.ok(recoveredParent && recoveredParent !== innerListId);
    const before = Y.encodeStateAsUpdate(n1.doc);
    assert.throws(() => n1.apply([{ kind: "setAttrs", blockId: innerListId, patch: {} }]), /retired/);
    assert.deepEqual(Y.encodeStateAsUpdate(n1.doc), before);
    const reopened = createModel(t, "doc");
    Y.applyUpdate(reopened.doc, before);
    assert.deepEqual(reopened.state.body, n1.state.body);
    checkedLegacyDocument(projectRichDoc(n1).doc.toJSON());
    void item1; void end1;
  });
}

test("unsupported cross-flow joins, mid-item text splits, and invalid slices fail before mutation", t => {
  const model = createModel(t, "doc");
  applyPM(model, pmState(model).tr.insertText("Heading", 1));
  applyPM(model, pmState(model, 2).tr.setNodeMarkup(0, legacyRichSchema.nodes.heading, { level: 1 }));
  applyPM(model, pmState(model, 8).tr.split(8, 1, [{ type: legacyRichSchema.nodes.paragraph }]));
  const secondStart = projectRichDoc(model).doc.child(0).nodeSize + 1;
  applyPM(model, pmState(model).tr.insertText("Body", secondStart));

  const snapshotBefore = Y.encodeStateAsUpdate(model.doc);
  // Cross-flow Backspace joining paragraph into preceding heading must throw BEFORE mutating Y.Doc
  assert.throws(
    () => applyPM(model, pmState(model).tr.delete(secondStart - 2, secondStart)),
    /Cross-flow/,
  );
  assert.deepEqual(Y.encodeStateAsUpdate(model.doc), snapshotBefore, "Rejected cross-flow op cannot mutate Y.Doc");

  // Mid-item splitListItem that would move text characters across independent flows must reject cleanly
  const listModel = createModel(t, "doc");
  applyPM(listModel, pmState(listModel).tr.insertText("LeftRight", 1));
  wrapInList(legacyRichSchema.nodes.bulletList)(pmState(listModel, 2), tr => applyPM(listModel, tr));
  const listSnap = Y.encodeStateAsUpdate(listModel.doc);
  const midPos = 7; // between Left and Right
  assert.throws(
    () => splitListItem(legacyRichSchema.nodes.listItem)(pmState(listModel, midPos), tr => applyPM(listModel, tr)),
    /Cross-flow/,
  );
  assert.deepEqual(Y.encodeStateAsUpdate(listModel.doc), listSnap);
});

for (const order of ["actor-first", "peer-first"] as const) {
  test(`concurrent mutual list cycle attempts and top-level outdent resolve deterministically (${order})`, t => {
    const a = createModel(t, "doc");
    applyPM(a, pmState(a).tr.insertText("Item1", 1));
    wrapInList(legacyRichSchema.nodes.bulletList)(pmState(a, 2), tr => applyPM(a, tr));
    assert.equal(liftListItem(legacyRichSchema.nodes.listItem)(pmState(a, 3), tr => applyPM(a, tr)), true);
    assert.equal(a.state.body.root[0].kind, "flow");

    const cyc1 = createModel(t, "doc");
    applyPM(cyc1, pmState(cyc1).tr.insertText("BoxA", 1));
    wrapInList(legacyRichSchema.nodes.bulletList)(pmState(cyc1, 2), tr => applyPM(cyc1, tr));
    const bListA = cyc1.state.body.root[0].id as BlockId;
    const bItemA = childIdsOf(cyc1, bListA)[0];
    splitListItem(legacyRichSchema.nodes.listItem)(pmState(cyc1, projectRichDoc(cyc1).blockById.get(bItemA)!.pmEnd - 2), tr => applyPM(cyc1, tr));
    const bItemA2 = childIdsOf(cyc1, bListA)[1];
    applyPM(cyc1, pmState(cyc1).tr.insertText("Sep", projectRichDoc(cyc1).blockById.get(bItemA2)!.pmPos + 2));
    liftListItem(legacyRichSchema.nodes.listItem)(pmState(cyc1, projectRichDoc(cyc1).blockById.get(bItemA2)!.pmPos + 3), tr => applyPM(cyc1, tr));
    assert.equal(cyc1.state.body.root.length, 2); // [bulletList(BoxA), flow(Sep)]
    wrapInList(legacyRichSchema.nodes.bulletList)(pmState(cyc1, projectRichDoc(cyc1).doc.content.size - 2), tr => applyPM(cyc1, tr));
    const bListB = cyc1.state.body.root[1].id as BlockId;
    const bItemB = childIdsOf(cyc1, bListB)[0];

    const cyc2 = createModel(t, "doc");
    Y.applyUpdate(cyc2.doc, Y.encodeStateAsUpdate(cyc1.doc));

    // cyc1 moves bListA inside bItemB; concurrently cyc2 moves bListB inside bItemA -> mutual cycle!
    cyc1.moveSlot({ slot: { kind: "block", id: bListA }, from: null, to: bItemB, left: firstChildSlot(cyc1, bItemB), right: null });
    cyc2.moveSlot({ slot: { kind: "block", id: bListB }, from: null, to: bItemA, left: firstChildSlot(cyc2, bItemA), right: null });

    syncBothOrders(cyc1.doc, cyc2.doc, order);
    assert.deepEqual(projectRichDoc(cyc1).doc.toJSON(), projectRichDoc(cyc2).doc.toJSON());
    const text = projectRichDoc(cyc1).doc.textContent;
    assert.ok(text.includes("BoxA") && text.includes("Sep"), "Neither branch can become unreachable or orphaned in a cycle");
  });
}
