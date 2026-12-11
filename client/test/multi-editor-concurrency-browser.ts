/**
 * Run from client/ with tsx after npm run build using API_PROXY_TARGET=http://localhost:4637,
 * NEXT_PUBLIC_API_URL empty, and NEXT_PUBLIC_WS_URL=ws://localhost:4637/ws.
 * The harness starts its own loopback services and independently reads the disposable database.
 * Set MULTI_EDITOR_MODE=structural for the 2/5-user structural editing cases.
 * Set MULTI_EDITOR_MODE=sc03 for the isolated typed-boundary binding.
 * MULTI_EDITOR_CASE optionally selects comma-separated scenario-name fragments.
 * Set MULTI_EDITOR_ARRIVAL=peer-first to reverse the durable writer order.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { chromium, expect, type BrowserContext, type Page } from "@playwright/test";
import * as Y from "yjs";
import { codeEntries, codeText } from "../src/lib/code/files";
import { documentDatabaseName } from "../src/lib/offlineDrafts";
import { readPlain } from "../src/lib/sheet/xlsx";
import { readDeck } from "../src/lib/slides/model";
import { portAvailable, redact, TestProcess } from "./process-support";
import { codeStructuralCases, experimentalStructuralCases, richStructuralCases, sc04bStructuralCases, sc04bVerificationCases, sc04cMediaCase, sc04dDragCase, sc04dSelectionCase, type ArrivalOrder, type StructuralCase, type StructuralContext } from "./structural-editor-cases";
import { experimentDraftName, readFixture } from "./prototypes/sc03/typed-stream";
import { materializeRichDoc, sc04bDraftName } from "./prototypes/sc04/crdt-model";
import { serveFixture } from "./prototypes/sc03/serve-fixture";

const sc03Mode = process.env.MULTI_EDITOR_MODE === "sc03";
const sc04bMode = process.env.MULTI_EDITOR_MODE === "sc04b";
const experiment = sc03Mode || sc04bMode;
const frontendPort = Number((experiment ? process.env.MULTI_EDITOR_SC03_PORT : process.env.MULTI_EDITOR_PORT) ?? "4636");
assert.ok(Number.isInteger(frontendPort) && frontendPort >= 1024 && frontendPort < 65535);
const backendPort = frontendPort + 1;
const app = "http://localhost:" + frontendPort, api = "http://localhost:" + backendPort;
const socketOrigin = "ws://localhost:" + backendPort;
const kinds = ["doc", "note", "code", "slides", "sheet"] as const;
type Kind = typeof kinds[number];
type Fixture = { id: string; title: string; kind: Kind };
type MessageQueue = { forward: (() => void)[]; edits: number };
type User = { context: BrowserContext; page: Page; email: string; id: string; offline: boolean; room?: string; navigation: number; navigating: boolean; held?: MessageQueue };
type Result = { kind: Kind; users: number; checks: string[]; failures: string[] };
const password = randomBytes(18).toString("hex"), secret = randomBytes(32).toString("hex");
const structural = experiment || process.env.MULTI_EDITOR_MODE === "structural";
const fixturePrefix = (sc04bMode ? "SC04B-" : "SC03-") + randomBytes(8).toString("hex") + " ";
const fixtureHeaders = experiment ? { "x-sc03-fixture": randomBytes(18).toString("hex") } : undefined;
const arrival: ArrivalOrder = process.env.MULTI_EDITOR_ARRIVAL === "peer-first" ? "peer-first" : "actor-first";
const lane = sc04bMode ? "sc04b-" + arrival : sc03Mode ? "sc03-" + arrival : structural ? "structural-" + arrival : "multi-editor";
const output = resolve(process.env.MULTI_EDITOR_OUTPUT || "../.cache/test-output", lane + "-" + Date.now());
mkdirSync(output, { recursive: true });
const dbPath = mkdtempSync(join(output, "database-"));
const results: Result[] = [];
const persisted: { fixture: Fixture; expected: unknown; result: Result }[] = [];
const children: TestProcess[] = [];
let stopFixture: (() => Promise<void>) | undefined;
const errors: { room?: string; description: string }[] = [];
const structuralResults: { editor: Kind; users: number; case: string; expected?: string; actual: string; status: string }[] = [];
const runtimeSamples = { localMs: [] as number[], projectionMs: [] as number[] };
let cancelledHandshakes = 0;
const selectedKinds = (process.env.MULTI_EDITOR_KINDS || (experiment ? "doc,note" : structural ? "doc,note,code" : kinds.join(","))).split(",");
const counts = (process.env.MULTI_EDITOR_COUNTS || (structural ? "2,5" : "2,5,10")).split(",").map(Number);
const timeout = 15_000;
const consent = (page: Page) => page.getByRole("button", { name: /I Accept/ });
const synced = ({ page }: User) => page.getByTitle("Synced", { exact: true }).waitFor({ timeout });
const active = (user: User, n: number) => expect(user.page.getByText(n + " Active", { exact: true })).toBeVisible({ timeout });
const all = <T>(members: User[], action: (user: User, index: number) => Promise<T>) => Promise.all(members.map(action));
const rich = (kind: Kind) => kind === "doc" || kind === "note";
const slideBox = (page: Page) => page.getByRole("textbox", { name: "Edit text", exact: true });
const control = (user: User, kind: Kind) => kind === "slides" ? slideBox(user.page)
  : user.page.locator(kind === "code" ? ".cm-content" : ".tiptap");
const marks = Array.from("①②③④⑤⑥⑦⑧⑨⑩");
const base = ["ABCDEFGHIJKLMN", ...Array.from({ length: 10 }, (_, i) => "Line" + i + "=keep")];
const plain = (lines: string[]) => lines.join("\n");
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const check = (result: Result, label: string) => {
  result.checks.push(label);
  console.log("PASS " + result.kind + "/" + result.users + " " + label);
};

async function post(context: BrowserContext, path: string, data: unknown) {
  const response = await context.request.post(app + path, { data, headers: { Origin: app, ...fixtureHeaders } });
  assert.equal(response.status(), 200, path + " " + await response.text());
  return response.json();
}

function watch(user: User) {
  const { page } = user;
  const intentional = new WeakSet<object>();
  const add = (description: string, room = user.room) => errors.push({ room, description: redact(description, [password, secret]) });
  page.on("pageerror", e => add("pageerror: " + e.message));
  page.on("request", request => { if (user.offline) intentional.add(request); });
  page.on("requestfailed", request => {
    const reason = request.failure()?.errorText;
    if (!user.offline && !intentional.has(request) && reason !== "net::ERR_ABORTED") {
      add("request failed: " + new URL(request.url()).pathname + " " + reason);
    }
  });
  page.on("response", response => {
    if (response.status() >= 400 && !user.offline) add("HTTP " + response.status() + " " + new URL(response.url()).pathname);
  });
  page.on("websocket", ws => {
    const url = new URL(ws.url());
    const room = url.searchParams.get("doc") ?? undefined;
    const navigation = user.navigation;
    let received = false;
    if (url.origin !== socketOrigin) add("unexpected websocket origin", room);
    ws.on("framereceived", () => { received = true; });
    ws.on("socketerror", e => {
      if (user.offline) return;
      if (!received && e === "WebSocket is closed before the connection is established." &&
          (user.navigating || user.navigation !== navigation || room !== user.room)) {
        cancelledHandshakes++;
        return;
      }
      add("socket error: " + e, room);
    });
  });
  page.on("console", message => {
    if (/Yjs was already imported/i.test(message.text())) add("duplicate Yjs initialization");
    if (message.type() === "error" && !/^Failed to load resource:/.test(message.text()) && !user.offline) {
      add("console error: " + message.text());
    }
  });
}
async function open(user: User, fixture: Fixture, refresh = false) {
  user.navigation++;
  user.navigating = true;
  user.room = fixture.id;
  try {
    if (refresh) await user.page.goto(app + "/app", { waitUntil: "domcontentloaded" });
    if (await consent(user.page).isVisible()) await consent(user.page).click();
    await user.page.getByRole("heading", { name: fixture.title, exact: true }).click({ timeout });
    await synced(user);
  } finally { user.navigating = false; }
}
async function create(users: User[], kind: Kind, title: string): Promise<Fixture> {
  const { doc } = await post(users[0].context, "/api/docs", { category: kind, title: experiment ? fixturePrefix + title : title });
  await all(users.slice(1), user => post(users[0].context, "/api/docs/" + doc.id + "/collaborators", { email: user.email, role: "editor" }));
  return { id: doc.id, title: doc.title, kind };
}

async function text(user: User, kind: Kind): Promise<string> {
  const field = control(user, kind);
  if (kind === "slides") return field.inputValue();
  return field.evaluate((node, code) => {
    // Observe CodeMirror's logical text without decorations and remote cursor labels.
    const dom = node as any;
    return code ? dom.cmTile.root.view.state.doc.toString() : dom.editor.getText({ blockSeparator: "\n" });
  }, kind === "code");
}
async function expectText(users: User[], kind: Kind, expected: string) {
  await expect.poll(() => all(users, user => text(user, kind)), { timeout }).toEqual(users.map(() => expected));
}
async function select(user: User, kind: Kind, line: number, from: number, to = from) {
  const field = control(user, kind);
  await field.focus();
  await field.evaluate((node, { kind, line, from, to }) => {
    const dom = node as any;
    if (kind === "slides") {
      const start = dom.value.split("\n").slice(0, line).reduce((n: number, value: string) => n + value.length + 1, 0);
      dom.setSelectionRange(start + from, start + to);
    } else if (kind === "code") {
      const view = dom.cmTile.root.view;
      const start = view.state.doc.line(line + 1).from;
      view.dispatch({ selection: { anchor: start + from, head: start + to } });
    } else {
      const editor = dom.editor;
      let start = -1;
      editor.state.doc.forEach((_child: unknown, offset: number, index: number) => {
        if (index === line) start = offset + 1;
      });
      if (start < 0) throw new Error("Unknown paragraph: " + line);
      editor.commands.setTextSelection({ from: start + from, to: start + to });
    }
  }, { kind, line, from, to });
}
async function selectionText(user: User, kind: Kind) {
  return control(user, kind).evaluate((node, kind) => {
    const dom = node as any;
    if (kind === "slides") return dom.value.slice(dom.selectionStart, dom.selectionEnd);
    if (kind === "code") {
      const view = dom.cmTile.root.view;
      return view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
    }
    const { doc, selection } = dom.editor.state;
    return doc.textBetween(selection.from, selection.to);
  }, kind);
}
async function enterSlide(user: User, id = "e1") {
  await user.page.locator('[data-element="' + id + '"]').dblclick();
  await expect(slideBox(user.page)).toBeEditable();
}
async function typeLines(user: User, kind: Kind, lines: string[]) {
  await control(user, kind).press("Control+a");
  for (const [i, line] of lines.entries()) {
    if (i) await user.page.keyboard.press("Enter");
    await user.page.keyboard.insertText(line);
  }
}
async function clipboard(user: User, value: string) {
  await user.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: app });
  await user.page.evaluate(value => navigator.clipboard.writeText(value), value);
  await user.page.keyboard.press("Control+v");
}
async function setOffline(user: User, offline: boolean) {
  if (offline) user.offline = true;
  await user.context.setOffline(offline);
  await user.page.evaluate(offline => dispatchEvent(new Event(offline ? "offline" : "online")), offline);
  if (!offline) user.offline = false;
}
async function textTarget(users: User[], kind: Kind) {
  if (kind === "slides") {
    await all(users, async u => { await u.page.getByRole("button", { name: "Slide 1", exact: true }).click(); await enterSlide(u); });
  } else if (kind === "code") {
    await all(users, async u => { await u.page.locator('[data-path="README.md"][data-kind="file"]').click(); await expect(control(u, kind)).toBeEditable(); });
  } else await all(users, async u => { await expect(control(u, kind)).toBeEditable(); });
}

async function textScenarios(users: User[], fixture: Fixture, result: Result): Promise<string> {
  const { kind } = fixture, [owner, peer] = users;
  await textTarget(users, kind);
  await typeLines(owner, kind, base);
  await expectText(users, kind, plain(base));

  await all(users, u => select(u, kind, 0, 0));
  await all(users, (u, i) => u.page.keyboard.insertText(marks[i]));
  let firstLine = "";
  await expect.poll(async () => {
    const [first, ...rest] = (await text(owner, kind)).split("\n");
    firstLine = first;
    return { original: first.replace(/[①-⑩]/g, ""), rest, marks: [...first].filter(char => marks.includes(char)).sort() };
  }, { timeout }).toEqual({ original: base[0], rest: base.slice(1), marks: marks.slice(0, users.length).sort() });
  const lines = [firstLine, ...base.slice(1)];
  await expectText(users, kind, plain(lines));
  check(result, "same cursor: exact character inventory and convergence");

  const prefix = lines[0].length - base[0].length;
  assert.match(lines[0], /^[①-⑩]+ABCDEFGHIJKLMN$/);
  await all(users, (u, i) => select(u, kind, 0, prefix + i));
  await all(users, (u, i) => u.page.keyboard.insertText(String(i)));
  lines[0] = lines[0].slice(0, prefix) + [...base[0]].map((char, i) => (i < users.length ? String(i) : "") + char).join("");
  await expectText(users, kind, plain(lines));
  check(result, "different positions on the same line");

  await all(users, (u, i) => select(u, kind, i + 1, lines[i + 1].length));
  await all(users, (u, i) => u.page.keyboard.type(String(i).repeat(10)));
  for (let i = 0; i < users.length; i++) lines[i + 1] += String(i).repeat(10);
  await expectText(users, kind, plain(lines));
  check(result, "rapid keyboard input on independent lines");

  await select(peer, kind, 1, 0, 5);
  if (kind === "code") await expect(owner.page.locator(".cm-ySelection").first()).toBeVisible({ timeout });
  await select(owner, kind, 1, lines[1].length);
  await clipboard(owner, "pasted!");
  lines[1] += "pasted!";
  await expectText(users, kind, plain(lines));
  assert.equal(await selectionText(peer, kind), "Line0");
  check(result, "native clipboard paste and remote selection stability");

  const operations = [
    async () => { await select(owner, kind, 1, 5, 6); await owner.page.keyboard.press("Delete"); },
    async () => { await select(peer, kind, 2, 6, 10); await peer.page.keyboard.insertText("swap"); },
    ...users.slice(2).map((user, i) => async () => { await select(user, kind, i + 3, 0); await user.page.keyboard.insertText("add"); }),
  ];
  await Promise.all(operations.map(edit => edit()));
  lines[1] = lines[1].slice(0, 5) + lines[1].slice(6);
  lines[2] = lines[2].slice(0, 6) + "swap" + lines[2].slice(10);
  for (let i = 2; i < users.length; i++) lines[i + 1] = "add" + lines[i + 1];
  await expectText(users, kind, plain(lines));
  check(result, "concurrent insertion, deletion and replacement");

  if (rich(kind)) {
    await all(users.slice(0, 2), (u, i) => select(u, kind, i + 1, 0, 5));
    await Promise.all([owner.page.keyboard.press("Control+b"), peer.page.keyboard.press("Control+i")]);
    await all(users, async u => {
      await expect(u.page.locator(".tiptap strong")).toHaveText("Line0");
      await expect(u.page.locator(".tiptap em")).toHaveText("Line1");
    });
    check(result, "concurrent formatting of separate selections");
  } else if (kind === "slides") {
    await Promise.all([owner.page.keyboard.press("Escape"), peer.page.keyboard.press("Escape")]);
    await peer.page.locator('[data-element="e2"]').click();
    await Promise.all([owner.page.getByTitle("Italic", { exact: true }).click(), peer.page.getByTitle("Bold", { exact: true }).click()]);
    await all(users, async u => {
      await expect(u.page.locator('[data-element="e1"] > div')).toHaveCSS("font-style", "italic");
      await expect(u.page.locator('[data-element="e2"] > div')).toHaveCSS("font-weight", "700");
    });
    await all(users.slice(0, 2), u => enterSlide(u));
    check(result, "concurrent formatting of independent slide objects");
  }

  await pause(650);
  await select(owner, kind, 3, lines[3].length);
  await owner.page.keyboard.insertText("UNDO");
  lines[3] += "UNDO";
  await expectText(users, kind, plain(lines));
  await select(peer, kind, 4, lines[4].length);
  await peer.page.keyboard.insertText("PEER");
  lines[4] += "PEER";
  await expectText(users, kind, plain(lines));
  const history = async (redo: boolean) => {
    if (kind === "code") await owner.page.keyboard.press(redo ? "Control+y" : "Control+z");
    else {
      await owner.page.getByTitle(redo ? "Redo (Ctrl+Y)" : "Undo (Ctrl+Z)", { exact: true }).click();
      if (kind === "slides") await enterSlide(owner);
    }
  };
  await history(false);
  lines[3] = lines[3].slice(0, -4);
  await expectText(users, kind, plain(lines));
  await history(true);
  lines[3] += "UNDO";
  await expectText(users, kind, plain(lines));
  check(result, "local undo/redo preserves the concurrent peer edit");

  if (kind === "code" || kind === "slides") {
    if (kind === "code") {
      await owner.page.getByTitle("New file", { exact: true }).click();
      const name = owner.page.getByPlaceholder("file name (e.g. main.c)");
      await name.fill("independent.txt");
      await name.press("Enter");
      await owner.page.locator('[role="tab"][aria-selected="true"][title="independent.txt"]').waitFor();
    } else {
      await owner.page.getByTitle("New slide", { exact: true }).click();
      await owner.page.getByTitle("Add text box", { exact: true }).click();
    }
    await control(owner, kind).focus();
    await owner.page.keyboard.press("Control+a");
    await Promise.all([owner.page.keyboard.insertText("ISOLATED ELEMENT"), (async () => {
      await select(peer, kind, 5, lines[5].length);
      await peer.page.keyboard.insertText("PRIMARY");
      lines[5] += "PRIMARY";
    })()]);
    await expectText([owner], kind, "ISOLATED ELEMENT");
    await textTarget([owner], kind);
    await expectText(users, kind, plain(lines));
    check(result, "switching " + (kind === "code" ? "files" : "slides") + " while a peer edits the original");
  }

  await setOffline(owner, true);
  try {
    await expect(owner.page.getByTitle("Offline — changes saved locally", { exact: true })).toBeVisible({ timeout });
    await active(peer, users.length - 1);
    await Promise.all([select(owner, kind, 6, lines[6].length), select(peer, kind, 7, lines[7].length)]);
    await all([owner, peer], (u, i) => u.page.keyboard.insertText(i ? "ONLINE" : "OFFLINE"));
    lines[6] += "OFFLINE";
    lines[7] += "ONLINE";
    assert.ok(!(await text(peer, kind)).includes("OFFLINE"));
  } finally { await setOffline(owner, false); }
  await all(users, synced);
  await expectText(users, kind, plain(lines));
  await active(peer, users.length);
  check(result, "disconnected and online edits converge; presence removed and restored");
  return plain(lines);
}

const grid = (user: User) => user.page.getByRole("grid", { name: "Spreadsheet grid" });
async function address(user: User, cell: string) {
  const field = user.page.getByRole("textbox", { name: "Cell address" });
  await field.fill(cell);
  await field.press("Enter");
}
async function editCell(user: User, cell: string, value: string, rapid = false) {
  await address(user, cell);
  await grid(user).press("F2");
  const field = user.page.getByRole("textbox", { name: "Editing " + cell });
  await field.press("Control+a");
  if (rapid) await user.page.keyboard.type(value);
  else await user.page.keyboard.insertText(value);
  return field;
}
async function putCell(user: User, cell: string, value: string, rapid = false) {
  await (await editCell(user, cell, value, rapid)).press("Enter");
}
async function expectCell(users: User[], cell: string, text: string) {
  await all(users, async u => {
    const field = u.page.locator('[data-cell="' + cell + '"]');
    if (text) await expect(field).toHaveText(text, { timeout });
    else await expect(field).toHaveCount(0, { timeout });
  });
}
async function sheetScenarios(users: User[], result: Result): Promise<Record<string, string>> {
  const [owner, peer] = users;
  await putCell(owner, "A1", "LeftRight");
  await putCell(owner, "B1", "keep");
  await expectCell(users, "A1", "LeftRight");
  const fields = await all(users, async (u, i) => {
    await address(u, "A1");
    await grid(u).press("F2");
    const field = u.page.getByRole("textbox", { name: "Editing A1" });
    await field.evaluate(el => (el as HTMLInputElement).setSelectionRange(4, 4));
    await u.page.keyboard.insertText(marks[i]);
    return field;
  });
  // All drafts start from the same base before any browser commits.
  await Promise.all(fields.map(field => field.press("Enter")));
  let merged = "";
  await expect.poll(async () => {
    merged = (await owner.page.locator('[data-cell="A1"]').textContent()) || "";
    return { baseline: merged.replace(/[①-⑩]/g, ""), observed: [...merged].filter(c => marks.includes(c)).sort() };
  }, { timeout }).toEqual({ baseline: "LeftRight", observed: marks.slice(0, users.length).sort() });
  await expectCell(users, "A1", merged);
  await expectCell(users, "B1", "keep");
  check(result, "same-cell character merge in overlapping drafts, no whole-cell overwrite");

  const row = await all(users, u => editCell(u, "A1", ""));
  // Restore each draft to its existing base, then insert at distinct offsets.
  await all(users, async (u, i) => {
    await u.page.keyboard.insertText(merged);
    await row[i].evaluate((el, at) => (el as HTMLInputElement).setSelectionRange(at, at), i);
    await u.page.keyboard.insertText(String.fromCharCode(97 + i));
  });
  await Promise.all(row.map(field => field.press("Enter")));
  const different = [...merged].map((char, i) => (i < users.length ? String.fromCharCode(97 + i) : "") + char).join("");
  await expectCell(users, "A1", different);
  check(result, "different positions within a shared cell");

  await putCell(owner, "A2", "OriginalValue");
  await expectCell(users, "A2", "OriginalValue");
  const replacements = await all(users, (u, i) => editCell(u, "A2", marks[i]));
  await Promise.all(replacements.map(field => field.press("Enter")));
  let replaced = "";
  await expect.poll(async () => {
    replaced = (await owner.page.locator('[data-cell="A2"]').textContent()) || "";
    return [...replaced].sort();
  }, { timeout }).toEqual(marks.slice(0, users.length).sort());
  await expectCell(users, "A2", replaced);
  check(result, "overlapping whole-cell replacements use the same shared-text merge");

  const expected: Record<string, string> = { A1: different, A2: replaced, B1: "keep" };
  await all(users, async (u, i) => {
    const cell = "C" + (i + 1);
    expected[cell] = "rapid" + i;
    await putCell(u, cell, expected[cell], true);
  });
  for (const [cell, value] of Object.entries(expected)) await expectCell(users, cell, value);
  check(result, "rapid keyboard input across independent cells");

  await address(peer, "B1");
  await address(owner, "D1");
  await grid(owner).focus();
  await clipboard(owner, "abc\tdef");
  Object.assign(expected, { D1: "abc", E1: "def" });
  await expectCell(users, "D1", "abc");
  await expectCell(users, "E1", "def");
  await expect(peer.page.locator('[data-active-cell="B1"]')).toBeVisible();
  check(result, "native grid paste and stable remote cell selection");

  const replacement = await editCell(owner, "D1", "replaced");
  await address(peer, "E1");
  await Promise.all([replacement.press("Enter"), grid(peer).press("Delete")]);
  expected.D1 = "replaced";
  delete expected.E1;
  await expectCell(users, "D1", "replaced");
  await expectCell(users, "E1", "");
  await Promise.all([address(owner, "D1"), address(peer, "B1")]);
  await Promise.all([owner.page.getByTitle("Bold (Ctrl+B)", { exact: true }).click(), peer.page.getByTitle("Italic (Ctrl+I)", { exact: true }).click()]);
  await all(users, async u => {
    await expect(u.page.locator('[data-cell="D1"]')).toHaveCSS("font-weight", "700");
    await expect(u.page.locator('[data-cell="B1"]')).toHaveCSS("font-style", "italic");
  });
  check(result, "concurrent replacement, deletion and formatting; unrelated cells preserved");

  await pause(650);
  await putCell(owner, "F1", "UndoThis");
  expected.F1 = "UndoThis";
  await putCell(peer, "G1", "KeepPeer");
  expected.G1 = "KeepPeer";
  await owner.page.getByTitle("Undo (Ctrl+Z)", { exact: true }).click();
  await expectCell(users, "F1", "");
  await expectCell(users, "G1", "KeepPeer");
  await owner.page.getByTitle("Redo (Ctrl+Y)", { exact: true }).click();
  await expectCell(users, "F1", "UndoThis");
  check(result, "cell undo/redo retains peer changes");

  await setOffline(owner, true);
  try {
    await expect(owner.page.getByTitle("Offline — changes saved locally", { exact: true })).toBeVisible({ timeout });
    await active(peer, users.length - 1);
    await Promise.all([putCell(owner, "H1", "OfflineCell"), putCell(peer, "I1", "OnlineCell")]);
    Object.assign(expected, { H1: "OfflineCell", I1: "OnlineCell" });
    await expectCell([peer], "H1", "");
  } finally { await setOffline(owner, false); }
  await all(users, synced);
  await active(peer, users.length);
  for (const [cell, value] of Object.entries(expected)) {
    await all(users, u => address(u, cell));
    await expectCell(users, cell, value);
  }
  check(result, "switching cells, offline/online edits and accurate presence");
  return expected;
}

function logical(doc: Y.Doc, kind: Kind) {
  if (sc04bMode) return materializeRichDoc(doc).body;
  if (sc03Mode) return readFixture(doc);
  if (rich(kind)) return doc.getXmlFragment("default").toString();
  if (kind === "slides") return readDeck(doc);
  if (kind === "sheet") return readPlain(doc);
  return codeEntries(doc).filter(entry => entry.kind === "text").map(entry => [entry.path, codeText(doc, entry.id).toString()]);
}
async function draft(user: User, fixture: Fixture) {
  const updates = await user.page.evaluate(name => new Promise<number[][]>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onerror = () => reject(new Error("Missing local draft"));
    request.onsuccess = () => {
      const database = request.result;
      const read = database.transaction("updates").objectStore("updates").getAll();
      read.onerror = () => { database.close(); reject(read.error); };
      read.onsuccess = () => { database.close(); resolve(read.result.map(update => Array.from(new Uint8Array(update)))); };
    };
  }), sc04bMode ? sc04bDraftName(user.id, fixture.id) : sc03Mode ? experimentDraftName(user.id, fixture.id) : documentDatabaseName(user.id, fixture.id));
  const doc = new Y.Doc();
  try {
    for (const update of updates) Y.applyUpdate(doc, Uint8Array.from(update));
    return logical(doc, fixture.kind);
  } finally { doc.destroy(); }
}
async function converge(users: User[], fixture: Fixture) {
  let states: unknown[] = [];
  await all(users, synced);
  await expect.poll(async () => {
    states = await all(users, u => draft(u, fixture));
    return states.every(state => isDeepStrictEqual(state, states[0]));
  }, { timeout }).toBe(true);
  return states[0];
}
async function runMatrix(users: User[], kind: Kind, companion: Fixture) {
  const result: Result = { kind, users: users.length, checks: [], failures: [] };
  results.push(result);
  let fixture: Fixture | undefined;
  try {
    fixture = await create(users, kind, "Matrix " + kind + " " + users.length);
    await all(users, u => open(u, fixture!, true));
    await active(users[0], users.length);
    check(result, "simultaneous authorized presence and durable Synced indicator");
    const expected = kind === "sheet" ? await sheetScenarios(users, result) : await textScenarios(users, fixture, result);

    const [owner, peer] = users;
    await Promise.all([open(owner, companion), (async () => {
      if (typeof expected === "string") {
        const lines = expected.split("\n");
        await select(peer, kind, 8, lines[8].length);
        await peer.page.keyboard.insertText("WHILE SWITCHED");
      } else await putCell(peer, "J1", "WhileSwitched");
      await synced(peer);
    })()]);
    await expect(owner.page.locator(".tiptap")).toContainText("Private control surface");
    await owner.page.locator(".tiptap").press("Control+End");
    await owner.page.keyboard.insertText(" Control" + kind + users.length);
    await synced(owner);
    const controlState = await draft(owner, companion);
    assert.ok(typeof controlState === "string" && controlState.includes("Control" + kind + users.length));
    assert.ok(!controlState.includes("WHILE SWITCHED") && !controlState.includes("WhileSwitched"));
    await open(owner, fixture);
    if (kind !== "sheet") await textTarget([owner], kind);
    if (typeof expected === "string") {
      const lines = expected.split("\n");
      lines[8] += "WHILE SWITCHED";
      await expectText(users, kind, plain(lines));
    } else {
      expected.J1 = "WhileSwitched";
      await all(users, u => address(u, "J1"));
      await expectCell(users, "J1", expected.J1);
    }
    const state = await converge(users, fixture);
    check(result, "cross-document switching and exact full logical client convergence");

    await all(users, u => open(u, fixture!, true));
    if (typeof expected === "string") {
      await textTarget(users, kind);
      const lines = expected.split("\n");
      lines[8] += "WHILE SWITCHED";
      await expectText(users, kind, plain(lines));
    } else {
      for (const [cell, value] of Object.entries(expected)) {
        await all(users, u => address(u, cell));
        await expectCell(users, cell, value);
      }
    }
    assert.deepEqual(await converge(users, fixture), state);
    persisted.push({ fixture, expected: state, result });
    assert.deepEqual(errors.filter(error => error.room === fixture!.id), []);
    check(result, "every client reopens the same content; no unexpected browser or socket errors");
  } catch (error) {
    const description = redact(error instanceof Error ? error.message : String(error), [password, secret]);
    result.failures.push(description);
    console.error("FAIL " + kind + "/" + users.length + " " + description);
    await users[0].page.screenshot({ path: join(output, "failure-" + kind + "-" + users.length + ".png") }).catch(() => {});
    for (const user of users) if (user.offline) await setOffline(user, false);
  }
}

async function runStructural(users: User[], kind: Kind) {
  const filters = process.env.MULTI_EDITOR_CASE?.split(",");
  const cases = (kind === "code"
    ? codeStructuralCases
    : sc04bMode
      ? [...sc04bStructuralCases, ...[...sc04bVerificationCases, sc04cMediaCase, sc04dSelectionCase, sc04dDragCase].filter(entry => filters?.includes(entry.name))]
      : sc03Mode
        ? [...richStructuralCases, ...experimentalStructuralCases]
        : richStructuralCases)
    .filter(entry => !filters || filters.some(filter => entry.name.includes(filter)));
  assert.ok(cases.length, "No structural cases selected");
  const fixtures: [StructuralCase, Fixture][] = [];
  for (const entry of cases) fixtures.push([entry, await create(users, kind, "Structure " + kind + " " + users.length + " " + entry.name)]);
  for (const [entry, fixture] of fixtures) {
    const result: Result = { kind, users: users.length, checks: [], failures: [] };
    results.push(result);
    try {
      await all(users, u => open(u, fixture, fixture === fixtures[0][1]));
      await textTarget(users, kind);
      await active(users[0], users.length);
      await typeLines(users[0], kind, entry.base);
      await expectText(users, kind, plain(entry.base));
      await all(users, synced);
      const find = (participant: StructuralContext["users"][number]) => users.find(user => user.page === participant.page)!;
      const helpers: StructuralContext = {
        users,
        select: (user, ...range) => select(find(user), kind, ...range),
        selection: user => selectionText(find(user), kind),
        read: user => text(find(user), kind),
        ready: async () => { await all(users, synced); await converge(users, fixture); },
        uploadImage: async () => {
          const response = await users[0].context.request.post(app + "/api/docs/" + fixture.id + "/media", {
            headers: { Origin: app, ...fixtureHeaders, "Content-Type": "image/png", "X-File-Name": "pixel.png" },
            data: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWIoAAAAASUVORK5CYII=", "base64"),
          });
          assert.equal(response.status(), 200, await response.text());
          const { media } = await response.json();
          return { src: media.url, name: media.name, size: media.size };
        },
        offline: async (user, value) => {
          const session = find(user);
          if (session.offline !== value) await setOffline(session, value);
          if (value) await expect(user.page.getByTitle("Offline — changes saved locally", { exact: true })).toBeVisible();
        },
        concurrent: async (actions, offlinePeer) => {
          const queues: MessageQueue[] = users.map(() => ({ forward: [], edits: 0 }));
          users.forEach((u, i) => { u.held = queues[i]; });
          const release = (i: number) => {
            if (!users[i].held) return;
            users[i].held = undefined;
            queues[i].forward.forEach(send => send());
          };
          try {
            await Promise.all([
              ...actions.map(action => action?.()),
              ...users.slice(2).map(async (user, i) => {
                const sentinelLine = sc04bMode
                  ? await user.page.locator(".tiptap").evaluate(el => (el as any).editor.state.doc.childCount - 1)
                  : entry.base.length - 1;
                await select(user, kind, sentinelLine, "Sentinel".length);
                await user.page.keyboard.insertText(marks[i]);
              }),
            ]);
            await expect.poll(() => queues.map(queue => queue.edits > 0), { timeout: 5000 })
              .toEqual(users.map((_, i) => i >= actions.length || actions[i] !== null));

            // The next writer stays fenced until the first writer gets a durable ACK.
            // For a disconnected peer, its reconnect uploads the offline edits.
            for (const i of arrival === "actor-first" ? [0, 1] : [1, 0]) {
              if (i === 1 && offlinePeer) {
                release(i);
                await setOffline(find(offlinePeer), false);
                await synced(find(offlinePeer));
              } else if (queues[i].edits) {
                await expect(users[i].page.getByTitle("Synced", { exact: true })).toHaveCount(0);
                release(i);
                await synced(users[i]);
              } else release(i);
            }
          } finally {
            users.forEach((_, i) => release(i));
          }
        },
      };
      await entry.edit(helpers);
      const state = await converge(users, fixture);
      const actual = await text(users[0], kind);
      await expectText(users, kind, actual);
      persisted.push({ fixture, expected: state, result });
      assert.deepEqual(errors.filter(error => error.room === fixture.id), []);
      check(result, entry.name + " converged");
      const verdict = await entry.grade(helpers, actual);
      if (experiment) {
        const samples = await all(users, u => u.page.evaluate(() => (window as Window & {
          sc03Metrics?: () => { localMs: number[]; projectionMs: number[] };
        }).sc03Metrics?.()));
        samples.forEach(sample => {
          assert.ok(sample, "SC-03 instrumentation is mounted");
          runtimeSamples.localMs.push(...sample.localMs);
          runtimeSamples.projectionMs.push(...sample.projectionMs);
        });
      }
      structuralResults.push({ editor: kind, users: users.length, case: entry.name, ...verdict });
      console.log(verdict.status.toUpperCase() + " intent " + kind + "/" + users.length + " " + entry.name + " " + JSON.stringify(verdict.actual));
      if (verdict.status === "fail" || (sc04bMode && verdict.status !== "pass")) {
        result.failures.push(entry.name + ": expected " + JSON.stringify(verdict.expected) + ", got " + JSON.stringify(verdict.actual));
      }
    } catch (error) {
      const warnings = experiment ? (await all(users, u => u.page.locator("#warning").textContent({ timeout: 1000 }).catch(() => ""))).filter(Boolean) : [];
      const detail = redact([error instanceof Error ? error.message : String(error), ...warnings].join("\n"), [password, secret]);
      result.failures.push(entry.name + ": " + detail);
      structuralResults.push({ editor: kind, users: users.length, case: entry.name, actual: detail, status: "error" });
      console.error("ERROR " + kind + "/" + users.length + " " + entry.name + " " + detail);
      for (const user of users) if (user.offline) await setOffline(user, false);
    }
  }
}

async function main() {
  for (const port of [frontendPort, backendPort]) await portAvailable(port);
  const env = { ...process.env, DATABASE_URL: "", TEST_DATABASE_URL: "", PG_SESSION_URL: "", NEXT_TELEMETRY_DISABLED: "1" };
  const backend = new TestProcess("Matrix backend", "bun", ["--no-env-file", "src/index.ts"], {
    cwd: resolve("../server"), env: { ...env, NODE_ENV: "test", PORT: String(backendPort), CLIENT_ORIGIN: app, PGLITE_DATA_DIR: dbPath, JWT_SECRET: secret },
  }, [secret, password]);
  children.push(backend);
  await backend.ready(api + "/health", "Coherence server listening");
  if (experiment) {
    assert.ok(selectedKinds.every(kind => kind === "doc" || kind === "note"), "Experimental editor is restricted to synthetic rich documents");
    const entry = sc04bMode ? "test/prototypes/sc04/browser.ts" : "test/prototypes/sc03/browser.ts";
    const file = join(output, sc04bMode ? "sc04b-fixtures.js" : "sc03-fixtures.js");
    const buildArgs = ["build", entry, "--target=browser", "--outfile=" + file];
    if (sc04bMode) {
      buildArgs.push("--banner=var process={env:{NODE_ENV:'production',NEXT_PUBLIC_API_URL:'',NEXT_PUBLIC_WS_URL:''}};");
    }
    await promisify(execFile)("bun", buildArgs, { windowsHide: true });
    stopFixture = await serveFixture(readFileSync(file), fixtureHeaders!["x-sc03-fixture"], frontendPort, backendPort, { allowInlineStyle: sc04bMode });
  } else {
    const frontend = new TestProcess("Matrix frontend", process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(frontendPort)], {
      cwd: process.cwd(), env: { ...env, NEXT_PUBLIC_API_URL: "", NEXT_PUBLIC_WS_URL: socketOrigin + "/ws", API_PROXY_TARGET: api },
    });
    children.push(frontend);
    await frontend.ready(app + "/login", "Ready in");
  }
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find(existsSync) });
  const users: User[] = [];
  try {
    for (let i = 0; i < Math.max(...counts); i++) {
      const context = await browser.newContext({ viewport: { width: 1680, height: 960 }, serviceWorkers: "block", extraHTTPHeaders: fixtureHeaders });
      if (experiment) {
        await context.addInitScript(
          ({ key, cfg }) => Object.assign(window, { [key]: cfg }),
          { key: sc04bMode ? "sc04bConfig" : "sc03Config", cfg: { prefix: fixturePrefix, apiOrigin: app, socketOrigin } },
        );
      }
      await context.route("**/*", route => {
        const url = new URL(route.request().url());
        return url.hostname === "localhost" || url.hostname === "127.0.0.1" ? route.continue() : route.abort();
      });
      const email = "matrix-" + i + "@example.test";
      const { user } = await post(context, "/api/auth/signup", { name: "Matrix User " + i, email, password });
      const session: User = { context, email, id: user.id, page: await context.newPage(), offline: false, navigation: 0, navigating: false };
      if (structural) {
        await context.routeWebSocket(url => url.origin === socketOrigin, browserSocket => {
          const serverSocket = browserSocket.connectToServer();
          browserSocket.onMessage(message => {
            const queue = session.held;
            if (!queue) serverSocket.send(message);
            else {
              // Yjs sync/update messages have a pair of one-byte varints, 0 and 2.
              if (typeof message !== "string" && message[0] === 0 && message[1] === 2) queue.edits++;
              queue.forward.push(() => serverSocket.send(message));
            }
          });
        });
      }
      users.push(session);
      watch(session);
    }

    if (structural) {
      for (const count of counts) for (const kind of (["doc", "note", "code"] as const).filter(k => selectedKinds.includes(k))) {
        await runStructural(users.slice(0, count), kind);
      }
      return;
    }
    const companion = await create(users, "doc", "Matrix separate document");
    await open(users[0], companion, true);
    await users[0].page.locator(".tiptap").press("Control+End");
    await users[0].page.keyboard.insertText("Private control surface");
    await synced(users[0]);
    for (const count of counts) {
      for (const kind of kinds.filter(k => selectedKinds.includes(k))) {
        await runMatrix(users.slice(0, count), kind, companion);
      }
    }
  } finally { await browser.close(); }
}

main().catch(error => {
  console.error(redact(String(error), [password, secret]));
  process.exitCode = 1;
}).finally(async () => {
  try {
    await stopFixture?.();
    // The experimental lane starts Bun directly and has no backend process
    // tree. A direct stop also works in Windows environments without taskkill.
    for (const child of children.reverse()) await child.stop({ direct: experiment });
    if (persisted.length) {
      const load = createRequire(resolve("../server/package.json"));
      const { PGlite } = load("@electric-sql/pglite");
      const db = new PGlite(dbPath);
      try {
        for (const { fixture, expected, result } of persisted) {
          const doc = new Y.Doc();
          try {
            const { rows: [row] } = await db.query("SELECT document_state FROM documents WHERE id = $1", [fixture.id]);
            assert.ok(row.document_state instanceof Uint8Array);
            Y.applyUpdate(doc, row.document_state);
            assert.deepEqual(logical(doc, fixture.kind), expected);
            check(result, "independently decoded persisted database exactly matches all clients");
          } catch (error) {
            result.failures.push(String(error));
          } finally { doc.destroy(); }
        }
      } finally { await db.close(); }
    }
    assert.equal(resolve(dbPath, ".."), output, "refusing to remove anything outside the run directory");
    rmSync(dbPath, { recursive: true, force: true });
  } catch (error) {
    console.error("Cleanup or database verification: " + redact(String(error), [password, secret]));
    process.exitCode = 1;
  } finally {
    const timings = Object.fromEntries(Object.entries(runtimeSamples).map(([name, values]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return [name, { samples: sorted.length, median: sorted[Math.floor(sorted.length / 2)], p95: sorted[Math.ceil(sorted.length * .95) - 1] }];
    }));
    writeFileSync(join(output, "results.json"), JSON.stringify({ arrival, results, structuralResults, errors, cancelledHandshakes, timings, processes: children.map(c => c.diagnostic()) }, null, 2));
    if (results.some(result => result.failures.length) || errors.length) process.exitCode = 1;
    console.log("Evidence: " + output);
    console.log(results.reduce((sum, r) => sum + r.checks.length, 0) + " passed checkpoints across " + results.length + " editor/cohort combinations");
  }
});
