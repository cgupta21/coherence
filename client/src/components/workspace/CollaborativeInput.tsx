"use client";

import React, { useLayoutEffect, useRef } from "react";
import * as Y from "yjs";
import { TextDraft } from "@/lib/sync/textFields";

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement> & React.TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "defaultValue" | "onChange"> & {
  text?: Y.Text;
  value?: string;
  multiline?: boolean;
  onEdit?: () => void;
};

/** Keep the native selection and IME buffer while merging character edits from collaborators. */
export function CollaborativeInput({ text, multiline, onEdit, value, ...props }: Props) {
  const input = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const edited = useRef(onEdit);
  useLayoutEffect(() => { edited.current = onEdit; }, [onEdit]);
  useLayoutEffect(() => {
    if (!text) return;
    const el = input.current!;
    const draft = new TextDraft(text);
    let changing = false, composing = false;
    el.value = draft.value;
    const refresh = () => {
      const from = el.selectionStart ?? 0, to = el.selectionEnd ?? from;
      // A caret belongs to the character just typed. Following the character on
      // its right pulls it past a peer's insertion at the same position.
      const start = Y.createRelativePositionFromTypeIndex(draft.text, from, from === to ? -1 : 1);
      const end = Y.createRelativePositionFromTypeIndex(draft.text, to, -1);
      const direction = el.selectionDirection;
      draft.refresh();
      if (el.value !== draft.value) el.value = draft.value;
      el.setSelectionRange(
        Y.createAbsolutePositionFromRelativePosition(start, draft.doc)?.index ?? el.value.length,
        Y.createAbsolutePositionFromRelativePosition(end, draft.doc)?.index ?? el.value.length,
        direction ?? undefined,
      );
    };
    const change = () => {
      changing = true;
      draft.set(el.value);
      draft.commit("local-edit");
      changing = false;
      if (!composing) refresh();
      edited.current?.();
    };
    const remote = () => {
      if (!changing && !composing && el.value === draft.value) refresh();
    };
    const startComposition = () => { composing = true; };
    const endComposition = () => { composing = false; change(); };
    el.addEventListener("input", change);
    el.addEventListener("compositionstart", startComposition);
    el.addEventListener("compositionend", endComposition);
    text.observe(remote);
    return () => {
      el.removeEventListener("input", change);
      el.removeEventListener("compositionstart", startComposition);
      el.removeEventListener("compositionend", endComposition);
      text.unobserve(remote);
      draft.destroy();
    };
  }, [text]);
  const state = text ? { defaultValue: text.toString() } : { value: value ?? "", readOnly: true };
  return multiline
    ? <textarea key={text ? "shared" : "fallback"} {...props} {...state} ref={input} />
    : <input key={text ? "shared" : "fallback"} {...props} {...state} ref={input} />;
}
