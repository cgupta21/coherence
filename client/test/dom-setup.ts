/** Minimal browser environment (jsdom) so editor components can run in Node tests. Import this FIRST. */
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
  url: "http://localhost:3000/",
  pretendToBeVisual: true,
});
const w = dom.window as unknown as Window & typeof globalThis;
const g = globalThis as Record<string, unknown>;

for (const k of [
  "window", "document", "location", "navigator", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLSelectElement", "Element", "Node", "NodeFilter",
  "Text", "Range", "Selection", "MutationObserver", "getComputedStyle", "KeyboardEvent", "MouseEvent", "PointerEvent", "InputEvent", "Event",
  "CustomEvent", "DOMParser", "XMLSerializer", "DocumentFragment", "FileReader", "requestAnimationFrame", "cancelAnimationFrame",
  "Window", "ClipboardEvent", "DataTransfer", "DragEvent", "FocusEvent", "HTMLButtonElement", "HTMLDivElement", "HTMLImageElement", "SVGElement", "CSSStyleDeclaration",
]) {
  try {
    if (k in w && !(k in g && k === "File")) g[k] = (w as unknown as Record<string, unknown>)[k];
  } catch {
    /* some globals are read-only in Node */
  }
}
Object.defineProperty(globalThis, "navigator", { value: w.navigator, configurable: true });
g.self = w;
g.localStorage = w.localStorage;
g.sessionStorage = w.sessionStorage;
g.IS_REACT_ACT_ENVIRONMENT = true;
w.confirm = () => true;
g.confirm = () => true;
w.alert = () => {};
g.alert = () => {};

// APIs jsdom lacks but editors call
class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}
g.ResizeObserver = RO;
w.ResizeObserver = RO as never;

// jsdom has no EventSource. Tests can deliver actual relay frames to this
// transport fixture; ordinary workspace tests leave its stream open and idle.
export class TestEventSource {
  static instances: TestEventSource[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string, readonly options?: EventSourceInit) {
    TestEventSource.instances.push(this);
  }
  message(data: unknown) {
    if (this.closed) throw new Error("Cannot deliver to a closed EventSource");
    this.onmessage?.(new w.MessageEvent("message", { data: JSON.stringify(data) }));
  }
  close() { this.closed = true; }
}
g.EventSource = TestEventSource;
w.EventSource = TestEventSource as never;
const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} };
const emptyRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} });
w.Range.prototype.getBoundingClientRect = () => rect as DOMRect;
w.Range.prototype.getClientRects = emptyRects as never;
w.Element.prototype.getClientRects = emptyRects as never;
w.Element.prototype.scrollIntoView = () => {};
(w.HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
(w.HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
w.document.elementFromPoint = () => null;
(w.document as unknown as { createRange: () => Range }).createRange = () => {
  const r = new w.Range();
  return r;
};

export const win = w;
export const doc = w.document;
export const tick = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms));
