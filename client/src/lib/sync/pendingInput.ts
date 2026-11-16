import type { EditorView as RichView } from "@tiptap/pm/view";
import type { EditorView as CodeView } from "@codemirror/view";

// The bindings render remote transactions synchronously, ahead of MutationObserver.
// Flush the editors' native input queues BEFORE starting the remote Yjs transaction,
// so pending keystrokes keep their local origin, undo history and network update.
export function flushRichInput(view: RichView) {
  (view as RichView & { domObserver: { flush(): void } }).domObserver.flush();
}
export function flushCodeInput(view: CodeView) {
  (view as unknown as { observer: { forceFlush(): void } }).observer.forceFlush();
}
