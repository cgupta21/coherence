import { Node, type NodeViewRenderer } from "@tiptap/core";
import { formatBytes, mediaPath, resolveSrc } from "./media";
import { mediaWidth, resizableMediaView, widthAttribute } from "./resizableMediaView";
import { mediaMoveHandle } from "./mediaMoveHandle";

/**
 * Media blocks for the rich-text editor. Files themselves live on the server (media table);
 * the document only stores { src: "/api/media/<id>", name, size } — so documents stay small and sync fast.
 */
const common = {
  group: "block" as const,
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return { src: { default: "" }, name: { default: "" }, size: { default: 0 }, alt: { default: "" } };
  },
};

export const MediaImage = Node.create({
  name: "image",
  ...common,
  addAttributes: () => ({ ...common.addAttributes(), width: widthAttribute }),
  parseHTML: () => [{ tag: "img[src]" }],
  renderHTML: ({ node }) => [
    "img",
    {
      class: "coh-media-img",
      src: resolveSrc(String(node.attrs.src)),
      alt: String(node.attrs.alt || node.attrs.name || ""),
      loading: "lazy",
      ...(mediaWidth(node.attrs.width) ? { width: mediaWidth(node.attrs.width), style: `width:${mediaWidth(node.attrs.width)}px;max-width:100%;height:auto` } : {}),
    },
  ],
  addNodeView: () => resizableMediaView("img"),
});

function playerView(tag: "audio", cls: string): NodeViewRenderer {
  return (props) => {
    const { node: initial } = props;
    const dom = document.createElement("div");
    dom.className = `coh-media-block ${cls}`;
    dom.contentEditable = "false";
    const el = document.createElement(tag);
    el.controls = true;
    el.preload = "metadata";
    el.src = resolveSrc(String(initial.attrs.src));
    dom.appendChild(el);
    const move = mediaMoveHandle(props, dom, "audio");
    return {
      dom,
      // clicks on the player's own controls must not be handled as editor selections
      stopEvent: (event) => move.button.contains(event.target as globalThis.Node) ? move.stopEvent(event) : true,
      ignoreMutation: () => true,
      update: (n) => {
        if (n.type !== initial.type) return false;
        const next = resolveSrc(String(n.attrs.src));
        if (el.src !== next && !el.src.endsWith(String(n.attrs.src))) el.src = next;
        return true;
      },
      destroy: move.destroy,
    };
  };
}

export const MediaVideo = Node.create({
  name: "video",
  ...common,
  addAttributes: () => ({ ...common.addAttributes(), width: widthAttribute }),
  parseHTML: () => [{ tag: "video[src]" }],
  renderHTML: ({ node }) => ["video", { controls: "true", src: resolveSrc(String(node.attrs.src)), ...(mediaWidth(node.attrs.width) ? { width: mediaWidth(node.attrs.width), style: `width:${mediaWidth(node.attrs.width)}px;max-width:100%;height:auto` } : {}) }],
  addNodeView() {
    return resizableMediaView("video");
  },
});

export const MediaAudio = Node.create({
  name: "audio",
  ...common,
  parseHTML: () => [{ tag: "audio[src]" }],
  renderHTML: ({ node }) => ["audio", { controls: "true", src: resolveSrc(String(node.attrs.src)) }],
  addNodeView() {
    return playerView("audio", "coh-audio");
  },
});

/** Any other file (PDF, ZIP, Word, …): a download card. */
export const MediaAttachment = Node.create({
  name: "attachment",
  ...common,
  parseHTML: () => [{ tag: "a[data-attachment]" }],
  renderHTML: ({ node }) => [
    "a",
    { "data-attachment": "true", class: "coh-attachment", href: resolveSrc(String(node.attrs.src)), target: "_blank", rel: "noopener" },
    `📎 ${node.attrs.name || "file"}${node.attrs.size ? ` · ${formatBytes(Number(node.attrs.size))}` : ""}`,
  ],
  addNodeView() {
    return (props) => {
      const { node } = props;
      const dom = document.createElement("div");
      dom.className = "coh-media-block";
      dom.contentEditable = "false";
      const a = document.createElement("a");
      a.className = "coh-attachment";
      const source = String(node.attrs.src);
      const href = resolveSrc(source);
      if (source.startsWith(mediaPath(""))) {
        const asset = new URL(href, location.href);
        asset.searchParams.set("download", "1");
        a.href = asset.href;
      } else {
        a.href = href;
        a.target = "_blank";
      }
      a.rel = "noopener";
      a.download = String(node.attrs.name || "file");
      const name = document.createElement("strong");
      name.textContent = `📎 ${node.attrs.name || "file"}`;
      const size = document.createElement("span");
      size.textContent = node.attrs.size ? formatBytes(Number(node.attrs.size)) : "";
      a.append(name, size);
      dom.appendChild(a);
      const move = mediaMoveHandle(props, dom, "attachment");
      return { dom, stopEvent: (event) => move.button.contains(event.target as globalThis.Node) ? move.stopEvent(event) : true, ignoreMutation: () => true, destroy: move.destroy };
    };
  },
});

export const mediaExtensions = [MediaImage, MediaVideo, MediaAudio, MediaAttachment];
