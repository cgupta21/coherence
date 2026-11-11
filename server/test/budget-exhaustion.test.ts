import { afterAll, beforeAll, describe, expect, test } from "bun:test";

/** Budget = 3 MB with 1 MB files: a chunked upload reserves 3 MB (the worst case), a known-length one 2 MB. */
const PORT = 4621;
const BASE = `http://localhost:${PORT}`;
const ORIGIN = "http://localhost:3000";
const MB = 1024 * 1024;
let proc: ReturnType<typeof Bun.spawn>;
let cookie = "";
let docId = "";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const upload = (body: any) =>
  fetch(`${BASE}/api/docs/${docId}/media`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "image/png", "X-File-Name": "a.png" },
    body,
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  } as any);

/** A chunked upload that stays open until `gate` is resolved. */
function heldUpload() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let started!: () => void;
  const startedP = new Promise<void>((r) => (started = r));
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      c.enqueue(PNG);
      started();
      await gate;
      c.close();
    },
  });
  return { response: upload(body), release, started: startedP };
}

beforeAll(async () => {
  proc = Bun.spawn(["bun", "src/index.ts"], {
    cwd: import.meta.dir + "/..",
    env: { ...process.env, NODE_ENV: "test", DATABASE_URL: "", PGLITE_DATA_DIR: "memory://", PORT: String(PORT), MAX_MEDIA_MB: "1", MAX_DOC_MEDIA_MB: "50", MAX_INFLIGHT_UPLOAD_MB: "3" },
    stdout: "ignore",
    stderr: "inherit",
  });
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) break;
    } catch {}
    await Bun.sleep(100);
  }
  const r = await fetch(`${BASE}/api/auth/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Bud", email: "bud@t.dev", password: "password123" }) });
  cookie = r.headers.getSetCookie().find((c) => c.startsWith("coherence_token="))!.split(";")[0];
  const d = await fetch(`${BASE}/api/docs`, { method: "POST", headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify({ title: "B", category: "note", workspace: "" }) });
  docId = ((await d.json()) as any).doc.id;
}, 30_000);
afterAll(() => proc.kill());

describe("upload memory budget under pressure", () => {
  test("while one upload holds the whole budget, others are rejected with 503; once it finishes, uploads work again", async () => {
    const held = heldUpload();
    await held.started;
    await Bun.sleep(100); // the server has reserved by now
    const rejected = await Promise.all([upload(PNG), upload(PNG), upload(new Blob([PNG]))]);
    expect(rejected.map((r) => r.status)).toEqual([503, 503, 503]);
    held.release();
    expect((await held.response).status).toBe(200);
    expect((await upload(PNG)).status).toBe(200); // budget was returned
  });

  test("a rejected (503) request does not leak or consume budget or quota", async () => {
    const held = heldUpload();
    await held.started;
    await Bun.sleep(100);
    for (let i = 0; i < 20; i++) expect((await upload(PNG)).status).toBe(503);
    held.release();
    await held.response;
    // if the 20 rejections had reserved anything, this would still be refused
    for (let i = 0; i < 3; i++) expect((await upload(PNG)).status).toBe(200);
  });

  test("failed uploads (415, oversize stream) give their reservation back", async () => {
    for (let i = 0; i < 12; i++) {
      expect((await upload(new TextEncoder().encode("<html>"))).status).toBe(415);
      let sent = 0;
      const big = new ReadableStream<Uint8Array>({
        pull(c) {
          if (sent++ >= 6) return c.close();
          c.enqueue(new Uint8Array(512 * 1024));
        },
      });
      expect((await upload(big)).status).toBe(413);
    }
    expect((await upload(PNG)).status).toBe(200);
  });

  test("simultaneous known-length uploads never exceed the budget: each is either accepted or told to retry", async () => {
    const file = new Uint8Array(MB - 64); // reserves ~2 MB each; capacity 3 MB allows only one at a time
    file.set(PNG);
    const results = await Promise.all(Array.from({ length: 6 }, () => upload(new Blob([file]))));
    const statuses = results.map((r) => r.status);
    expect(statuses.every((s) => s === 200 || s === 503)).toBe(true);
    expect(statuses.filter((s) => s === 200).length).toBeGreaterThanOrEqual(1);
    expect((await upload(new Blob([file]))).status).toBe(200); // fully released afterwards
  });
});
