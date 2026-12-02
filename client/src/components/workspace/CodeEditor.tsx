"use client";

import React, { useEffect, useMemo, useRef } from "react";
import * as Y from "yjs";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { Awareness } from "y-protocols/awareness";
import type { SyncProvider } from "@/lib/sync/SyncProvider";
import { flushCodeInput, protectComposition } from "@/lib/sync/pendingInput";
import { LOCAL, langFromPath } from "@/lib/code/files";
import { loadLanguage } from "@/lib/code/languages";
import { buildCodeExtensions, detectIndent, normalizeSharedEol } from "@/lib/code/editorSetup";
import { CODE_FONT_SIZE, normalizeFontSize } from "@/lib/fontSize";

interface Props {
  ytext: Y.Text;
  awareness: Awareness;
  provider?: SyncProvider;
  path: string;
  canEdit: boolean;
  isLight: boolean;
  fontSize?: number;
  onCursor?: (line: number, col: number) => void;
  onView?: (view: EditorView | null) => void;
}

/** One CodeMirror view bound to one file's Y.Text (live cursors + shared undo included). */
export const CodeEditor: React.FC<Props> = ({ ytext, awareness, provider, path, canEdit, isLight, fontSize = CODE_FONT_SIZE, onCursor, onView }) => {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const sizeRef = useRef(CODE_FONT_SIZE);
  const sizeConfig = useMemo(() => new Compartment(), []);
  const language = useMemo(() => new Compartment(), []);
  const lang = langFromPath(path);
  const cursorRef = useRef(onCursor);
  const viewCallbackRef = useRef(onView);
  useEffect(() => {
    cursorRef.current = onCursor;
    viewCallbackRef.current = onView;
  });

  useEffect(() => {
    sizeRef.current = normalizeFontSize(fontSize) ?? CODE_FONT_SIZE;
    viewRef.current?.dispatch({ effects: sizeConfig.reconfigure(Prec.high(EditorView.theme({ "&": { fontSize: `${sizeRef.current}px` } }))) });
  }, [fontSize, sizeConfig]);

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    // Files that came from Windows contain \r\n. Make the shared text match what the editor shows.
    const raw = ytext.toString();
    if (canEdit && raw.includes("\r") && ytext.doc) {
      ytext.doc.transact(() => normalizeSharedEol(ytext), LOCAL);
    }

    const undoManager = new Y.UndoManager(ytext);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: ytext.toString(),
        extensions: [sizeConfig.of(Prec.high(EditorView.theme({ "&": { fontSize: `${sizeRef.current}px` } }))), ...buildCodeExtensions({
          ytext,
          awareness,
          undoManager,
          language: language.of([]),
          canEdit,
          isLight,
          indent: detectIndent(ytext.toString()),
          onCursor: (l, c) => cursorRef.current?.(l, c),
        })],
      }),
    });

    viewRef.current = view;
    viewCallbackRef.current?.(view);
    const unbind = provider?.onBeforeRemoteUpdate(() => flushCodeInput(view));
    const unprotect = provider && protectComposition(provider, view.contentDOM, () => flushCodeInput(view));

    return () => {
      unprotect?.();
      unbind?.();
      viewRef.current = null;
      viewCallbackRef.current?.(null);
      view.destroy();
      undoManager.destroy();
    };
  }, [ytext, awareness, provider, canEdit, isLight, language, sizeConfig]);

  useEffect(() => {
    let cancelled = false;
    const view = viewRef.current;
    loadLanguage(lang).then((ext) => {
      if (!cancelled && view && viewRef.current === view) {
        view.dispatch({ effects: language.reconfigure(ext ?? []) });
      }
    });
    return () => { cancelled = true; };
  }, [lang, language, ytext, awareness, provider, canEdit, isLight]);

  return <div ref={host} className="h-full w-full min-h-0 overflow-hidden" />;
};
