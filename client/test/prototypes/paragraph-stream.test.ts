import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { joinBackward, joinForward, splitBlock } from "@tiptap/pm/commands";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import * as Y from "yjs";
import { ParagraphStream } from "./paragraph-stream";
import { applyParagraphTransaction, projectParagraphs } from "./paragraph-pm";

type Side = "actor" | "peer";
const orders: [Side, Side][] = [["actor", "peer"], ["peer", "actor"]];
const initial = "Leftmoving text";
const mergedEdit = "Leftmo!ving text";
const splitEdit = ["Left", "mo!ving text"];
const url = "https://example.test/link";

function setup(t: TestContext, initialText: string, configure?: (doc: ParagraphStream) => void) {
  const seed = new ParagraphStream();
  seed.replace(0, 0, initialText);
  configure?.(seed);
  const base = Y.encodeStateAsUpdate(seed.doc);
  const vector = Y.encodeStateVector(seed.doc);
  seed.destroy();
  const models: ParagraphStream[] = [];
  const load = (state = base) => {
    const replica = new ParagraphStream();
    models.push(replica);
    Y.applyUpdate(replica.doc, state);
    return replica;
  };
  t.after(() => models.forEach(model => model.destroy()));
  const actor = load(), peer = load(), server = load();

  function accept(model: ParagraphStream, previous = vector) {
    const bytes = Y.encodeStateAsUpdate(model.doc, previous);
    Y.applyUpdate(server.doc, bytes);
    Y.applyUpdate(server.doc, bytes); // Duplicate packet with identical IDs.
  }

  function sync(...replicas: ParagraphStream[]) {
    for (const replica of replicas) {
      const bytes = Y.encodeStateAsUpdate(server.doc, Y.encodeStateVector(replica.doc));
      Y.applyUpdate(replica.doc, bytes);
    }
  }

  function merge(order: [Side, Side]) {
    const writers = { actor, peer };
    for (const side of order) accept(writers[side]);
    sync(actor, peer);
  }

  function assertAll(expected: string, ...others: ParagraphStream[]) {
    const reopened = load(Y.encodeStateAsUpdate(server.doc));
    for (const replica of [actor, peer, server, reopened, ...others]) {
      assert.equal(replica.content, expected);
      for (let index = 0; index < expected.length; index++) {
        assert.deepEqual(replica.marksAt(index), server.marksAt(index));
      }
    }
  }

  return { actor, peer, server, load, accept, merge, assertAll, sync };
}

for (const order of orders) {
  const lane = order.join(" then ");

  for (const { label, command, start, caret, peerCaret, expected } of [
    { label: "Enter", command: splitBlock, start: initial, caret: 5, peerCaret: 7, expected: splitEdit.join("\n") },
    { label: "Backspace", command: joinBackward, start: "Left\nmoving text", caret: 7, peerCaret: 9, expected: mergedEdit },
    { label: "Delete", command: joinForward, start: "Left\nmoving text", caret: 5, peerCaret: 9, expected: mergedEdit },
  ]) {
    test("installed ProseMirror " + label + " translates to a separator edit (" + lane + ")", t => {
      const session = setup(t, start);
      const actorDoc = projectParagraphs(session.actor);
      const actorState = EditorState.create({ doc: actorDoc, selection: TextSelection.create(actorDoc, caret) });
      assert.equal(command(actorState, transaction => applyParagraphTransaction(session.actor, transaction)), true);
      const peerDoc = projectParagraphs(session.peer);
      const peerState = EditorState.create({ doc: peerDoc });
      applyParagraphTransaction(session.peer, peerState.tr.insertText("!", peerCaret));
      session.merge(order);
      session.assertAll(expected);
    });
  }

  test("split routes an insertion to the moved text (" + lane + ")", t => {
    const session = setup(t, initial);
    session.actor.split(4);
    session.peer.replace(6, 6, "!");
    session.merge(order);
    session.assertAll(splitEdit.join("\n"));
    assert.deepEqual(session.server.paragraphs, splitEdit);
  });

  for (const key of ["Backspace", "Delete"] as const) {
    test(key + " joins only the break and preserves the peer insertion (" + lane + ")", t => {
      const session = setup(t, "Left\nmoving text");
      session.actor.join(key === "Backspace" ? 5 : 4, key);
      session.peer.replace(7, 7, "!");
      session.merge(order);
      session.assertAll(mergedEdit);
    });
  }

  for (const operation of ["split", "join"] as const) {
    test("rehydrated offline draft survives " + operation + " (" + lane + ")", t => {
      const session = setup(t, operation === "split" ? initial : "Left\nmoving text");
      const offset = operation === "split" ? 6 : 7;
      session.peer.replace(offset, offset, "!");
      const recovered = session.load(Y.encodeStateAsUpdate(session.peer.doc));
      if (operation === "split") session.actor.split(4);
      else session.actor.join(5, "Backspace");

      assert.equal(session.server.content.includes("!"), false);
      const writers = { actor: session.actor, peer: recovered };
      for (const side of order) session.accept(writers[side]);
      session.sync(session.actor, session.peer, recovered);
      session.assertAll(operation === "split" ? splitEdit.join("\n") : mergedEdit, recovered);
    });
  }

  test("registered carets and forward/backward selections follow content (" + lane + ")", t => {
    const session = setup(t, initial);
    const caret = session.peer.selection(6);
    const selected = session.peer.selection(4, 10);
    const backwards = session.peer.selection(10, 4);
    session.actor.split(4);
    session.peer.replace(11, 11, "?");
    session.merge(order);
    for (const model of [session.actor, session.peer, session.server]) {
      assert.deepEqual(model.resolveSelection(JSON.parse(JSON.stringify(caret))), { anchor: 7, head: 7 });
      assert.deepEqual(model.resolveSelection(selected), { anchor: 5, head: 11 });
      assert.deepEqual(model.resolveSelection(backwards), { anchor: 11, head: 5 });
      assert.equal(model.content.slice(5, 11), "moving");
    }
    session.peer.replace(7, 7, "!");
    session.accept(session.peer);
    session.sync(session.actor, session.peer);
    session.assertAll("Left\nmo!ving ?text");
  });

  for (const operation of ["split", "join"] as const) {
    test("local undo and redo of a " + operation + " keep the other user's input (" + lane + ")", t => {
      const session = setup(t, operation === "split" ? initial : "Left\nmoving text");
      if (operation === "split") session.actor.split(4);
      else session.actor.join(4, "Delete");
      const offset = operation === "split" ? 6 : 7;
      session.peer.replace(offset, offset, "!");
      session.merge(order);

      // The actor's undo history contains its separator edit only.
      assert.ok(session.actor.undo());
      session.accept(session.actor);
      session.sync(session.actor, session.peer);
      session.assertAll(operation === "split" ? mergedEdit : splitEdit.join("\n"));

      assert.ok(session.actor.redo());
      session.accept(session.actor);
      session.sync(session.actor, session.peer);
      session.assertAll(operation === "split" ? splitEdit.join("\n") : mergedEdit);
    });
  }

  test("post-split peer typing survives a later local undo and redo (" + lane + ")", t => {
    const session = setup(t, initial);
    session.actor.split(4);
    session.accept(session.actor);
    session.sync(session.peer);
    session.peer.replace(7, 7, "!");
    session.merge(order);
    session.assertAll(splitEdit.join("\n"));
    assert.ok(session.actor.undo());
    session.accept(session.actor);
    session.sync(session.actor, session.peer);
    session.assertAll(mergedEdit);
    assert.ok(session.actor.redo());
    session.accept(session.actor);
    session.sync(session.actor, session.peer);
    session.assertAll(splitEdit.join("\n"));
  });

  test("mark overlaps and both boundary policies are deterministic (" + lane + ")", t => {
    const session = setup(t, "LboldR");
    session.actor.format("bold", 1, 5, true);
    session.actor.format("link", 1, 5, url);
    session.peer.format("italic", 2, 5, true);
    session.peer.replace(5, 5, "!");
    session.peer.replace(1, 1, "?");
    session.merge(order);
    session.assertAll("L?bold!R");
    assert.deepEqual(session.server.marksAt(1), {});
    assert.deepEqual(session.server.marksAt(2), { bold: true, link: url });
    assert.deepEqual(session.server.marksAt(3), { bold: true, italic: true, link: url });
    assert.deepEqual(session.server.marksAt(6), { bold: true, italic: true });
    assert.deepEqual(session.server.marksAt(7), {});
  });

  test("concurrent marks survive an unaware removal, then a causal removal applies (" + lane + ")", t => {
    const session = setup(t, "abcd", seed => seed.format("bold", 0, 4, true));
    session.actor.format("bold", 0, 4, null);
    session.peer.format("bold", 1, 3, true);
    session.merge(order);
    session.assertAll("abcd");
    assert.deepEqual([0, 1, 2, 3].map(i => session.server.marksAt(i)), [{}, { bold: true }, { bold: true }, {}]);

    session.actor.format("bold", 0, 4, null);
    session.accept(session.actor);
    session.sync(session.actor, session.peer);
    session.assertAll("abcd");
    assert.deepEqual([0, 1, 2, 3].map(i => session.server.marksAt(i)), [{}, {}, {}, {}]);
  });

  test("existing and concurrent marks follow the text past the split (" + lane + ")", t => {
    const session = setup(t, initial, seed => seed.format("bold", 4, 10, true));
    session.actor.split(4);
    session.peer.format("italic", 6, 10, true);
    session.merge(order);
    session.assertAll("Left\nmoving text");
    assert.deepEqual(session.server.marksAt(4), {});
    assert.deepEqual(session.server.marksAt(5), { bold: true });
    assert.deepEqual(session.server.marksAt(7), { bold: true, italic: true });
    assert.deepEqual(session.server.marksAt(11), {});
  });

  test("competing links agree and local undo preserves the peer's link (" + lane + ")", t => {
    const session = setup(t, "abcd");
    const peerUrl = "https://example.test/peer";
    session.actor.format("link", 1, 3, url);
    session.peer.format("link", 1, 3, peerUrl);
    session.merge(order);
    session.assertAll("abcd");
    const chosen = session.server.marksAt(1).link;
    assert.ok(chosen === url || chosen === peerUrl);
    assert.ok(session.actor.undo());
    session.accept(session.actor);
    session.sync(session.actor, session.peer);
    session.assertAll("abcd");
    assert.deepEqual(session.server.marksAt(1), { link: peerUrl });
  });

  test("overlapping deletions preserve the independent replacement (" + lane + ")", t => {
    const session = setup(t, "abcdefghij");
    session.actor.replace(2, 7, "");
    session.peer.replace(5, 8, "Q");
    session.merge(order);
    session.assertAll("abQij");
  });
}

test("reordered dependent updates and duplicate delivery integrate exactly once", t => {
  const session = setup(t, initial);
  session.actor.split(4);
  const beforePeer = Y.encodeStateVector(session.peer.doc);
  session.peer.replace(6, 6, "!");
  const first = Y.encodeStateAsUpdate(session.peer.doc, beforePeer);
  const afterFirst = Y.encodeStateVector(session.peer.doc);
  session.peer.replace(7, 7, "?");
  const second = Y.encodeStateAsUpdate(session.peer.doc, afterFirst);

  Y.applyUpdate(session.server.doc, second);
  Y.applyUpdate(session.server.doc, second);
  session.accept(session.actor);
  assert.equal(session.server.content, "Left\nmoving text");
  const reopenedBeforeDependency = session.load(Y.encodeStateAsUpdate(session.server.doc));
  Y.applyUpdate(session.server.doc, first);
  Y.applyUpdate(session.server.doc, first);
  Y.applyUpdate(reopenedBeforeDependency.doc, first);
  session.sync(session.actor, session.peer);
  session.assertAll("Left\nmo!?ving text", reopenedBeforeDependency);
});

test("two Enter operations at one caret retain two distinct paragraph breaks", t => {
  const session = setup(t, initial);
  session.actor.split(4);
  session.peer.split(4);
  session.merge(["peer", "actor"]);
  session.assertAll("Left\n\nmoving text");
  assert.deepEqual(session.server.paragraphs, ["Left", "", "moving text"]);
});

test("the isolated adapter refuses compound steps before mutating shared state", t => {
  const session = setup(t, "Left");
  const state = EditorState.create({ doc: projectParagraphs(session.actor) });
  assert.throws(() => applyParagraphTransaction(session.actor, state.tr.insertText("a", 2).insertText("b", 3)),
    /only one paragraph ReplaceStep/);
  session.assertAll("Left");
});

test("an inline newline does not masquerade as an explicit split", t => {
  const session = setup(t, "Left");
  const state = EditorState.create({ doc: projectParagraphs(session.actor) });
  assert.throws(() => applyParagraphTransaction(session.actor, state.tr.insertText("\n", 3)),
    /cannot contain literal newlines/);
  session.assertAll("Left");
});
