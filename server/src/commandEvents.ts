import type { COMMAND_DOCUMENT_FORMAT } from "./documentFormat";

type Revision = {
  format: typeof COMMAND_DOCUMENT_FORMAT;
  generation: string;
  revision: number;
  digest: string;
};

export type CommandEvent =
  | { kind: "revision"; docId: string; fence: Revision; previousDigest: string; delta: Uint8Array; checkpoint: Uint8Array;
      nextBase?: Revision }
  | { kind: "generation"; docId: string; fence: Revision }
  | { kind: "metadata"; docId: string; fence: Revision }
  | { kind: "access"; docId?: string; userId?: string };

const listeners = new Set<(event: CommandEvent) => void>();

export function onCommandEvent(listener: (event: CommandEvent) => void) {
  listeners.add(listener);
}

/** Listeners run only after commit. Delivery failure never changes a receipt. */
export function publishCommandEvent(event: CommandEvent) {
  for (const listener of listeners) {
    try { listener(event); }
    catch { /* A missed notification is repaired by checkpoint synchronization. */ }
  }
}
