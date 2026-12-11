import { Editor, Extension } from "@tiptap/core";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type DirectEditorProps } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import { flushRichInput, protectComposition } from "../../../src/lib/sync/pendingInput";
import type { SyncProvider } from "../../../src/lib/sync/SyncProvider";
import { safeLink, type Cursor, type TypedStream } from "./typed-stream";
import { planTransactions, project, toPM, toStream } from "./transactions";

function acceptedPaste(event: ClipboardEvent) {
  const data = event.clipboardData;
  if (!data || data.files.length) return false;
  const html = data.getData("text/html");
  if (!html) return true;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  return [...parsed.body.querySelectorAll("*")].every(node => {
    const tag = node.tagName;
    if (!["P", "BR", "B", "STRONG", "I", "EM", "A", "DIV", "SPAN"].includes(tag)) return false;
    if (tag === "A" && !safeLink(node.getAttribute("href") ?? "")) return false;
    return [...node.attributes].every(({ name, value }) => {
      if (name === "data-pm-slice") return /^\d{1,2} \d{1,2} \[\]$/.test(value);
      if (tag !== "A") return false;
      if (name === "href") return true;
      if (name === "target") return value === "_blank";
      return name === "rel" && value.split(/\s+/).every(token => ["noopener", "noreferrer", "nofollow"].includes(token));
    });
  });
}

export function bindEditor(element: HTMLElement, model: TypedStream, provider: SyncProvider, report: (text: string) => void) {
  let cursor: Cursor | undefined;
  let committing = false;
  let composition: number | undefined;
  const localMs: number[] = [], projectionMs: number[] = [];
  const sample = (values: number[], start: number) => { if (values.length < 2048) values.push(performance.now() - start); };
  const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
  const reject = (reason: string) => report("Edit rejected: " + reason);

  function announce() {
    if (cursor) provider.awareness.setLocalStateField("cursor", cursor);
  }

  function renderPeers() {
    if (editor.view.composing) return;
    const doc = editor.state.doc, decorations: Decoration[] = [];
    for (const [id, state] of provider.awareness.getStates()) {
      if (id === model.doc.clientID || !state.cursor?.anchor || !state.cursor?.head) continue;
      const resolved = model.resolve(state.cursor);
      if (!resolved) continue;
      const anchor = toPM(doc, resolved.anchor), head = toPM(doc, resolved.head);
      const start = Math.min(anchor, head), end = Math.max(anchor, head);
      if (start !== end) {
        decorations.push(Decoration.inline(start, end, { class: "sc03-peer-selection" }));
      }
      decorations.push(Decoration.widget(head, () => {
        const caret = document.createElement("span");
        caret.className = "sc03-peer-caret";
        caret.dataset.peer = String(state.user?.name ?? "Peer");
        caret.dataset.anchor = String(anchor);
        caret.dataset.head = String(head);
        return caret;
      }, { side: head < anchor ? -1 : 1 }));
    }
    const set = DecorationSet.create(doc, decorations);
    editor.view.setProps({ decorations: state => state.doc === doc ? set : DecorationSet.empty });
  }

  function render() {
    const start = performance.now();
    const previous = editor.state;
    const doc = editor.schema.nodeFromJSON(project(model.state));
    const resolved = cursor && model.resolve(cursor);
    if (!previous.doc.eq(doc)) {
      const tr = previous.tr.replaceWith(0, previous.doc.content.size, doc.content);
      if (resolved) tr.setSelection(TextSelection.create(tr.doc, toPM(tr.doc, resolved.anchor), toPM(tr.doc, resolved.head)));
      // Apply projection directly. No local dispatch, history, or CRDT write.
      editor.view.updateState(previous.apply(tr));
    } else if (resolved) {
      const anchor = toPM(doc, resolved.anchor), head = toPM(doc, resolved.head);
      if (previous.selection.anchor !== anchor || previous.selection.head !== head) {
        const tr = previous.tr.setSelection(TextSelection.create(previous.doc, anchor, head));
        editor.view.updateState(previous.apply(tr));
      }
    }
    changedPeers();
    sample(projectionMs, start);
  }

  function undo(redo: boolean) {
    composition = undefined;
    committing = true;
    try {
      if (redo) model.redo();
      else model.undo();
    } finally { committing = false; }
    render();
    announce();
    return true;
  }

  function dispatch(tr: Transaction) {
    const start = performance.now();
    const previous = editor.state;
    try {
      const applied = previous.applyTransaction(tr);
      if (!applied.transactions.length) {
        if (tr.docChanged) reject("ProseMirror did not accept the transaction");
        return;
      }
      const next = applied.state;
      const anchor = toStream(next.doc, next.selection.anchor), head = toStream(next.doc, next.selection.head);
      const edited = applied.transactions.some(transaction => transaction.docChanged);
      if (edited) {
        const ops = planTransactions(model.state, applied.transactions);
        const current = tr.getMeta("composition");
        const group = typeof current === "number" ? current : undefined;
        committing = true;
        try { model.apply(ops, group !== undefined && group === composition); }
        finally { committing = false; }
        composition = group;
      }
      if (edited || tr.selectionSet || !cursor) cursor = model.selection(anchor, head);
      editor.view.updateState(next);
      if (edited) {
        report("");
        render();
      }
      announce();
      if (edited) sample(localMs, start);
    } catch (error) {
      reject(errorText(error));
      // A rejected native DOM edit must re-render from the last accepted state.
      editor.view.updateState(previous);
    }
  }

  const shortcuts = Extension.create({
    name: "sc03Undo",
    addKeyboardShortcuts() {
      return { "Mod-z": () => undo(false), "Mod-y": () => undo(true), "Mod-Shift-z": () => undo(true) };
    },
  });
  const editorProps: Omit<DirectEditorProps, "state"> = {
    dispatchTransaction: dispatch,
    handlePaste: (_view, event) => {
      if (acceptedPaste(event)) return false;
      reject("The clipboard contains unsupported nodes, styling, links, or files");
      return true;
    },
    handleDrop: () => { reject("Drag and drop is outside the experimental format"); return true; },
  };
  const editor = new Editor({
    element,
    content: project(model.state),
    injectCSS: false,
    enableInputRules: false,
    enablePasteRules: false,
    extensions: [
      StarterKit.configure({
        blockquote: false, bulletList: false, code: false, codeBlock: false, heading: false,
        horizontalRule: false, listItem: false, listKeymap: false, orderedList: false, strike: false,
        underline: false, undoRedo: false, dropcursor: false, gapcursor: false,
        hardBreak: { keepMarks: false },
        link: { openOnClick: false, autolink: false, linkOnPaste: false, isAllowedUri: safeLink },
      }),
      shortcuts,
    ],
    editorProps,
  });
  // Expose the usual TipTap handle in the same place as the existing browser harness.
  (editor.view.dom as HTMLElement & { editor: Editor }).editor = editor;
  const flush = () => { if (!editor.isDestroyed) flushRichInput(editor.view); };
  const unbind = provider.onBeforeRemoteUpdate(flush);
  const unprotect = protectComposition(provider, editor.view.dom, flush);
  const changed = (tr: { changed: Map<unknown, unknown> }) => {
    if (committing || !tr.changed.size) return;
    try { render(); }
    catch (error) {
      reject("Unsupported shared state: " + errorText(error));
      editor.setEditable(false);
    }
  };
  const changedPeers = () => {
    try { renderPeers(); }
    catch { report("An unsupported remote cursor could not be projected"); }
  };
  model.doc.on("afterTransaction", changed);
  provider.awareness.on("change", changedPeers);
  return {
    editor, undo, localMs, projectionMs,
    destroy() {
      provider.awareness.off("change", changedPeers);
      model.doc.off("afterTransaction", changed);
      unbind();
      unprotect();
      editor.destroy();
    },
  };
}
