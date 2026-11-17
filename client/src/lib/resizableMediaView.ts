import type { NodeViewRenderer } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { resolveSrc } from "./media";
import { mediaMoveHandle } from "./mediaMoveHandle";

export const mediaWidth = (value: unknown): number | null => {
  const width = Number(value);
  return Number.isFinite(width) && width > 0 ? Math.max(80, Math.min(1600, Math.round(width))) : null;
};

export const widthAttribute = {
  default: null,
  parseHTML: (element: HTMLElement) => mediaWidth(element.getAttribute("width") || element.style.width.replace(/px$/, "")),
  renderHTML: () => ({}),
};

/** Resize only the display width, preserving the original file and its aspect ratio. */
export function resizableMediaView(tag: "img" | "video"): NodeViewRenderer {
  return ({ node: initial, editor, getPos, view }) => {
    let node = initial;
    const kind = tag === "img" ? "image" : "video";
    const dom = document.createElement("div");
    dom.className = `coh-media-block coh-media-resizable${tag === "video" ? " coh-video" : ""}`;
    dom.contentEditable = "false";
    const media = document.createElement(tag);
    if (media instanceof HTMLImageElement) {
      media.className = "coh-media-img";
      media.loading = "lazy";
      media.draggable = false;
    } else {
      media.controls = true;
      media.preload = "metadata";
    }
    const controls = document.createElement("div");
    controls.className = "coh-media-size-controls";
    const move = mediaMoveHandle({ editor, getPos, view }, dom, kind, controls);
    const label = document.createElement("span");
    label.textContent = "Width (px)";
    const input = document.createElement("input");
    input.type = "number";
    input.min = "80";
    input.max = "1600";
    input.step = "10";
    input.setAttribute("aria-label", `${kind === "image" ? "Image" : "Video"} width (pixels)`);
    const reset = document.createElement("button");
    reset.type = "button";
    reset.textContent = "Reset";
    reset.setAttribute("aria-label", `Reset ${kind} size`);
    controls.append(label, input, reset);
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "coh-media-resize-handle";
    handle.setAttribute("aria-label", `Resize ${kind}`);
    handle.title = "Drag to resize, or use the arrow keys";
    dom.append(media, controls, handle);
    const currentWidth = () => dom.getBoundingClientRect().width || mediaWidth(node.attrs.width) || 320;
    const apply = () => {
      const src = resolveSrc(String(node.attrs.src));
      if (media.getAttribute("src") !== src) media.setAttribute("src", src);
      if (media instanceof HTMLImageElement) media.alt = String(node.attrs.alt || node.attrs.name || "");
      const width = mediaWidth(node.attrs.width);
      dom.style.width = width ? `${width}px` : "";
      media.style.width = width ? "100%" : "";
      input.value = width ? String(width) : "";
      input.placeholder = "Auto";
      const editable = editor.isEditable;
      dom.classList.toggle("coh-media-readonly", !editable);
      input.disabled = reset.disabled = handle.disabled = !editable;
    };
    const commit = (width: number | null) => {
      if (!editor.isEditable || editor.isDestroyed) return;
      const pos = getPos();
      if (typeof pos !== "number") return;
      const current = view.state.doc.nodeAt(pos);
      if (current?.type !== node.type) return;
      view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, width }));
    };
    input.addEventListener("change", () => commit(mediaWidth(input.value)));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); commit(mediaWidth(input.value)); }
      if (event.key === "Escape") { event.preventDefault(); apply(); }
    });
    reset.addEventListener("click", () => commit(null));
    media.addEventListener("click", () => {
      if (tag !== "img") return;
      const pos = getPos();
      if (typeof pos === "number") view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
    });
    let cancelDrag: (() => void) | null = null;
    handle.addEventListener("pointerdown", (event) => {
      if (!editor.isEditable || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const startX = event.clientX;
      const startWidth = currentWidth();
      const max = Math.max(80, Math.min(1600, view.dom.clientWidth || 1600));
      let width = startWidth;
      const move = (ev: PointerEvent) => {
        width = Math.max(80, Math.min(max, Math.round(startWidth + ev.clientX - startX)));
        dom.style.width = `${width}px`;
        media.style.width = "100%";
        input.value = String(width);
      };
      const cleanup = () => {
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", finish);
        document.removeEventListener("pointercancel", cancel);
        document.removeEventListener("keydown", key);
        cancelDrag = null;
      };
      const finish = () => { cleanup(); commit(width); apply(); };
      const cancel = () => { cleanup(); apply(); };
      const key = (ev: KeyboardEvent) => { if (ev.key === "Escape") { ev.preventDefault(); cancel(); } };
      cancelDrag?.();
      cancelDrag = cancel;
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", finish);
      document.addEventListener("pointercancel", cancel);
      document.addEventListener("keydown", key);
    });
    handle.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      commit(mediaWidth(currentWidth() + (["ArrowLeft", "ArrowDown"].includes(event.key) ? -10 : 10)));
    });
    editor.on("transaction", apply);
    apply();
    return {
      dom,
      stopEvent: (event) => move.button.contains(event.target as globalThis.Node) ? move.stopEvent(event) : controls.contains(event.target as globalThis.Node) || handle.contains(event.target as globalThis.Node) || (tag === "video" && media.contains(event.target as globalThis.Node)),
      ignoreMutation: () => true,
      selectNode: () => dom.classList.add("coh-media-selected"),
      deselectNode: () => dom.classList.remove("coh-media-selected"),
      update: (next) => { if (next.type !== node.type) return false; node = next; apply(); return true; },
      destroy: () => { cancelDrag?.(); move.destroy(); editor.off("transaction", apply); },
    };
  };
}
