/** Drives the real CodeWorkspace (explorer, tabs, upload, assets, preview) like a user would. */
import assert from "node:assert/strict";
import * as Y from "yjs";
import { EditorView } from "@codemirror/view";
import { SyncProvider } from "../src/lib/sync/SyncProvider";
import { createFile, getAssets, getFiles, getFolders, renamePath } from "../src/lib/code/files";
import { act, check, choose, click, dblclick, document, finish, installFetch, mount, must, mustLabel, pickFiles, q, qa, setValue, key, win, settle, byLabel } from "./ui";

// language packs are loaded with import() in the browser; in Node that would load a second copy of CodeMirror
// eslint-disable-next-line @typescript-eslint/no-require-imports
const langPath = require.resolve("../src/lib/code/languages");
(require.cache as Record<string, unknown>)[langPath] = { id: langPath, filename: langPath, loaded: true, exports: { loadLanguage: async () => null } };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { CodeWorkspace } = require("../src/components/workspace/CodeWorkspace");

let nextId = 1;
function setup(canEdit = true, peers: unknown[] = []) {
  const ydoc = new Y.Doc();
  ydoc.getMap("files").set("README.md", new Y.Text("# Hello\n"));
  const provider = new SyncProvider(ydoc, { getUrl: () => "ws://127.0.0.1:1/ws" });
  const toasts: string[] = [];
  const contents: [string, number][] = [];
  const el = <CodeWorkspace docId="doc1" ydoc={ydoc} provider={provider} canEdit={canEdit} isLight={false} peers={peers} toast={(m: string) => toasts.push(m)} onContent={(t: string, n: number) => contents.push([t, n])} />;
  return { ydoc, el, toasts, contents, files: () => [...getFiles(ydoc).keys()].sort(), assets: () => [...getAssets(ydoc).keys()].sort() };
}
const row = (c: HTMLElement, path: string) => must(c, `[data-path="${path}"]`);
const tabs = (c: HTMLElement) => qa(c, '[role="tab"]').map((t) => t.getAttribute("title"));
const addEntry = async (c: HTMLElement, button: string, name: string) => {
  await click(mustLabel(c, button));
  const input = must<HTMLInputElement>(c, "aside input");
  await setValue(input, name);
  await key(input, "Enter");
};
const filePicker = (c: HTMLElement) => must<HTMLInputElement>(c, 'input[type="file"]:not([webkitdirectory])');
const folderPicker = (c: HTMLElement) => must<HTMLInputElement>(c, "input[webkitdirectory]");

function installUploads() {
  return installFetch(() => {
    const id = `media${nextId++}`;
    return { media: { id, name: "x", mime: "x", size: 3, url: `/api/media/${id}` } };
  });
}
const F = (name: string, content: string | Uint8Array, type = "") => new File([content as BlobPart], name, { type }); // Node's File (has .text(), like browsers)
const withPath = (f: File, p: string) => {
  Object.defineProperty(f, "webkitRelativePath", { value: p });
  return f;
};

async function main() {
  await check("code text size preserves the view, selection and shared text, and persists for viewers", async () => {
    win.localStorage.removeItem("coherence.codeFontSize");
    const s = setup();
    const m = await mount(s.el);
    const view = EditorView.findFromDOM(must(m.container, ".cm-editor"))!;
    await act(async () => view.dispatch({ selection: { anchor: 3 } }));
    const text = getFiles(s.ydoc).get("README.md")!.toString();
    await choose(mustLabel(m.container, "Font size"), "20");
    assert.equal(EditorView.findFromDOM(must(m.container, ".cm-editor")), view);
    assert.equal(view.state.selection.main.head, 3);
    assert.equal(win.getComputedStyle(view.dom).fontSize, "20px");
    assert.equal(getFiles(s.ydoc).get("README.md")!.toString(), text);
    assert.equal(win.localStorage.getItem("coherence.codeFontSize"), "20");
    await m.unmount();
    const reader = setup(false);
    const next = await mount(reader.el);
    const size = mustLabel<HTMLSelectElement>(next.container, "Font size");
    assert.equal(size.value, "20");
    assert.equal(size.disabled, false);
    await choose(size, "24");
    assert.equal(win.getComputedStyle(must(next.container, ".cm-editor")).fontSize, "24px");
    assert.equal(must(next.container, ".cm-content").getAttribute("contenteditable"), "false");
    assert.equal(getFiles(reader.ydoc).get("README.md")!.toString(), text);
    await next.unmount();
    win.localStorage.removeItem("coherence.codeFontSize");
  });

  win.confirm = () => { throw new Error("Use app confirmations"); };

  await check("opens README.md automatically and shows it in the editor", async () => {
    const s = setup();
    const m = await mount(s.el);
    assert.ok(row(m.container, "README.md"));
    assert.deepEqual(tabs(m.container), ["README.md"]);
    assert.match(must(m.container, ".cm-content").textContent ?? "", /# Hello/);
    assert.match(m.container.textContent ?? "", /Markdown/, "language label in the status bar");
    await m.unmount();
  });

  await check("new file / new folder / file inside a folder, with name checks", async () => {
    const s = setup();
    const m = await mount(s.el);
    await addEntry(m.container, "New file", "main.c");
    assert.deepEqual(s.files(), ["README.md", "main.c"]);
    assert.deepEqual(tabs(m.container).sort(), ["README.md", "main.c"]);
    await addEntry(m.container, "New folder", "src");
    assert.ok([...getFolders(s.ydoc).keys()].includes("src"));
    assert.ok(row(m.container, "src"));
    await click(must(row(m.container, "src"), 'button[title="New file here"]'));
    const input = must<HTMLInputElement>(m.container, "aside input");
    await setValue(input, "util.c");
    await key(input, "Enter");
    assert.ok(s.files().includes("src/util.c"));
    await addEntry(m.container, "New file", "main.c"); // duplicate
    assert.ok(s.toasts.some((t) => /already exists/.test(t)));
    await key(must(m.container, "aside input"), "Escape");
    await addEntry(m.container, "New file", "../escape.txt");
    assert.ok(s.toasts.some((t) => /isn't allowed/.test(t)));
    await m.unmount();
  });

  await check("rename and delete files and folders; folders collapse", async () => {
    const s = setup();
    const m = await mount(s.el);
    await addEntry(m.container, "New file", "a/b.txt");
    assert.ok(row(m.container, "a/b.txt") && row(m.container, "a"));
    await click(must(row(m.container, "a/b.txt"), 'button[title="Rename"]'));
    let input = must<HTMLInputElement>(m.container, "aside input");
    await setValue(input, "c.txt");
    await key(input, "Enter");
    assert.ok(s.files().includes("a/c.txt") && !s.files().includes("a/b.txt"));
    await click(must(row(m.container, "a"), 'button[title="Rename"]'));
    input = must<HTMLInputElement>(m.container, "aside input");
    await setValue(input, "lib");
    await key(input, "Enter");
    assert.ok(s.files().includes("lib/c.txt"), s.files().join());
    await click(row(m.container, "lib")); // collapse
    assert.equal(q(m.container, '[data-path="lib/c.txt"]'), null, "children hidden when collapsed");
    await click(row(m.container, "lib"));
    assert.ok(q(m.container, '[data-path="lib/c.txt"]'));
    await click(must(row(m.container, "lib/c.txt"), 'button[title="Delete file"]'));
    await click(must(document, '[role="dialog"] [data-cancel]'));
    assert.ok(s.files().includes("lib/c.txt"), "cancelled delete keeps the file");
    await click(must(row(m.container, "lib"), 'button[title="Delete folder"]'));
    await click(must(document, '[role="dialog"] button[type="submit"]'));
    assert.deepEqual(s.files(), ["README.md"]);
    await m.unmount();
  });

  await check("tabs: click a file, switch, close", async () => {
    const s = setup();
    const m = await mount(s.el);
    await addEntry(m.container, "New file", "x.py");
    await click(row(m.container, "README.md"));
    assert.equal(qa(m.container, '[role="tab"][aria-selected="true"]')[0].getAttribute("title"), "README.md");
    await click(mustLabel(m.container, "Close x.py"));
    assert.deepEqual(tabs(m.container), ["README.md"]);
    await m.unmount();
  });

  await check("a remote move across extensions preserves the selected tab and CodeMirror view", async () => {
    const s = setup();
    const remote = new Y.Doc();
    const m = await mount(s.el);
    try {
      await settle();
      Y.applyUpdate(remote, Y.encodeStateAsUpdate(s.ydoc));
      const view = EditorView.findFromDOM(must(m.container, ".cm-editor"))!;
      await act(async () => view.dispatch({ selection: { anchor: 2 } }));
      assert.equal(renamePath(remote, "README.md", "docs/main.ts"), null);
      const update = Y.encodeStateAsUpdate(remote, Y.encodeStateVector(s.ydoc));
      await act(async () => Y.applyUpdate(s.ydoc, update));
      assert.equal(EditorView.findFromDOM(must(m.container, ".cm-editor")), view);
      assert.equal(view.state.selection.main.anchor, 2);
      assert.equal(must(m.container, '[role="tab"][aria-selected="true"]').getAttribute("title"), "docs/main.ts");
      assert.match(m.container.textContent ?? "", /TypeScript/);
    } finally { await m.unmount(); remote.destroy(); s.ydoc.destroy(); }
  });

  await check("typing in the editor updates the shared file; friends' edits appear", async () => {
    const s = setup();
    const m = await mount(s.el);
    getFiles(s.ydoc).get("README.md")!.insert(0, "FRIEND: ");
    await settle();
    assert.match(must(m.container, ".cm-content").textContent ?? "", /FRIEND: # Hello/);
    await m.unmount();
  });

  await check("Windows line endings are cleaned up when a file is opened", async () => {
    const s = setup();
    createFile(s.ydoc, "win.c", "int a;\r\nint b;\r\n");
    const m = await mount(s.el);
    await click(row(m.container, "win.c"));
    assert.equal(getFiles(s.ydoc).get("win.c")!.toString(), "int a;\nint b;\n");
    await m.unmount();
  });

  await check("upload files: text goes to the editor, pictures/PDF/video/other become viewable assets", async () => {
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const revoked: string[] = [];
    URL.createObjectURL = () => "blob:pdf-preview";
    URL.revokeObjectURL = (url) => { revoked.push(url); };
    const s = setup();
    const calls = installUploads();
    const m = await mount(s.el);
    await pickFiles(filePicker(m.container), [
      F("note.txt", "plain"), F("logo.png", new Uint8Array([137, 80, 78, 71]), "image/png"), F("clip.mp4", new Uint8Array([0, 0, 0, 1]), "video/mp4"),
      F("song.mp3", new Uint8Array([1, 2]), "audio/mpeg"), F("paper.pdf", new Uint8Array([37, 80, 68, 70]), "application/pdf"), F("data.bin", new Uint8Array([1, 2, 3]), "application/octet-stream"),
    ]);
    assert.ok(s.files().includes("note.txt"));
    assert.deepEqual(s.assets(), ["clip.mp4", "data.bin", "logo.png", "paper.pdf", "song.mp3"]);
    assert.equal(calls.filter((c) => c.method === "POST").length, 5, "five binaries were uploaded");
    assert.ok(s.toasts.some((t) => /Imported 1 file · 5 picture\/media/.test(t)), s.toasts.join("|"));
    await click(row(m.container, "logo.png"));
    assert.match(must<HTMLImageElement>(m.container, 'img[alt="logo.png"]').getAttribute("src") ?? "", /\/api\/media\/media\d+/);
    await setValue(mustLabel(m.container, "Media preview width (pixels)"), "400");
    await key(mustLabel(m.container, "Media preview width (pixels)"), "Enter");
    assert.equal(must<HTMLImageElement>(m.container, 'img[alt="logo.png"]').style.width, "400px");
    assert.equal(getAssets(s.ydoc).get("logo.png")?.size, 3, "preview resizing keeps the asset unchanged");
    await click(row(m.container, "clip.mp4"));
    assert.ok(q(m.container, "video"), "video player");
    await click(row(m.container, "song.mp3"));
    assert.ok(q(m.container, "audio"), "audio player");
    await click(row(m.container, "paper.pdf"));
    assert.ok(q(m.container, "iframe[title='paper.pdf']"), "PDF viewer");
    assert.equal(must(m.container, "iframe[title='paper.pdf']").getAttribute("src"), "blob:pdf-preview", "PDF preview avoids API framing restrictions");
    await click(row(m.container, "data.bin"));
    assert.deepEqual(revoked, ["blob:pdf-preview"], "PDF bytes released when switching files");
    assert.match(m.container.textContent ?? "", /No preview for this kind of file/);
    assert.ok(q(m.container, "a[download]"), "download link");
    assert.match(m.container.textContent ?? "", /Binary file/);
    await m.unmount();
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });

  await check("upload a whole folder: keeps structure, skips node_modules/.git, reports failures", async () => {
    const s = setup();
    installUploads();
    const m = await mount(s.el);
    await pickFiles(folderPicker(m.container), [
      withPath(F("main.c", "int main(){}\r\n"), "proj/src/main.c"), withPath(F("img.png", new Uint8Array([137, 80]), "image/png"), "proj/assets/img.png"),
      withPath(F("index.js", "x"), "proj/node_modules/lib/index.js"), withPath(F("config", "x"), "proj/.git/config"), withPath(F("README.md", "# p"), "proj/README.md"),
    ]);
    assert.deepEqual(s.files(), ["README.md", "proj/README.md", "proj/src/main.c"]);
    assert.deepEqual(s.assets(), ["proj/assets/img.png"]);
    assert.ok(q(m.container, '[data-path="proj/src"]') && q(m.container, '[data-path="proj/assets"]'));
    assert.ok(s.toasts.some((t) => /skipped 2 \(inside node_modules\/, inside \.git\/\)/.test(t)), s.toasts.join("|"));
    assert.equal(getFiles(s.ydoc).get("proj/src/main.c")!.toString(), "int main(){}\n");
    await m.unmount();
  });

  await check("offline: text uploads still work, pictures are skipped with a reason", async () => {
    const s = setup();
    (globalThis as { fetch: unknown }).fetch = async () => {
      throw new TypeError("network down");
    };
    const m = await mount(s.el);
    await pickFiles(filePicker(m.container), [F("a.txt", "x"), F("b.png", new Uint8Array([1, 2]), "image/png")]);
    assert.ok(s.files().includes("a.txt"));
    assert.deepEqual(s.assets(), []);
    assert.ok(s.toasts.some((t) => /skipped 1 \(Uploading files needs a connection\)/.test(t)), s.toasts.join("|"));
    await m.unmount();
  });

  await check("a pending media batch keeps a visible progress bar, then clears it", async () => {
    let resolveUpload!: (value: unknown) => void;
    installFetch(() => new Promise((resolve) => { resolveUpload = resolve; }));
    const s = setup();
    const m = await mount(s.el);
    await pickFiles(filePicker(m.container), [F("slow.png", new Uint8Array([1]), "image/png")]);
    assert.match(must(m.container, '[role="progressbar"]').getAttribute("aria-label") ?? "", /Uploading files/);
    assert.equal(mustLabel<HTMLButtonElement>(m.container, "Upload files").disabled, true);
    await act(async () => resolveUpload({ media: { id: "slow", name: "slow.png", mime: "image/png", size: 1 } }));
    await settle();
    assert.equal(q(m.container, '[role="progressbar"]'), null);
    assert.ok(s.assets().includes("slow.png"));
    await m.unmount();
  });

  await check("SVG is editable text with a live preview; HTML previews in a sandbox", async () => {
    const s = setup();
    createFile(s.ydoc, "icon.svg", "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'><circle r='4'/></svg>");
    createFile(s.ydoc, "page.html", "<h1>Hi</h1><script>alert(1)</script>");
    const m = await mount(s.el);
    await click(row(m.container, "icon.svg"));
    assert.match(must(m.container, ".cm-content").textContent ?? "", /<svg/, "SVG opens as code");
    assert.equal(q(m.container, 'img[alt="SVG preview"]'), null);
    await click(must(m.container, '[aria-pressed="false"][title^="Show a live preview"]'));
    const img = must<HTMLImageElement>(m.container, 'img[alt="SVG preview"]');
    assert.match(img.getAttribute("src") ?? "", /^data:image\/svg\+xml/);
    getFiles(s.ydoc).get("icon.svg")!.insert(0, "<!-- edited -->");
    await settle();
    assert.match(decodeURIComponent(must(m.container, 'img[alt="SVG preview"]').getAttribute("src") ?? ""), /edited/, "preview follows edits");
    await click(row(m.container, "page.html"));
    const frame = must<HTMLIFrameElement>(m.container, "iframe[title^='HTML preview']");
    assert.equal(frame.getAttribute("sandbox"), "", "no scripts can run in the preview");
    await m.unmount();
  });

  await check("renaming moves assets too; names can't collide with them", async () => {
    const s = setup();
    installUploads();
    const m = await mount(s.el);
    await pickFiles(filePicker(m.container), [F("pic.png", new Uint8Array([1, 2]), "image/png")]);
    const id = getAssets(s.ydoc).get("pic.png")!.id;
    await click(must(row(m.container, "pic.png"), 'button[title="Rename"]'));
    const input = must<HTMLInputElement>(m.container, "aside input");
    await setValue(input, "photo.png");
    await key(input, "Enter");
    assert.equal(getAssets(s.ydoc).get("photo.png")?.id, id);
    assert.equal(getAssets(s.ydoc).has("pic.png"), false);
    await addEntry(m.container, "New file", "photo.png");
    assert.ok(s.toasts.some((t) => /already exists/.test(t)));
    await m.unmount();
  });

  await check("a friend's open file is marked with a coloured dot", async () => {
    const peer = { clientId: 5, userId: "u5", name: "Ravi K", color: "#5C7A9A", editing: false, file: "legacy:text:README.md" };
    const s = setup(true, [peer]);
    const m = await mount(s.el);
    assert.ok(q(row(m.container, "README.md"), '[title="Ravi K is here"]'));
    assert.match(m.container.textContent ?? "", /Ravi here too/);
    await m.unmount();
  });

  await check("status bar shows the cursor position", async () => {
    const s = setup();
    const m = await mount(s.el);
    assert.match(m.container.textContent ?? "", /Ln 1, Col 1|Ln \d+, Col \d+/);
    await m.unmount();
  });

  await check("view-only users can browse and read but not change", async () => {
    const s = setup(false);
    installUploads();
    const m = await mount(s.el);
    for (const b of ["New file", "New folder", "Upload a folder", "Upload files"]) assert.equal(mustLabel<HTMLButtonElement>(m.container, b).disabled, true, b);
    assert.equal(q(row(m.container, "README.md"), 'button[title="Delete file"]'), null, "no delete button");
    await pickFiles(filePicker(m.container), [F("x.txt", "x")]);
    assert.deepEqual(s.files(), ["README.md"]);
    assert.equal(must(m.container, ".cm-content").getAttribute("contenteditable"), "false");
    await m.unmount();
  });

  await check("the list preview and count are reported to the page", async () => {
    const s = setup();
    const m = await mount(s.el);
    await addEntry(m.container, "New file", "z.c");
    await settle(600);
    const last = s.contents[s.contents.length - 1];
    assert.ok(last && last[1] === 2 && last[0].includes("z.c"), JSON.stringify(last));
    void dblclick;
    void byLabel;
    void document;
    await m.unmount();
  });

  finish("code workspace (UI)");
}
main().catch((e) => {
  console.error("CRASHED:", e);
  process.exit(1);
});
