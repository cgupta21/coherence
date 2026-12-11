import { Editor, Extension } from "@tiptap/core";
import { NodeSelection, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type DirectEditorProps } from "@tiptap/pm/view";
import { dropPoint } from "@tiptap/pm/transform";
import StarterKit from "@tiptap/starter-kit";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import TextAlign from "@tiptap/extension-text-align";
import { parseCssFontSize } from "../../../src/lib/fontSize";
import { FontSize } from "../../../src/lib/richFontSize";
import { mediaExtensions } from "../../../src/lib/richMedia";
import { flushRichInput, protectComposition } from "../../../src/lib/sync/pendingInput";
import type { SyncProvider } from "../../../src/lib/sync/SyncProvider";
import type { MovePlacement } from "./placements";
import type { BlockId } from "./rich-body";
import type { Submission } from "./authority";
import { type RichBodyDoc, type RichPlan, type StreamSelection } from "./crdt-model";
import { planRichTransactions, projectRichDoc, toPMPosition, toSingleFlowAnchor, type ProjectedDoc } from "./transactions";

const ALLOWED_TAGS = new Set([
  "P", "BR", "B", "STRONG", "I", "EM", "S", "STRIKE", "DEL", "U", "CODE",
  "SPAN", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "DIV", "BLOCKQUOTE", "PRE", "HR",
]);

export function acceptedRichPaste(event: ClipboardEvent) {
  const data = event.clipboardData;
  if (!data || data.files.length) return false;
  const html = data.getData("text/html");
  if (!html) return true;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  return [...parsed.body.querySelectorAll("*")].every(node => {
    const tag = node.tagName;
    if (!ALLOWED_TAGS.has(tag)) return false;
    return [...node.attributes].every(({ name, value }) => {
      if (name === "data-pm-slice") return /^\d{1,2} \d{1,2} \[\]$/.test(value);
      if (tag === "SPAN" && name === "style") {
        return parseCssFontSize((node as HTMLElement).style.fontSize) !== null && node.getAttribute("style")?.split(";").filter(Boolean).length === 1;
      }
      if (tag === "LI" && (name === "data-type" || name === "data-checked")) {
        return name === "data-type" ? value === "taskItem" : value === "true" || value === "false";
      }
      if (tag === "UL" && name === "data-type") return value === "taskList";
      return false;
    });
  });
}

export function experimentalRichExtensions(shortcuts: Extension) {
  return [
    StarterKit.configure({
      undoRedo: false,
      link: false,
      dropcursor: false,
      gapcursor: false,
      listKeymap: false,
      hardBreak: { keepMarks: false },
    }),
    FontSize,
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    TaskList,
    TaskItem.configure({ nested: true }),
    ...mediaExtensions,
    shortcuts,
  ];
}

export function bindRichEditor(
  element: HTMLElement,
  model: RichBodyDoc,
  provider: SyncProvider,
  report: (text: string) => void,
  submit?: (command: Submission["command"], draft?: RichPlan, selection?: { anchor: number; head: number }) => void,
) {
  let cursor: StreamSelection | undefined;
  let selectedBlock: BlockId | undefined;
  let draggedBlock: BlockId | undefined;
  let committing = false;
  let composition: number | undefined;
  let awaitingProjection = false;
  const localMs: number[] = [];
  const projectionMs: number[] = [];
  let cachedProjection: ProjectedDoc = projectRichDoc(model);
  const sample = (values: number[], start: number) => { if (values.length < 2048) values.push(performance.now() - start); };
  const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
  const reject = (reason: string) => report("Edit rejected: " + reason);

  function announce() {
    if (cursor || provider.awareness.getLocalState()?.cursor) {
      provider.awareness.setLocalStateField("cursor", cursor ?? null);
    }
  }

  function renderPeers(proj: ProjectedDoc) {
    if (editor.view.composing) return;
    const doc = editor.state.doc;
    const decorations: Decoration[] = [];
    for (const [id, state] of provider.awareness.getStates()) {
      if (id === model.doc.clientID || !state.cursor?.anchor || !state.cursor?.head) continue;
      const resolved = model.resolveSelection(state.cursor);
      if (!resolved) continue;
      const anchor = toPMPosition(proj, resolved.anchor.flowId, resolved.anchor.offset);
      const head = toPMPosition(proj, resolved.head.flowId, resolved.head.offset);
      if (anchor === null || head === null) continue;
      const start = Math.min(anchor, head);
      const end = Math.max(anchor, head);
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
    editor.view.setProps({ decorations: s => (s.doc === doc ? set : DecorationSet.empty) });
  }

  function render() {
    const start = performance.now();
    const previous = editor.state;
    const proj = projectRichDoc(model, editor.schema);
    cachedProjection = proj;
    const selected = selectedBlock && proj.blockById.get(selectedBlock);
    if (!selected) selectedBlock = undefined;
    const resolved = !selected && cursor && model.resolveSelection(cursor);

    if (!previous.doc.eq(proj.doc)) {
      const tr = previous.tr.replaceWith(0, previous.doc.content.size, proj.doc.content);
      if (selected && NodeSelection.isSelectable(tr.doc.nodeAt(selected.pmPos)!)) {
        tr.setSelection(NodeSelection.create(tr.doc, selected.pmPos));
      } else if (resolved) {
        const a = toPMPosition(proj, resolved.anchor.flowId, resolved.anchor.offset);
        const h = toPMPosition(proj, resolved.head.flowId, resolved.head.offset);
        if (a !== null && h !== null) {
          tr.setSelection(TextSelection.create(tr.doc, a, h));
        }
      }
      editor.view.updateState(previous.apply(tr));
    } else if (resolved) {
      const a = toPMPosition(proj, resolved.anchor.flowId, resolved.anchor.offset);
      const h = toPMPosition(proj, resolved.head.flowId, resolved.head.offset);
      if (a !== null && h !== null && (previous.selection.anchor !== a || previous.selection.head !== h)) {
        const tr = previous.tr.setSelection(TextSelection.create(previous.doc, a, h));
        editor.view.updateState(previous.apply(tr));
      }
    }
    changedPeers();
    sample(projectionMs, start);
  }

  function undo(redo: boolean) {
    if (submit) {
      submit({ kind: redo ? "redo" : "undo" });
      return true;
    }
    composition = undefined;
    committing = true;
    try {
      if (redo) model.redo();
      else model.undo();
    } catch (error) {
      reject(errorText(error));
      return true;
    } finally { committing = false; }
    render();
    announce();
    return true;
  }

  function moveSlot(move: MovePlacement) {
    if (submit) {
      submit({ kind: "move", move });
      return;
    }
    composition = undefined;
    committing = true;
    try {
      model.moveSlot(move);
      report("");
    } finally { committing = false; }
    render();
    announce();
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
      const edited = applied.transactions.some(t => t.docChanged);
      if (edited) {
        const ops = planRichTransactions(model, applied.transactions);
        if (submit) {
          const steps = applied.transactions.flatMap(transaction => transaction.steps.map(step => step.toJSON()));
          submit({ kind: "steps", steps }, ops, { anchor: next.selection.anchor, head: next.selection.head });
          return;
        }
        const current = tr.getMeta("composition");
        const group = typeof current === "number" ? current : undefined;
        committing = true;
        try { model.apply(ops, group !== undefined && group === composition); }
        finally { committing = false; }
        composition = group;
        cachedProjection = projectRichDoc(model, editor.schema);
      }

      if ((edited || tr.selectionSet || !cursor) && !cachedProjection.emptyDisplay) {
        selectedBlock = next.selection instanceof NodeSelection
          ? cachedProjection.blocks.find(block => block.pmPos === next.selection.from)?.id
          : undefined;
        if (selectedBlock) cursor = undefined;
        else try {
          const anchor = toSingleFlowAnchor(cachedProjection, next.selection.anchor);
          const head = toSingleFlowAnchor(cachedProjection, next.selection.head);
          cursor = model.selection(anchor, head, next.selection.anchor > next.selection.head);
        } catch {
          cursor = undefined;
        }
      }

      editor.view.updateState(next);
      if (edited) {
        report("");
        render();
      }
      announce();
      if (edited) sample(localMs, start);
    } catch (error) {
      reject(errorText(error));
      editor.view.updateState(previous);
    }
  }

  const shortcuts = Extension.create({
    name: "sc04bShortcuts",
    addKeyboardShortcuts() {
      return {
        "Mod-z": () => undo(false),
        "Mod-y": () => undo(true),
        "Mod-Shift-z": () => undo(true),
        Tab: () => this.editor.commands.sinkListItem("listItem") || this.editor.commands.sinkListItem("taskItem"),
        "Shift-Tab": () => this.editor.commands.liftListItem("listItem") || this.editor.commands.liftListItem("taskItem"),
      };
    },
  });

  const editorProps: Omit<DirectEditorProps, "state"> = {
    dispatchTransaction: dispatch,
    handleDOMEvents: {
      dragstart: (_view, event) => {
        const target = event.target;
        draggedBlock = target instanceof Element && target.closest(".coh-media-move-handle")
          ? selectedBlock : undefined;
        return false;
      },
      dragend: () => { draggedBlock = undefined; return false; },
    },
    handlePaste: (_view, event) => {
      if (acceptedRichPaste(event)) return false;
      reject("The clipboard contains unsupported nodes, styling, links, or files");
      return true;
    },
    handleDrop: (view, event, slice, moved) => {
      const source = draggedBlock && cachedProjection.blockById.get(draggedBlock);
      draggedBlock = undefined;
      const node = source ? view.state.doc.nodeAt(source.pmPos) : null;
      const pointer = view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (!moved || !source || !pointer || !node || !["image", "video", "audio", "attachment"].includes(node.type.name) ||
          slice.openStart || slice.openEnd || slice.content.childCount !== 1 || !node.eq(slice.content.firstChild!)) {
        reject("Only a local media move from its drag handle is supported");
        return true;
      }
      const target = dropPoint(view.state.doc, pointer.pos, slice);
      if (target === null) {
        reject("Media can only move to a gap between whole placements");
        return true;
      }
      if (target >= source.pmPos && target <= source.pmEnd) return true;
      try {
        const tr = view.state.tr.delete(source.pmPos, source.pmEnd);
        const insert = tr.mapping.map(target);
        tr.insert(insert, node).setSelection(NodeSelection.create(tr.doc, insert));
        view.dispatch(tr);
      } catch (error) {
        reject(errorText(error));
      }
      return true;
    },
  };

  const editor = new Editor({
    element,
    content: cachedProjection.doc.toJSON(),
    injectCSS: false,
    enableInputRules: false,
    enablePasteRules: false,
    extensions: experimentalRichExtensions(shortcuts),
    editorProps,
  });

  (editor.view.dom as HTMLElement & { editor: Editor }).editor = editor;
  const flush = () => { if (!editor.isDestroyed) flushRichInput(editor.view); };
  const unbind = provider.onBeforeRemoteUpdate(flush);
  const unprotect = protectComposition(provider, editor.view.dom, flush);

  const changed = (tr: { changed: Map<unknown, unknown> }) => {
    if (committing || !tr.changed.size) return;
    try {
      render();
      if (awaitingProjection) {
        awaitingProjection = false;
        editor.setEditable(true);
        report("");
      }
    }
    catch (error) {
      awaitingProjection = true;
      reject("Unsupported shared state: " + errorText(error));
      editor.setEditable(false);
    }
  };
  const changedPeers = () => {
    try { renderPeers(cachedProjection); }
    catch { report("An unsupported remote cursor could not be projected"); }
  };

  model.doc.on("afterTransaction", changed);
  provider.awareness.on("change", changedPeers);

  return {
    editor,
    undo,
    moveSlot,
    localMs,
    projectionMs,
    getCanonical: () => model.state.body,
    destroy() {
      provider.awareness.off("change", changedPeers);
      model.doc.off("afterTransaction", changed);
      unbind();
      unprotect();
      editor.destroy();
    },
  };
}
