import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";
import { liftListItem, splitListItem, wrapInList } from "@tiptap/pm/schema-list";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import * as Y from "yjs";
import { AuthorityError, RichFixtureAuthority, type Fence, type Submission } from "./authority";
import { serveRichFixtureAuthority } from "./authority-fixture";
import { RichBodyDoc } from "./crdt-model";
import { legacyRichSchema } from "./legacy-schema";
import { planRichTransactions, projectRichDoc } from "./transactions";

type Head = ReturnType<RichFixtureAuthority["view"]>;
const alice = "alice", bob = "bob";
const base = ({ generation, revision, digest }: Head): Fence => ({ generation, revision, digest });
const fails = (code: string) => (error: unknown) => error instanceof AuthorityError && error.code === code;

function fixture(t: TestContext, limits?: ConstructorParameters<typeof RichFixtureAuthority>[1]["limits"]) {
  const directory = mkdtempSync(join(tmpdir(), "coherence-sc04b-authority-"));
  const connections = new Set<RichFixtureAuthority>();
  t.after(() => {
    for (const connection of connections) connection.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    rmSync(directory, { recursive: true, force: true });
  });
  const open = () => {
    const connection = new RichFixtureAuthority(join(directory, "authority.sqlite"), { category: "doc", writers: [alice, bob], limits });
    connections.add(connection);
    return connection;
  };
  const close = (connection: RichFixtureAuthority) => {
    connection.close();
    connections.delete(connection);
  };
  return { authority: open(), open, close };
}

function withDoc<T>(head: Head, run: (model: RichBodyDoc) => T) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Buffer.from(head.update, "base64"));
    const model = new RichBodyDoc(doc);
    try { return run(model); }
    finally { model.destroy(); }
  } finally { doc.destroy(); }
}

function stateOf(model: RichBodyDoc, at = 1) {
  const { doc } = projectRichDoc(model);
  return EditorState.create({ doc, selection: TextSelection.create(doc, at) });
}

function request(head: Head, id: string, edit: (model: RichBodyDoc) => Transaction): Submission {
  const steps = withDoc(head, model => edit(model).steps.map(step => step.toJSON()));
  return { id, base: base(head), command: { kind: "steps", steps } };
}

function insert(authority: RichFixtureAuthority, writer: string, id: string, text: string, at = 1) {
  const initial = authority.view(writer);
  const edit = request(initial, id, model => stateOf(model, at).tr.insertText(text, at));
  authority.submit(writer, edit);
  return edit;
}

function listEdit(model: RichBodyDoc, position: number, kind: "bulletList" | "orderedList" | "split" | "lift") {
  let edit: Transaction | undefined;
  const command = kind === "split" ? splitListItem(legacyRichSchema.nodes.listItem)
    : kind === "lift" ? liftListItem(legacyRichSchema.nodes.listItem) : wrapInList(legacyRichSchema.nodes[kind]);
  assert.equal(command(stateOf(model, position), tr => { edit = tr; }), true);
  assert.ok(edit);
  return edit;
}

test("the authority admits one competing structural command and persistently deduplicates its request", t => {
  const { authority, open } = fixture(t);
  authority.attach(alice);
  authority.attach(bob);
  insert(authority, alice, "initial", "Keep");
  const shared = authority.view(alice);
  const actor = request(shared, "wrap-a", model => listEdit(model, 2, "bulletList"));
  const peer = request(shared, "wrap-b", model => listEdit(model, 2, "orderedList"));
  const secondConnection = open();
  const accepted = authority.submit(alice, actor);
  assert.equal(accepted.duplicate, false);
  assert.throws(() => secondConnection.submit(bob, peer), fails("stale-revision"));
  assert.deepEqual(secondConnection.submit(alice, actor), { receipt: accepted.receipt, duplicate: true });
  assert.equal(actor.command.kind, "steps");
  const reordered = {
    ...actor, command: { kind: "steps", steps: actor.command.steps.map(step =>
      Object.fromEntries(Object.entries(step as Record<string, unknown>).reverse())) },
  };
  assert.deepEqual(secondConnection.submit(alice, reordered), { receipt: accepted.receipt, duplicate: true });
  assert.throws(() => secondConnection.submit(alice, { ...peer, id: actor.id }), fails("request-collision"));
  const saved = secondConnection.view(bob);
  assert.equal(saved.revision, 2);
  withDoc(saved, model => {
    assert.equal(projectRichDoc(model).doc.childCount, 1);
    assert.equal(projectRichDoc(model).doc.child(0).type.name, "bulletList");
    assert.equal(projectRichDoc(model).doc.textContent, "Keep");
  });
});

test("a checkpoint keeps identity and requires the exact durable frontier or explicit revocation", t => {
  const { authority, open, close } = fixture(t);
  authority.attach(alice);
  authority.attach(bob);
  const original = insert(authority, alice, "base", "LeftRight");
  const offlineBase = authority.view(bob);
  const pending = request(offlineBase, "long-disconnected", model => stateOf(model, 7).tr.insertText("!", 7));
  const offlineText = withDoc(offlineBase, model => {
    model.apply(planRichTransactions(model, [stateOf(model, 7).tr.insertText("!", 7)]));
    return Buffer.from(Y.encodeStateAsUpdate(model.doc)).toString("base64");
  });
  insert(authority, alice, "latest", "online ", 1);
  const latest = authority.view(alice);
  assert.throws(() => authority.acknowledge(bob, base(offlineBase), 0, offlineBase.revision), fails("stale-revision"));
  assert.throws(() => authority.acknowledge(bob, base(latest), 1, latest.revision), fails("invalid-frontier"));
  authority.acknowledge(alice, base(latest), 0, latest.revision);
  assert.throws(() => authority.seal(base(latest)), fails("frontier-incomplete"));
  close(authority);

  const reopened = open();
  assert.throws(() => reopened.seal(base(latest)), fails("frontier-incomplete"));
  const next = reopened.seal(base(latest), [bob]);
  assert.notEqual(next.generation, latest.generation);
  assert.equal(next.revision, 0);
  assert.deepEqual(Buffer.from(next.update, "base64"), Buffer.from(latest.update, "base64"));
  assert.throws(() => reopened.submit(bob, pending), fails("generation-mismatch"));
  assert.throws(() => reopened.submit(bob, { id: "raw", base: base(next), command: { kind: "raw", update: offlineText } }), fails("invalid-command"));
  assert.equal(reopened.submit(alice, original).duplicate, true, "old accepted requests only get their original receipt");
  assert.throws(() => reopened.submit(bob, { ...pending, id: "unattached", base: base(next) }), fails("unattached"));
  reopened.attach(bob);
  assert.throws(() => reopened.submit(bob, { id: "try-old-undo", base: base(next), command: { kind: "undo" } }), fails("undo-horizon"));
  reopened.acknowledge(bob, base(next), 0, next.revision);
  const later = reopened.seal(base(next));
  close(reopened);
  const afterRestart = open();
  assert.throws(() => afterRestart.submit(bob, pending), fails("generation-mismatch"));

  const draft = { document: "synthetic", base: base(offlineBase), update: offlineText, pending: [pending] };
  const recovery = afterRestart.recovery(bob, draft);
  assert.deepEqual(recovery.original, draft);
  assert.equal(recovery.sealed?.digest, latest.digest);
  assert.deepEqual(recovery.active, later);
  assert.equal(recovery.disposition, "review-required");
  const detached = { ...offlineBase, update: recovery.original.update };
  assert.equal(withDoc(detached, model => projectRichDoc(model).doc.textContent), "LeftRi!ght");
  assert.equal(withDoc(afterRestart.view(bob), model => projectRichDoc(model).doc.textContent), "online LeftRight");
});

test("restart replays per-writer selective undo and redo with unchanged item IDs", t => {
  const { authority, open, close } = fixture(t);
  authority.attach(alice);
  authority.attach(bob);
  insert(authority, alice, "alpha", "Alpha");
  let head = authority.view(alice);
  authority.submit(alice, request(head, "wrap", model => listEdit(model, 2, "bulletList")));
  head = authority.view(alice);
  authority.submit(alice, request(head, "split", model => {
    const paragraph = projectRichDoc(model).blocks.find(block => block.flowId)!;
    return listEdit(model, paragraph.pmEnd - 1, "split");
  }));
  head = authority.view(alice);
  const end = withDoc(head, model => projectRichDoc(model).blocks.filter(block => block.flowId)[1].pmPos + 1);
  insert(authority, bob, "beta", "Beta", end);
  head = authority.view(alice);
  const [list, first, second] = withDoc(head, model => {
    const [list] = model.state.body.root;
    assert.equal(list.kind, "block");
    const block = model.state.body.blocks[list.id];
    assert.equal(block.kind, "container");
    return [list, ...block.children] as const;
  });
  authority.submit(alice, { id: "move", base: base(head), command: {
    kind: "move", move: { slot: second, from: list.id, to: list.id, left: null, right: first },
  } });
  let beforeRestart = authority.view(alice);
  const editAt = withDoc(beforeRestart, model => projectRichDoc(model).blocks.find(block => block.flowId)!.pmEnd - 1);
  insert(authority, bob, "peer-in-moved-item", "!", editAt);
  beforeRestart = authority.view(alice);
  close(authority);

  const resumed = open();
  assert.deepEqual(resumed.view(alice), beforeRestart);
  resumed.submit(alice, { id: "undo-move", base: base(beforeRestart), command: { kind: "undo" } });
  const undone = resumed.view(alice);
  withDoc(undone, model => {
    assert.equal(projectRichDoc(model).doc.textContent, "AlphaBeta!");
    assert.equal(model.state.childrenOfParent.get(list.id)?.[1].id, second.id);
  });
  close(resumed);
  const again = open();
  again.submit(alice, { id: "redo-move", base: base(undone), command: { kind: "redo" } });
  const redone = again.view(alice);
  withDoc(redone, model => {
    assert.equal(projectRichDoc(model).doc.textContent, "Beta!Alpha");
    assert.equal(model.state.childrenOfParent.get(list.id)?.[0].id, second.id);
  });
});

test("history limits preserve the last accepted checkpoint and sealing only clears the active replay horizon", t => {
  const { authority } = fixture(t, { commands: 2, checkpointBytes: 2048 });
  authority.attach(alice);
  const seed = authority.view(alice);
  const oversized = request(seed, "large", model => stateOf(model).tr.insertText("a".repeat(5000), 1));
  assert.throws(() => authority.submit(alice, oversized), fails("history-limit"));
  assert.deepEqual(authority.view(alice), seed);
  insert(authority, alice, "one", "1");
  insert(authority, alice, "two", "2");
  const full = authority.view(alice);
  const held = request(full, "three", model => stateOf(model).tr.insertText("3", 1));
  assert.throws(() => authority.submit(alice, held), fails("history-limit"));
  assert.deepEqual(authority.view(alice), full);
  authority.acknowledge(alice, base(full), 0, full.revision);
  const fresh = authority.seal(base(full));
  assert.equal(fresh.update, full.update);
  assert.throws(() => authority.submit(alice, held), fails("generation-mismatch"));
  authority.attach(alice);
  assert.throws(() => authority.submit(alice, { id: "fenced-undo", base: base(fresh), command: { kind: "undo" } }), fails("undo-horizon"));
  insert(authority, alice, "reviewed", "3");
  assert.equal(withDoc(authority.view(alice), model => projectRichDoc(model).doc.textContent), "321");
});

test("sealing retains formatting anchors and retired IDs and enforces a declared undo horizon immediately", t => {
  const { authority, open, close } = fixture(t);
  authority.attach(alice);
  insert(authority, alice, "retained", "Keep");
  authority.submit(alice, request(authority.view(alice), "style", model =>
    stateOf(model).tr.addMark(1, 4, legacyRichSchema.marks.bold.create())));
  authority.submit(alice, request(authority.view(alice), "wrap-retire", model => listEdit(model, 2, "bulletList")));
  const wrapped = authority.view(alice);
  const list = withDoc(wrapped, model => model.state.body.root[0]);
  assert.equal(list.kind, "block");
  const retire = request(wrapped, "retire", model => listEdit(model, 4, "lift"));
  const accepted = authority.submit(alice, retire);
  const before = authority.view(alice);
  const cursor = withDoc(before, model => {
    assert.equal(model.doc.getMap("sc04:retired-containers").has(list.id), true);
    const [slot] = model.state.body.root;
    assert.equal(slot.kind, "flow");
    return model.cursor(slot.id, 3, 1);
  });
  authority.acknowledge(alice, base(before), 0, before.revision);
  assert.throws(() => authority.submit(alice, { id: "past-horizon", base: base(before), command: { kind: "undo" } }), fails("undo-horizon"));
  close(authority);
  const reopened = open();
  const next = reopened.seal(base(before));
  close(reopened);
  const afterSealRestart = open();
  assert.deepEqual(afterSealRestart.view(alice), next);
  assert.deepEqual(afterSealRestart.submit(alice, retire), { receipt: accepted.receipt, duplicate: true });
  withDoc(afterSealRestart.view(alice), model => {
    assert.equal(model.doc.getMap("sc04:retired-containers").has(list.id), true);
    assert.equal(model.state.body.blocks[list.id], undefined);
    assert.deepEqual(model.resolveCursor(cursor), { flowId: cursor.flowId, anchor: 3, head: 1 });
    const styled = projectRichDoc(model).doc.firstChild!.firstChild!;
    assert.equal(styled.text, "Kee");
    assert.equal(styled.marks[0].type.name, "bold");
  });
});

test("archive budget exhaustion fails atomically and leaves prior checkpoints available for recovery", t => {
  const { authority } = fixture(t, { storageBytes: 5500 });
  let head = authority.attach(alice);
  const original = head;
  let sealed = 0;
  for (;;) {
    authority.acknowledge(alice, base(head), 0, head.revision);
    try {
      head = authority.seal(base(head));
      sealed++;
    } catch (error) {
      assert.equal(fails("history-limit")(error), true);
      break;
    }
    head = authority.attach(alice);
    assert.ok(sealed < 32, "a small archive must reach its explicit cap");
  }
  assert.ok(sealed > 0);
  assert.deepEqual(authority.view(alice), head);
  const draft = { document: "synthetic", base: base(original), update: original.update, pending: [] };
  const recovery = authority.recovery(alice, draft);
  assert.deepEqual(recovery.sealed, original);
  assert.deepEqual(recovery.original, draft);
});

test("loopback admission authenticates writers, serializes conflicting requests and fences the sealed wire generation", async t => {
  const { authority } = fixture(t);
  const { url, close } = await serveRichFixtureAuthority(authority, "synthetic-operator", new Map([
    ["synthetic-writer-a", alice], ["synthetic-writer-b", bob],
  ]));
  t.after(close);
  const send = (path: string, token: string, value?: unknown) => fetch(url + path, {
    ...(value === undefined ? {} : { body: JSON.stringify(value), method: "POST" }),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
  });
  const a = "synthetic-writer-a", b = "synthetic-writer-b";
  assert.equal((await send("/checkpoint", "missing")).status, 401);
  assert.equal((await send("/attach", a, {})).status, 200);
  assert.equal((await send("/attach", b, {})).status, 200);
  const initial: Head = await (await send("/checkpoint", a)).json();
  const first = request(initial, "first", model => stateOf(model).tr.insertText("Kept"));
  const second = request(initial, "second", model => stateOf(model).tr.insertText("Other"));
  assert.equal((await send("/submit", a, { ...first, writer: bob })).status, 400);
  const submitted = await Promise.all([send("/submit", a, first), send("/submit", b, second)]);
  assert.deepEqual(submitted.map(result => result.status).sort(), [200, 409]);
  const current: Head = await (await send("/checkpoint", a)).json();
  for (const token of [a, b]) {
    assert.equal((await send("/acknowledge", token, { base: base(current), pending: 0, undoThrough: current.revision })).status, 200);
  }
  assert.equal((await send("/seal", a, { base: base(current), revoke: [] })).status, 403);
  const sealed = await send("/seal", "synthetic-operator", { base: base(current), revoke: [] });
  assert.equal(sealed.status, 200);
  const result: Head = await sealed.json();
  assert.equal(result.update, current.update);
  assert.equal((await send("/sync", a, { update: current.update })).status, 404);
  const delayed = { ...(submitted[0].status === 409 ? first : second), id: "delayed" };
  const rejected = await send("/submit", a, delayed);
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).code, "generation-mismatch");
  assert.deepEqual(await (await send("/checkpoint", a)).json(), result);
});

test("the opt-in editor submits commands and keeps an offline draft across reload and generation seal", async t => {
  const { authority } = fixture(t, { commands: 2 });
  const output = await promisify(execFile)("bun", [
    "build", "test/prototypes/sc04/authority-browser.ts", "--target=browser",
    "--banner=var process={env:{NODE_ENV:'production',NEXT_PUBLIC_API_URL:'',NEXT_PUBLIC_WS_URL:''}};",
  ], { encoding: "buffer", maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  const { url, close: stopFixture } = await serveRichFixtureAuthority(authority, "synthetic-operator", new Map([
    ["synthetic-writer-a", alice], ["synthetic-writer-b", bob],
  ]), output.stdout);
  t.after(stopFixture);
  const executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find(existsSync);
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const fixtureName = "SC04B-conditional-checkpoint";
  const errors: string[] = [];
  const open = async (writer: string, capability: string) => {
    const context = await browser.newContext({ acceptDownloads: true, serviceWorkers: "block" });
    await context.addInitScript(config => { Object.assign(window, { sc04bAuthority: config }); },
      { fixture: fixtureName, writer, capability, category: "doc" });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    page.on("websocket", () => errors.push("The authority editor opened a raw-sync socket"));
    await page.goto(url + "/app");
    await expect(page.getByRole("status")).toHaveText("Synced");
    return { context, page };
  };
  const a = await open(alice, "synthetic-writer-a");
  const b = await open(bob, "synthetic-writer-b");
  const extraTab = await b.context.newPage();
  await extraTab.goto(url + "/app");
  await expect(extraTab.getByRole("alert")).toContainText("already open in another tab");
  await extraTab.close();
  await a.page.locator(".tiptap p").click();
  await a.page.keyboard.insertText("Keep");
  await expect(a.page.locator(".tiptap")).toHaveText("Keep");
  await expect(a.page.getByRole("status")).toHaveText("Synced");
  await a.page.locator(".tiptap").evaluate(element => {
    const { editor } = element as HTMLElement & {
      editor: { commands: { toggleBulletList(): boolean } };
    };
    if (!editor.commands.toggleBulletList()) throw new Error("The editor rejected the list command");
  });
  await expect(a.page.locator(".tiptap li")).toHaveText("Keep");
  await expect(a.page.getByRole("status")).toHaveText("Synced");
  await b.page.getByRole("button", { name: "Refresh checkpoint" }).click();
  await expect(b.page.locator(".tiptap li")).toHaveText("Keep");
  await b.page.locator(".tiptap li p").click();
  await b.page.keyboard.press("End");
  await b.context.setOffline(true);
  await b.page.keyboard.insertText("!");
  await expect(b.page.getByRole("status")).toHaveText("Recovery pending");

  const current = authority.view(alice);
  await expect(b.page.getByRole("button", { name: "Acknowledge checkpoint and close undo" })).toBeDisabled();
  await a.page.getByRole("button", { name: "Acknowledge checkpoint and close undo" }).click();
  await expect(a.page.getByRole("alert")).toHaveText("Checkpoint acknowledged and undo closed");
  assert.throws(() => authority.seal(base(current)), fails("frontier-incomplete"));
  const later = authority.seal(base(current), [bob]);
  await b.context.setOffline(false);
  await b.page.reload();
  await expect(b.page.getByRole("status")).toHaveText("Recovery pending");
  await b.page.getByRole("button", { name: "Retry original edit" }).click();
  await expect(b.page.getByRole("alert")).toContainText("generation is closed");
  const downloading = b.page.waitForEvent("download");
  await b.page.getByRole("button", { name: "Download recovery" }).click();
  const download = await downloading;
  const draft = JSON.parse(readFileSync(await download.path(), "utf8"));
  assert.equal(draft.base.generation, current.generation);
  assert.deepEqual(draft.pending[0].base, base(current));
  assert.equal(withDoc({ ...current, update: draft.update }, model => projectRichDoc(model).doc.textContent), "Keep!");
  assert.deepEqual(authority.view(alice), later);
  await expect(b.page.locator(".tiptap li")).toHaveText("Keep");
  await b.page.getByRole("button", { name: "Archive draft and resume" }).click();
  await expect(b.page.getByRole("status")).toHaveText("Synced");
  const archived = await b.page.evaluate(({ fixture, writer, id }) => {
    const key = ["sc04b-command-draft", fixture, writer].map(encodeURIComponent).join(":");
    return window.localStorage.getItem(key + ":archive:" + id);
  }, { fixture: fixtureName, writer: bob, id: draft.pending[0].id });
  assert.deepEqual(JSON.parse(archived!), draft);
  await b.page.locator(".tiptap li p").click();
  await b.page.keyboard.press("End");
  await b.page.keyboard.insertText("?");
  await expect(b.page.locator(".tiptap li")).toHaveText("Keep?");
  assert.equal(withDoc(authority.view(alice), model => projectRichDoc(model).doc.textContent), "Keep?");
  await b.page.keyboard.insertText("~");
  await expect(b.page.locator(".tiptap li")).toHaveText("Keep?~");
  const atLimit = authority.view(bob);
  await b.page.keyboard.insertText("#");
  await expect(b.page.getByRole("alert")).toContainText("active journal is full");
  await expect(b.page.getByRole("status")).toHaveText("Recovery pending");
  assert.deepEqual(authority.view(bob), atLimit);
  await b.page.reload();
  await expect(b.page.getByRole("status")).toHaveText("Recovery pending");
  const quotaDownload = b.page.waitForEvent("download");
  await b.page.getByRole("button", { name: "Download recovery" }).click();
  const quotaDraft = JSON.parse(readFileSync(await (await quotaDownload).path(), "utf8"));
  assert.deepEqual(quotaDraft.pending[0].base, base(atLimit));
  assert.equal(withDoc({ ...atLimit, update: quotaDraft.update }, model => projectRichDoc(model).doc.textContent), "Keep?~#");
  assert.deepEqual(errors, []);
});
