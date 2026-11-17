/** Drives the real SlideEditor component like a user would. */
import assert from "node:assert/strict";
import * as Y from "yjs";
import PptxGenJS from "pptxgenjs";
import { SyncProvider } from "../src/lib/sync/SyncProvider";
import { SlideEditor } from "../src/components/workspace/SlideEditor";
import { buildPptx } from "../src/lib/slides/pptx";
import { getSlides, readDeck, slideFromData, type SlideData } from "../src/lib/slides/model";
import { act, byLabel, check, choose, click, document, finish, installFetch, key, mount, must, mustLabel, pickFiles, pointer, q, qa, setValue, settle, win } from "./ui";

const base = { x: 100, y: 100, w: 300, h: 80, fontFamily: "Inter", fontSize: 28, color: "#1E1F1D", bold: false, italic: false, underline: false, align: "left" as const, valign: "top" as const, fill: "", stroke: "", strokeWidth: 0, radius: 0, src: "" };
const deck: SlideData[] = [
  { id: "s1", bg: "#FFFFFF", elements: [{ ...base, id: "t1", type: "text", text: "Hello" }] },
  { id: "s2", bg: "#000000", elements: [] },
];

function setup(canEdit = true) {
  const ydoc = new Y.Doc();
  deck.forEach((s) => getSlides(ydoc).push([slideFromData(s)]));
  const provider = new SyncProvider(ydoc, { getUrl: () => "ws://127.0.0.1:1/ws" });
  const toasts: string[] = [];
  const contents: [string, number][] = [];
  const el = <SlideEditor docId="doc1" ydoc={ydoc} provider={provider} canEdit={canEdit} isLight={false} peers={[]} toast={(m) => toasts.push(m)} markEditing={() => {}} onContent={(t, n) => contents.push([t, n])} />;
  return { ydoc, el, toasts, contents, deck: () => readDeck(ydoc) };
}
const elOf = (c: HTMLElement, id: string) => must(c, `[data-element="${id}"]`);
const select = async (c: HTMLElement, id: string) => pointer(elOf(c, id), "pointerdown", { clientX: 50, clientY: 50 });
const firstEl = (s: ReturnType<typeof setup>, i = 0) => s.deck()[i].elements[0];

async function main() {
  await check("renders the slide list, toolbar and the first slide", async () => {
    const s = setup();
    const m = await mount(s.el);
    assert.equal(qa(m.container, "[data-slide]").length, 2);
    assert.ok(elOf(m.container, "t1").textContent?.includes("Hello"));
    assert.equal(byLabel(m.container, "Slide 1")?.getAttribute("data-slide"), "s1");
    await m.unmount();
  });

  await check("add a text box, type into it, finish with Escape", async () => {
    const s = setup();
    const m = await mount(s.el);
    await click(mustLabel(m.container, "Add text box"));
    assert.equal(s.deck()[0].elements.length, 2);
    const ta = mustLabel<HTMLTextAreaElement>(m.container, "Edit text");
    assert.equal(ta.value, "Click to edit text");
    await setValue(ta, "My first line\nSecond line");
    assert.equal(s.deck()[0].elements[1].text, "My first line\nSecond line");
    await key(ta, "Escape");
    assert.equal(byLabel(m.container, "Edit text"), null, "editor closes");
    await m.unmount();
  });

  await check("font, size, bold, italic, underline, colour, alignment, fill and border", async () => {
    const s = setup();
    const m = await mount(s.el);
    await select(m.container, "t1");
    await choose(mustLabel(m.container, "Font"), "Georgia");
    const size = mustLabel<HTMLInputElement>(m.container, "Font size");
    await setValue(size, "44");
    await click(mustLabel(m.container, "Bold"));
    await click(mustLabel(m.container, "Italic"));
    await click(mustLabel(m.container, "Underline"));
    await setValue(must(m.container, 'input[aria-label="Text color"]'), "#ff0000");
    await click(mustLabel(m.container, "Align center"));
    await click(mustLabel(m.container, "Align middle"));
    await setValue(must(m.container, 'input[aria-label="Fill color"]'), "#00ff00");
    await setValue(must(m.container, 'input[aria-label="Border color"]'), "#0000ff");
    await setValue(mustLabel(m.container, "Border width"), "4");
    const e = firstEl(s);
    assert.deepEqual(
      [e.fontFamily, e.fontSize, e.bold, e.italic, e.underline, e.color, e.align, e.valign, e.fill, e.stroke, e.strokeWidth],
      ["Georgia", 44, true, true, true, "#FF0000", "center", "middle", "#00FF00", "#0000FF", 4]
    );
    const style = elOf(m.container, "t1").style;
    assert.equal(style.backgroundColor, "rgb(0, 255, 0)");
    const textDiv = elOf(m.container, "t1").firstElementChild as HTMLElement;
    assert.ok(/Georgia/.test(textDiv.style.fontFamily) && textDiv.style.fontWeight === "700" && textDiv.style.textAlign === "center" && textDiv.style.fontSize === "44px");
    // toggling off
    await click(mustLabel(m.container, "Bold"));
    assert.equal(firstEl(s).bold, false);
    await click(mustLabel(m.container, "No fill"));
    assert.equal(firstEl(s).fill, "");
    await m.unmount();
  });

  await check("shapes: add rectangle & ellipse, duplicate, layer order, delete", async () => {
    const s = setup();
    const m = await mount(s.el);
    await click(mustLabel(m.container, "Add rectangle"));
    await click(mustLabel(m.container, "Add ellipse"));
    assert.deepEqual(s.deck()[0].elements.map((e) => e.type), ["text", "rect", "ellipse"]);
    // the ellipse is selected: duplicate it, then send the copy to back
    await click(mustLabel(m.container, "Duplicate (Ctrl+D)"));
    assert.equal(s.deck()[0].elements.length, 4);
    await click(mustLabel(m.container, "Send to back"));
    assert.equal(s.deck()[0].elements[0].type, "ellipse");
    await click(mustLabel(m.container, "Bring to front"));
    assert.equal(s.deck()[0].elements[3].type, "ellipse");
    await click(mustLabel(m.container, "Delete (Del)"));
    assert.equal(s.deck()[0].elements.length, 3);
    await m.unmount();
  });

  await check("drag moves a box, handles resize it (live in the document)", async () => {
    const s = setup();
    const m = await mount(s.el);
    const before = firstEl(s);
    await pointer(elOf(m.container, "t1"), "pointerdown", { clientX: 100, clientY: 100 });
    await pointer(elOf(m.container, "t1"), "pointermove", { clientX: 170, clientY: 140 });
    await pointer(elOf(m.container, "t1"), "pointerup", { clientX: 170, clientY: 140 });
    const moved = firstEl(s);
    assert.ok(moved.x > before.x && moved.y > before.y, `moved from ${before.x},${before.y} to ${moved.x},${moved.y}`);
    assert.equal(moved.w, before.w);
    const handle = must(m.container, '[data-handle="se"]');
    await pointer(handle, "pointerdown", { clientX: 300, clientY: 300 });
    await pointer(handle, "pointermove", { clientX: 370, clientY: 350 });
    await pointer(handle, "pointerup", { clientX: 370, clientY: 350 });
    const resized = firstEl(s);
    assert.ok(resized.w > before.w && resized.h > before.h, `resized to ${resized.w}×${resized.h}`);
    assert.equal(resized.x, moved.x);
    await m.unmount();
  });

  await check("keyboard: arrows nudge, Ctrl+D duplicates, Enter edits, Delete removes, Escape deselects", async () => {
    const s = setup();
    const m = await mount(s.el);
    await select(m.container, "t1");
    const area = must(m.container, '[tabindex="0"]');
    const x0 = firstEl(s).x;
    await key(area, "ArrowRight");
    assert.equal(firstEl(s).x, x0 + 1);
    await key(area, "ArrowRight", { shiftKey: true });
    assert.equal(firstEl(s).x, x0 + 11);
    await key(area, "d", { ctrlKey: true });
    assert.equal(s.deck()[0].elements.length, 2);
    await key(area, "Enter");
    assert.ok(byLabel(m.container, "Edit text"), "Enter starts editing");
    await key(mustLabel(m.container, "Edit text"), "Escape");
    await key(area, "Delete");
    assert.equal(s.deck()[0].elements.length, 1);
    await key(area, "Escape");
    assert.equal(q(m.container, "[data-handle]"), null, "nothing selected any more");
    await m.unmount();
  });

  await check("slides: add, duplicate, move, delete, background colour", async () => {
    const s = setup();
    const m = await mount(s.el);
    await click(mustLabel(m.container, "New slide"));
    assert.equal(s.deck().length, 3);
    assert.equal(s.deck()[1].bg, "#FFFFFF", "new slide goes after the current one");
    await click(mustLabel(m.container, "Duplicate slide"));
    assert.equal(s.deck().length, 4);
    await click(mustLabel(m.container, "Move slide up"));
    await click(mustLabel(m.container, "Move slide down"));
    await setValue(must(m.container, 'input[aria-label="Slide background"]'), "#123456");
    assert.ok(s.deck().some((d) => d.bg === "#123456"));
    await click(mustLabel(m.container, "Delete slide"));
    assert.equal(s.deck().length, 3);
    // duplicating copies the content with fresh ids
    await click(byLabel(m.container, "Slide 1")!);
    await click(mustLabel(m.container, "Duplicate slide"));
    const copy = s.deck()[1];
    assert.equal(copy.elements[0].text, "Hello");
    assert.notEqual(copy.elements[0].id, "t1");
    await m.unmount();
  });

  await check("undo and redo", async () => {
    const s = setup();
    const m = await mount(s.el);
    await click(mustLabel(m.container, "Add rectangle"));
    await settle(600);
    await click(mustLabel(m.container, "Undo (Ctrl+Z)"));
    assert.equal(s.deck()[0].elements.length, 1);
    await click(mustLabel(m.container, "Redo (Ctrl+Y)"));
    assert.equal(s.deck()[0].elements.length, 2);
    await m.unmount();
  });

  await check("Present: fullscreen slideshow with keyboard navigation", async () => {
    let enters = 0;
    let exits = 0;
    document.documentElement.requestFullscreen = async () => { enters++; };
    document.exitFullscreen = async () => { exits++; };
    Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => document.documentElement });
    const s = setup();
    const m = await mount(s.el);
    await click(mustLabel(m.container, "Start slideshow"));
    const overlay = must(document.body, ".fixed.inset-0");
    assert.match(overlay.textContent ?? "", /1 \/ 2/);
    await act(async () => void getSlides(s.ydoc).get(0).set("bg", "#112233"));
    assert.equal(enters, 1, "a live slide update must not restart fullscreen");
    assert.equal(exits, 0, "editor rerenders must not exit the slideshow");
    await act(async () => void win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowRight" })));
    assert.match(must(document.body, ".fixed.inset-0").textContent ?? "", /2 \/ 2/);
    await act(async () => void win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowLeft" })));
    assert.match(must(document.body, ".fixed.inset-0").textContent ?? "", /1 \/ 2/);
    await act(async () => void win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" })));
    assert.equal(q(document.body, ".fixed.inset-0"), null, "Escape exits");
    assert.equal(exits, 1);
    await m.unmount();
    delete (document.documentElement as unknown as Record<string, unknown>).requestFullscreen;
    delete (document as unknown as Record<string, unknown>).exitFullscreen;
    delete (document as unknown as Record<string, unknown>).fullscreenElement;
  });

  await check("import a real .pptx file", async () => {
    const s = setup();
    const m = await mount(s.el);
    const pptx = new PptxGenJS();
    buildPptx(pptx, [{ id: "x", bg: "#223344", elements: [{ ...base, id: "e", type: "text", text: "Imported title", fontSize: 40, bold: true }] }], "T");
    const buf = (await pptx.write({ outputType: "nodebuffer" })) as Buffer;
    const file = new win.File([new Uint8Array(buf)], "deck.pptx");
    (file as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer = async () => new Uint8Array(buf).buffer;
    await pickFiles(must(m.container, 'input[accept*=".pptx"]'), [file]);
    assert.equal(s.deck().length, 3);
    assert.equal(s.deck()[2].bg, "#223344");
    assert.equal(s.deck()[2].elements[0].text, "Imported title");
    assert.ok(s.toasts.some((t) => /Imported 1 slide/.test(t)), s.toasts.join("|"));
    await m.unmount();
  });

  await check("GIF/SVG and video upload, small PNG embeds, and audio insertion is removed", async () => {
    const s = setup();
    const calls = installFetch(() => ({ media: { id: `m${calls.length}`, name: "f", mime: "x", size: 5, url: "/api/media/x" } }));
    (win as unknown as { URL: { createObjectURL: () => string; revokeObjectURL: () => void } }).URL.createObjectURL = () => "blob:x";
    let revoked = 0;
    (win as unknown as { URL: { revokeObjectURL: () => void } }).URL.revokeObjectURL = () => { revoked++; };
    (globalThis as { URL: unknown }).URL = win.URL;
    // images "load" instantly with a known size
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = 640;
      naturalHeight = 480;
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    (globalThis as { Image: unknown }).Image = FakeImage;
    win.HTMLCanvasElement.prototype.getContext = (() => ({ drawImage() {} })) as never;
    win.HTMLCanvasElement.prototype.toDataURL = (() => "data:image/png;base64,AAAA") as never;

    const m = await mount(s.el);
    const imageInput = must(m.container, 'input[accept="image/*"]');
    await pickFiles(imageInput, [new win.File([new Uint8Array([1, 2, 3])], "anim.gif", { type: "image/gif" })]);
    let els = s.deck()[0].elements;
    assert.equal(els[els.length - 1].type, "image");
    assert.match(els[els.length - 1].src, /^\/api\/media\/m\d+$/, "GIF stays on the server (keeps its animation)");
    await pickFiles(imageInput, [new win.File(["<svg/>"], "vector.svg")]);
    els = s.deck()[0].elements;
    assert.match(els[els.length - 1].src, /^\/api\/media\/m\d+$/, "SVG with no browser MIME type stays on the server");
    await pickFiles(imageInput, [new win.File([new Uint8Array([1, 2, 3])], "small.png", { type: "image/png" })]);
    els = s.deck()[0].elements;
    assert.equal(els[els.length - 1].src, "data:image/png;base64,AAAA", "small pictures are embedded (work offline)");

    const clip = must(m.container, 'input[accept="video/*"]');
    await click(mustLabel(m.container, "Add video (plays in the slideshow)"));
    await pickFiles(clip, [new win.File([new Uint8Array([1])], "clip.mp4", { type: "video/mp4" })]);
    assert.equal(byLabel(m.container, "Add audio (plays in the slideshow)"), null);
    const postsBefore = calls.filter((c) => c.method === "POST").length;
    await pickFiles(clip, [new win.File([new Uint8Array([1])], "song.mp3", { type: "audio/mpeg" })]);
    els = s.deck()[0].elements;
    assert.equal(els[els.length - 1].type, "video");
    assert.ok(s.toasts.includes("Choose a video file"));
    assert.equal(calls.filter((c) => c.method === "POST").length, postsBefore);
    assert.ok(qa(m.container, "video").length === 1 && elOf(m.container, els[els.length - 1].id).querySelector("video"), "video element is drawn");
    assert.equal(revoked, 3, "all picture preview URLs are released");
    const previous = els[els.length - 1];
    const widthInput = mustLabel<HTMLInputElement>(m.container, "Video width (pixels)");
    await setValue(widthInput, "");
    await setValue(widthInput, "3");
    assert.equal(widthInput.value, "3", "partial typing does not clamp the field");
    assert.equal(s.deck()[0].elements.at(-1)!.w, previous.w, "typing waits for Enter or blur");
    await setValue(widthInput, "320");
    await key(widthInput, "Enter");
    const resized = s.deck()[0].elements.at(-1)!;
    assert.equal(resized.w, 320);
    assert.equal(resized.h, previous.h * 320 / previous.w, "numeric resizing preserves aspect ratio");
    // GIF, SVG and video uploaded; the PNG was not.
    assert.equal(calls.filter((c) => c.method === "POST").length, 3);
    await m.unmount();
  });

  await check("a slow presentation video upload shows progress through the server response", async () => {
    let resolveUpload!: (value: unknown) => void;
    installFetch(() => new Promise((resolve) => { resolveUpload = resolve; }));
    const s = setup();
    const m = await mount(s.el);
    await pickFiles(must(m.container, 'input[accept="video/*"]'), [new win.File(["clip"], "slow.webm", { type: "video/webm" })]);
    assert.match(must(m.container, '[role="progressbar"]').getAttribute("aria-label") ?? "", /Uploading slow.webm/);
    await act(async () => resolveUpload({ media: { id: "slow", name: "slow.webm", mime: "video/webm", size: 4 } }));
    await settle();
    assert.equal(q(m.container, '[role="progressbar"]'), null);
    assert.equal(s.deck()[0].elements.at(-1)?.type, "video");
    await m.unmount();
  });

  await check("view-only users can look but not change anything", async () => {
    const s = setup(false);
    const m = await mount(s.el);
    for (const l of ["Add text box", "Add rectangle", "New slide", "Delete slide", "Undo (Ctrl+Z)"]) assert.equal(mustLabel<HTMLButtonElement>(m.container, l).disabled, true, l);
    await select(m.container, "t1");
    await key(must(m.container, '[tabindex="0"]'), "Delete");
    assert.equal(s.deck()[0].elements.length, 1);
    assert.ok(byLabel(m.container, "Start slideshow") && !(byLabel<HTMLButtonElement>(m.container, "Start slideshow")!.disabled), "viewers can still present");
    await m.unmount();
  });

  await check("the list preview and count are reported to the page", async () => {
    const s = setup();
    const m = await mount(s.el);
    await click(mustLabel(m.container, "New slide"));
    await settle(600);
    const last = s.contents[s.contents.length - 1];
    assert.ok(last && last[1] === 3 && last[0].includes("Slide 1: Hello"), JSON.stringify(last));
    await m.unmount();
  });

  finish("slide editor (UI)");
}
main().catch((e) => {
  console.error("CRASHED:", e);
  process.exit(1);
});
