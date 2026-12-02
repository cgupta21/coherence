/** Tiny test helpers: mount React components in jsdom and drive them like a user. */
import "./dom-setup";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { doc as document, win, tick } from "./dom-setup";

export { act, tick, document, win };

export interface Mounted {
  container: HTMLElement;
  root: Root;
  unmount: () => Promise<void>;
}
export async function mount(el: React.ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(el);
  });
  return {
    container,
    root,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

export const q = <T extends Element = HTMLElement>(c: ParentNode, sel: string) => c.querySelector(sel) as T | null;
export const qa = <T extends Element = HTMLElement>(c: ParentNode, sel: string) => Array.from(c.querySelectorAll(sel)) as T[];
/** element whose title or aria-label is exactly `label` */
export const byLabel = <T extends Element = HTMLElement>(c: ParentNode, label: string) =>
  c.querySelector(`[title="${label}"],[aria-label="${label}"]`) as T | null;
export const mustLabel = <T extends Element = HTMLElement>(c: ParentNode, label: string) => {
  const el = byLabel<T>(c, label);
  if (!el) throw new Error(`No element labelled “${label}”`);
  return el;
};
export const must = <T extends Element = HTMLElement>(c: ParentNode, sel: string) => {
  const el = q<T>(c, sel);
  if (!el) throw new Error(`No element matches ${sel}`);
  return el;
};

export async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}
export async function dblclick(el: Element, init: MouseEventInit = {}) {
  await act(async () => {
    el.dispatchEvent(new win.MouseEvent("dblclick", { bubbles: true, cancelable: true, ...init }));
  });
}
export async function key(el: Element, k: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    el.dispatchEvent(new win.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));
  });
}
export async function pointer(el: Element, type: "pointerdown" | "pointermove" | "pointerup", init: MouseEventInit = {}) {
  await act(async () => {
    const ev = new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init });
    (ev as unknown as { pointerId: number }).pointerId = 1;
    el.dispatchEvent(ev);
  });
}
/** Type into a controlled <input>/<textarea> (what React's onChange listens for). */
export async function setValue(el: Element, value: string) {
  await act(async () => {
    const proto = el instanceof win.HTMLTextAreaElement ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new win.Event("input", { bubbles: true }));
  });
}
export async function choose(select: Element, value: string) {
  await act(async () => {
    (select as HTMLSelectElement).value = value;
    select.dispatchEvent(new win.Event("change", { bubbles: true }));
  });
}
export async function pickFiles(input: Element, files: File[]) {
  await act(async () => {
    Object.defineProperty(input, "files", { value: files, configurable: true });
    input.dispatchEvent(new win.Event("change", { bubbles: true }));
  });
  await settle();
}
/** clipboard events carry a clipboardData object */
export async function clipboard(el: Element, type: "copy" | "cut" | "paste", data: Record<string, string> = {}) {
  const store = { ...data };
  const ev = new win.Event(type, { bubbles: true, cancelable: true });
  (ev as unknown as { clipboardData: unknown }).clipboardData = {
    setData: (t: string, v: string) => void (store[t] = v),
    getData: (t: string) => store[t] ?? "",
    files: [],
  };
  await act(async () => {
    el.dispatchEvent(ev);
  });
  return store;
}
/** let timers + promises (uploads, debounced callbacks) run */
export async function settle(ms = 30) {
  await act(async () => {
    await tick(ms);
  });
}

/** Flush React between bounded predicate checks; never infer async completion from elapsed sleep. */
export async function waitForUi(predicate: () => boolean, description: string, timeoutMs = 3000) {
  const deadline = performance.now() + timeoutMs;
  while (!predicate()) {
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${description}`);
    await act(async () => { await tick(10); });
  }
}

// ---- fake network for components that call fetch()
export interface FetchCall {
  url: string;
  method: string;
  body?: unknown;
}
export function installFetch(handler: (c: FetchCall) => unknown | Promise<unknown>) {
  const calls: FetchCall[] = [];
  (globalThis as { fetch: unknown }).fetch = async (url: string, init: RequestInit = {}) => {
    const call = { url, method: init.method ?? "GET", body: init.body };
    calls.push(call);
    const out = await handler(call);
    const status = typeof out === "object" && out !== null && "__status" in out ? (out as { __status: number }).__status : 200;
    return {
      ok: status < 400,
      status,
      json: async () => out,
      arrayBuffer: async () => (typeof out === "object" && out !== null && "__bytes" in out ? new Uint8Array((out as { __bytes: number[] }).__bytes).buffer : new ArrayBuffer(0)),
        blob: async () => new Blob([typeof out === "object" && out !== null && "__bytes" in out ? new Uint8Array((out as { __bytes: number[] }).__bytes) : new Uint8Array(0)]),
    } as unknown as Response;
  };
  return calls;
}

export const results: string[] = [];
let failures = 0;
export async function check(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    results.push(`  ✓ ${name}`);
  } catch (e) {
    failures++;
    results.push(`  ✗ ${name}\n      ${(e as Error).message.split("\n").slice(0, 8).join("\n      ")}`);
  }
}
export function finish(title: string) {
  console.log(`${title}\n${results.join("\n")}`);
  if (failures) {
    console.log(`\n${failures} FAILED`);
    process.exit(1);
  }
  console.log(`\n${title}: ALL PASSED`);
  process.exit(0);
}
