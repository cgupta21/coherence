import "./dom-setup";
import assert from "node:assert/strict";
import React from "react";
import * as Y from "yjs";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Collaboration from "@tiptap/extension-collaboration";
import { TextSelection } from "@tiptap/pm/state";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Awareness } from "y-protocols/awareness";
import { buildCodeExtensions } from "../src/lib/code/editorSetup";
import { CollaborativeInput } from "../src/components/workspace/CollaborativeInput";
import { act, mount, must, win } from "./ui";

const sync = (a: Y.Doc, b: Y.Doc) => {
  const ua = Y.encodeStateAsUpdate(a), ub = Y.encodeStateAsUpdate(b);
  Y.applyUpdate(a, ub); Y.applyUpdate(b, ua);
};
const pair = () => {
  const a = new Y.Doc(), b = new Y.Doc();
  a.clientID = 11; b.clientID = 22;
  return [a, b] as const;
};

async function main() {
  const [a, b] = pair();
  const rich = (doc: Y.Doc) => new Editor({ element: document.body.appendChild(document.createElement("div")),
    extensions: [StarterKit.configure({ undoRedo: false }), Collaboration.configure({ document: doc })] });
  const ea = rich(a);
  ea.commands.insertContent("start end");
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  const eb = rich(b);
  ea.commands.setTextSelection(7); eb.commands.setTextSelection(7);
  const typeRich = (editor: Editor, text: string) => {
    const tr = editor.state.tr.insertText(text);
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, editor.state.selection.from + text.length)));
  };
  for (let i = 0; i < 4; i++) {
    typeRich(ea, "a"); typeRich(eb, "b"); sync(a, b);
    assert.equal(ea.getText(), eb.getText());
    assert.equal(ea.state.doc.textBetween(ea.state.selection.head - 1, ea.state.selection.head), "a", "rich caret stays after my own character");
    assert.equal(eb.state.doc.textBetween(eb.state.selection.head - 1, eb.state.selection.head), "b", "peer rich caret stays after their character");
  }
  assert.equal(ea.getText(), "start aaaabbbbend");
  ea.destroy(); eb.destroy(); a.destroy(); b.destroy();

  const [ca, cb] = pair();
  ca.getText("code").insert(0, "start end"); Y.applyUpdate(cb, Y.encodeStateAsUpdate(ca));
  const code = (doc: Y.Doc) => {
    const ytext = doc.getText("code"), awareness = new Awareness(doc), undoManager = new Y.UndoManager(ytext);
    const view = new EditorView({ parent: document.body, state: EditorState.create({ doc: ytext.toString(),
      selection: { anchor: 6 }, extensions: buildCodeExtensions({ ytext, awareness, undoManager, language: [], canEdit: true, isLight: false, indent: "  " }) }) });
    return { view, awareness, undoManager };
  };
  const va = code(ca), vb = code(cb);
  const typeCode = (view: EditorView, text: string) => view.dispatch({ changes: { from: view.state.selection.main.head, insert: text },
    selection: { anchor: view.state.selection.main.head + text.length }, userEvent: "input.type" });
  for (let i = 0; i < 4; i++) {
    typeCode(va.view, "a"); typeCode(vb.view, "b"); sync(ca, cb);
    assert.equal(va.view.state.doc.toString(), vb.view.state.doc.toString());
    for (const [v, letter] of [[va.view, "a"], [vb.view, "b"]] as const) {
      assert.equal(v.state.doc.sliceString(v.state.selection.main.head - 1, v.state.selection.main.head), letter, "code caret stays after my own character");
    }
  }
  assert.equal(va.view.state.doc.toString(), "start aaaabbbbend");
  for (const v of [va, vb]) { v.view.destroy(); v.awareness.destroy(); v.undoManager.destroy(); }
  ca.destroy(); cb.destroy();

  const [iaDoc, ibDoc] = pair();
  const ta = iaDoc.getText("text"), tb = ibDoc.getText("text");
  ta.insert(0, "start end"); Y.applyUpdate(ibDoc, Y.encodeStateAsUpdate(iaDoc));
  const ma = await mount(<CollaborativeInput multiline text={ta} />), mb = await mount(<CollaborativeInput multiline text={tb} />);
  const ia = must<HTMLTextAreaElement>(ma.container, "textarea"), ib = must<HTMLTextAreaElement>(mb.container, "textarea");
  ia.setSelectionRange(6, 6); ib.setSelectionRange(6, 6);
  const typeInput = (el: HTMLTextAreaElement, text: string) => {
    const pos = el.selectionStart;
    el.value = el.value.slice(0, pos) + text + el.value.slice(el.selectionEnd);
    el.setSelectionRange(pos + text.length, pos + text.length);
    el.dispatchEvent(new win.Event("input", { bubbles: true }));
  };
  for (let i = 0; i < 4; i++) {
    await act(async () => { typeInput(ia, "a"); typeInput(ib, "b"); sync(iaDoc, ibDoc); });
    assert.equal(ia.value, ib.value);
    assert.equal(ia.value[ia.selectionStart - 1], "a", "input caret stays after my own character");
    assert.equal(ib.value[ib.selectionStart - 1], "b", "peer input caret stays after their character");
  }
  // Native input drafts use independent random Yjs client IDs, so either run
  // can sort first. Each person's uninterrupted typing must stay together.
  assert.match(ia.value, /^start (aaaabbbb|bbbbaaaa)end$/);
  await ma.unmount(); await mb.unmount(); iaDoc.destroy(); ibDoc.destroy();
  console.log("Same-line typing keeps both users' text and cursors: ALL PASSED");
  process.exit(0);
}
main().catch((error) => { console.error(error); process.exit(1); });
