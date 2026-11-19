import "./dom-setup";
import assert from "node:assert/strict";
import React from "react";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as sync from "y-protocols/sync";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Collaboration from "@tiptap/extension-collaboration";
import type { EditorView } from "@codemirror/view";
import { SyncProvider } from "../src/lib/sync/SyncProvider";
import { RichEditor } from "../src/components/workspace/RichEditor";
import { CodeEditor } from "../src/components/workspace/CodeEditor";
import { act, mount, settle, win } from "./ui";

class Socket {
  readyState = 0;
  binaryType = "";
  onopen: (() => void) | null = null;
  onclose = null;
  onmessage: ((e: { data: Uint8Array }) => void) | null = null;
  onerror = null;
  send() {}
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  update(doc: Y.Doc) {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, 0); sync.writeUpdate(enc, Y.encodeStateAsUpdate(doc));
    this.onmessage?.({ data: encoding.toUint8Array(enc) });
  }
}

async function main() {
  for (const kind of ["rich", "code"] as const) {
    const a = new Y.Doc(), b = new Y.Doc(), socket = new Socket();
    const provider = new SyncProvider(a, { getUrl: () => "ws://test", createSocket: () => socket as unknown as WebSocket });
    let rich: Editor | null = null, code: EditorView | null = null;
    if (kind === "rich") {
      const seed = new Editor({ extensions: [StarterKit.configure({ undoRedo: false }), Collaboration.configure({ document: a })] });
      seed.commands.insertContent("start end"); seed.destroy();
    } else a.getText("code").insert(0, "start end");
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const m = await mount(kind === "rich"
      ? <RichEditor ydoc={a} provider={provider} user={{ id: "a", name: "Ann", color: "#B86B3C" }} canEdit isLight={false}
          onContent={() => {}} onEditor={(editor) => { rich = editor; }} markEditing={() => {}} docId="test" toast={() => {}} />
      : <CodeEditor ytext={a.getText("code")} awareness={provider.awareness} provider={provider} path="notes.txt" canEdit isLight={false}
          onView={(view) => { code = view; }} />);
    provider.connect(); await settle(30); socket.open();
    const richEditor = () => { assert.ok(rich); return rich; };
    const richView = () => richEditor().view;
    const codeView = () => { assert.ok(code); return code; };
    const dom = kind === "rich" ? richView().dom : codeView().contentDOM;
    await act(async () => {
      if (kind === "rich") richEditor().chain().focus().setTextSelection(7).run();
      else { codeView().focus(); codeView().dispatch({ selection: { anchor: 6 } }); }
      dom.dispatchEvent(new win.CompositionEvent("compositionstart", { bubbles: true }));
    });
    const node = dom.querySelector(kind === "rich" ? "p" : ".cm-line")!.firstChild!;
    const replaceNative = (text: string) => {
      node.textContent = `start ${text}end`;
      win.getSelection()!.collapse(node, 6 + text.length);
    };
    // The IME has an unfinished syllable when a collaborator inserts in its range.
    replaceNative("न");
    if (kind === "rich") {
      const paragraph = b.getXmlFragment("default").get(0) as Y.XmlElement;
      const text = paragraph.get(0);
      assert.ok(text instanceof Y.XmlText);
      text.insert(6, "peer");
    } else b.getText("code").insert(6, "peer");
    await act(async () => { socket.update(b); });
    assert.equal(node.textContent, "start नend", `${kind}: remote editing must not touch the native composition buffer`);
    assert.doesNotMatch(dom.textContent!, /peer/, `${kind}: remote rendering waits until compositionend`);
    replaceNative("नमस्ते");
    await act(async () => {
      dom.dispatchEvent(new win.CompositionEvent("compositionend", { bubbles: true }));
      dom.dispatchEvent(new win.InputEvent("input", { bubbles: true, inputType: "insertCompositionText", data: "नमस्ते" }));
    });
    await settle(30);
    const result = kind === "rich" ? richEditor().getText() : codeView().state.doc.toString();
    assert.match(result, /नमस्ते/, `${kind}: keep the completed word`);
    assert.match(result, /peer/, `${kind}: merge the collaborator's insert`);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const peer = kind === "rich" ? (b.getXmlFragment("default").get(0) as Y.XmlElement).toArray().map((child) => child.toString()).join("") : b.getText("code").toString();
    assert.equal(result, peer, `${kind}: both replicas converge after composition`);
    await m.unmount(); provider.destroy(); a.destroy(); b.destroy();
  }
  console.log("Rich text and code IME compositions preserve local words and remote edits: ALL PASSED");
  process.exit(0);
}
main().catch((error) => { console.error(error); process.exit(1); });
