import "./dom-setup";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Collaboration from "@tiptap/extension-collaboration";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Awareness } from "y-protocols/awareness";
import { buildCodeExtensions, normalizeSharedEol } from "../src/lib/code/editorSetup";
import { doc as document } from "./dom-setup";
import { flushRichInput, flushCodeInput } from "../src/lib/sync/pendingInput";

function rich(doc: Y.Doc) {
  const element = document.createElement("div");
  document.body.append(element);
  return new Editor({ element, extensions: [StarterKit.configure({ undoRedo: false }), Collaboration.configure({ document: doc })] });
}

async function main() {
const a = new Y.Doc();
const ea = rich(a);
ea.commands.insertContent("Hello world");
const b = new Y.Doc();
Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
const eb = rich(b);

// Both users replace the same word while disconnected. Only the common word is deleted.
ea.commands.insertContentAt({ from: 7, to: 12 }, "Ann");
eb.commands.insertContentAt({ from: 7, to: 12 }, "Bob");
Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
assert.equal(ea.getText(), eb.getText());
assert.match(ea.getText(), /Ann/);
assert.match(ea.getText(), /Bob/);

// A native input can be waiting for MutationObserver when a remote update arrives.
const node = ea.view.dom.querySelector("p")!.firstChild!;
node.textContent += " local";
eb.commands.insertContentAt(1, "remote ");
flushRichInput(ea.view);
Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
await new Promise((resolve) => setTimeout(resolve, 20));
assert.match(ea.getText(), /local/, "remote rendering must not discard a pending native keystroke");
assert.match(ea.getText(), /remote/);
Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
assert.equal(ea.getText(), eb.getText());
ea.destroy(); eb.destroy(); a.destroy(); b.destroy();

const ca = new Y.Doc();
ca.getText("code").insert(0, "same line");
const cb = new Y.Doc();
Y.applyUpdate(cb, Y.encodeStateAsUpdate(ca));
const code = (doc: Y.Doc) => {
  const text = doc.getText("code");
  const awareness = new Awareness(doc);
  const undo = new Y.UndoManager(text);
  const view = new EditorView({ parent: document.body, state: EditorState.create({
    doc: text.toString(), extensions: buildCodeExtensions({ ytext: text, awareness, undoManager: undo, language: [], canEdit: true, isLight: false, indent: "  " }),
  }) });
  return { view, awareness, undo };
};
const va = code(ca), vb = code(cb);
va.view.dispatch({ changes: { from: 5, insert: "Ann " } });
vb.view.dispatch({ changes: { from: 5, insert: "Bob " } });
Y.applyUpdate(ca, Y.encodeStateAsUpdate(cb));
Y.applyUpdate(cb, Y.encodeStateAsUpdate(ca));
assert.equal(va.view.state.doc.toString(), vb.view.state.doc.toString());
assert.match(va.view.state.doc.toString(), /Ann /);
assert.match(va.view.state.doc.toString(), /Bob /);
va.view.contentDOM.querySelector(".cm-line")!.firstChild!.textContent += " local";
vb.view.dispatch({ changes: { from: 0, insert: "remote " } });
flushCodeInput(va.view);
Y.applyUpdate(ca, Y.encodeStateAsUpdate(cb));
assert.match(va.view.state.doc.toString(), /local/);
assert.match(va.view.state.doc.toString(), /remote/);
for (const v of [va, vb]) { v.view.destroy(); v.awareness.destroy(); v.undo.destroy(); }
ca.destroy(); cb.destroy();
const windows = new Y.Doc(), peer = new Y.Doc();
windows.getText("code").insert(0, "first\r\nsecond\r\nthird\r\n");
Y.applyUpdate(peer, Y.encodeStateAsUpdate(windows));
peer.getText("code").insert(8, "concurrent ");
windows.transact(() => normalizeSharedEol(windows.getText("code")));
Y.applyUpdate(peer, Y.encodeStateAsUpdate(windows));
Y.applyUpdate(windows, Y.encodeStateAsUpdate(peer));
assert.equal(windows.getText("code").toString(), "first\nsconcurrent econd\nthird\n");
windows.destroy(); peer.destroy();
console.log("Concurrent rich text and code editors: ALL PASSED");
process.exit(0);
}
main().catch((error) => { console.error(error); process.exit(1); });
