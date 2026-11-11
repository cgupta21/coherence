"use client";

import React, { useEffect, useRef } from "react";
import * as Y from "yjs";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { Awareness } from "y-protocols/awareness";
import { LOCAL, langFromPath, setYText } from "@/lib/code/files";
import { loadLanguage } from "@/lib/code/languages";
import { buildCodeExtensions, detectIndent, normalizeEol } from "@/lib/code/editorSetup";

interface Props {
  ytext: Y.Text;
  awareness: Awareness;
  path: string;
  canEdit: boolean;
  isLight: boolean;
  onCursor?: (line: number, col: number) => void;
  onView?: (view: EditorView | null) => void;
}

/** One CodeMirror view bound to one file's Y.Text (live cursors + shared undo included). */
export const CodeEditor: React.FC<Props> = ({ ytext, awareness, path, canEdit, isLight, onCursor, onView }) => {
  const host = useRef<HTMLDivElement>(null);
  const cursorRef = useRef(onCursor);
  const viewCallbackRef = useRef(onView);
  useEffect(() => {
    cursorRef.current = onCursor;
    viewCallbackRef.current = onView;
  });

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    let cancelled = false;

    // Files that came from Windows contain \r\n. Make the shared text match what the editor shows.
    const raw = ytext.toString();
    if (canEdit && raw.includes("\r") && ytext.doc) {
      ytext.doc.transact(() => setYText(ytext, normalizeEol(raw)), LOCAL);
    }

    const undoManager = new Y.UndoManager(ytext);
    const language = new Compartment();
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: ytext.toString(),
        extensions: buildCodeExtensions({
          ytext,
          awareness,
          undoManager,
          language: language.of([]),
          canEdit,
          isLight,
          indent: detectIndent(ytext.toString()),
          onCursor: (l, c) => cursorRef.current?.(l, c),
        }),
      }),
    });

    loadLanguage(langFromPath(path)).then((ext) => {
      if (!cancelled && ext) view.dispatch({ effects: language.reconfigure(ext) });
    });

    viewCallbackRef.current?.(view);

    return () => {
      cancelled = true;
      viewCallbackRef.current?.(null);
      view.destroy();
      undoManager.destroy();
    };
  }, [ytext, awareness, path, canEdit, isLight]);

  return <div ref={host} className="h-full w-full min-h-0 overflow-hidden" />;
};
