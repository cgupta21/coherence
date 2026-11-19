import type { EditorView as RichView } from "@tiptap/pm/view";
import type { EditorView as CodeView } from "@codemirror/view";
import type { SyncProvider } from "./SyncProvider";

// The bindings render remote transactions synchronously, ahead of MutationObserver.
// Flush the editors' native input queues BEFORE starting the remote Yjs transaction,
// so pending keystrokes keep their local origin, undo history and network update.
export function flushRichInput(view: RichView) {
  (view as RichView & { domObserver: { flush(): void } }).domObserver.flush();
}
export function flushCodeInput(view: CodeView) {
  (view as unknown as { observer: { forceFlush(): void } }).observer.forceFlush();
}

/** IMEs replace a native text range repeatedly. A remote render inside that range
 * can reset the buffer or make the next replacement delete a peer's characters.
 * Commit the final native input before letting queued CRDT updates render. */
export function protectComposition(provider: SyncProvider, dom: HTMLElement, flush: () => void) {
  let release: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const resume = release;
    release = undefined;
    if (resume) {
      try { flush(); } finally { resume(); }
    }
  };
  const start = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    release ??= provider.holdRemoteUpdates();
  };
  // Let the editor's compositionend handler and the final input event run first.
  const end = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(finish, 0);
  };
  dom.addEventListener("compositionstart", start, true);
  dom.addEventListener("compositionend", end);
  dom.addEventListener("blur", finish);
  return () => {
    dom.removeEventListener("compositionstart", start, true);
    dom.removeEventListener("compositionend", end);
    dom.removeEventListener("blur", finish);
    finish();
  };
}
