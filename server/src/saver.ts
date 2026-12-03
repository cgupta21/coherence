/**
 * Serialised, coalescing persistence for one document.
 *
 *  - Writes never overlap: each save waits for the previous one to finish.
 *  - The snapshot is taken at the moment a write STARTS (inside the serialised turn), so a write
 *    always carries the newest state and an older snapshot can never land after a newer one.
 *  - Many edits / many flush() calls while a write is running collapse into one follow-up write.
 *  - A failed write keeps the document dirty and is retried; flush() rejects so callers know.
 *  - close() stops timers; a closed saver refuses new timed work but can still be flushed.
 */
export interface SerialSaverOptions<T> {
  /** Capture the current state. Called synchronously right before each write. */
  snapshot: () => T;
  /** Persist a snapshot. May take any amount of time and may fail. */
  write: (snap: T) => Promise<void>;
  /** Debounce for edit-triggered saves. */
  delayMs?: number;
  /** Delay before retrying after a failed write. */
  retryMs?: number;
  onError?: (err: unknown) => void;
}

export class SerialSaver<T> {
  private dirtySeq = 0;
  private savedSeq = 0;
  private chain: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private waiters: { target: number; resolve: () => void; reject: (error: unknown) => void }[] = [];
  private readonly delayMs: number;
  private readonly retryMs: number;

  constructor(private opts: SerialSaverOptions<T>) {
    this.delayMs = opts.delayMs ?? 800;
    this.retryMs = opts.retryMs ?? 2000;
  }

  get dirty() {
    return this.dirtySeq > this.savedSeq;
  }

  get pendingFences() { return this.waiters.length; }

  /** Record that the document changed and schedule a debounced save. */
  markDirty() {
    this.dirtySeq++;
    this.schedule(this.delayMs);
  }

  /** A durability fence that shares the normal batch instead of forcing a write per client. */
  whenDurable(): Promise<void> {
    if (!this.dirty) return Promise.resolve();
    if (this.closed) return Promise.reject(new Error("Saver is closed"));
    this.schedule(this.delayMs);
    return new Promise((resolve, reject) => this.waiters.push({ target: this.dirtySeq, resolve, reject }));
  }

  private schedule(ms: number) {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush().catch(() => {
        /* already reported through onError; the retry is scheduled in flush() */
      });
    }, ms);
  }

  /**
   * Save now (serialised). Resolves once everything that was dirty when this was called is
   * durable; rejects if the write failed (the document stays dirty and is retried).
   */
  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const target = this.dirtySeq;
    const run = this.chain.then(async () => {
      if (this.savedSeq >= target) return; // a write that started later already covered this
      const seqAtSnapshot = this.dirtySeq;
      try {
        const snap = this.opts.snapshot();
        await this.opts.write(snap);
      } catch (err) {
        const waiters = this.waiters;
        this.waiters = [];
        waiters.forEach((waiter) => waiter.reject(err));
        this.opts.onError?.(err);
        this.schedule(this.retryMs);
        throw err;
      }
      this.savedSeq = Math.max(this.savedSeq, seqAtSnapshot);
      this.waiters = this.waiters.filter((waiter) => {
        if (waiter.target > this.savedSeq) return true;
        waiter.resolve();
        return false;
      });
    });
    // keep the chain usable after a failure
    this.chain = run.catch(() => {});
    return run;
  }

  /** Stop timers (no more automatic saves/retries). Call flush() first if data must be kept. */
  close() {
    this.closed = true;
    this.waiters.forEach((waiter) => waiter.reject(new Error("Saver closed before persistence")));
    this.waiters = [];
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
