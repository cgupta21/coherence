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
  private readonly delayMs: number;
  private readonly retryMs: number;

  constructor(private opts: SerialSaverOptions<T>) {
    this.delayMs = opts.delayMs ?? 800;
    this.retryMs = opts.retryMs ?? 2000;
  }

  get dirty() {
    return this.dirtySeq > this.savedSeq;
  }

  /** Record that the document changed and schedule a debounced save. */
  markDirty() {
    this.dirtySeq++;
    this.schedule(this.delayMs);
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
      const snap = this.opts.snapshot();
      try {
        await this.opts.write(snap);
      } catch (err) {
        this.opts.onError?.(err);
        this.schedule(this.retryMs);
        throw err;
      }
      this.savedSeq = Math.max(this.savedSeq, seqAtSnapshot);
    });
    // keep the chain usable after a failure
    this.chain = run.catch(() => {});
    return run;
  }

  /** Stop timers (no more automatic saves/retries). Call flush() first if data must be kept. */
  close() {
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
