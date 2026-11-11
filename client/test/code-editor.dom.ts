/** CodeMirror behaviour checks: indentation, Tab, CRLF, shared text sync. Run: npm run test:dom */
import "./dom-setup";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { insertNewlineAndIndent, indentMore } from "@codemirror/commands";
import { buildCodeExtensions, detectIndent, normalizeEol } from "../src/lib/code/editorSetup";
import { langFromPath } from "../src/lib/code/files";
import { doc as document, tick } from "./dom-setup";

/* The browser bundler loads one copy of each CodeMirror package; in Node, dynamic import() would load a second (ESM) copy,
   so the test loads the very same language packages with require() instead. */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const LANGS: Record<string, () => Extension> = {
  cpp: () => require("@codemirror/lang-cpp").cpp(),
  python: () => require("@codemirror/lang-python").python(),
  javascript: () => require("@codemirror/lang-javascript").javascript(),
};
const loadLanguage = async (lang: string): Promise<Extension | null> => (LANGS[lang] ? LANGS[lang]() : null);

async function mount(path: string, text: string, opts: { canEdit?: boolean; indent?: string } = {}) {
  const ydoc = new Y.Doc();
  const ytext = ydoc.getText("t");
  ytext.insert(0, text);
  const awareness = new Awareness(ydoc);
  const language = new Compartment();
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: ytext.toString(),
      extensions: buildCodeExtensions({
        ytext, awareness, undoManager: new Y.UndoManager(ytext), language: language.of([]),
        canEdit: opts.canEdit ?? true, isLight: false, indent: opts.indent ?? detectIndent(text),
      }),
    }),
  });
  const ext = await loadLanguage(langFromPath(path));
  if (ext) view.dispatch({ effects: language.reconfigure(ext) });
  return { view, ytext, ydoc };
}
const endOf = (v: EditorView) => v.dispatch({ selection: { anchor: v.state.doc.length } });
const press = (v: EditorView, key: string, extra: KeyboardEventInit = {}) => {
  const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra });
  v.contentDOM.dispatchEvent(ev);
  return ev.defaultPrevented;
};

async function main() {
  // --- detection ---
  assert.equal(detectIndent("a\n    b\n        c\n    d"), "    ");
  assert.equal(detectIndent("a\n  b\n    c\n  d"), "  ");
  assert.equal(detectIndent("a\n\tb\n\t\tc"), "\t");
  assert.equal(detectIndent("no indentation at all"), "    ");
  assert.equal(normalizeEol("a\r\nb\rc\n"), "a\nb\nc\n");

  // --- C: Enter after '{' indents, '}' dedents ---
  let m = await mount("main.c", "int main() {");
  endOf(m.view);
  insertNewlineAndIndent(m.view);
  assert.equal(m.view.state.doc.toString(), "int main() {\n    ", "C: Enter after { indents 4 spaces");
  assert.equal(m.ytext.toString(), m.view.state.doc.toString(), "typing flows into the shared text");
  m.view.dispatch(m.view.state.update({ changes: { from: m.view.state.doc.length, insert: "}" }, userEvent: "input.type", selection: { anchor: m.view.state.doc.length + 1 } }));
  assert.equal(m.view.state.doc.toString(), "int main() {\n}", "C: typing } dedents it");

  // --- Python: Enter after ':' ---
  m = await mount("a.py", "def f(x):");
  endOf(m.view);
  insertNewlineAndIndent(m.view);
  assert.equal(m.view.state.doc.toString(), "def f(x):\n    ", "Python: body is indented");
  m.view.dispatch(m.view.state.update({ changes: { from: m.view.state.doc.length, insert: "return x" } }));
  endOf(m.view);
  insertNewlineAndIndent(m.view);
  assert.ok(m.view.state.doc.toString().endsWith("return x\n    "), "Python: next line keeps the block indentation");

  // --- keeps the previous line's indentation (plain text) ---
  m = await mount("notes.txt", "    indented line");
  endOf(m.view);
  insertNewlineAndIndent(m.view);
  assert.equal(m.view.state.doc.toString(), "    indented line\n    ");

  // --- file that uses 2 spaces / tabs keeps its own style ---
  m = await mount("a.js", "function f() {\n  if (x) {\n    y();\n  }");
  endOf(m.view);
  m.view.dispatch({ selection: { anchor: "function f() {\n  if (x) {".length } });
  insertNewlineAndIndent(m.view);
  assert.ok(m.view.state.doc.toString().includes("if (x) {\n    \n    y();"), "JS (2-space file): new line sits one level deeper");
  m = await mount("t.c", "void f() {\n\tx();\n\ty();\n}");
  m.view.dispatch({ selection: { anchor: "void f() {".length } });
  insertNewlineAndIndent(m.view);
  assert.ok(m.view.state.doc.toString().startsWith("void f() {\n\t\n"), "tab-indented file gets a tab");

  // --- Tab key inserts one indent step, Shift+Tab removes it ---
  m = await mount("x.c", "int a;");
  m.view.dispatch({ selection: { anchor: 0 } });
  indentMore(m.view);
  assert.equal(m.view.state.doc.toString(), "    int a;");
  assert.ok(press(m.view, "Tab", { shiftKey: true }), "Shift+Tab is handled by the editor");
  assert.equal(m.view.state.doc.toString(), "int a;", "Shift+Tab dedents");
  assert.ok(press(m.view, "Tab"), "Tab is handled by the editor (does not move focus away)");
  assert.equal(m.view.state.doc.toString(), "    int a;");

  // --- Enter key itself (not just the command) ---
  m = await mount("k.c", "if (x) {");
  endOf(m.view);
  assert.ok(press(m.view, "Enter"), "Enter is handled");
  assert.equal(m.view.state.doc.toString(), "if (x) {\n    ");

  // --- brackets auto-close ---
  m = await mount("b.c", "");
  const typeChar = (v: EditorView, ch: string) => {
    const { from, to } = v.state.selection.main;
    const handled = v.state.facet(EditorView.inputHandler).some((h) => h(v, from, to, ch, () => v.state.update({ changes: { from, to, insert: ch } })));
    if (!handled) v.dispatch(v.state.update({ changes: { from, to, insert: ch }, selection: { anchor: from + ch.length }, userEvent: "input.type" }));
  };
  typeChar(m.view, "(");
  assert.equal(m.view.state.doc.toString(), "()", "auto-closes brackets");
  typeChar(m.view, ")");
  assert.equal(m.view.state.doc.toString(), "()", "typing the closing bracket steps over it");

  // --- shared text <-> editor stay identical (both directions, with remote edits) ---
  m = await mount("s.c", "hello");
  m.ytext.insert(5, " world"); // a friend types
  assert.equal(m.view.state.doc.toString(), "hello world");
  m.view.dispatch({ changes: { from: 0, insert: ">> " } }); // I type
  assert.equal(m.ytext.toString(), ">> hello world");

  // --- viewers can't type ---
  m = await mount("v.c", "locked", { canEdit: false });
  endOf(m.view);
  assert.equal(insertNewlineAndIndent(m.view), false, "editing commands refuse in read-only mode");
  assert.equal(indentMore(m.view), false);
  assert.equal(m.ytext.toString(), "locked");
  assert.equal(m.view.contentDOM.getAttribute("contenteditable"), "false");

  await tick(5);
  console.log("code editor (indentation, Tab, CRLF, sync, read-only): ALL PASSED");
  process.exit(0);
}
main().catch((e) => {
  console.error("FAILED:", e);
  process.exit(1);
});
