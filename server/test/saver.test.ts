import { describe, expect, test } from "bun:test";
import { SerialSaver } from "../src/saver";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A fake database whose write latency we control per call. */
function fakeDb(latencies: number[], failures = new Set<number>()) {
  const log: { n: number; value: number; start: number; end: number }[] = [];
  let stored = -1;
  let active = 0;
  let maxActive = 0;
  let calls = 0;
  return {
    log,
    get stored() {
      return stored;
    },
    get maxActive() {
      return maxActive;
    },
    get calls() {
      return calls;
    },
    write: async (value: number) => {
      const n = ++calls;
      active++;
      maxActive = Math.max(maxActive, active);
      const start = Date.now();
      await sleep(latencies[n - 1] ?? 1);
      active--;
      if (failures.has(n)) throw new Error(`db write ${n} failed`);
      stored = value; // last writer wins, exactly like UPDATE ... SET document_state = $1
      log.push({ n, value, start, end: Date.now() });
    },
  };
}

describe("SerialSaver", () => {
  test("ten durability fences share one batch and wait for the actual database write", async () => {
    const db = fakeDb([20]);
    let version = 0;
    const saver = new SerialSaver<number>({ snapshot: () => version, write: db.write, delayMs: 30 });
    let acknowledged = 0;
    const fences: Promise<void>[] = [];
    for (let i = 0; i < 10; i++) {
      version++;
      saver.markDirty();
      fences.push(saver.whenDurable().then(() => { acknowledged++; }));
    }
    await sleep(10);
    expect(acknowledged).toBe(0);
    expect(db.calls).toBe(0);
    await Promise.all(fences);
    expect(acknowledged).toBe(10);
    expect(db.calls).toBe(1);
    expect(db.stored).toBe(10);
    saver.close();
  });

  test("failed batches reject durability fences and retain changes for retry", async () => {
    const db = fakeDb([1, 1], new Set([1]));
    const saver = new SerialSaver({ snapshot: () => 7, write: db.write, delayMs: 5, retryMs: 10 });
    saver.markDirty();
    await expect(saver.whenDurable()).rejects.toThrow("failed");
    expect(saver.dirty).toBe(true);
    await saver.whenDurable();
    expect(db.stored).toBe(7);
    expect(db.maxActive).toBe(1);
    saver.close();
  });

  test("REGRESSION: an older snapshot can never overwrite a newer one, even if the first write is the slowest", async () => {
    // First write takes 80 ms, later ones 1 ms: with unserialised writes the OLD value lands last.
    const db = fakeDb([80, 1, 1, 1]);
    let version = 0;
    const saver = new SerialSaver<number>({ snapshot: () => version, write: db.write, delayMs: 5 });

    version = 1;
    saver.markDirty();
    const p1 = saver.flush(); // starts writing version 1 (slow)
    await sleep(5);
    version = 2;
    saver.markDirty();
    const p2 = saver.flush(); // overlapping call while write 1 is in flight
    version = 3;
    saver.markDirty();
    const p3 = saver.flush();
    await Promise.all([p1, p2, p3]);

    expect(db.stored).toBe(3); // the newest state is what ends up persisted
    expect(db.maxActive).toBe(1); // writes never overlapped
    const values = db.log.map((l) => l.value);
    expect(values).toEqual([...values].sort((a, b) => a - b)); // monotonic: never goes backwards
    expect(saver.dirty).toBe(false);
  });

  test("many concurrent edits and flushes coalesce into very few writes", async () => {
    const db = fakeDb([30]);
    let version = 0;
    const saver = new SerialSaver<number>({ snapshot: () => version, write: db.write, delayMs: 5 });
    const flushes: Promise<void>[] = [];
    for (let i = 1; i <= 50; i++) {
      version = i;
      saver.markDirty();
      if (i % 5 === 0) flushes.push(saver.flush());
    }
    await Promise.all(flushes);
    await sleep(40);
    expect(db.stored).toBe(50);
    expect(db.maxActive).toBe(1);
    expect(db.calls).toBeLessThanOrEqual(4);
  });

  test("flush with nothing new does not write again", async () => {
    const db = fakeDb([1]);
    let version = 1;
    const saver = new SerialSaver<number>({ snapshot: () => version, write: db.write, delayMs: 1000 });
    saver.markDirty();
    await saver.flush();
    await saver.flush();
    await saver.flush();
    expect(db.calls).toBe(1);
    expect(saver.dirty).toBe(false);
  });

  test("edits made while a write is in flight are saved by a follow-up write (not lost)", async () => {
    const db = fakeDb([40, 1]);
    let version = 1;
    const saver = new SerialSaver<number>({ snapshot: () => version, write: db.write, delayMs: 5 });
    saver.markDirty();
    const first = saver.flush();
    await sleep(10); // write 1 (version 1) is now in flight
    version = 2;
    saver.markDirty(); // edit during the write
    expect(saver.dirty).toBe(true);
    await first;
    expect(saver.dirty).toBe(true); // version 1 landed, version 2 still pending
    await saver.flush();
    expect(db.stored).toBe(2);
    expect(saver.dirty).toBe(false);
  });

  test("a failed write rejects flush(), keeps the document dirty, and is retried automatically", async () => {
    const db = fakeDb([1, 1, 1], new Set([1]));
    const errors: unknown[] = [];
    let version = 7;
    const saver = new SerialSaver<number>({
      snapshot: () => version,
      write: db.write,
      delayMs: 1000,
      retryMs: 20,
      onError: (e) => errors.push(e),
    });
    saver.markDirty();
    await expect(saver.flush()).rejects.toThrow("db write 1 failed");
    expect(saver.dirty).toBe(true);
    expect(db.stored).toBe(-1);
    await sleep(80); // the automatic retry succeeds
    expect(db.stored).toBe(7);
    expect(saver.dirty).toBe(false);
    expect(errors.length).toBe(1);
  });

  test("the chain survives a failure: later flushes still work and carry newer state", async () => {
    const db = fakeDb([1, 1, 1], new Set([1]));
    let version = 1;
    const saver = new SerialSaver<number>({ snapshot: () => version, write: db.write, retryMs: 10_000 });
    saver.markDirty();
    await expect(saver.flush()).rejects.toThrow();
    version = 2;
    saver.markDirty();
    await saver.flush();
    expect(db.stored).toBe(2);
    saver.close();
  });

  test("close() cancels the debounce and retry timers; flush() still works for a final save", async () => {
    const db = fakeDb([1]);
    let version = 1;
    const saver = new SerialSaver<number>({ snapshot: () => version, write: db.write, delayMs: 20 });
    saver.markDirty();
    saver.close();
    await sleep(60);
    expect(db.calls).toBe(0); // the pending timed save was cancelled
    await saver.flush(); // explicit final flush on shutdown/destroy still saves
    expect(db.stored).toBe(1);
  });

  test("the snapshot is taken when the write starts, so it includes edits made while queued", async () => {
    const db = fakeDb([30, 1]);
    let version = 1;
    const saver = new SerialSaver<number>({ snapshot: () => version, write: db.write });
    saver.markDirty();
    const a = saver.flush(); // write for v1 begins
    await sleep(5);
    version = 2;
    saver.markDirty();
    const b = saver.flush(); // queued behind a
    version = 3; // changes again before b's write starts
    saver.markDirty();
    await Promise.all([a, b]);
    expect(db.log.map((l) => l.value)).toEqual([1, 3]); // b wrote v3, not the stale v2
  });
});
