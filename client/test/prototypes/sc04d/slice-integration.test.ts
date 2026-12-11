import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { lift, wrapIn } from "@tiptap/pm/commands";
import { Fragment, Slice } from "@tiptap/pm/model";
import { liftListItem, splitListItem, wrapInList } from "@tiptap/pm/schema-list";
import { EditorState, TextSelection, type Command, type Transaction } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import * as Y from "yjs";
import { AuthorityError, RichFixtureAuthority, type Fence, type Submission } from "../sc04/authority";
import { AnchoredSlices, type Block, type TextBlock } from "./anchored-slices";
import { admitAnchoredCommand, seedAnchoredCheckpoint } from "./command-journal";
import { applySliceSteps } from "./slice-steps";
import { normalizeFittedInput } from "./slice-editor";

const paragraph = (id: string): TextBlock => ({ id, type: "paragraph", slices: [{ source: id, start: null, end: null }] });
const defaultRoot: Block[] = [{ ...paragraph("a"), type: "heading", attrs: { level: 2 } }, paragraph("b"), paragraph("c")];
const defaultContent = { a: "Alpha", b: "Bravo", c: "Sentinel" };
const root = [paragraph("a"), paragraph("b"), paragraph("c")];
const fence = ({ generation, revision, digest }: Fence): Fence => ({ generation, revision, digest });
const fails = (code: string) => (error: unknown) => error instanceof AuthorityError && error.code === code;

function withModel<T>(update: string, run: (model: AnchoredSlices) => T) {
  const doc = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(doc, Buffer.from(update, "base64"));
    const model = new AnchoredSlices(doc);
    try { return run(model); }
    finally { model.destroy(); }
  } finally { doc.destroy(); }
}

function setup(t: TestContext, blocks = defaultRoot, content = defaultContent, commands?: number) {
  const directory = mkdtempSync(join(tmpdir(), "coherence-sc04d-"));
  const connections = new Set<RichFixtureAuthority>();
  const open = () => {
    const connect = new RichFixtureAuthority(join(directory, "journal.sqlite"), {
      category: "doc", writers: ["actor", "peer"], slices: { root: blocks, content },
      limits: commands === undefined ? undefined : { commands },
    });
    connections.add(connect);
    return connect;
  };
  const close = (connection: RichFixtureAuthority) => { connection.close(); connections.delete(connection); };
  t.after(() => {
    for (const connection of connections) connection.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    rmSync(directory, { recursive: true, force: true });
  });
  const authority = open();
  authority.attach("actor");
  authority.attach("peer");
  return { authority, open, close };
}

function request(head: ReturnType<RichFixtureAuthority["view"]>, id: string, change: (state: EditorState) => Transaction): Submission {
  const steps = withModel(head.update, model => change(EditorState.create({ doc: model.document })).steps.map(step => step.toJSON()));
  return { id, base: fence(head), command: { kind: "steps", steps } };
}

function submit(authority: RichFixtureAuthority, id: string, change: (state: EditorState) => Transaction, writer = "actor") {
  const edit = request(authority.view(writer), id, change);
  return authority.submit(writer, edit);
}

function command(state: EditorState, from: number, to: number, run: Command) {
  const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
  let edit: Transaction | undefined;
  assert.equal(run(selected, result => { edit = result; }), true);
  assert.ok(edit);
  return edit;
}

test("workspace media insertion preserves the text block whose closing token is replaced", t => {
  const { authority, open, close } = setup(t, root);
  const anchor = withModel(authority.view("actor").update, model => model.pointAt(3, 1)!);
  const src = "/api/media/11b44031-7c07-4716-a21e-74b426634ac9";
  submit(authority, "workspace-image", state => {
    const boundary = state.doc.firstChild!.nodeSize;
    const empty = state.schema.nodes.paragraph.create();
    const image = state.schema.nodes.image.create({ src, name: "Fixture", alt: "Fixture", size: 10 });
    return state.tr.step(new ReplaceStep(boundary - 1, boundary, new Slice(Fragment.fromArray([empty, image, empty]), 1, 0)));
  });
  close(authority);
  withModel(open().view("actor").update, model => {
    assert.equal(model.editorPosition(anchor), 3);
    assert.equal(model.index().spans[0].id, "a");
    assert.equal(model.document.textContent, "AlphaBravoSentinel");
    assert.equal(model.document.child(1).attrs.src, src);
    assert.equal(model.document.child(2).type.name, "paragraph");
    assert.equal(model.document.child(2).textContent, "");
    assert.equal(model.document.child(3).textContent, "Bravo");
  });
});

test("workspace media insertion keeps the existing empty paragraph and its anchor", t => {
  const { authority } = setup(t, root, { ...defaultContent, c: "" });
  const previous = authority.view("actor");
  const anchor = withModel(previous.update, model => model.blockPoint("c", 0, 1).at);
  const src = "/api/media/11b44031-7c07-4716-a21e-74b426634ac9";
  submit(authority, "workspace-audio", state => {
    const last = state.doc.lastChild!;
    const from = state.doc.content.size - last.nodeSize;
    const audio = state.schema.nodes.audio.create({ src, name: "Tone", size: 10 });
    return state.tr.replaceWith(from, state.doc.content.size, [audio, last]);
  });
  withModel(authority.view("actor").update, model => {
    assert.equal(model.document.child(2).attrs.src, src);
    assert.equal(model.document.lastChild?.type.name, "paragraph");
    assert.equal(model.position(anchor)?.block, "c");
    assert.equal(model.document.textContent, "AlphaBravo");
  });
});

test("normalizes a WebKit-fitted replacement without recreating the quoted suffix", t => {
  const quote: Block = { id: "quote", type: "blockquote", children: [paragraph("b")] };
  const { authority } = setup(t, [paragraph("a"), quote, paragraph("c")]);
  const before = authority.view("actor");
  const anchor = withModel(before.update, model => model.blockPoint("b", 4, 1).at);
  submit(authority, "fitted-replacement", state => {
    const left = state.doc.firstChild!;
    const quotation = state.doc.child(1);
    const right = quotation.firstChild!;
    const from = 3, to = left.nodeSize + 2 + 2;
    const selected = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
    const inserted = Fragment.from(state.schema.text("X")).append(right.content.cut(2));
    const fitted = new ReplaceStep(from, left.nodeSize + quotation.nodeSize,
      new Slice(Fragment.from(left.copy(inserted)), 1, 0));
    const native = fitted.apply(state.doc).doc!;
    const steps = normalizeFittedInput(selected, native, [fitted]);
    assert.notEqual(steps[0], fitted);
    const tr = state.tr;
    for (const step of steps) tr.step(step);
    assert.ok(tr.doc.eq(native));
    return tr;
  });
  withModel(authority.view("actor").update, model => {
    assert.equal(model.document.firstChild?.textContent, "AlXavo");
    assert.equal(model.document.lastChild?.textContent, "Sentinel");
    assert.equal(model.editorPosition(anchor), 6);
  });
});

test("replays a two-paragraph rich paste from the durable journal without recreating the original suffix", () => {
  const generation = "paste-generation";
  const actor = 2 ** 32 + 1;
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const base = seedAnchoredCheckpoint(root, { ...defaultContent, a: "Alpha tail" });
  const { survivor, steps } = withModel(Buffer.from(base).toString("base64"), model => {
    const { schema } = model.document.type;
    const blocks = Fragment.fromArray([
      schema.nodes.paragraph.create(null, schema.text("Bold", [schema.marks.bold.create()])),
      schema.nodes.paragraph.create(null, schema.text("italic", [schema.marks.italic.create()])),
    ]);
    const state = EditorState.create({ doc: model.document });
    const selection = TextSelection.create(state.doc, 1, 6);
    const edit = state.tr.setSelection(selection).replaceSelection(new Slice(blocks, 1, 1));
    return { survivor: model.pointAt(7, 1)!, steps: edit.steps.map(step => step.toJSON()) };
  });
  const head = admitAnchoredCommand({
    generation, base, entries: [], headDigest: digest(base), author: { revision: 0, digest: digest(base) },
    next: { actor, revision: 1, action: { kind: "offline", ordinal: 1, parent: null, edit: { kind: "steps", steps } } },
  });
  if ("rejection" in head) throw new Error(head.rejection);
  withModel(Buffer.from(head.update).toString("base64"), model => {
    assert.equal(model.document.child(0).textContent, "Bold");
    assert.equal(model.document.child(0).firstChild?.marks[0].type.name, "bold");
    assert.equal(model.document.child(1).textContent, "italic tail");
    assert.equal(model.document.child(1).firstChild?.marks[0].type.name, "italic");
    assert.equal(model.document.child(1).lastChild?.marks.length, 0);
    assert.equal(model.editorPosition(survivor), 14);
  });
  const undone = admitAnchoredCommand({
    generation, base, entries: [{ actor, revision: 1, action: head.journal }], headDigest: digest(head.update),
    next: { actor, revision: 2, action: { kind: "undo" } },
  });
  if ("rejection" in undone) throw new Error(undone.rejection);
  assert.equal(undone.text, "Alpha tail\nBravo\nSentinel");
  withModel(Buffer.from(undone.update).toString("base64"), model => assert.equal(model.editorPosition(survivor), 7));
});

test("cross-source browser steps persist replacements, all marks, typed breaks and directional anchors", t => {
  const { authority, open, close } = setup(t);
  const original = authority.view("actor");
  const positions = withModel(original.update, model => [model.pointAt(3, 1)!, model.pointAt(11, -1)!]);
  submit(authority, "join", state => state.tr.join(state.doc.child(0).nodeSize));
  const joined = authority.view("actor");
  withModel(joined.update, model => {
    assert.equal(model.document.firstChild?.type.name, "heading");
    assert.equal(model.document.firstChild?.textContent, "AlphaBravo");
    assert.deepEqual(positions.map(point => model.editorPosition(point)), [3, 9]);
  });
  for (const [name, attrs] of [
    ["bold"], ["italic"], ["strike"], ["underline"], ["fontSize", { size: 18 }], ["code"],
  ] as const) {
    submit(authority, "format-" + name, state => state.tr.addMark(3, 8, state.schema.marks[name].create(attrs)));
    withModel(authority.view("actor").update, model => {
      for (const pos of [3, 7]) assert.ok(model.document.resolve(pos).nodeAfter?.marks.some(mark => mark.type.name === name));
    });
  }
  submit(authority, "typed-break", state => state.tr.insert(6, state.schema.nodes.hardBreak.create()));
  submit(authority, "cross-source-replace", state => state.tr.insertText("X", 4, 9));
  close(authority);
  const reopened = open();
  withModel(reopened.view("actor").update, model => {
    assert.equal(model.document.textContent, "AlpXavoSentinel");
    assert.equal(model.document.firstChild?.type.name, "heading");
    assert.equal(model.position(positions[0])?.block, "a");
  });
});

test("the authority serializes competing layouts and preserves duplicate receipts, undo and seals through restart", t => {
  const { authority, open, close } = setup(t, defaultRoot, defaultContent, 4);
  const initial = authority.view("actor");
  const peer = request(initial, "peer-insert", state => state.tr.insertText("!", 10));
  const stale = request(initial, "actor-old", state => state.tr.join(state.doc.child(0).nodeSize));
  authority.submit("peer", peer);
  assert.throws(() => authority.submit("actor", stale), fails("stale-revision"));
  const freshJoin = request(authority.view("actor"), "actor-join", state => state.tr.join(state.doc.child(0).nodeSize));
  const accepted = authority.submit("actor", freshJoin);
  close(authority);
  const reopened = open();
  assert.deepEqual(reopened.submit("actor", freshJoin), { receipt: accepted.receipt, duplicate: true });
  assert.throws(() => reopened.submit("actor", { ...freshJoin, command: { kind: "redo" } }), fails("request-collision"));
  for (const kind of ["undo", "redo"] as const) {
    const head = reopened.view("actor");
    reopened.submit("actor", { id: kind, base: fence(head), command: { kind } });
    withModel(reopened.view("actor").update, model => {
      assert.equal(model.document.textContent, "AlphaBr!avoSentinel");
      assert.equal(model.document.childCount, kind === "undo" ? 3 : 2);
    });
  }
  assert.throws(() => submit(reopened, "above-limit", state => state.tr.insertText("blocked", 1)), fails("history-limit"));
  const saved = reopened.view("actor");
  for (const writer of ["actor", "peer"]) reopened.acknowledge(writer, fence(saved), 0, saved.revision);
  const sealed = reopened.seal(fence(saved));
  close(reopened);
  const restarted = open();
  assert.deepEqual(restarted.view("actor"), sealed);
  assert.throws(() => restarted.submit("actor", stale), fails("generation-mismatch"));
  withModel(restarted.view("actor").update, model => assert.deepEqual(model.index().spans.map(span => span.id), ["a", "c"]));
});

test("partial wrappers and media use anchored placements and rejected compound batches leave the checkpoint unchanged", t => {
  const { authority } = setup(t, root);
  submit(authority, "split", state => state.tr.split(3));
  const split = authority.view("actor");
  const splitId = withModel(split.update, model => model.index().spans[1].id);
  submit(authority, "media", state => state.tr.insert(state.doc.firstChild!.nodeSize, state.schema.nodes.horizontalRule.create()));
  submit(authority, "wrap-quote", state => command(state, 1, 3, wrapIn(state.schema.nodes.blockquote)));
  submit(authority, "lift-quote", state => command(state, 2, 2, lift));
  const listed = submit(authority, "wrap-list", state => {
    const at = state.doc.firstChild!.nodeSize + 2;
    return command(state, at + 1, at + 6, wrapInList(state.schema.nodes.bulletList));
  });
  assert.ok(listed.receipt);
  withModel(authority.view("actor").update, model => {
    assert.equal(model.document.textContent, "AlphaBravoSentinel");
    assert.ok(model.index().spans.some(span => span.id === splitId));
    assert.ok(model.index().spans.some(span => span.block.type === "horizontalRule"));
  });
  submit(authority, "lift-list-item", state => {
    let at = 0;
    state.doc.descendants((node, pos) => { if (!at && node.type.name === "listItem") at = pos + 2; });
    return command(state, at, at, liftListItem(state.schema.nodes.listItem));
  });
  const head = authority.view("actor");
  const edit = request(head, "invalid", state => state.tr.insertText("transient", 1));
  assert.equal(edit.command.kind, "steps");
  edit.command.steps.push({ stepType: "unsupported" });
  assert.throws(() => authority.submit("actor", edit), fails("invalid-command"));
  assert.deepEqual(authority.view("actor"), head);
});

test("measures projection and bidirectional lookup over joined original sources", t => {
  const content = { a: "ab".repeat(1500), b: "cd".repeat(1500), c: "ef".repeat(1500) };
  const { authority } = setup(t, root, content);
  const initial = authority.view("actor");
  withModel(initial.update, model => {
    const edit = EditorState.create({ doc: model.document }).tr.join(3002).join(6002);
    let seq = 0;
    const allocate = () => "measure-" + ++seq;
    applySliceSteps(model, edit.steps.map(step => step.toJSON()), allocate);
    for (let entries = 2; entries <= 14; entries += 12) {
      const update = Buffer.from(Y.encodeStateAsUpdate(model.doc)).toString("base64");
      withModel(update, reopened => {
        const start = performance.now();
        assert.equal(reopened.document.textContent.length, 9000);
        const projectionMs = performance.now() - start;
        const begin = performance.now();
        for (let i = 1; i <= 9001; i += 9) assert.equal(reopened.editorPosition(reopened.pointAt(i, 1)!), i);
        t.diagnostic(`9,000 UTF-16 units, three sources, ${entries} entries, 1,001 round trips: projection ${projectionMs.toFixed(2)} ms, indexed lookups ${(performance.now() - begin).toFixed(2)} ms`);
      });
      if (entries === 14) break;
      for (let i = 0; i < 12; i++) {
        const state = EditorState.create({ doc: model.document });
        const offset = i * 17 + 1;
        const format = state.tr.addMark(offset, offset + 15, state.schema.marks.bold.create());
        applySliceSteps(model, format.steps.map(step => step.toJSON()), allocate);
      }
    }
  });
});

test("clipboard replacement, media movement and deleted container recovery retain original placements after restart", t => {
  const { authority, open, close } = setup(t, root);
  submit(authority, "clipboard", state => {
    const make = (text: string) => state.schema.nodes.paragraph.create(null, state.schema.text(text));
    return state.tr.replace(3, 10, new Slice(Fragment.fromArray([make("One"), make("Two")]), 1, 1));
  });
  let head = authority.view("actor");
  withModel(head.update, model => {
    assert.deepEqual(model.document.content.content.map(node => node.textContent), ["AlOne", "Twoavo", "Sentinel"]);
    assert.equal(model.index().spans[0].id, "a");
    assert.equal(model.index().spans.at(-1)?.id, "c");
    assert.equal(model.position(model.sourcePoint("b", 3))?.block, model.index().spans[1].id);
  });
  const src = "/api/media/11b44031-7c07-4716-a21e-74b426634ac9";
  submit(authority, "insert-image", state => state.tr.insert(state.doc.firstChild!.nodeSize,
    state.schema.nodes.image.create({ src, name: "Synthetic", alt: "Synthetic", size: 10 })));
  head = authority.view("actor");
  const imageId = withModel(head.update, model => model.index().spans.find(span => span.block.type === "image")!.id);
  submit(authority, "resize", state => state.tr.setNodeAttribute(state.doc.firstChild!.nodeSize, "width", 320));
  submit(authority, "move-image", state => {
    const from = state.doc.firstChild!.nodeSize;
    const image = state.doc.nodeAt(from)!;
    const edit = state.tr.delete(from, from + image.nodeSize);
    return edit.insert(edit.doc.content.size, image);
  });
  submit(authority, "wrap-quote", state => command(state, 1, 1, wrapIn(state.schema.nodes.blockquote)));
  submit(authority, "peer-edit-quote", state => state.tr.insertText("!", 4), "peer");
  head = authority.view("actor");
  const quoteId = withModel(head.update, model => model.index().spans[0].id);
  submit(authority, "retire-quote", state => state.tr.delete(0, state.doc.firstChild!.nodeSize));
  close(authority);
  const reopened = open();
  withModel(reopened.view("actor").update, model => {
    assert.equal(model.document.textContent, "TwoavoSentinel");
    const image = model.index().spans.at(-1)!;
    assert.equal(image.id, imageId);
    assert.equal(image.block.attrs?.src, src);
    assert.equal(image.block.attrs?.width, 320);
    assert.equal(model.recover(quoteId)?.textContent, "Al!One");
    assert.ok(!model.index().spans.some(span => span.id === quoteId));
  });
});

test("lifting middle quote and list placements preserves surrounding identities and authored conversion", t => {
  const content = { ...defaultContent, d: "Delta", e: "Echo", f: "Foxtrot" };
  const { authority } = setup(t, [
    { id: "q", type: "blockquote", children: root },
    { id: "list", type: "bulletList", children: ["d", "e", "f"].map(id => ({ id: id + "-item", type: "listItem", children: [paragraph(id)] })) },
  ], content);
  submit(authority, "middle-quote-lift", state => command(state, 10, 10, lift));
  submit(authority, "list-convert", state => {
    const position = state.doc.content.size - state.doc.lastChild!.nodeSize;
    return state.tr.setNodeMarkup(position, state.schema.nodes.orderedList);
  });
  submit(authority, "middle-list-lift", state => {
    let at = 0;
    state.doc.descendants((node, pos) => { if (node.type.name === "paragraph" && node.textContent === "Echo") at = pos + 1; });
    return command(state, at, at, liftListItem(state.schema.nodes.listItem));
  });
  withModel(authority.view("actor").update, model => {
    assert.deepEqual(model.document.content.content.map(node => [node.type.name, node.textContent]), [
      ["blockquote", "Alpha"], ["paragraph", "Bravo"], ["blockquote", "Sentinel"],
      ["orderedList", "Delta"], ["paragraph", "Echo"], ["orderedList", "Foxtrot"],
    ]);
    assert.equal(model.index().spans.find(span => span.id === "b")?.parent, null);
    assert.equal(model.index().spans.find(span => span.id === "e")?.parent, null);
    for (const id of ["q", "a", "b", "c", "list", "d-item", "d", "e", "f-item", "f"]) {
      assert.equal(model.index().spans.filter(span => span.id === id).length, 1);
    }
  });
});

test("list Enter preserves source identity and deleting the only container retains a reviewable copy", t => {
  const list: Block = { id: "list", type: "bulletList", children: [{ id: "item", type: "listItem", children: [paragraph("a")] }] };
  const { authority } = setup(t, [list]);
  const point = withModel(authority.view("actor").update, model => model.sourcePoint("a", 4));
  submit(authority, "item-enter", state => command(state, 5, 5, splitListItem(state.schema.nodes.listItem)));
  withModel(authority.view("actor").update, model => {
    assert.deepEqual(model.document.firstChild?.content.content.map(node => node.textContent), ["Al", "pha"]);
    assert.equal(model.editorPosition(point), 11);
  });
  submit(authority, "delete-last-container", state =>
    state.tr.replaceWith(0, state.doc.content.size, state.schema.nodes.paragraph.create()));
  withModel(authority.view("actor").update, model => {
    assert.equal(model.document.firstChild?.type.name, "paragraph");
    assert.equal(model.document.textContent, "");
    assert.equal(model.recover("list")?.textContent, "Alpha");
  });
});

test("a replacement from inside a quote into the next root paragraph retains the right-source anchor", t => {
  const { authority } = setup(t, [{ id: "q", type: "blockquote", children: [paragraph("a")] }, paragraph("b"), paragraph("c")]);
  const before = authority.view("actor");
  const right = withModel(before.update, model => model.sourcePoint("b", 3));
  submit(authority, "quote-to-root", state => state.tr.insertText("X", 4, 12));
  withModel(authority.view("actor").update, model => {
    assert.equal(model.document.textContent, "AlXavoSentinel");
    assert.deepEqual(model.index().spans.map(span => span.id), ["q", "a", "c"]);
    assert.equal(model.position(right)?.block, "a");
  });
});

test("deleting the only nested container places a fresh empty paragraph and retains the original for review", t => {
  const { authority } = setup(t, [
    { id: "outer", type: "blockquote", children: [{ id: "inner", type: "blockquote", children: [paragraph("a")] }] },
    paragraph("b"),
  ]);
  submit(authority, "delete-nested-container", state =>
    state.tr.replaceWith(1, 1 + state.doc.nodeAt(1)!.nodeSize, state.schema.nodes.paragraph.create()));
  withModel(authority.view("actor").update, model => {
    assert.equal(model.index().spans[0].id, "outer");
    assert.equal(model.document.firstChild?.firstChild?.type.name, "paragraph");
    assert.equal(model.document.textContent, "Bravo");
    assert.equal(model.recover("inner")?.textContent, "Alpha");
  });
});
