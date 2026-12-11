import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { captureChild, stopChild, testFetch, waitForExit, waitForHealth } from "./process-helper";

type Fence = { format: string; generation: string; revision: number; digest: string };
type Receipt = { receipt: Fence & { id: string }; duplicate: boolean };
const insert = (from: number, text: string) => ({ stepType: "replace", from, to: from,
  slice: { content: [{ type: "text", text }] } });
const split = (from: number) => ({ stepType: "replace", from, to: from, structure: true,
  slice: { content: [{ type: "paragraph" }, { type: "paragraph" }], openStart: 1, openEnd: 1 } });
const port = () => new Promise<number>((accept, reject) => {
  const server = createServer().once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    server.close(error => error || !address || typeof address === "string" ?
      reject(error ?? new Error("No fixture port")) : accept(address.port));
  });
});

async function offlineAuthority(native?: string) {
  if (native) {
    const url = new URL(native);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || !/^\/coherence_sc05b_[a-z0-9_]+$/.test(url.pathname)) {
      throw new Error("Expected a disposable loopback PostgreSQL fixture");
    }
  }
  const data = mkdtempSync(join(tmpdir(), "coherence-sc05a-offline-"));
  const cwd = resolve(import.meta.dir, "..");
  const listen = await port();
  const origin = "http://localhost:" + listen;
  const env = { ...process.env, NODE_ENV: "test", DATABASE_URL: "", TEST_DATABASE_URL: native ?? "", PGLITE_DATA_DIR: data,
    CLIENT_ORIGIN: origin, JWT_SECRET: randomBytes(32).toString("hex"), SINGLE_INSTANCE_LOCK: "off",
    COHERENCE_EXPERIMENTAL_AUTHORITY: "1", PORT: String(listen) };
  let server: ReturnType<typeof Bun.spawn> | undefined;
  const start = async () => {
    server = Bun.spawn([process.execPath, "src/index.ts"], { cwd, env, stdout: "pipe", stderr: "pipe" });
    await waitForHealth(server, listen);
  };
  const call = (path: string, cookie?: string, body?: object, method = body ? "POST" : "GET") =>
    testFetch(origin + path, { method, headers: { Origin: origin, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
  async function json<T>(response: Response, status = 200): Promise<T> {
    const body = await response.text();
    if (response.status !== status) throw new Error("Expected " + status + ", got " + response.status + " " + body);
    return JSON.parse(body);
  }
  const doc = "/api/docs/sc05b-doc-5", authority = doc + "/authority";
  try {
    const fixture = Bun.spawn([process.execPath, "test/command-fixture.ts", "realtime"], { cwd, env, stdout: "pipe", stderr: "pipe" });
    const log = captureChild(fixture);
    if (await waitForExit(fixture, "offline fixture") !== 0) throw new Error(log.stderr);
    await start();
    async function login(index: number) {
      const response = await call("/api/auth/login", undefined, {
        email: "matrix-user-" + index + "@example.test", password: "synthetic-phase05-pass",
      });
      await json(response);
      return response.headers.get("set-cookie")!.split(";")[0];
    }
    const [actor, peer] = await Promise.all([login(0), login(1)]);
    const checkpoint = async () => {
      const { format, generation, revision, digest } = await json<Fence>(await call(authority, actor));
      return { format, generation, revision, digest };
    };
    const base = await checkpoint();
    const writer = async (cookie: string, name: string) =>
      (await json<{ writerId: string }>(await call(authority + "/writers", cookie, { base, clientId: name }))).writerId;
    const [mine, theirs] = await Promise.all([writer(actor, "author"), writer(peer, "peer")]);
    const queued = (writerId: string, id: string, ordinal: number, parent: string | null, ...steps: unknown[]) =>
      ({ writerId, base, id, command: { kind: "offline", ordinal, parent, edit: { kind: "steps", steps } } });
    const submit = (cookie: string, command: ReturnType<typeof queued>, status = 200) => call(authority + "/commands", cookie, command)
      .then(response => json<Receipt & { code?: string }>(response, status));
    const first = queued(mine, "split-a", 1, null, split(3));
    const conflicting = queued(theirs, "split-b", 1, null, split(3), insert(5, "BRANCH"));
    const dependent = queued(theirs, "dependent", 2, conflicting.id, insert(7, "lost-draft"));
    // The split moved Bravo's numeric offset on the author branch. Its
    // original source stays independent of either competing placement.
    const independent = queued(theirs, "independent", 3, dependent.id, insert(27, "!"));
    const before = process.memoryUsage.rss();
    const started = performance.now();
    const receipt = await submit(actor, first);
    expect((await submit(peer, conflicting, 409)).code).toBe("offline-conflict");
    expect((await submit(peer, dependent, 409)).code).toBe("offline-conflict");
    expect(await checkpoint()).toEqual({ ...base, revision: receipt.receipt.revision, digest: receipt.receipt.digest });
    await stopChild(server);
    await start();
    expect((await submit(actor, first)).duplicate).toBe(true);
    expect((await submit(peer, conflicting, 409)).code).toBe("offline-conflict");
    expect((await submit(peer, queued(theirs, "missing", 4, "absent", insert(2, "?")), 409)).code).toBe("offline-predecessor");
    const concurrent = await Promise.all([submit(peer, independent), submit(peer, independent)]);
    expect(concurrent.map(result => result.duplicate).sort()).toEqual([false, true]);
    expect(concurrent[0].receipt).toEqual(concurrent[1].receipt);
    expect((await submit(peer, { ...independent, id: "ordinal-collision" }, 409)).code).toBe("request-collision");
    const content = () => call(doc, actor).then(async response => (await json<{ doc: { content: string } }>(response)).doc.content);
    expect(await content()).toBe("Al\npha\nB!ravo");
    const beforeFailure = await checkpoint();
    const rollback = queued(mine, "rollback-fixture", 2, first.id, insert(2, "ROLLBACK"));
    await json(await call(authority + "/commands", actor, rollback), 500);
    expect(await checkpoint()).toEqual(beforeFailure);
    expect((await submit(actor, { ...rollback, id: "rollback-recovered" })).duplicate).toBe(false);
    expect(await content()).toBe("AROLLBACKl\npha\nB!ravo");
    const head = await checkpoint();
    const sealed = await json<Fence>(await call(authority + "/seal", actor, { base: head, revokeOutstanding: true }));
    expect(sealed.generation).not.toBe(head.generation);
    expect((await submit(peer, queued(theirs, "after-seal", 4, independent.id, insert(21, "?")), 409)).code).toBe("generation-mismatch");
    expect((await submit(peer, independent)).duplicate).toBe(true);
    expect(await checkpoint()).toEqual(sealed);
    await json(await call(doc + "/collaborators/matrix-user-1", actor, undefined, "DELETE"));
    await submit(peer, independent, 404);
    await json(await call(doc + "/collaborators", actor, { email: "matrix-user-1@example.test", role: "editor" }));
    expect((await submit(peer, independent, 403)).code).toBe("writer-not-registered");
    const { writerId: renewed } = await json<{ writerId: string }>(
      await call(authority + "/writers", peer, { base: sealed, clientId: "reinvited" }));
    const postSeal = { ...queued(renewed, "after-reinvite", 1, null, insert(1, "SHARED ")), base: sealed };
    await submit(peer, postSeal);
    const email = "matrix-user-1@example.test";
    const challenge = await json<{ challenge: string }>(await call("/api/me/delete-account/challenge", peer, { email }));
    await json(await call("/api/me/delete-account", peer, { ...challenge, email, confirmation: "DELETE" }));
    await submit(peer, postSeal, 401);
    expect(await content()).toBe("SHARED AROLLBACKl\npha\nB!ravo");
    const inspect = async () => {
      const child = Bun.spawn([process.execPath, "test/command-fixture.ts", "offline-inspect", renewed],
        { cwd, env, stdout: "pipe", stderr: "pipe" });
      const output = captureChild(child);
      if (await waitForExit(child, "offline persistence inspection") !== 0) throw new Error(output.stderr);
      const state = output.stdout.split(/\r?\n/).find(line => line.startsWith("{"));
      if (!state) throw new Error("Missing offline persistence result");
      return JSON.parse(state);
    };
    await stopChild(server);
    expect(await inspect()).toEqual({ authored: 2, writer_authored: 0, heads: 1 });
    await start();
    await json(await call(doc, actor, undefined, "DELETE"));
    await submit(actor, first, 404);
    await json(await call(doc + "/permanent", actor, undefined, "DELETE"));
    await json(await call("/api/auth/logout", actor, {}));
    await submit(actor, first, 401);
    await stopChild(server);
    expect(await inspect()).toEqual({ authored: 0, writer_authored: 0, heads: 0 });
    console.info("Offline authority, restart and rollback: " + (performance.now() - started).toFixed(1) +
      " ms, test worker RSS delta " + ((process.memoryUsage.rss() - before) / 1024 ** 2).toFixed(1) + " MiB");
  } finally {
    await stopChild(server);
    expect(dirname(resolve(data))).toBe(resolve(tmpdir()));
    rmSync(data, { recursive: true, force: true });
  }
}

test("PGlite offline authorship retains conflicts, deduplicates, fences and rolls back", () => offlineAuthority(), 60_000);
const native = process.env.SC05C_PG_TEST_URL?.trim();
test.skipIf(!native)("native PostgreSQL offline authorship retains conflicts, deduplicates, fences and rolls back", () => offlineAuthority(native), 60_000);
