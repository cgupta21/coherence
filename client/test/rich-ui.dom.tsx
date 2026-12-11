/** Drives the real rich-text editor (Tiptap) toolbar and media uploads like a user would. */
import assert from "node:assert/strict";
import React from "react";
import * as Y from "yjs";
import type { Editor } from "@tiptap/react";
import { SyncProvider } from "../src/lib/sync/SyncProvider";
import { RichEditor } from "../src/components/workspace/RichEditor";
import { exportPdf, jsonToMarkdown, parseBlocks, type RichNode } from "../src/lib/export";
import { fragmentText } from "../src/lib/richText";
import { act, check, choose, click, finish, installFetch, mount, must, mustLabel, pickFiles, settle, win, byLabel, q, qa, setValue, key, pointer } from "./ui";

let editor: Editor | null = null;
function setup(canEdit = true) {
  const ydoc = new Y.Doc();
  const provider = new SyncProvider(ydoc, { getUrl: () => "ws://127.0.0.1:1/ws" });
  const toasts: string[] = [];
  const reports: [string, number][] = [];
  const el = (
    <RichEditor
      ydoc={ydoc} provider={provider} user={{ id: "u1", name: "Chandan", color: "#B86B3C" }} canEdit={canEdit} isLight={false}
      onContent={(t, n) => reports.push([t, n])} onEditor={(e) => (editor = e)} markEditing={() => {}} docId="doc1" toast={(m) => toasts.push(m)}
    />
  );
  return { ydoc, provider, el, toasts, reports };
}
const ed = () => editor!;
/** type a paragraph and select all of its text (like dragging the mouse over it) */
const write = async (text: string) => {
  await act(async () => {
    ed().chain().focus().insertContent(text).run();
  });
  await act(async () => {
    ed().commands.setTextSelection({ from: 1, to: ed().state.doc.content.size - 1 });
  });
};
const json = () => ed().getJSON() as RichNode;
const types = () => (json().content ?? []).map((n) => n.type);
const press = async (label: string) => click(mustLabel(document.body as unknown as HTMLElement, label));
const pressed = (label: string) => mustLabel(document.body as unknown as HTMLElement, label).getAttribute("aria-pressed");
const F = (name: string, bytes: number[], type: string) => new File([new Uint8Array(bytes)], name, { type });
let seq = 1;
const mediaServer = () =>
  installFetch((c) => (c.method === "POST" ? { media: { id: `m${seq++}`, name: "x", mime: "x", size: 4, url: "/api/media/x" } } : {}));

async function main() {
  await check("rapid edits batch previews while the shared content updates immediately", async () => {
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    const initialReports = s.reports.length;
    await act(async () => {
      for (let i = 0; i < 30; i++) ed().commands.insertContentAt(1, String.fromCharCode(65 + i % 26));
      assert.equal(fragmentText(s.ydoc.getXmlFragment("default")).length, 30);
      assert.equal(s.reports.length, initialReports, "summary work waits for a display frame");
    });
    await settle(50);
    assert.equal(s.reports.length, initialReports + 1);
    assert.equal(s.reports.at(-1)?.[0].length, 30);
    await m.unmount(); s.provider.destroy(); s.ydoc.destroy();
  });
  await check("font size changes only selected text, persists after reload and is kept in PDF output", async () => {
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    await write("Small large tail");
    await act(async () => void ed().commands.setTextSelection({ from: 7, to: 12 }));
    await choose(mustLabel(m.container, "Font size"), "24");
    assert.deepEqual(json().content![0].content!.map((node) => [node.text, node.marks?.find((mark) => mark.type === "fontSize")?.attrs?.size]),
      [["Small ", undefined], ["large", 24], [" tail", undefined]]);
    assert.match(ed().getHTML(), /font-size: 24px/);
    await press("Increase font size");
    assert.equal(ed().getAttributes("fontSize").size, 28);
    await press("Decrease font size");
    assert.equal(ed().getAttributes("fontSize").size, 24);
    const saved = Y.encodeStateAsUpdate(s.ydoc);
    const rich = json();
    exportPdf("Sized text", jsonToMarkdown(rich), rich);
    const frame = must<HTMLIFrameElement>(document, "iframe");
    frame.onload = null;
    assert.match(frame.srcdoc, /font-size:24px/);
    frame.remove();
    await m.unmount();
    s.provider.destroy(); s.ydoc.destroy();

    const reloaded = new Y.Doc();
    Y.applyUpdate(reloaded, saved);
    const provider = new SyncProvider(reloaded, { getUrl: () => "ws://127.0.0.1:1/ws" });
    const next = await mount(React.cloneElement(s.el, { ydoc: reloaded, provider }));
    await settle(50);
    assert.deepEqual(json(), rich);
    await act(async () => void ed().commands.setTextSelection({ from: 7, to: 12 }));
    assert.equal(mustLabel<HTMLSelectElement>(next.container, "Font size").value, "24");
    await choose(mustLabel(next.container, "Font size"), "");
    assert.equal(ed().getAttributes("fontSize").size, undefined);
    assert.equal(ed().getText(), "Small large tail");
    await next.unmount(); provider.destroy(); reloaded.destroy();
  });

  await check("pasted point sizes are converted to pixels and invalid sizes are ignored", async () => {
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    await act(async () => void ed().commands.insertContent('<p><span style="font-size:24pt">Sized</span> <span style="font-size:999px">normal</span></p>'));
    const text = json().content![0].content!;
    assert.equal(text[0].marks?.find((mark) => mark.type === "fontSize")?.attrs?.size, 32);
    assert.equal(text[text.length - 1].marks?.some((mark) => mark.type === "fontSize") ?? false, false);
    assert.equal(ed().commands.setFontSize(Number.NaN), false);
    await m.unmount(); s.provider.destroy(); s.ydoc.destroy();
  });

  await check("renders an editable editor; typed text reaches the shared document and the page", async () => {
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    assert.ok(ed(), "editor created");
    assert.equal(ed().isEditable, true);
    await write("Hello rich world");
    await settle(100);
    assert.equal(fragmentText(s.ydoc.getXmlFragment("default")), "Hello rich world");
    const last = s.reports[s.reports.length - 1];
    assert.ok(last && /Hello rich world/.test(last[0]) && last[1] === 3, JSON.stringify(last));
    await m.unmount();
  });

  await check("Bold, Italic, Underline, Strikethrough, Inline code toggle on and off", async () => {
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    await write("format me");
    for (const [label, mark] of [["Bold (Ctrl+B)", "bold"], ["Italic (Ctrl+I)", "italic"], ["Underline (Ctrl+U)", "underline"], ["Strikethrough", "strike"], ["Inline code", "code"]] as const) {
      await press(label);
      assert.equal(ed().isActive(mark), true, `${mark} on`);
      assert.equal(pressed(label), "true", `${label} shows pressed`);
      await act(async () => void ed().commands.setTextSelection({ from: 1, to: ed().state.doc.content.size - 1 }));
      await press(label);
      assert.equal(ed().isActive(mark), false, `${mark} off`);
    }
    await m.unmount();
  });

  await check("formatting really lands in the shared document (friends see bold)", async () => {
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    await write("shared");
    await press("Bold (Ctrl+B)");
    await settle(50);
    const para = s.ydoc.getXmlFragment("default").get(0) as Y.XmlElement;
    const text = para.get(0) as Y.XmlText;
    assert.ok(text.toDelta().some((d: { attributes?: Record<string, unknown> }) => d.attributes && "bold" in d.attributes), JSON.stringify(text.toDelta()));
    await m.unmount();
  });

  await check("Heading 1 / Heading 2 / back to paragraph", async () => {
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    await write("Title");
    await press("Heading 1");
    assert.deepEqual([types()[0], json().content![0].attrs?.level], ["heading", 1]);
    await press("Heading 2");
    assert.equal(json().content![0].attrs?.level, 2);
    await press("Heading 2");
    assert.equal(types()[0], "paragraph");
    await m.unmount();
  });

  await check("Bullet list, Numbered list, Task list, Block quote", async () => {
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    await write("item");
    await press("Bullet list");
    assert.equal(types()[0], "bulletList");
    await press("Bullet list");
    await press("Numbered list");
    assert.equal(types()[0], "orderedList");
    await press("Numbered list");
    await press("Task list");
    assert.equal(types()[0], "taskList");
    await press("Task list");
    await press("Block quote");
    assert.equal(types()[0], "blockquote");
    await m.unmount();
  });

  await check("Align left / center / right", async () => {
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    await write("aligned");
    await press("Align center");
    assert.equal(json().content![0].attrs?.textAlign, "center");
    await press("Align right");
    assert.equal(json().content![0].attrs?.textAlign, "right");
    await press("Align left");
    assert.equal(json().content![0].attrs?.textAlign, "left");
    await m.unmount();
  });

  await check("Undo and Redo", async () => {
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    await write("one");
    await settle(700); // (typing within half a second counts as one undo step)
    await act(async () => void ed().chain().focus().setTextSelection(ed().state.doc.content.size - 1).run());
    await act(async () => void ed().commands.insertContent(" two"));
    await press("Undo (Ctrl+Z)");
    assert.equal(ed().getText(), "one");
    await press("Redo (Ctrl+Y)");
    assert.equal(ed().getText(), "one two");
    await m.unmount();
  });

  await check("insert image, video, audio selected through the attachment picker, and file cards", async () => {
    const calls = mediaServer();
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    const input = must<HTMLInputElement>(m.container, 'input[type="file"]');
    await click(mustLabel(m.container, "Insert image"));
    assert.equal(input.accept, "image/*");
    await pickFiles(input, [F("photo.png", [137, 80, 78, 71], "image/png")]);
    await click(mustLabel(m.container, "Insert video"));
    assert.equal(input.accept, "video/*");
    await pickFiles(input, [F("clip.mp4", [0, 0, 0, 1], "video/mp4")]);
    assert.equal(byLabel(m.container, "Insert audio"), null);
    await click(mustLabel(m.container, "Attach any file (PDF, ZIP, Word…)"));
    await pickFiles(input, [F("song.mp3", [1, 2], "audio/mpeg"), F("report.pdf", [37, 80, 68, 70], "application/pdf"), F("data.zip", [80, 75], "application/zip")]);
    await settle(100);
    const nodes = (json().content ?? []).filter((n) => ["image", "video", "audio", "attachment"].includes(n.type));
    assert.deepEqual(nodes.map((n) => n.type), ["image", "video", "audio", "attachment", "attachment"]);
    assert.match(String(nodes[0].attrs?.src), /^\/api\/media\/m\d+$/);
    assert.equal(nodes[3].attrs?.name, "report.pdf");
    assert.equal(calls.filter((c) => c.method === "POST").length, 5);
    // they are drawn as real players / cards
    assert.ok(q(m.container, "img.coh-media-img"), "image drawn");
    assert.ok(q(m.container, ".coh-video video[controls]"), "video player drawn");
    const player = must<HTMLAudioElement>(m.container, ".coh-audio audio[controls]");
    assert.equal(new URL(player.src).pathname, nodes[2].attrs?.src);
    assert.equal(qa(m.container, "a.coh-attachment").length, 2, "file cards drawn");
    // and they are stored in the *shared* document, so friends get them too
    assert.match(JSON.stringify(s.ydoc.getXmlFragment("default").toJSON()), /\/api\/media\/m\d+/);
    await m.unmount();
  });

  await check("an existing audio player still loads without losing its content", async () => {
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    await act(async () => void ed().commands.insertContent({ type: "audio", attrs: { src: "/api/media/old-audio", name: "Recording.mp3" } }));
    assert.ok(q(m.container, ".coh-audio audio[controls]"));
    assert.ok(types().includes("audio"));
    await m.unmount();
  });

  await check("image and video resizing updates shared content, supports dragging and reset", async () => {
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    await act(async () => void ed().commands.insertContent([
      { type: "image", attrs: { src: "/api/media/photo", name: "photo.png" } },
      { type: "video", attrs: { src: "/api/media/clip", name: "clip.webm" } },
    ]));
    await click(must(m.container, "img.coh-media-img"));
    assert.ok(q(m.container, ".coh-media-selected"), "clicking a photo reveals its resize controls");
    const field = mustLabel<HTMLInputElement>(m.container, "Image width (pixels)");
    await setValue(field, "280");
    await key(field, "Enter");
    assert.equal((json().content ?? []).find((node) => node.type === "image")?.attrs?.width, 280);
    assert.match(ed().getHTML(), /width="280"/);
    const replica = new Y.Doc();
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(s.ydoc));
    const sharedImage = replica.getXmlFragment("default").toArray().find((node) => node instanceof Y.XmlElement && node.nodeName === "image") as Y.XmlElement;
    assert.equal(String(sharedImage.getAttribute("width")), "280", "collaborators receive the width");
    await pointer(mustLabel(m.container, "Resize image"), "pointerdown", { clientX: 280 });
    await act(async () => {
      win.document.dispatchEvent(new win.MouseEvent("pointermove", { clientX: 330 }));
      win.document.dispatchEvent(new win.MouseEvent("pointerup", { clientX: 330 }));
    });
    assert.equal((json().content ?? []).find((node) => node.type === "image")?.attrs?.width, 330);
    await setValue(mustLabel(m.container, "Video width (pixels)"), "480");
    await key(mustLabel(m.container, "Video width (pixels)"), "Enter");
    assert.equal((json().content ?? []).find((node) => node.type === "video")?.attrs?.width, 480);
    await click(mustLabel(m.container, "Reset image size"));
    assert.equal((json().content ?? []).find((node) => node.type === "image")?.attrs?.width, null);
    assert.match(String((json().content ?? []).find((node) => node.type === "image")?.attrs?.src), /photo$/);
    await m.unmount(); replica.destroy();
  });

  await check("slow photo upload shows progress until success; failure clears it", async () => {
    let resolveUpload!: (value: unknown) => void;
    installFetch(() => new Promise((resolve) => { resolveUpload = resolve; }));
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    const picker = must(m.container, 'input[type="file"]');
    await pickFiles(picker, [F("slow.png", [1, 2], "image/png")]);
    const progress = must(m.container, '[role="progressbar"]');
    assert.match(progress.getAttribute("aria-label") ?? "", /Uploading slow.png/);
    assert.equal(progress.getAttribute("aria-valuenow"), "0");
    assert.ok(!types().includes("image"), "no finished image before the server acknowledges it");
    await act(async () => resolveUpload({ media: { id: "slow", name: "slow.png", mime: "image/png", size: 2 } }));
    await settle();
    assert.equal(q(m.container, '[role="progressbar"]'), null);
    assert.ok(types().includes("image"));
    await pickFiles(picker, [F("failed.png", [1], "image/png")]);
    assert.ok(q(m.container, '[role="progressbar"]'));
    await act(async () => resolveUpload({ __status: 413, error: "Too large" }));
    await settle();
    assert.equal(q(m.container, '[role="progressbar"]'), null);
    assert.ok(s.toasts.includes("Too large"));
    await m.unmount();
  });

  await check("media drag handles move whole blocks without uploading or duplicating, and moves sync and undo", async () => {
    const calls = mediaServer();
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    await act(async () => void ed().commands.setContent([
      { type: "paragraph", content: [{ type: "text", text: "Before" }] },
      { type: "image", attrs: { src: "/api/media/photo", name: "photo.png", width: 280 } },
      { type: "video", attrs: { src: "/api/media/clip", name: "clip.webm", width: 480 } },
      { type: "attachment", attrs: { src: "/api/media/pdf", name: "paper.pdf", size: 42 } },
      { type: "paragraph", content: [{ type: "text", text: "After" }] },
    ]));
    await settle(650);
    const original = json();
    const replica = new Y.Doc();
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(s.ydoc));
    s.ydoc.on("update", (update: Uint8Array) => Y.applyUpdate(replica, update));
    for (const kind of ["image", "video", "attachment"]) {
      const button = mustLabel<HTMLButtonElement>(m.container, `Move ${kind}`);
      assert.equal(button.draggable, true);
      const attrs = (json().content ?? []).find((node) => node.type === kind)!.attrs;
      // Only replace coordinate lookup: dragstart and drop run through ProseMirror itself.
      const posAtCoords = ed().view.posAtCoords;
      const store: Record<string, string> = {};
      const dataTransfer = { files: [], types: [], effectAllowed: "", clearData: () => {}, setData: (type: string, data: string) => { store[type] = data; }, getData: (type: string) => store[type] || "" };
      await act(async () => {
        button.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true, button: 0 }));
        ed().view.posAtCoords = () => ({ pos: ed().state.selection.from, inside: -1 });
        const start = new win.MouseEvent("dragstart", { bubbles: true, cancelable: true });
        Object.defineProperty(start, "dataTransfer", { value: dataTransfer });
        button.dispatchEvent(start);
      });
      assert.ok(ed().view.dragging, "dragstart reaches the editor instead of being swallowed by the controls");
      assert.match(store["text/html"], kind === "attachment" ? /data-attachment/ : new RegExp(`<${kind === "image" ? "img" : "video"}`));
      await act(async () => {
        ed().view.posAtCoords = () => ({ pos: 0, inside: -1 });
        const drop = new win.MouseEvent("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(drop, "dataTransfer", { value: dataTransfer });
        ed().view.dom.dispatchEvent(drop);
      });
      ed().view.posAtCoords = posAtCoords;
      assert.equal(json().content![0].type, kind, `${kind} moves before the first paragraph`);
      assert.equal(json().content!.filter((node) => node.type === kind).length, 1);
      assert.deepEqual(json().content![0].attrs, attrs, "source, filename and resized dimensions are kept");
      assert.equal(replica.getXmlFragment("default").toJSON(), s.ydoc.getXmlFragment("default").toJSON(), "the new order reaches collaborators");
      await act(async () => void ed().commands.undo());
      assert.deepEqual(json(), original, "undo restores the original order in one step");
      await settle(650);
    }
    assert.equal(calls.filter((call) => call.method === "POST").length, 0, "moving existing media does not upload it again");
    const beforeCancel = json();
    await act(async () => {
      const button = mustLabel(m.container, "Move image");
      const start = new win.MouseEvent("dragstart", { bubbles: true, cancelable: true });
      Object.defineProperty(start, "dataTransfer", { value: { files: [], clearData() {}, setData() {} } });
      ed().view.posAtCoords = () => ({ pos: 7, inside: -1 });
      button.dispatchEvent(start);
      button.dispatchEvent(new win.MouseEvent("dragend", { bubbles: true }));
    });
    await settle(80);
    assert.deepEqual(json(), beforeCancel, "a cancelled drag leaves the document alone");
    assert.equal(ed().view.dragging, null);
    await key(mustLabel(m.container, "Move image"), "ArrowDown");
    assert.deepEqual(types(), ["paragraph", "video", "image", "attachment", "paragraph"]);
    await key(mustLabel(m.container, "Move image"), "ArrowUp");
    assert.deepEqual(json(), original, "keyboard controls can move media in either direction");
    await m.unmount(); replica.destroy();
  });

  await check("files dropped on the page are uploaded and inserted", async () => {
    mediaServer();
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    // jsdom has no layout, so tell ProseMirror where the drop landed (a real browser works this out itself)
    (ed().view as unknown as { posAtCoords: () => unknown }).posAtCoords = () => ({ pos: 1, inside: -1 });
    const ev = new win.Event("drop", { bubbles: true, cancelable: true });
    (ev as unknown as { dataTransfer: unknown }).dataTransfer = { files: [F("dropped.png", [1, 2, 3], "image/png")], types: ["Files"], getData: () => "" };
    await act(async () => void ed().view.dom.dispatchEvent(ev));
    await settle(100);
    assert.ok(types().includes("image"), types().join());
    await m.unmount();
  });

  await check("pasted pictures (screenshots) are uploaded and inserted", async () => {
    mediaServer();
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    const ev = new win.Event("paste", { bubbles: true, cancelable: true });
    (ev as unknown as { clipboardData: unknown }).clipboardData = { files: [F("shot.png", [9, 9], "image/png")], types: ["Files"], getData: () => "" };
    await act(async () => void ed().view.dom.dispatchEvent(ev));
    await settle(100);
    assert.ok(types().includes("image"), types().join());
    await m.unmount();
  });

  await check("uploads that fail tell the user and leave the text alone", async () => {
    installFetch(() => ({ __status: 413, error: "Files can be up to 25 MB" }));
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    await pickFiles(must(m.container, 'input[type="file"]'), [F("big.png", [1], "image/png")]);
    assert.ok(s.toasts.some((t) => /25 MB/.test(t)), s.toasts.join("|"));
    assert.ok(!types().includes("image"));
    await m.unmount();
  });

  await check("media survive an export to Markdown (and parse back into blocks)", async () => {
    mediaServer();
    const s = setup();
    const m = await mount(s.el);
    await settle(50);
    await pickFiles(must(m.container, 'input[type="file"]'), [F("photo.png", [137, 80], "image/png"), F("a.pdf", [37], "application/pdf")]);
    await settle(100);
    const md = jsonToMarkdown(json());
    assert.match(md, /!\[photo\.png\]\(\/api\/media\/m\d+\)/);
    assert.match(md, /\[Attachment: a\.pdf\]\(\/api\/media\/m\d+\)/);
    const blocks = parseBlocks(md);
    assert.ok(blocks.some((b) => b.t === "img" && b.alt === "photo.png"));
    await m.unmount();
  });

  await check("view-only users can read but not edit or upload", async () => {
    const s = setup(false);
    const m = await mount(s.el);
    await settle(50);
    assert.equal(ed().isEditable, false);
    assert.equal(mustLabel<HTMLSelectElement>(m.container, "Font size").disabled, true);
    assert.equal(mustLabel<HTMLButtonElement>(m.container, "Increase font size").disabled, true);
    await act(async () => void ed().commands.insertContent({ type: "image", attrs: { src: "/api/media/view-only" } }));
    const resize = mustLabel<HTMLInputElement>(m.container, "Image width (pixels)");
    assert.equal(resize.disabled, true);
    await setValue(resize, "500");
    await key(resize, "Enter");
    assert.equal((json().content ?? []).find((node) => node.type === "image")?.attrs?.width, null);
    const mover = mustLabel<HTMLButtonElement>(m.container, "Move image");
    assert.equal(mover.disabled, true);
    assert.equal(mover.draggable, false);
    const beforeMove = json();
    await key(mover, "ArrowDown");
    const start = new win.MouseEvent("dragstart", { bubbles: true, cancelable: true });
    Object.defineProperty(start, "dataTransfer", { value: { files: [], clearData() {}, setData() {} } });
    await act(async () => void mover.dispatchEvent(start));
    assert.equal(start.defaultPrevented, true, "viewers cannot start a native drag");
    assert.deepEqual(json(), beforeMove);
    for (const l of ["Bold (Ctrl+B)", "Heading 1", "Insert image", "Attach any file (PDF, ZIP, Word…)", "Align center"]) assert.equal(mustLabel<HTMLButtonElement>(m.container, l).disabled, true, l);
    assert.equal(byLabel(m.container, "Undo (Ctrl+Z)") !== null, true);
    await m.unmount();
  });

  finish("rich-text editor (UI)");
}
main().catch((e) => {
  console.error("CRASHED:", e);
  process.exit(1);
});
