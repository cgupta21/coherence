import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { captureChild, stopChild, testFetch, waitForExit, waitForHealth } from "./process-helper";

const origin = "http://localhost:3000";
const cwd = resolve(import.meta.dir, "..");
const doc = "/api/docs/sc05a-document";
const authority = doc + "/authority";
const format = "anchored-slices/1";
type Fence = { format: string; generation: string; revision: number; digest: string };
type Checkpoint = Fence & { role: string; update: string };
type Receipt = Fence & { id: string };
type SubmissionResult = { duplicate: boolean; receipt: Receipt };
type History = { base: Fence; writerId: string; undo: boolean; redo: boolean };
const fence = ({ format, generation, revision, digest }: Fence) => ({ format, generation, revision, digest });

async function localPort() {
  return new Promise<number>((resolve, reject) => {
    const listener = createServer().once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const address = listener.address();
      if (!address || typeof address === "string") { listener.close(); reject(new Error("No test port")); return; }
      listener.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}

async function reply<T>(response: Response, status = 200): Promise<T> {
  if (response.status !== status) throw new Error("Expected HTTP " + status + ", received " + response.status + " " + await response.text());
  return response.json() as Promise<T>;
}
const insert = (at: number, text: string) => ({
  kind: "steps", steps: [{ stepType: "replace", from: at, to: at, slice: { content: [{ type: "text", text }] } }],
});

test("SQL command authority authenticates, fences, persists atomically and replays after restart", async () => {
  const directory = mkdtempSync(join(tmpdir(), "coherence-sc05a-"));
  const env = { ...process.env, NODE_ENV: "test", DATABASE_URL: "", TEST_DATABASE_URL: "", PGLITE_DATA_DIR: directory,
    CLIENT_ORIGIN: origin, JWT_SECRET: randomBytes(32).toString("hex"), SINGLE_INSTANCE_LOCK: "off",
  };
  let child: ReturnType<typeof Bun.spawn> | undefined;
  let url = "";
  const fixture = async (action: string) => {
    const command = Bun.spawn([process.execPath, "test/command-fixture.ts", action], { cwd, env, stdout: "pipe", stderr: "pipe" });
    const output = captureChild(command);
    const code = await waitForExit(command, "SC-05A fixture");
    if (code !== 0) throw new Error("Fixture " + action + " failed: " + output.stderr);
    return output.stdout.trim().split(/\r?\n/).at(-1);
  };
  const start = async (enabled: boolean) => {
    const port = await localPort();
    child = Bun.spawn([process.execPath, "src/index.ts"], { cwd, env: { ...env, PORT: String(port),
      COHERENCE_EXPERIMENTAL_AUTHORITY: enabled ? "1" : "0" }, stdout: "pipe", stderr: "pipe" });
    await waitForHealth(child, port);
    url = "http://localhost:" + port;
  };
  const request = (path: string, cookie?: string, method = "GET", body?: object, csrf = origin) =>
    testFetch(url + path, { method, headers: { Origin: csrf, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
  const login = async (role: string) => {
    const response = await request("/api/auth/login", undefined, "POST", { email: role + "@example.test", password: "synthetic-phase05-pass" });
    await reply(response);
    return response.headers.get("set-cookie")!.split(";")[0];
  };
  const head = async (cookie: string) => reply<Checkpoint>(await request(authority, cookie));
  const history = (cookie: string, writerId: string) => request(authority + `/writers/${writerId}/history`, cookie);
  const register = async (cookie: string, base: Fence, clientId: string, path = authority) =>
    reply<{ writerId: string }>(await request(path + "/writers", cookie, "POST", { base: fence(base), clientId }));
  const submit = (cookie: string, writerId: string, base: Fence, id: string, command: object, path = authority) =>
    request(path + "/commands", cookie, "POST", { writerId, base: fence(base), id, command });
  const rawUpgrade = (cookie: string) => testFetch(url + "/ws?doc=sc05a-document", {
    headers: { Cookie: cookie, Origin: origin, Connection: "Upgrade", Upgrade: "websocket",
      "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": randomBytes(16).toString("base64") },
  });
  const upload = (cookie: string) => testFetch(url + doc + "/media", {
    method: "POST", headers: { Origin: origin, Cookie: cookie, "Content-Type": "image/png", "X-File-Name": "fixture.png" },
    body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aAm0AAAAASUVORK5CYII=", "base64"),
  });

  try {
    await fixture("seed");
    await start(true);
    const owner = await login("owner"), editor = await login("editor"), viewer = await login("viewer"), outsider = await login("outsider");
    const initial = await head(owner);
    expect(initial).toMatchObject({ format, revision: 0, role: "owner" });
    expect((await head(viewer)).role).toBe("viewer");
    await reply(await request(authority), 401);
    await reply(await request(authority, outsider), 404);
    await reply(await request("/api/docs/sc05a-legacy/authority", owner), 409);
    const invalidFormat = await reply<{ code: string }>(await request("/api/docs/sc05a-invalid/authority", owner), 409);
    expect(invalidFormat.code).toBe("checkpoint-format");
    await reply(await request(authority + "/writers", viewer, "POST", { base: fence(initial), clientId: "viewer" }), 403);
    await reply(await request(authority + "/writers", owner, "POST", { base: fence(initial), clientId: "csrf" }, "https://foreign.invalid"), 403);
    await reply(await request("/api/ws-ticket", owner, "POST", { docId: "sc05a-document" }), 409);
    expect((await rawUpgrade(owner)).status).toBe(409);
    expect((await upload(viewer)).status).toBe(403);
    const newAsset = await reply<{ media: { url: string } }>(await upload(owner));
    expect((await request(newAsset.media.url, viewer)).status).toBe(200);
    await reply(await request(newAsset.media.url, outsider), 404);
    await reply(await request(doc + "/snapshots", owner, "POST", { name: "Stock snapshot" }), 409);
    await reply(await request(doc + "/snapshots/old/restore", owner, "POST", {}), 409);
    await reply(await request(doc, owner, "PATCH", { category: "doc" }), 409);

    const a = await register(owner, initial, "owner-tab"), b = await register(editor, initial, "editor-tab");
    expect(await register(owner, initial, "owner-tab")).toEqual(a);
    const anotherOwnerCredential = await login("owner");
    expect(await reply<History>(await history(owner, a.writerId))).toEqual({
      base: fence(initial), writerId: a.writerId, undo: false, redo: false,
    });
    await reply(await history(anotherOwnerCredential, a.writerId), 403);
    await reply(await history(editor, a.writerId), 403);
    await reply(await submit(anotherOwnerCredential, a.writerId, initial, "other-session", insert(2, "!")), 403);
    const separate = "/api/docs/sc05a-separate/authority";
    const separateBase = await reply<Checkpoint>(await request(separate, owner));
    await reply(await submit(owner, a.writerId, separateBase, "other-document", insert(2, "!"), separate), 403);
    const separateWriter = await register(owner, separateBase, "separate-editor", separate);
    await reply(await submit(owner, separateWriter.writerId, separateBase, "stable-source-join",
      { kind: "steps", steps: [{ stepType: "replace", from: 6, to: 8, structure: true }] }, separate));
    expect((await reply<{ doc: { content: string } }>(await request("/api/docs/sc05a-separate", owner))).doc.content)
      .toBe("AlphaBravo");
    await reply(await submit(viewer, b.writerId, initial, "viewer-write", insert(2, "!")), 403);
    await reply(await submit(owner, a.writerId, { ...initial, format: "legacy-yjs" }, "bad-format", insert(2, "!")), 400);
    await reply(await submit(owner, a.writerId, { ...initial, digest: "0".repeat(64) }, "bad-digest", insert(2, "!")), 409);
    await reply(await submit(owner, a.writerId, initial, "over-limit", insert(2, "x".repeat(65_536))), 413);
    let nested: unknown = "malformed fixture";
    for (let i = 0; i < 140; i++) nested = [nested];
    const depth = await reply<{ code: string; error: string }>(
      await submit(owner, a.writerId, initial, "invalid-depth", { kind: "steps", steps: [nested] }), 400);
    expect(depth).toMatchObject({ code: "invalid-command", error: "Command nesting exceeds the supported depth" });
    expect(await head(owner)).toEqual(initial);

    const concurrent = [
      { cookie: owner, writerId: a.writerId, base: initial, id: "actor-command", command: insert(2, "A") },
      { cookie: editor, writerId: b.writerId, base: initial, id: "peer-command", command: insert(2, "B") },
    ];
    const results = await Promise.all(concurrent.map(entry => submit(entry.cookie, entry.writerId, entry.base, entry.id, entry.command)));
    const winnerIndex = results.findIndex(response => response.status === 200);
    expect(winnerIndex).toBeGreaterThanOrEqual(0);
    const winner = concurrent[winnerIndex];
    const accepted = await reply<SubmissionResult>(results[winnerIndex]);
    const loser = await reply<{ code: string }>(results[1 - winnerIndex], 409);
    expect(loser.code).toBe("stale-revision");
    expect(accepted.duplicate).toBe(false);
    const exact = () => submit(winner.cookie, winner.writerId, initial, winner.id, winner.command);
    expect(await reply<SubmissionResult>(await exact())).toEqual({ ...accepted, duplicate: true });
    await reply(await submit(winner.cookie, winner.writerId, initial, winner.id, insert(2, "?")), 409);
    const first = await head(owner);
    expect(first.revision).toBe(1);

    const invalid = { kind: "steps", steps: [...insert(2, "Not saved").steps, { stepType: "unsupported" }] };
    await reply(await submit(owner, a.writerId, first, "compound-invalid", invalid), 400);
    const decorated = insert(2, "Not saved");
    Object.assign(decorated.steps[0], { ignoredFixtureMetadata: "outside-the-command-contract" });
    await reply(await submit(owner, a.writerId, first, "unrecognized-step-fields", decorated), 400);
    await reply(await submit(owner, a.writerId, first, "rollback-fixture", insert(2, "Never persisted")), 500);
    expect(await head(owner)).toEqual(first);
    const image = (asset: number) => ({ kind: "steps", steps: [{ stepType: "replace", from: 8, to: 8,
      slice: { content: [{ type: "image", attrs: { src: "/api/media/11b44031-7c07-4716-a21e-74b426634ac" + asset,
        name: "Synthetic image", alt: "Synthetic image", size: 1 } }] },
    }] });
    // The first paragraph is six UTF-16 units after the winning insertion.
    const foreign = await reply<{ code: string }>(await submit(owner, a.writerId, first, "foreign-media", image(2)), 403);
    expect(foreign.code).toBe("media-not-in-document");
    await reply(await submit(owner, a.writerId, first, "ours-media", image(1)));
    const second = await head(owner);

    await stopChild(child); child = undefined;
    expect(JSON.parse((await fixture("inspect"))!)).toMatchObject({ entries: 2, receipts: 2, archives: 0, heads: 1 });
    await start(true);
    expect(await head(owner)).toEqual(second);
    expect(await reply<SubmissionResult>(await exact())).toEqual({ ...accepted, duplicate: true });
    await reply(await submit(owner, a.writerId, second, "selective-undo", { kind: "undo" }));
    const afterUndo = await head(owner);
    expect(await reply<History>(await history(owner, a.writerId))).toMatchObject({ base: fence(afterUndo), redo: true });
    expect(await reply<History>(await history(editor, b.writerId))).toEqual({
      base: fence(afterUndo), writerId: b.writerId, undo: winnerIndex === 1, redo: false,
    });
    expect(await reply(await submit(editor, b.writerId, afterUndo, "peer-empty-redo", { kind: "redo" }), 400))
      .toMatchObject({ code: "history-empty" });
    const docResponse = await reply<{ doc: { content: string } }>(await request(doc, owner));
    expect(docResponse.doc.content).toBe(winnerIndex === 0 ? "AAlpha\nBravo" : "ABlpha\nBravo");
    await reply(await submit(owner, a.writerId, afterUndo, "selective-redo", { kind: "redo" }));
    const beforeSeal = await head(owner);
    expect(await reply(await submit(owner, a.writerId, afterUndo, "stale-empty-redo", { kind: "redo" }), 409))
      .toMatchObject({ code: "history-empty" });
    expect(await head(owner)).toEqual(beforeSeal);
    await reply(await request(authority + "/seal", editor, "POST", { base: fence(beforeSeal), revokeOutstanding: true }), 403);
    await reply(await request(authority + "/seal", owner, "POST", { base: fence(beforeSeal) }), 409);
    for (const [cookie, writerId] of [[owner, a.writerId], [editor, b.writerId]]) {
      await reply(await request(authority + "/acknowledge", cookie, "POST",
        { writerId, base: fence(beforeSeal), pending: 0, undoThrough: beforeSeal.revision }));
    }
    await reply(await submit(owner, a.writerId, beforeSeal, "closed-undo", { kind: "undo" }), 409);
    const newBase = await reply<Fence>(await request(authority + "/seal", owner, "POST", { base: fence(beforeSeal) }));
    expect(newBase.generation).not.toBe(beforeSeal.generation);
    expect(newBase.revision).toBe(0);
    expect(await reply<History>(await history(owner, a.writerId))).toEqual({
      base: fence(newBase), writerId: a.writerId, undo: false, redo: false,
    });
    const stale = await reply<{ code: string }>(await submit(editor, b.writerId, beforeSeal, "late-write", insert(1, "!")), 409);
    expect(stale.code).toBe("generation-mismatch");
    expect(await reply<SubmissionResult>(await exact())).toEqual({ ...accepted, duplicate: true });

    const editorNow = await register(editor, newBase, "after-seal");
    expect(await reply<History>(await history(editor, editorNow.writerId))).toMatchObject({
      base: fence(newBase), undo: false, redo: false,
    });
    await reply(await request(doc + "/collaborators", owner, "POST", { email: "editor@example.test", role: "viewer" }));
    await reply(await submit(editor, editorNow.writerId, newBase, "downgraded", insert(2, "!")), 403);
    await reply(await request(doc + "/collaborators", owner, "POST", { email: "editor@example.test", role: "editor" }));
    await reply(await request(doc + "/collaborators/fixture-editor", owner, "DELETE"));
    await reply(await request(authority, editor), 404);
    await reply(await submit(editor, editorNow.writerId, newBase, "removed-membership", insert(2, "!")), 404);
    await reply(await request(doc + "/collaborators", owner, "POST", { email: "editor@example.test", role: "editor" }));
    await reply(await request("/api/auth/logout", editor, "POST"));
    await reply(await submit(editor, editorNow.writerId, newBase, "revoked-session", insert(2, "!")), 401);
    const relogged = await login("editor");
    await reply(await submit(relogged, editorNow.writerId, newBase, "old-lease", insert(2, "!")), 403);
    const newEditorWriter = await register(relogged, newBase, "new-editor");
    await reply(await submit(relogged, newEditorWriter.writerId, newBase, "before-account-delete", insert(1, "Peer ")));
    const challenge = await reply<{ challenge: string }>(
      await request("/api/me/delete-account/challenge", relogged, "POST", { email: "editor@example.test" }));
    await reply(await request("/api/me/delete-account", relogged, "POST",
      { ...challenge, email: "editor@example.test", confirmation: "DELETE" }));
    await reply(await request(authority, relogged), 401);

    const retained = await head(owner);
    const ownerNow = await register(owner, retained, "new-owner");
    const repeat = () => submit(owner, ownerNow.writerId, retained, "after-account-delete", insert(2, "!"));
    const twinReceipts = await Promise.all((await Promise.all([repeat(), repeat()])).map(response => reply<SubmissionResult>(response)));
    expect(twinReceipts.map(result => result.duplicate).sort()).toEqual([false, true]);
    expect(twinReceipts[0].receipt).toEqual(twinReceipts[1].receipt);
    const beforeTrash = await head(owner);
    expect((await reply<{ doc: { content: string } }>(await request(doc, owner))).doc.content).toMatch(/^P!eer /);
    await reply(await request(doc, owner, "DELETE"));
    await reply(await submit(owner, ownerNow.writerId, beforeTrash, "in-trash", insert(2, "!")), 404);
    await reply(await request(doc + "/restore", owner, "POST", {}));
    const restored = await head(owner);
    expect(restored.generation).not.toBe(beforeTrash.generation);
    expect(restored.update).toBe(beforeTrash.update);
    await reply(await submit(owner, ownerNow.writerId, beforeTrash, "after-trash-old-generation", insert(2, "!")), 409);

    await stopChild(child); child = undefined;
    expect(JSON.parse((await fixture("inspect"))!)).toMatchObject({ entries: 6, archives: 2, changed_archives: 2, erased_writer_rows: 0, heads: 1 });
    await start(false);
    await reply(await request(authority, owner), 404);
    expect((await rawUpgrade(owner)).status).toBe(409);
    await reply(await request("/api/ws-ticket", owner, "POST", { docId: "sc05a-document" }), 409);
    await reply(await request(doc, owner, "DELETE"));
    await reply(await request(doc + "/permanent", owner, "DELETE"));
    await reply(await request("/api/docs", owner, "POST", { id: "sc05a-document" }), 409);
    await stopChild(child); child = undefined;
    expect(JSON.parse((await fixture("inspect"))!)).toMatchObject({
      entries: 0, receipts: 0, archives: 0, erased_writer_rows: 0, heads: 0, tombstones: 1,
    });
  } finally {
    await stopChild(child);
    expect(dirname(resolve(directory))).toBe(resolve(tmpdir()));
    rmSync(directory, { recursive: true, force: true });
  }
}, 90_000);
