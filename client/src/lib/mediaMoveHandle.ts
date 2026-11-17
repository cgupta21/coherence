import type { NodeViewRendererProps } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";

/** Let ProseMirror move the whole media node, retaining its attributes and undo history. */
export function mediaMoveHandle(
  { editor, getPos, view }: Pick<NodeViewRendererProps, "editor" | "getPos" | "view">,
  dom: HTMLElement,
  kind: string,
  parent = dom,
) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "coh-media-move-handle";
  button.textContent = "↕ Move";
  button.setAttribute("aria-label", `Move ${kind}`);
  button.title = "Drag to another position, or use the Up and Down arrow keys";
  parent.append(button);
  dom.classList.add("coh-media-movable");
  const position = () => {
    if (!editor.isEditable || editor.isDestroyed) return null;
    const pos = getPos();
    return typeof pos === "number" && view.state.doc.nodeAt(pos) ? pos : null;
  };
  const select = () => {
    const pos = position();
    if (pos !== null) view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
  };
  button.addEventListener("mousedown", select);
  button.addEventListener("click", select);
  button.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    event.stopPropagation();
    const pos = position();
    if (pos === null) return;
    const node = view.state.doc.nodeAt(pos)!;
    const $pos = view.state.doc.resolve(pos);
    const index = $pos.index();
    const up = event.key === "ArrowUp";
    const sibling = $pos.parent.maybeChild(index + (up ? -1 : 1));
    if (!sibling) return;
    const target = up ? pos - sibling.nodeSize : pos + node.nodeSize + sibling.nodeSize;
    const tr = view.state.tr.delete(pos, pos + node.nodeSize);
    const insert = tr.mapping.map(target);
    tr.insert(insert, node).setSelection(NodeSelection.create(tr.doc, insert));
    view.dispatch(tr.setMeta("uiEvent", "drop").scrollIntoView());
    // The node view may have been recreated at its new position.
    const moved = view.nodeDOM(insert) as HTMLElement | null;
    moved?.querySelector<HTMLButtonElement>(".coh-media-move-handle")?.focus({ preventScroll: true });
  });
  const guardDrag = (event: DragEvent) => {
    if (position() === null) event.preventDefault();
  };
  dom.addEventListener("dragstart", guardDrag);
  const apply = () => {
    const editable = editor.isEditable;
    button.disabled = !editable;
    button.draggable = dom.draggable = editable;
    dom.classList.toggle("coh-media-readonly", !editable);
  };
  editor.on("transaction", apply);
  apply();
  return {
    button,
    // Drag events must reach the editor; ordinary handle clicks should only select the media.
    stopEvent: (event: Event) => button.contains(event.target as Node) ? !/^(drag|drop)/.test(event.type) : false,
    destroy: () => { editor.off("transaction", apply); dom.removeEventListener("dragstart", guardDrag); },
  };
}
