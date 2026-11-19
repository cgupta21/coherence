import * as Y from "yjs";
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from "@tiptap/y-tiptap";
import type { DiscussionAnchor, DiscussionThread } from "./api";

export const discussionHighlightsKey = new PluginKey<DiscussionThread[]>("discussionHighlights");
export function captureDiscussionAnchor(editor: Editor): { anchor: DiscussionAnchor; quote: string } | null {
  const { from, to, empty } = editor.state.selection;
  const sync = ySyncPluginKey.getState(editor.state);
  if (empty || !sync) return null;
  const quote = editor.state.doc.textBetween(from, to, " ").slice(0, 1000);
  if (!quote.trim()) return null;
  const position = (pos: number, assoc: number) => {
    const relative = absolutePositionToRelativePosition(pos, sync.type, sync.binding.mapping);
    const absolute = Y.createAbsolutePositionFromRelativePosition(relative, sync.doc);
    return Y.relativePositionToJSON(absolute ? Y.createRelativePositionFromTypeIndex(absolute.type, absolute.index, assoc) : relative);
  };
  return { quote, anchor: { kind: "rich", start: position(from, 1), end: position(to, -1) } };
}

export function resolveDiscussionAnchor(state: Editor["state"], anchor: DiscussionAnchor | null) {
  if (!anchor) return null;
  const sync = ySyncPluginKey.getState(state);
  if (!sync) return null;
  try {
    const from = relativePositionToAbsolutePosition(sync.doc, sync.type, Y.createRelativePositionFromJSON(anchor.start), sync.binding.mapping);
    const to = relativePositionToAbsolutePosition(sync.doc, sync.type, Y.createRelativePositionFromJSON(anchor.end), sync.binding.mapping);
    return from != null && to != null && from < to && from >= 0 && to <= state.doc.content.size ? { from, to } : null;
  } catch { return null; }
}
export function showDiscussionAnchor(editor: Editor, anchor: DiscussionAnchor | null) {
  const range = resolveDiscussionAnchor(editor.state, anchor);
  if (!range) return false;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, range.from, range.to)).scrollIntoView());
  return true;
}

export const DiscussionHighlights = Extension.create({
  name: "discussionHighlights",
  addProseMirrorPlugins() {
    return [new Plugin<DiscussionThread[]>({
      key: discussionHighlightsKey,
      state: { init: () => [], apply: (tr, previous) => tr.getMeta(discussionHighlightsKey) ?? previous },
      props: {
        decorations(state) {
          const marks: Decoration[] = [];
          for (const thread of discussionHighlightsKey.getState(state) ?? []) {
            if (thread.resolvedAt) continue;
            const range = resolveDiscussionAnchor(state, thread.anchor);
            if (range) marks.push(Decoration.inline(range.from, range.to, { class: "coh-comment-highlight", "data-discussion-id": thread.id, title: "Open discussion" }));
          }
          return DecorationSet.create(state.doc, marks);
        },
        handleClick(view, _pos, event) {
          const target = (event.target as HTMLElement)?.closest?.("[data-discussion-id]");
          if (!target) return false;
          view.dom.dispatchEvent(new CustomEvent("coherence:discussion", { detail: target.getAttribute("data-discussion-id") }));
          return false;
        },
      },
    })];
  },
});
