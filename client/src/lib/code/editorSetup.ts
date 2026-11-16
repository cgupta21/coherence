import * as Y from "yjs";

import { EditorState, Prec, type Extension } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, indentLess, indentMore, insertNewlineAndIndent } from "@codemirror/commands";
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { oneDark } from "@codemirror/theme-one-dark";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import type { Awareness } from "y-protocols/awareness";

/** Normalize only line-ending characters; replacing a whole multiline range erases concurrent edits. */
export function normalizeSharedEol(text: Y.Text) {
  const raw = text.toString();
  for (let i = raw.length - 1; i >= 0; i--) {
    if (raw[i] !== "\r") continue;
    text.delete(i, 1);
    if (raw[i + 1] !== "\n") text.insert(i, "\n");
  }
}

/**
 * Work out how a file is indented so Enter/Tab follow the file's own style:
 * tabs if most indented lines start with a tab, otherwise the most common step between nested lines (2, 3, 4 or 8 spaces).
 */
export function detectIndent(text: string): string {
  let tabs = 0;
  let spaces = 0;
  const steps = new Map<number, number>();
  let prev = 0;
  for (const line of text.slice(0, 60_000).split("\n")) {
    if (!line.trim()) continue;
    const lead = /^[ \t]*/.exec(line)![0];
    if (lead.startsWith("\t")) tabs++;
    else if (lead.length) spaces++;
    const width = lead.replace(/\t/g, "    ").length;
    const diff = width - prev;
    if (diff > 0 && !lead.includes("\t")) steps.set(diff, (steps.get(diff) ?? 0) + 1);
    prev = width;
  }
  if (tabs > spaces) return "\t";
  let best = 4;
  let bestCount = 0;
  for (const size of [2, 3, 4, 8]) {
    const c = steps.get(size) ?? 0;
    if (c > bestCount) {
      best = size;
      bestCount = c;
    }
  }
  return " ".repeat(best);
}

/** Windows files arrive with \r\n; the shared text and the editor must contain the same characters. */
export const normalizeEol = (s: string) => s.replace(/\r\n?/g, "\n");

const lightTheme = EditorView.theme(
  {
    "&": { backgroundColor: "#FFFFFF", color: "#1E1F1D" },
    ".cm-gutters": { backgroundColor: "#F4F1EA", color: "#6B685F", border: "none" },
    ".cm-activeLine": { backgroundColor: "rgba(184,107,60,0.07)" },
    ".cm-activeLineGutter": { backgroundColor: "rgba(184,107,60,0.12)" },
    ".cm-cursor": { borderLeftColor: "#B86B3C" },
  },
  { dark: false }
);
const darkTheme = EditorView.theme(
  {
    "&": { backgroundColor: "#121311" },
    ".cm-gutters": { backgroundColor: "#161715", border: "none" },
    ".cm-activeLine": { backgroundColor: "rgba(241,235,221,0.04)" },
    ".cm-activeLineGutter": { backgroundColor: "rgba(241,235,221,0.06)" },
  },
  { dark: true }
);
const baseTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "13px" },
  ".cm-scroller": {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
    lineHeight: "1.6",
    overflow: "auto",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-ySelectionInfo": {
    opacity: "1 !important",
    fontFamily: "inherit",
    fontWeight: "600",
    fontSize: "10px",
    padding: "0 4px",
    borderRadius: "2px",
    color: "#101110 !important",
    display: "inline-block !important",
    visibility: "visible !important",
  },
  ".cm-ySelectionCaret": {
    opacity: "1 !important",
    visibility: "visible !important",
  },
});

export interface SetupOptions {
  ytext: Y.Text;
  awareness: Awareness;
  undoManager: Y.UndoManager;
  language: Extension;
  canEdit: boolean;
  isLight: boolean;
  indent: string;
  onCursor?: (line: number, col: number) => void;
}

export function buildCodeExtensions(o: SetupOptions): Extension[] {
  return [
    // Enter keeps the block structure, Tab/Shift-Tab indent — highest priority so nothing swallows them
    Prec.high(
      keymap.of([
        { key: "Enter", run: insertNewlineAndIndent },
        { key: "Tab", run: indentMore, shift: indentLess },
      ])
    ),
    lineNumbers(),
    highlightActiveLineGutter(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...foldKeymap, ...yUndoManagerKeymap]),
    o.language,
    indentUnit.of(o.indent),
    EditorState.tabSize.of(o.indent === "\t" ? 4 : o.indent.length),
    EditorState.lineSeparator.of("\n"),
    baseTheme,
    o.isLight ? lightTheme : [oneDark, darkTheme],
    yCollab(o.ytext, o.awareness, { undoManager: o.undoManager }),
    EditorState.readOnly.of(!o.canEdit),
    EditorView.editable.of(o.canEdit),
    EditorView.updateListener.of((u) => {
      if (u.selectionSet || u.docChanged) {
        const head = u.state.selection.main.head;
        const line = u.state.doc.lineAt(head);
        o.onCursor?.(line.number, head - line.from + 1);
      }
    }),
  ];
}
