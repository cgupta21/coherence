import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { handleApi, uploadBudgetInUseForTesting } from "../src/api";
import { createToken, findOrCreateOAuthUser } from "../src/auth";
import { db } from "../src/db";
import { reservationBytes } from "../src/upload";

/**
 * The upload memory reservation must cover the WHOLE request: reading the body, validating it, and
 * the database write - and must be released on every path, including errors.
 */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);
const MAX_MEDIA = 25 * 1024 * 1024; // default MAX_MEDIA_MB
const inUse = uploadBudgetInUseForTesting;

let token = "";
let docId = "";
const origRun = db.run.bind(db);
let seenDuringInsert: number[] = [];
let failInsert = false;

const call = async (path: string, init: any) => {
  const url = new URL(`http://localhost:4000${path}`);
  return handleApi(new Request(url.toString(), init), url, "127.0.0.1");
};
const upload = (body: any, headers: Record<string, string> = {}) =>
  call(`/api/docs/${docId}/media`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/png", ...headers }, body, duplex: "half" } as any);

beforeAll(async () => {
  const u = await findOrCreateOAuthUser("google", { id: `bud-${Date.now()}`, email: `bud-${Date.now()}@t.dev`, emailVerified: true, name: "Bud" }, () => {});
  token = createToken(u.id, u.token_version);
  const r = await call("/api/docs", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ title: "B", category: "note", workspace: "" }) });
  docId = ((await r.json()) as any).doc.id;
  // spy on the database write
  (db as any).run = async (sql: string, params?: unknown[]) => {
    if (/INSERT INTO media/.test(sql)) {
      seenDuringInsert.push(inUse());
      if (failInsert) throw new Error("simulated database failure");
    }
    return origRun(sql, params);
  };
});
afterAll(() => {
  (db as any).run = origRun;
});

describe("upload memory reservation lifecycle", () => {
  test("starts and ends at zero", () => {
    expect(inUse()).toBe(0);
  });

  test("known length: the reservation is STILL HELD during the database write, and released afterwards", async () => {
    seenDuringInsert = [];
    const res = await upload(PNG, { "content-length": String(PNG.length) });
    expect(res.status).toBe(200);
    expect(seenDuringInsert).toEqual([reservationBytes(PNG.length, MAX_MEDIA)]); // 2 x size, held while persisting
    expect(seenDuringInsert[0]).toBeGreaterThan(0);
    expect(inUse()).toBe(0);
  });

  test("unknown length (chunked): the worst-case reservation is held during the write, then released", async () => {
    seenDuringInsert = [];
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(PNG);
        c.close();
      },
    });
    const res = await upload(stream);
    expect(res.status).toBe(200);
    expect(seenDuringInsert).toEqual([reservationBytes(undefined, MAX_MEDIA)]);
    expect(inUse()).toBe(0);
  });

  test("a database failure releases the reservation", async () => {
    failInsert = true;
    seenDuringInsert = [];
    const res = await upload(PNG, { "content-length": String(PNG.length) });
    failInsert = false;
    expect(res.status).toBe(500);
    expect(seenDuringInsert.length).toBe(1);
    expect(inUse()).toBe(0);
  });

  test("every rejection path releases it (415 mismatch, empty body, oversize stream, aborted stream)", async () => {
    expect((await upload(new TextEncoder().encode("<script>x</script>"), { "content-length": "18" })).status).toBe(415);
    expect(inUse()).toBe(0);

    expect((await upload(new Uint8Array(0), { "content-length": "0" })).status).toBe(400);
    expect(inUse()).toBe(0);

    // chunked stream larger than the file limit
    let sent = 0;
    const big = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent++ >= 30) return c.close();
        c.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    expect((await upload(big)).status).toBe(413);
    expect(inUse()).toBe(0);

    // client disconnects mid-body
    const broken = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(PNG);
        c.error(new Error("connection reset"));
      },
    });
    const res = await upload(broken).catch(() => null);
    if (res) expect(res.status).toBeGreaterThanOrEqual(400);
    expect(inUse()).toBe(0);
  });

  test("declared size over the limit is refused before anything is reserved", async () => {
    const res = await upload(new Uint8Array(4), { "content-length": String(MAX_MEDIA + 1) });
    expect(res.status).toBe(413);
    expect(inUse()).toBe(0);
  });

  test("no reservation leaks across many failures followed by a success", async () => {
    for (let i = 0; i < 25; i++) {
      await upload(new TextEncoder().encode("<html>"), { "content-length": "6" }); // 415
      expect(inUse()).toBe(0);
    }
    expect((await upload(PNG, { "content-length": String(PNG.length) })).status).toBe(200);
    expect(inUse()).toBe(0);
  });

  test("concurrent uploads are all accounted for and all released", async () => {
    const peaks: number[] = [];
    const orig = (db as any).run;
    (db as any).run = async (sql: string, p?: unknown[]) => {
      if (/INSERT INTO media/.test(sql)) peaks.push(inUse());
      return orig(sql, p);
    };
    const results = await Promise.all(Array.from({ length: 8 }, () => upload(PNG, { "content-length": String(PNG.length) })));
    (db as any).run = orig;
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(Math.max(...peaks)).toBeGreaterThanOrEqual(reservationBytes(PNG.length, MAX_MEDIA));
    expect(inUse()).toBe(0);
  });
});
