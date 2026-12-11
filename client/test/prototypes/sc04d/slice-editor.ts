import { Editor, Extension } from "@tiptap/core";
import { Fragment, Slice, type Node as EditorNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, Selection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { dropPoint, ReplaceStep, Transform, type Step } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type DirectEditorProps } from "@tiptap/pm/view";
import type { Transaction as YTransaction } from "yjs";
import type { Submission } from "../sc04/authority";
import { acceptedRichPaste, experimentalRichExtensions } from "../sc04/editor";
import type { AnchoredSlices, Point } from "./anchored-slices";
import { flushRichInput } from "../../../src/lib/sync/pendingInput";

export type SelectionPositions = { anchor: number; head: number; node?: true };
export type AnchoredSelection = { anchor: Point; head: Point };
export type LiveParticipant = {
  id: string;
  user: { id?: string; name: string; color: string; avatar?: string | null };
  selection: AnchoredSelection | null;
  away: boolean;
  typing: boolean;
};
const mediaTypes = new Set(["image", "video", "audio", "attachment"]);

function inlineReplacement(step: Step | undefined): step is ReplaceStep {
  return step instanceof ReplaceStep && !step.slice.openStart && !step.slice.openEnd &&
    step.slice.content.content.every(node => node.isInline) && !step.toJSON().structure;
}

function appendCompositionStep(steps: Step[], current: Step) {
  const previous = steps.at(-1);
  // Rewrite only the provisional inline text inserted by the previous step.
  // The range in the original document is retained even with repeated text.
  if (inlineReplacement(previous) && inlineReplacement(current) &&
      current.from >= previous.from && current.to <= previous.from + previous.slice.size) {
    const provisional = previous.slice.content;
    const content = provisional.cut(0, current.from - previous.from)
      .append(current.slice.content).append(provisional.cut(current.to - previous.from));
    steps[steps.length - 1] = new ReplaceStep(previous.from, previous.to, new Slice(content, 0, 0));
  } else steps.push(current);
}

/** WebKit can serialize the surviving right-hand text as part of a fitted
 * replacement. Reproduce the DOM result from the original selection so the
 * binding transfers the old source items instead of reinserting that suffix. */
export function normalizeFittedInput(state: EditorState, next: EditorNode, steps: Step[]) {
  const [native] = steps;
  const selection = state.selection;
  if (steps.length !== 1 || !(native instanceof ReplaceStep) || !(selection instanceof TextSelection) ||
      native.from !== selection.from || native.to <= selection.to ||
      native.slice.openStart !== 1 || native.slice.openEnd !== 0) return steps;
  const { $from, $to } = selection;
  if ($from.sameParent($to) || !$from.parent.isTextblock || !$to.parent.isTextblock) return steps;
  const retained = next.nodeAt($from.before());
  if (!retained?.sameMarkup($from.parent)) return steps;
  const prefix = $from.parent.content.cut(0, $from.parentOffset);
  const suffix = $to.parent.content.cut($to.parentOffset);
  const insertedEnd = retained.content.size - suffix.size;
  if (insertedEnd < prefix.size || !retained.content.cut(0, prefix.size).eq(prefix) ||
      !retained.content.cut(insertedEnd).eq(suffix)) return steps;
  const normalized = new Transform(state.doc).replaceWith(selection.from, selection.to, retained.content.cut(prefix.size, insertedEnd));
  return normalized.doc.eq(next) ? normalized.steps : steps;
}

export function bindSliceEditor(
  element: HTMLElement,
  model: AnchoredSlices,
  report: (message: string) => void,
  submit: (command: Submission["command"], selection?: SelectionPositions) => void,
  awareness?: { selection(value: AnchoredSelection | null): void; participants(): Iterable<LiveParticipant> },
  workspace?: { upload(files: File[]): void; changed(): void; composition?(active: boolean): void },
) {
  type Saved = { anchor: Point; head: Point } | { block: string } | null;
  let selection: Saved = null;
  let refreshAfterComposition = false;
  let composition: { document: EditorNode; steps: Step[] } | undefined;
  let renderingPaused = false;
  let pressedHandle: { id: string; dom: Node } | undefined;
  let dragId: string | undefined;
  let lastSelection = "";
  let rendered: { model: AnchoredSlices; source: EditorNode; editor: EditorNode } | undefined;
  const notifySelection = (selected: AnchoredSelection | null) => {
    if (!awareness) return;
    const key = JSON.stringify(selected);
    if (lastSelection !== key) {
      lastSelection = key;
      awareness.selection(selected);
    }
  };
  const keepSelection = (value: Selection) => {
    if (value instanceof NodeSelection) {
      const span = model.index().spans.find(item => item.from === value.anchor);
      if (span) { selection = { block: span.id }; notifySelection(null); return; }
    }
    const direction = Math.sign(value.head - value.anchor);
    const anchor = model.pointAt(value.anchor, direction || 1);
    const head = model.pointAt(value.head, -direction || 1);
    selection = anchor && head ? { anchor, head } : null;
    notifySelection(selection);
  };
  const render = (desired?: SelectionPositions) => {
    const view = editor.view;
    if (view.composing || composition) { refreshAfterComposition = true; return; }
    const previous = view.state;
    const source = model.document;
    if (!desired && rendered?.model === model && rendered.source === source && rendered.editor === previous.doc) return;
    const next = editor.schema.nodeFromJSON(source.toJSON());
    const tr = previous.tr;
    if (!previous.doc.eq(next)) tr.replaceWith(0, previous.doc.content.size, next.content);
    if (desired && desired.anchor <= tr.doc.content.size && desired.head <= tr.doc.content.size) {
      tr.setSelection(desired.node ? NodeSelection.create(tr.doc, desired.anchor) :
        TextSelection.between(tr.doc.resolve(desired.anchor), tr.doc.resolve(desired.head)));
    } else if (selection && "block" in selection) {
      const span = model.index().byId.get(selection.block);
      if (span) tr.setSelection(NodeSelection.create(tr.doc, span.from));
      else tr.setSelection(Selection.near(tr.doc.resolve(Math.min(previous.selection.anchor, tr.doc.content.size))));
    } else if (selection) {
      const anchor = model.editorPosition(selection.anchor);
      const head = model.editorPosition(selection.head);
      if (anchor !== null && head !== null) tr.setSelection(TextSelection.between(tr.doc.resolve(anchor), tr.doc.resolve(head)));
      else tr.setSelection(Selection.near(tr.doc.resolve(Math.min(previous.selection.anchor, tr.doc.content.size))));
    }
    if (tr.docChanged || !tr.selection.eq(previous.selection)) {
      view.updateState(previous.apply(tr));
      editor.emit("transaction", { editor, transaction: tr, appendedTransactions: [] });
      if (tr.docChanged) workspace?.changed();
    }
    rendered = { model, source, editor: view.state.doc };
    keepSelection(view.state.selection);
  };
  const dispatch = (tr: Transaction) => {
    const view = editor.view;
    const result = view.state.applyTransaction(tr);
    const steps = result.transactions.flatMap((transaction, index) => index === 0
      ? normalizeFittedInput(view.state, transaction.doc, transaction.steps)
      : transaction.steps);
    if (composition) {
      for (const step of steps) appendCompositionStep(composition.steps, step);
      view.updateState(result.state);
      return;
    }
    if (steps.length) {
      const { anchor, head } = result.state.selection;
      submit({ kind: "steps", steps: steps.map(step => step.toJSON()) }, { anchor, head,
        ...(result.state.selection instanceof NodeSelection ? { node: true } : {}) });
      return;
    }
    view.updateState(result.state);
    editor.emit("transaction", { editor, transaction: tr, appendedTransactions: result.transactions.slice(1) });
    keepSelection(result.state.selection);
  };
  const finishComposition = () => queueMicrotask(() => {
    if (editor.isDestroyed || editor.view.composing) return;
    const view = editor.view;
    const staged = composition;
    if (staged) {
      flushRichInput(view);
      composition = undefined;
      try {
        const { anchor, head } = view.state.selection;
        if (staged.steps.length && !view.state.doc.eq(staged.document)) {
          submit({ kind: "steps", steps: staged.steps.map(step => step.toJSON()) }, { anchor, head });
        }
      } finally { workspace?.composition?.(false); }
    }
    if (refreshAfterComposition || staged) { refreshAfterComposition = false; render(); }
    if (staged) view.updateState(view.state.apply(view.state.tr.setMeta("remote-awareness", true)));
  });
  const history = (redo: boolean) => {
    submit({ kind: redo ? "redo" : "undo" });
    return true;
  };
  const shortcuts = Extension.create({
    name: "anchoredSliceShortcuts",
    addKeyboardShortcuts() {
      return {
        "Mod-z": () => history(false),
        "Mod-y": () => history(true),
        "Mod-Shift-z": () => history(true),
        Tab: () => this.editor.commands.sinkListItem("listItem") || this.editor.commands.sinkListItem("taskItem"),
        "Shift-Tab": () => this.editor.commands.liftListItem("listItem") || this.editor.commands.liftListItem("taskItem"),
      };
    },
    addProseMirrorPlugins() {
      if (!awareness) return [];
      return [new Plugin({ props: {
        decorations(state) {
          const items: Decoration[] = [];
          for (const peer of awareness.participants()) {
            if (!peer.selection || peer.away) continue;
            let anchor: number | null, head: number | null;
            try {
              anchor = model.editorPosition(peer.selection.anchor);
              head = model.editorPosition(peer.selection.head);
            } catch { continue; }
            if (anchor === null || head === null || anchor > state.doc.content.size || head > state.doc.content.size) continue;
            const color = /^#[0-9a-fA-F]{6}$/.test(peer.user.color) ? peer.user.color : "#536d8c";
            if (anchor !== head) items.push(Decoration.inline(Math.min(anchor, head), Math.max(anchor, head), {
              class: "coh-remote-selection", style: "background-color:" + color + "44",
            }));
            items.push(Decoration.widget(head, () => {
              const caret = document.createElement("span");
              caret.className = "coh-remote-caret";
              caret.style.borderLeft = "2px solid " + color;
              caret.setAttribute("data-direction", anchor! > head! ? "backward" : "forward");
              caret.setAttribute("aria-hidden", "true");
              const label = document.createElement("span");
              label.textContent = peer.user.name;
              caret.append(label);
              return caret;
            }, { key: peer.id + ":" + anchor + ":" + head + ":" + peer.user.name, side: 1 }));
          }
          return DecorationSet.create(state.doc, items);
        },
      } })];
    },
  });
  const editorProps: Omit<DirectEditorProps, "state"> = {
      dispatchTransaction: dispatch,
      ...(workspace ? { attributes: { class: "coh-prose", spellcheck: "true", "aria-label": "Document content" } } : {}),
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (workspace && files.length) {
          if (editor.isEditable) workspace.upload(files);
          return true;
        }
        if (acceptedRichPaste(event)) return false;
        report("The clipboard contains unsupported nodes, styling, links, or files");
        return true;
      },
      handleDOMEvents: {
        beforeinput: (view, event) => {
          if (!workspace || !view.editable || view.composing || composition ||
              !(event instanceof InputEvent) || !event.isTrusted || !event.cancelable ||
              event.isComposing || event.inputType !== "insertText" || !event.data || /[\r\n]/.test(event.data)) return false;
          const { selection } = view.state;
          if (!(selection instanceof TextSelection) || selection.empty) return false;
          const { $from, $to } = selection;
          if (!$from.parent.isTextblock || !$to.parent.isTextblock || $from.start(-1) === $to.start(-1)) return false;
          const ranges = event.getTargetRanges?.();
          if (ranges?.length !== 1) return false;
          const [range] = ranges;
          try {
            if (view.posAtDOM(range.startContainer, range.startOffset, 1) !== selection.from ||
                view.posAtDOM(range.endContainer, range.endOffset, -1) !== selection.to) return false;
          } catch { return false; }
          // WebKit can restyle the untouched suffix when its native edit joins containers.
          // Use the confirmed selection and let the anchored planner retain the surviving source.
          event.preventDefault();
          view.dispatch(view.state.tr.insertText(event.data).scrollIntoView());
          return true;
        },
        compositionstart: view => {
          if (workspace?.composition && !composition && view.editable) {
            flushRichInput(view);
            composition = { document: view.state.doc, steps: [] };
            workspace.composition(true);
          }
          return false;
        },
        compositionend: () => { finishComposition(); return false; },
      },
      handleDrop: (view, event) => {
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (workspace && files.length) {
          if (view.editable) workspace.upload(files);
          return true;
        }
        const source = dragId && model.index().spans.find(span => span.id === dragId);
        dragId = undefined;
        const node = source ? view.state.doc.nodeAt(source.from) : null;
        const pointer = view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (!event.isTrusted || !view.editable || !source || !node || !pointer || !mediaTypes.has(node.type.name) ||
            event.ctrlKey || event.altKey || event.metaKey) {
          report("Only a local media move from its drag handle is supported");
          return true;
        }
        // The node view is the authority for the drag source. Clipboard HTML
        // can omit media attributes and never supplies a replacement node.
        const slice = new Slice(Fragment.from(node), 0, 0);
        const target = dropPoint(view.state.doc, pointer.pos, slice);
        if (target === null) {
          report("Media can only move to an exact sibling boundary");
          return true;
        }
        if (target < source.from || target > source.to) {
          const tr = view.state.tr.delete(source.from, source.to);
          const insert = tr.mapping.map(target);
          tr.insert(insert, node).setSelection(NodeSelection.create(tr.doc, insert));
          view.dispatch(tr);
        }
        return true;
      },
  };
  const editor = new Editor({
    element,
    content: model.document.toJSON(),
    injectCSS: false,
    enableInputRules: false,
    enablePasteRules: false,
    extensions: experimentalRichExtensions(shortcuts),
    editorProps,
  });
  (editor.view.dom as HTMLElement & { editor: Editor }).editor = editor;
  const rememberHandle = (event: PointerEvent) => {
    pressedHandle = undefined;
    if (!event.isTrusted || event.button !== 0 || !editor.view.editable) return;
    const handle = event.target instanceof Element && event.target.closest(".coh-media-move-handle");
    if (!handle) return;
    const span = model.index().spans.find(item => mediaTypes.has(item.block.type) && editor.view.nodeDOM(item.from)?.contains(handle));
    const dom = span && editor.view.nodeDOM(span.from);
    if (span && dom) pressedHandle = { id: span.id, dom };
  };
  const startDrag = (event: DragEvent) => {
    // Chromium can report the node view as the drag target even when the
    // trusted pointer-down occurred on its handle.
    dragId = event.isTrusted && pressedHandle && event.target instanceof Node && pressedHandle.dom.contains(event.target)
      ? pressedHandle.id : undefined;
    pressedHandle = undefined;
  };
  const endDrag = () => { dragId = undefined; pressedHandle = undefined; };
  const dom = editor.view.dom;
  dom.addEventListener("pointerdown", rememberHandle, true);
  dom.addEventListener("dragstart", startDrag, true);
  dom.addEventListener("dragend", endDrag, true);
  keepSelection(editor.state.selection);
  const changed = (tr: YTransaction) => {
    if (renderingPaused || !tr.changed.size) return;
    try { render(); }
    catch (error) { report(error instanceof Error ? error.message : String(error)); }
  };
  model.doc.on("afterTransaction", changed);
  return {
    editor,
    withoutRendering: (run: () => void) => {
      renderingPaused = true;
      try { run(); }
      finally { renderingPaused = false; }
    },
    project: (next: AnchoredSlices, desired?: SelectionPositions) => {
      if (model !== next) {
        model.doc.off("afterTransaction", changed);
        model = next;
        model.doc.on("afterTransaction", changed);
      }
      render(desired);
    },
    refreshAwareness: () => {
      if (!editor.isDestroyed && !composition) editor.view.updateState(editor.state.apply(editor.state.tr.setMeta("remote-awareness", true)));
    },
    destroy: () => {
    model.doc.off("afterTransaction", changed);
    dom.removeEventListener("pointerdown", rememberHandle, true);
    dom.removeEventListener("dragstart", startDrag, true);
    dom.removeEventListener("dragend", endDrag, true);
    editor.destroy();
    },
  };
}
