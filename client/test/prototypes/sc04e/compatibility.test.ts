import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import type { JSONContent } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { strFromU8, unzipSync } from "fflate";
import * as Y from "yjs";
import { RichFixtureAuthority, type Fence } from "../sc04/authority";
import { serveRichFixtureAuthority } from "../sc04/authority-fixture";
import { RichBodyDoc } from "../sc04/crdt-model";
import { checkedLegacyDocument } from "../sc04/legacy-schema";
import { AnchoredSlices, type TextBlock } from "../sc04d/anchored-slices";
import { exportDocument } from "./export-document";
import { readDocument, readDocumentSnapshot } from "./read-document";
import { convertMigrationContent, readMigrationContent } from "./migration-document";

const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({ type: "text", text: value, marks });
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const item = (...content: JSONContent[]): JSONContent => ({ type: "listItem", content });
const media = (type: string, id: number): JSONContent => ({ type, attrs: {
  src: "/api/media/11b44031-7c07-4716-a21e-74b426634ac" + id, name: "fixture-" + type, alt: "Sample " + type, size: 5,
  ...(["video", "image"].includes(type) ? { width: 320 } : {}),
} });
const fixture: JSONContent = { type: "doc", content: [
  { type: "heading", attrs: { level: 2, textAlign: "center" }, content: [text("Retained heading", [{ type: "bold" }])] },
  { type: "paragraph", attrs: { textAlign: "right" }, content: [
    text("ไทย emoji 🙂 ", [{ type: "italic" }, { type: "fontSize", attrs: { size: 18 } }]),
    { type: "hardBreak" }, text("Underlined", [{ type: "underline" }]), text(" Removed", [{ type: "strike" }]),
    text(" x < y", [{ type: "code" }]),
  ] },
  { type: "blockquote", content: [{ type: "orderedList", attrs: { start: 4, type: "A" }, content: [
    item(paragraph(text("Outer item")), { type: "bulletList", content: [item(paragraph(text("Nested entry")))] }),
  ] }] },
  { type: "taskList", content: [{ type: "taskItem", attrs: { checked: true }, content: [paragraph(text("Done"))] }] },
  { type: "codeBlock", attrs: { language: "ts" }, content: [text("let n = 1\n\nn += 1")] },
  media("image", 1), media("audio", 2), media("video", 3), media("attachment", 4),
  { type: "horizontalRule" },
] };
const seed: TextBlock = { id: "initial", type: "paragraph", slices: [{ source: "original", start: null, end: null }] };
const bytes = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc);
const base = ({ generation, revision, digest }: Fence): Fence => ({ generation, revision, digest });

function legacy(t: TestContext) {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  prosemirrorToYXmlFragment(checkedLegacyDocument(fixture), doc.getXmlFragment("default"));
  doc.getMap("meta").set("title", { sharedText: "saved-title" });
  doc.getText("saved-title").insert(0, "Fixture / Restore");
  return doc;
}

function anchored(t: TestContext) {
  const doc = new Y.Doc({ gc: false });
  AnchoredSlices.seed(doc, [seed], { original: "Initial" });
  const model = new AnchoredSlices(doc);
  let seq = 0;
  model.restoreContent(fixture, () => "compatibility-" + ++seq);
  doc.getMap("meta").set("title", "Fixture / Restore");
  t.after(() => { model.destroy(); doc.destroy(); });
  return { doc, model };
}

test("legacy fragment and anchored checkpoint readers preserve canonical content and never write the source", t => {
  const old = legacy(t);
  const { doc, model } = anchored(t);
  const oldBytes = bytes(old), anchoredBytes = bytes(doc);
  assert.deepEqual(readDocument(old, "doc"), readDocumentSnapshot(oldBytes, "doc"));
  const prior = readDocumentSnapshot(oldBytes, "doc");
  const current = readDocumentSnapshot(anchoredBytes, "doc");
  assert.equal(prior.format, "legacy-fragment");
  assert.equal(current.format, "anchored-slices");
  assert.deepEqual({ ...current, format: prior.format }, prior);
  assert.equal(current.title, "Fixture / Restore");
  assert.equal(current.media.length, 4);
  assert.equal(current.media[0].attrs.width, 320);
  assert.equal(current.content.content?.[2].content?.[0].attrs?.start, 4);
  assert.equal(current.content.content?.[1].content?.[1].type, "hardBreak");
  assert.equal(current.summary.text, "Retained heading\nไทย emoji 🙂 \nUnderlined Removed x < y\nOuter item\nNested entry\nDone\nlet n = 1\n\nn += 1");
  assert.equal(current.summary.count, 22);
  current.content.content![0].attrs!.level = 4;
  current.media[0].attrs.width = 180;
  assert.equal(readDocument(doc, "doc").content.content?.[0].attrs?.level, 2);
  assert.equal(model.document.firstChild?.attrs.level, 2);
  assert.deepEqual(bytes(old), oldBytes);
  assert.deepEqual(bytes(doc), anchoredBytes);
  Y.applyUpdate(doc, oldBytes);
  assert.throws(() => readDocument(doc, "doc"), /Ambiguous/);
  assert.throws(() => readDocumentSnapshot(Uint8Array.of(255), "note"));
});

test("SC-04B binary fixtures and empty legacy bodies decode without seeding or mutating storage", t => {
  const doc = new Y.Doc();
  const model = new RichBodyDoc(doc, "note");
  const empty = new Y.Doc();
  t.after(() => { model.destroy(); doc.destroy(); empty.destroy(); });
  const before = bytes(doc), blank = bytes(empty);
  assert.equal(readDocument(doc, "note").format, "rich-body");
  assert.throws(() => readDocument(doc, "doc"), /category mismatch/);
  assert.equal(readDocument(empty, "note").summary.text, "");
  assert.deepEqual(bytes(doc), before);
  assert.deepEqual(bytes(empty), blank);
});

test("existing TXT, DOCX, printable PDF and Markdown with bundled media have format parity", async t => {
  const old = legacy(t);
  const oldBytes = bytes(old);
  const prior = readMigrationContent(oldBytes, "doc", "legacy-fragment");
  const anchoredBytes = convertMigrationContent(prior, prior.title, "migration-export");
  const doc = new Y.Doc({ gc: false });
  t.after(() => doc.destroy());
  Y.applyUpdate(doc, anchoredBytes);
  const current = readMigrationContent(anchoredBytes, "doc", "anchored-slices");
  assert.deepEqual(current.content, prior.content);
  const downloads: { name: string; blob: Blob }[] = [];
  const prints: string[] = [];
  let captured: Blob | undefined;
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: {
    createElement(tag: string) {
      if (tag === "iframe") return { style: {}, srcdoc: "" };
      return { remove() {}, click(this: { download: string }) {
        assert.ok(captured);
        downloads.push({ name: this.download, blob: captured });
      } };
    },
    body: { appendChild(element: { srcdoc?: string }) { if (element.srcdoc) prints.push(element.srcdoc); } },
  } });
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
    else Reflect.deleteProperty(globalThis, "document");
  });
  t.mock.method(URL, "createObjectURL", (blob: Blob) => { captured = blob; return "blob:fixture"; });
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const path = new URL(String(url), "https://fixture.invalid").pathname;
    paths.push(path);
    assert.ok(prior.media.some(media => media.src === path), path);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aAm0AAAAASUVORK5CYII=", "base64");
    return new Response(path.endsWith("1") ? png : path, { status: 200 });
  });
  for (const projection of [prior, current]) {
    for (const format of ["txt", "md", "docx", "pdf"] as const) await exportDocument(projection, format);
  }
  assert.deepEqual(downloads.map(value => value.name), [
    "Fixture - Restore.txt", "Fixture - Restore.zip", "Fixture - Restore.docx",
    "Fixture - Restore.txt", "Fixture - Restore.zip", "Fixture - Restore.docx",
  ]);
  assert.equal(await downloads[0].blob.text(), await downloads[3].blob.text());
  assert.match(await downloads[3].blob.text(), /Nested entry/);
  const archive = (blob: Blob) => blob.arrayBuffer().then(value => unzipSync(new Uint8Array(value)));
  const zip = await archive(downloads[4].blob);
  assert.deepEqual(zip, await archive(downloads[1].blob));
  assert.match(strFromU8(zip["document.md"]), /!\[Sample image\]\(media\/1-Sample image\)/);
  assert.equal(Object.keys(zip).length, 5);
  assert.equal(paths.filter(path => path.endsWith("1")).length, 4);
  const docx = strFromU8((await archive(downloads[5].blob))["word/document.xml"]);
  assert.match(docx, /<w:b\/>/);
  assert.match(docx, /<w:sz w:val="27"\/>/);
  assert.match(docx, /Nested entry/);
  // The exporter allocates drawing IDs globally across separate downloads.
  const normalizeDrawingIds = (xml: string) => xml.replace(/(<wp:docPr id=")\d+(")/g, "$1image$2");
  assert.equal(normalizeDrawingIds(docx), normalizeDrawingIds(strFromU8((await archive(downloads[2].blob))["word/document.xml"])));
  const wordArchive = await archive(downloads[5].blob);
  assert.ok(Object.keys(wordArchive).some(path => /word\/media\/.+\.png$/.test(path)));
  assert.equal(prints.length, 2);
  assert.equal(prints[0], prints[1]);
  assert.match(prints[1], /<u>Underlined<\/u>/);
  assert.match(prints[1], /api\/media\/11b44031/);
  await exportDocument({ ...current, content: { type: "doc", content: [current.content.content![0]] } }, "md");
  assert.equal(downloads[6].name, "Fixture - Restore.md");
  assert.equal(await downloads[6].blob.text(), "## **Retained heading**\n");
  assert.deepEqual(bytes(old), oldBytes);
  assert.deepEqual(bytes(doc), anchoredBytes);
});

function authorityFixture(t: TestContext, old: Uint8Array, limits?: { checkpointBytes?: number; storageBytes?: number }) {
  const directory = mkdtempSync(join(tmpdir(), "coherence-sc04e-"));
  const active = new Set<RichFixtureAuthority>();
  const open = () => {
    const authority = new RichFixtureAuthority(join(directory, "history.sqlite"), { category: "doc", writers: ["writer", "peer"],
      slices: { root: [seed], content: { original: "Before restore" } }, limits,
      legacySnapshots: [{ name: "Imported legacy checkpoint", update: old }],
    });
    active.add(authority);
    return authority;
  };
  const close = (authority: RichFixtureAuthority) => { authority.close(); active.delete(authority); };
  t.after(() => {
    for (const authority of active) authority.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    rmSync(directory, { recursive: true, force: true });
  });
  return { authority: open(), open, close };
}

test("loopback history requires authorization and both snapshot formats restore through a fenced, durable edit", async t => {
  const original = legacy(t);
  const { authority, open, close } = authorityFixture(t, bytes(original));
  const capabilities = new Map([["synthetic-writer", "writer"], ["synthetic-peer", "peer"]]);
  const fixture = await serveRichFixtureAuthority(authority, "synthetic-owner", capabilities);
  t.after(fixture.close);
  const request = (path: string, token?: string, body?: object) => fetch(fixture.url + path, {
    headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  const initial = authority.attach("writer");
  authority.attach("peer");
  const imported = authority.history("writer")[0];
  assert.equal((await request("/snapshots")).status, 401);
  assert.equal((await request("/snapshots/" + imported.id, "synthetic-writer")).status, 200);
  const intent = { base: base(initial), id: imported.id };
  assert.equal((await request("/snapshots/restore", "synthetic-writer", intent)).status, 403);
  assert.equal((await request("/snapshots/capture", "synthetic-peer", { base: base(initial), name: "Denied" })).status, 403);
  assert.equal((await request("/snapshots/restore", "synthetic-owner", intent)).status, 409);
  assert.deepEqual(authority.view("writer"), initial);
  const oldCommand = { id: "old-offline-input", base: base(initial), command: { kind: "steps", steps: [] } };
  const restore = await request("/snapshots/restore", "synthetic-owner", { ...intent, revoke: ["writer", "peer"] });
  assert.equal(restore.status, 200, await restore.clone().text());
  const rich = authority.attach("writer");
  assert.equal(rich.revision, 0);
  assert.equal((await request("/submit", "synthetic-writer", oldCommand)).status, 409);
  assert.equal(readDocumentSnapshot(Buffer.from(rich.update, "base64"), "doc").format, "anchored-slices");
  const captured = await request("/snapshots/capture", "synthetic-owner", { base: base(rich), name: "Anchored version" });
  assert.equal(captured.status, 200, await captured.clone().text());
  const snapshot = await captured.json();
  const live = new Y.Doc({ gc: false });
  Y.applyUpdate(live, Buffer.from(rich.update, "base64"));
  const model = new AnchoredSlices(live);
  const oldIds = model.index().spans.map(span => span.id);
  const editor = EditorState.create({ doc: model.document });
  const change = { id: "later-write", base: base(rich), command: {
    kind: "steps", steps: editor.tr.insertText("Later ", 3).steps.map(step => step.toJSON()),
  } };
  const admitted = authority.submit("writer", change);
  const edited = authority.view("writer");
  const historical = await (await request("/snapshots/" + snapshot.id, "synthetic-writer")).json();
  assert.equal(historical.document.title, "Fixture / Restore");
  assert.match(readDocumentSnapshot(Buffer.from(edited.update, "base64"), "doc").summary.text, /Later/);
  assert.doesNotMatch(historical.document.summary.text, /Later/);
  assert.equal((await request("/document")).status, 401);
  const liveProjection = await (await request("/document", "synthetic-writer")).json();
  assert.match(liveProjection.summary.text, /Later/);
  assert.deepEqual(authority.view("writer"), edited);
  authority.acknowledge("writer", base(edited), 0, edited.revision);
  const restored = authority.restoreSnapshot(base(edited), snapshot.id);
  Y.applyUpdate(live, Buffer.from(restored.update, "base64"));
  assert.deepEqual(readDocument(live, "doc"), historical.document);
  assert.ok(model.index().spans.every(span => !oldIds.includes(span.id)));
  assert.match(model.recover(oldIds[0])?.textContent ?? "", /Later/);
  assert.throws(() => model.apply([{ kind: "move", id: oldIds[0], before: model.index().spans[0].id }]), /retired/);
  model.destroy();
  live.destroy();
  assert.deepEqual(authority.recovery("writer", {
    document: "synthetic", base: base(edited), update: edited.update, pending: [],
  }).sealed, edited);
  close(authority);
  const reopened = open();
  assert.deepEqual(reopened.view("writer"), restored);
  assert.equal(reopened.history("writer").length, 2);
  assert.deepEqual(reopened.submit("writer", change), { receipt: admitted.receipt, duplicate: true });
});

test("snapshot and restored-checkpoint quotas fail atomically without losing the original history", t => {
  const old = bytes(legacy(t));
  const { authority } = authorityFixture(t, old, { checkpointBytes: old.length + 20, storageBytes: 6 * old.length });
  const head = authority.attach("writer");
  const [prior] = authority.history("writer");
  assert.throws(() => authority.restoreSnapshot(base(head), prior.id, ["writer"]), { code: "history-limit" });
  assert.deepEqual(authority.view("writer"), head);
  assert.equal(authority.historical("writer", prior.id).document.title, "Fixture / Restore");
  for (let i = 0; i < 200; i++) {
    const before = authority.history("writer");
    try { authority.captureSnapshot(base(head), "Quota probe"); }
    catch (error) {
      assert.equal((error as { code: string }).code, "history-limit");
      assert.deepEqual(authority.history("writer"), before);
      assert.deepEqual(authority.view("writer"), head);
      return;
    }
  }
  assert.fail("Expected the durable archive quota to reject before the probe cap");
});
