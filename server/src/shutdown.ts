export type ShutdownReason = "signal" | "handoff" | "lock-lost" | "authorization-timeout";

/** Remember an early handover request until startup has installed its drain handler. */
export class ShutdownCoordinator {
  reason: ShutdownReason | null = null;
  private handler: ((reason: ShutdownReason) => void) | null = null;
  private work = new Set<Promise<unknown>>();

  /** Track accepted HTTP handlers and asynchronous socket setup until they finish. */
  track<T>(operation: Promise<T>): Promise<T> {
    this.work.add(operation);
    void operation.then(() => this.work.delete(operation), () => this.work.delete(operation));
    return operation;
  }

  async finishWork() {
    while (this.work.size) await Promise.allSettled([...this.work]);
  }

  request(reason: ShutdownReason) {
    // Loss of ownership must interrupt a normal drain immediately.
    if (this.reason && (reason !== "lock-lost" || this.reason === "lock-lost")) return;
    this.reason = reason;
    this.handler?.(reason);
  }

  register(handler: (reason: ShutdownReason) => void) {
    this.handler = handler;
    if (this.reason) handler(this.reason);
  }
}

export const shutdown = new ShutdownCoordinator();
