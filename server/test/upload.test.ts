import { testFetch as fetch } from "./process-helper";
import { assertPortAvailable, stopChild, waitForHealth } from "./process-helper";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { BodyTooLargeError, ByteBudget, matchesDeclaredType, readBodyBytes, reservationBytes } from "../src/upload";

const bytes = (...n: number[]) => new Uint8Array(n);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
const text = (s: string) => new TextEncoder().encode(s);

describe("readBodyBytes (bounded streaming)", () => {
  const streamOf = (chunks: Uint8Array[], onPull?: () => void) =>
    new ReadableStream<Uint8Array>({
      pull(c) {
        onPull?.();
        const next = chunks.shift();
        next ? c.enqueue(next) : c.close();
      },
    });
  const req = (body: any | null, headers: Record<string, string> = {}) =>
    new Request("http://x/", { method: "POST", body, headers, ...(body instanceof ReadableStream ? { duplex: "half" } : {}) } as any);

  test("returns the bytes when under the limit", async () => {
    const out = await readBodyBytes(req(new Uint8Array([1, 2, 3, 4, 5])), 10);
    expect([...out]).toEqual([1, 2, 3, 4, 5]);
  });

  test("refuses immediately when Content-Length already exceeds the limit", async () => {
    await expect(readBodyBytes(req(new Uint8Array(20)), 10)).rejects.toBeInstanceOf(BodyTooLargeError);
  });

  test("enforces the real size on a chunked stream with no Content-Length, and stops reading", async () => {
    let pulls = 0;
    const chunks = Array.from({ length: 1000 }, () => new Uint8Array(1024));
    const r = req(streamOf(chunks, () => pulls++));
    expect(r.headers.get("content-length")).toBeNull();
    await expect(readBodyBytes(r, 5 * 1024)).rejects.toBeInstanceOf(BodyTooLargeError);
    expect(pulls).toBeLessThan(50); // nowhere near all 1000 chunks were consumed
  });

  test("a lying (too small) Content-Length header does not let a big stream through", async () => {
    const r = new Request("http://x/", {
      method: "POST",
      body: streamOf([new Uint8Array(4096), new Uint8Array(4096)]),
      headers: { "content-length": "10" },
      duplex: "half",
    } as any);
    await expect(readBodyBytes(r, 5000)).rejects.toBeInstanceOf(BodyTooLargeError);
  });

  test("empty body", async () => {
    expect((await readBodyBytes(req(null), 10)).length).toBe(0);
  });
});

describe("file signatures", () => {
  test("accepts genuine files", () => {
    expect(matchesDeclaredType("image/png", PNG)).toBe(true);
    expect(matchesDeclaredType("image/jpeg", bytes(0xff, 0xd8, 0xff, 0xe0))).toBe(true);
    expect(matchesDeclaredType("image/gif", text("GIF89a...."))).toBe(true);
    expect(matchesDeclaredType("image/webp", text("RIFF\0\0\0\0WEBPVP8 "))).toBe(true);
    expect(matchesDeclaredType("application/pdf", text("%PDF-1.7\n"))).toBe(true);
    expect(matchesDeclaredType("image/svg+xml", text('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe(true);
  });

  test("rejects mislabelled content (HTML or script pretending to be an image/pdf/svg)", () => {
    const html = text("<html><script>alert(1)</script></html>");
    for (const mime of ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "image/svg+xml", "image/bmp"]) {
      expect(matchesDeclaredType(mime, html)).toBe(false);
    }
    expect(matchesDeclaredType("image/png", text("%PDF-1.4"))).toBe(false);
  });

  test("types that cannot be judged reliably are not blocked", () => {
    expect(matchesDeclaredType("application/octet-stream", text("anything"))).toBe(true);
    expect(matchesDeclaredType("video/mp4", text("anything"))).toBe(true);
  });
});

describe("concurrency helpers", () => {
  test("ByteBudget refuses over-capacity reservations and frees on release (idempotent)", () => {
    const b = new ByteBudget(100);
    const r1 = b.tryReserve(60)!;
    expect(b.tryReserve(60)).toBeNull();
    r1();
    r1();
    expect(b.inUse).toBe(0);
    expect(b.tryReserve(100)).not.toBeNull();
  });
});

/** End to end against a real server with tiny limits. */
const PORT = 4581;
const BASE = `http://localhost:${PORT}`;
let proc: ReturnType<typeof Bun.spawn>;
const ORIGIN = "http://localhost:3000";
let cookie = "";
let docId = "";
const MB = 1024 * 1024;

const upload = (body: any, mime = "application/octet-stream", extra: Record<string, string> = {}, doc = docId) =>
  fetch(`${BASE}/api/docs/${doc}/media`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": mime, "X-File-Name": "f.bin", ...extra },
    body,
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  } as any);

beforeAll(async () => {
  await assertPortAvailable(PORT);
  proc = Bun.spawn(["bun", "src/index.ts"], {
    cwd: import.meta.dir + "/..",
    env: { ...process.env, NODE_ENV: "test", DATABASE_URL: "", PGLITE_DATA_DIR: "memory://", PORT: String(PORT), MAX_MEDIA_MB: "1", MAX_DOC_MEDIA_MB: "3" },
    stdout: "pipe",
    stderr: "pipe",
  });
  await waitForHealth(proc, PORT);
  const r = await fetch(`${BASE}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Up", email: "up@t.dev", password: "password123" }),
  });
  cookie = r.headers.getSetCookie().find((c) => c.startsWith("coherence_token="))!.split(";")[0];
  const d = await fetch(`${BASE}/api/docs`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Files", category: "note", workspace: "" }),
  });
  docId = ((await d.json()) as any).doc.id;
}, 30_000);
afterAll(async () => { await stopChild(proc); });

describe("upload limits end to end", () => {
  test("a normal file is accepted", async () => {
    expect((await upload(PNG, "image/png")).status).toBe(200);
  });

  test("a file over the per-file limit is refused (declared length)", async () => {
    expect((await upload(new Uint8Array(MB + 1))).status).toBe(413);
  });

  test("a chunked stream with no Content-Length over the limit is refused", async () => {
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent >= 8) return c.close();
        sent++;
        c.enqueue(new Uint8Array(256 * 1024));
      },
    });
    expect((await upload(stream)).status).toBe(413);
  });

  test("mislabelled content is refused with 415", async () => {
    expect((await upload(text("<script>alert(1)</script>"), "image/png")).status).toBe(415);
    expect((await upload(text("<script>alert(1)</script>"), "application/pdf")).status).toBe(415);
  });

  test("viewers and strangers still cannot upload", async () => {
    const r = await fetch(`${BASE}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Zed", email: "zed@t.dev", password: "password123" }),
    });
    const zed = r.headers.getSetCookie().find((c) => c.startsWith("coherence_token="))!.split(";")[0];
    const res = await fetch(`${BASE}/api/docs/${docId}/media`, {
      method: "POST",
      headers: { Cookie: zed, Origin: ORIGIN, "Content-Type": "image/png" },
      body: PNG,
    });
    expect(res.status).toBe(404);
  });

  test("concurrent uploads can never push a document past its total quota", async () => {
    const d = await fetch(`${BASE}/api/docs`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Quota", category: "note", workspace: "" }),
    });
    const qdoc = ((await d.json()) as any).doc.id;
    // quota is 3 MB; ten parallel ~0.9 MB uploads -> at most 3 can fit
    const size = Math.floor(0.9 * MB);
    const results = await Promise.all(Array.from({ length: 10 }, () => upload(new Uint8Array(size).fill(7), "application/octet-stream", {}, qdoc)));
    const ok = results.filter((r) => r.status === 200).length;
    const refused = results.filter((r) => r.status === 413).length;
    expect(ok).toBe(3);
    expect(ok + refused).toBe(10);
    const list = (await (await fetch(`${BASE}/api/docs/${qdoc}/media`, { headers: { Cookie: cookie } })).json()) as any;
    const total = list.media.reduce((n: number, m: any) => n + m.size, 0);
    expect(total).toBeLessThanOrEqual(3 * MB);
  }, 30_000);

  test("oversized JSON bodies are refused too", async () => {
    const big = JSON.stringify({ title: "x".repeat(2 * MB), category: "note", workspace: "" });
    const r = await fetch(`${BASE}/api/docs`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: big,
    });
    expect(r.status).toBe(413);
  });
});
