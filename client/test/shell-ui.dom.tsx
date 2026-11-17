/** The shell around the editors: New menu, document list, sidebar, header, dialogs, and every export format. */
import assert from "node:assert/strict";
import * as Y from "yjs";
import { unzipSync, strFromU8 } from "fflate";
import { SyncProvider } from "../src/lib/sync/SyncProvider";
import { readTextField } from "../src/lib/sync/textFields";
import { NewMenu } from "../src/components/workspace/NewMenu";
import { DocumentBrowser } from "../src/components/workspace/DocumentBrowser";
import { WorkspaceSidebar } from "../src/components/workspace/WorkspaceSidebar";
import { DocumentMetaPanel } from "../src/components/workspace/DocumentMetaPanel";
import { ShareDialog } from "../src/components/workspace/ShareDialog";
import { HistoryDialog } from "../src/components/workspace/HistoryDialog";
import { importXlsx } from "../src/lib/sheet/xlsx";
import { parsePptx } from "../src/lib/slides/pptx";
import { getFiles, getAssets } from "../src/lib/code/files";
import { getSheets, newSheetMap, setCells, patchStyle } from "../src/lib/sheet/model";
import { getSlides, slideFromData } from "../src/lib/slides/model";
import type { DocCategory, DocumentItem } from "../src/types/workspace";
import { act, byLabel, check, click, document, finish, installFetch, mount, must, mustLabel, q, qa, setValue, settle, win } from "./ui";

// language packs use import() in the browser; keep a single CodeMirror copy in Node
// eslint-disable-next-line @typescript-eslint/no-require-imports
const langPath = require.resolve("../src/lib/code/languages");
(require.cache as Record<string, unknown>)[langPath] = { id: langPath, filename: langPath, loaded: true, exports: { loadLanguage: async () => null } };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DocumentEditor } = require("../src/components/workspace/DocumentEditor");

const doc = (id: string, category: DocCategory, extra: Partial<DocumentItem> = {}): DocumentItem => ({
  id, title: `Title ${id}`, category, workspace: "Work", lastEdited: "Just now", updatedAt: Date.now(), content: `content of ${id}`, wordCount: 3,
  tags: [], role: "owner", ownerName: "Me", ...extra,
});

// ---- download capture
const downloads: { name: string; blob: Blob }[] = [];
const blobs = new Map<string, Blob>();
(win.URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = (b) => {
  const u = `blob:test/${blobs.size}`;
  blobs.set(u, b);
  return u;
};
(win.URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => {};
(globalThis as { URL: unknown }).URL = win.URL;
win.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
  downloads.push({ name: this.download, blob: blobs.get(this.href)! });
};
const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
const PNG = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 255, 255, 63, 0, 5, 254, 2, 254, 167, 53, 129, 132, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130];

function fakeCollab(ydoc: Y.Doc, provider: SyncProvider, id: string, title: string) {
  ydoc.getMap("meta").set("title", title);
  return {
    docId: id, ydoc, provider, meta: ydoc.getMap("meta"), status: "synced" as const, pendingLocal: false, peers: [], hasState: true,
    localLoaded: true, denied: false, markEditing: () => {},
  };
}
async function mountEditor(category: DocCategory, seed: (d: Y.Doc) => void, role: DocumentItem["role"] = "owner") {
  const ydoc = new Y.Doc();
  seed(ydoc);
  const provider = new SyncProvider(ydoc, { getUrl: () => "ws://127.0.0.1:1/ws" });
  const d = doc("d1", category, { title: "My Doc", role });
  const toasts: string[] = [];
  const updates: Partial<DocumentItem>[] = [];
  const state = { focus: false, collab: false };
  const m = await mount(
    <DocumentEditor
      document={d} onUpdateDocument={(u: Partial<DocumentItem>) => updates.push(u)} onTriggerToast={(t: string) => toasts.push(t)} isOnline isLight={false}
      collabCollapsed={false} onToggleCollab={() => (state.collab = !state.collab)} focusMode={false} onToggleFocus={() => (state.focus = !state.focus)}
      collab={fakeCollab(ydoc, provider, "d1", "My Doc")} currentUserId="u1" emptyMessage="none" onMembersChanged={() => {}}
    />
  );
  await settle(80);
  return { m, ydoc, toasts, updates, state };
}
async function exportAs(m: { container: HTMLElement }, item: string) {
  downloads.length = 0;
  await click(mustLabel(m.container, "Export"));
  const entry = qa<HTMLElement>(m.container, '[role="menuitem"]').find((b) => b.textContent === item);
  assert.ok(entry, `menu has “${item}” (has: ${qa(m.container, '[role="menuitem"]').map((b) => b.textContent).join(" | ")})`);
  await click(entry!);
  for (let i = 0; i < 100 && downloads.length === 0; i++) await settle(50); // big libraries load on first use
  assert.equal(downloads.length, 1, `“${item}” produced one download`);
  return downloads[0];
}
const menuItems = async (c: HTMLElement) => {
  await click(mustLabel(c, "Export"));
  const items = qa(c, '[role="menuitem"]').map((b) => b.textContent);
  await click(mustLabel(c, "Export"));
  return items;
};

async function main() {
  // ================================================================= New menu
  await check("New menu lists all five kinds, creates the chosen one and closes", async () => {
    const created: string[] = [];
    const m = await mount(<NewMenu onCreate={(c) => created.push(c)} isLight={false} />);
    await click(must(m.container, "button"));
    const items = qa(m.container, '[role="menuitem"]');
    assert.deepEqual(items.map((i) => i.querySelector(".sora")!.textContent), ["Document", "Quick note", "Code workspace", "Presentation", "Spreadsheet"]);
    await click(items[4]);
    await click(must(m.container, "button"));
    await click(qa(m.container, '[role="menuitem"]')[2]);
    assert.deepEqual(created, ["sheet", "code"]);
    assert.equal(q(m.container, '[role="menu"]'), null, "menu closed after choosing");
    await click(must(m.container, "button"));
    await act(async () => void document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    assert.equal(q(m.container, '[role="menu"]'), null, "Escape closes it");
    await m.unmount();
  });

  // ================================================================= document list
  await check("document list: select, star, delete, collapse to a rail and expand again", async () => {
    const log: string[] = [];
    const docs = [doc("a", "doc"), doc("b", "code"), doc("c", "slides", { role: "editor", ownerName: "Asha" }), doc("d", "sheet", { pendingCreate: true })];
    const el = (collapsed: boolean) => (
      <DocumentBrowser documents={docs} selectedDocId="a" onSelectDoc={(i) => log.push(`select ${i}`)} onNewDoc={(c) => log.push(`new ${c}`)} onToggleStar={(i) => log.push(`star ${i}`)}
        onDeleteDoc={(i) => log.push(`delete ${i}`)} activeFilterTitle="All Documents" isLight={false} collapsed={collapsed} onToggleCollapse={() => log.push("toggle")} width={320} />
    );
    const m = await mount(el(false));
    assert.equal(qa(m.container, "[role='button'], .cursor-pointer").length > 0, true);
    assert.match(m.container.textContent ?? "", /Title a[\s\S]*Title b[\s\S]*Title c[\s\S]*Title d/);
    assert.match(m.container.textContent ?? "", /editor/, "shared role shown");
    assert.match(m.container.textContent ?? "", /not synced/, "offline-created doc is flagged");
    await click(qa(m.container, "h3, h4, .truncate").find((e) => e.textContent === "Title b")!);
    assert.ok(log.includes("select b"));
    await click(mustLabel(m.container, "Add to starred"));
    assert.ok(log.some((l) => l.startsWith("star")));
    await click(mustLabel(m.container, "Hide document list"));
    assert.ok(log.includes("toggle"));
    await m.unmount();
    const rail = await mount(el(true));
    assert.ok(byLabel(rail.container, "Show document list"), "collapsed rail has a button to bring the list back");
    assert.equal(q(rail.container, "[role='separator']"), null);
    await rail.unmount();
  });

  await check("document cards label shared and personal access for owners and recipients", async () => {
    const docs = [
      doc("personal", "doc", { collaboratorCount: 0 }),
      doc("shared", "doc", { collaboratorCount: 2 }),
      doc("received", "note", { role: "editor", ownerName: "Asha" }),
      doc("viewer", "sheet", { role: "viewer", ownerName: "Ravi", collaboratorCount: 1 }),
      doc("local", "code", { pendingCreate: true }),
      doc("old-cache", "slides"),
    ];
    for (const isLight of [false, true]) {
      const m = await mount(<DocumentBrowser documents={docs} selectedDocId="shared" onSelectDoc={() => {}} onNewDoc={() => {}} onToggleStar={() => {}} onDeleteDoc={() => {}} activeFilterTitle="All Documents" isLight={isLight} />);
      const badge = (id: string) => must(m.container, `[data-document-id="${id}"] [data-sharing-status]`);
      assert.equal(badge("personal").textContent, "Personal");
      assert.equal(badge("shared").textContent, "Shared");
      assert.match(badge("shared").getAttribute("title") ?? "", /2 collaborators.*offline/);
      assert.equal(badge("received").textContent, "Shared");
      assert.match(badge("received").getAttribute("title") ?? "", /Shared by Asha.*editor access/);
      assert.equal(badge("viewer").textContent, "Shared");
      assert.equal(badge("local").textContent, "Personal");
      assert.equal(badge("old-cache").textContent, "Sharing unknown", "old cached metadata must not mislabel a shared document as personal");
      await m.unmount();
    }
  });

  await check("trash view: restore and delete forever", async () => {
    const log: string[] = [];
    const m = await mount(
      <DocumentBrowser documents={[doc("x", "doc", { deletedAt: 1 })]} selectedDocId="" onSelectDoc={() => {}} onNewDoc={() => {}} onToggleStar={() => {}} onDeleteDoc={() => {}} activeFilterTitle="Trash"
        isLight={false} trashMode onRestoreDoc={(i) => log.push(`restore ${i}`)} onPurgeDoc={(i) => log.push(`purge ${i}`)} />
    );
    await click(must(m.container, 'button[title="Restore"]'));
    await click(must(m.container, 'button[title="Delete forever"]'));
    assert.deepEqual(log, ["restore x", "purge x"]);
    assert.equal(q(m.container, '[aria-haspopup="menu"]'), null, "no New button in the trash");
    await m.unmount();
  });

  // ================================================================= sidebar
  await check("sidebar: every section is there and switches the view", async () => {
    const tabs: string[] = [];
    const m = await mount(
      <WorkspaceSidebar currentTab="all" onTabChange={(t) => tabs.push(t)} workspaces={[{ id: "w", name: "Work", color: "#B86B3C", count: 2 }]} selectedWorkspace="" onSelectWorkspace={(n) => tabs.push(`ws:${n}`)}
        onNewDoc={(c) => tabs.push(`new:${c}`)} onNewWorkspace={() => tabs.push("newws")} searchQuery="" onSearchChange={(v) => tabs.push(`q:${v}`)} isOnline collapsed={false} onToggleCollapse={() => tabs.push("collapse")} isLight={false} userName="Chandan K" userEmail="c@x.dev" />
    );
    const text = m.container.textContent ?? "";
    for (const label of ["All Documents", "Quick Notes", "Code Workspaces", "Presentations", "Spreadsheets", "Starred", "Recent", "Shared with me", "Trash", "Work", "Chandan K", "c@x.dev"]) assert.ok(text.includes(label), `sidebar shows “${label}”`);
    for (const label of ["Code Workspaces", "Presentations", "Spreadsheets", "Trash", "Shared with me"]) await click(qa(m.container, "button").find((b) => b.textContent?.includes(label))!);
    assert.deepEqual(tabs.filter((t) => !t.startsWith("ws:")), ["code", "slides", "sheets", "trash", "shared"], "each section switches the view (and clears the workspace filter)");
    await click(mustLabel(m.container, "Create Workspace"));
    await setValue(must(m.container, "input[type='text'], input:not([type])"), "budget");
    assert.deepEqual(tabs.slice(-2), ["newws", "q:budget"]);
    await m.unmount();
  });

  // ================================================================= right panel
  await check("right panel: shows people, sync state and the offline switch", async () => {
    let toggled = 0;
    const m = await mount(
      <DocumentMetaPanel isOnline onToggleOnline={() => toggled++} isLight={false} status="synced" pendingLocal={false}
        peers={[{ clientId: 2, userId: "u2", name: "Asha Rao", color: "#5C7A9A", editing: true, file: undefined }]} members={[{ userId: "u3", name: "Ravi K", email: "r@x", role: "viewer" }]}
        currentUserId="u1" currentUserName="Chandan K" activity={[{ who: "Asha edited", time: "Just now" }]} />
    );
    const text = m.container.textContent ?? "";
    assert.match(text, /Chandan \(You\)/);
    assert.match(text, /Asha Rao/);
    assert.match(text, /Editing\.\.\./);
    assert.match(text, /Ravi K/);
    assert.match(text, /Away|Offline/);
    assert.match(text, /Asha edited/);
    await click(qa(m.container, "button").find((b) => b.textContent === "Go offline")!);
    assert.equal(toggled, 1);
    await m.unmount();
  });

  await check("Collaborators panel: renders remote peer as Online and displays 2 Active", async () => {
    const m = await mount(
      <DocumentMetaPanel
        isOnline
        onToggleOnline={() => {}}
        isLight={false}
        status="synced"
        pendingLocal={false}
        peers={[{ clientId: 2, userId: "u2", name: "Alice Smith", color: "#5C7A9A", editing: false, file: undefined }]}
        members={[{ userId: "u2", name: "Alice Smith", email: "alice@x", role: "editor" }]}
        currentUserId="u1"
        currentUserName="Bob Jones"
        activity={[]}
      />
    );
    const text = m.container.textContent ?? "";
    assert.match(text, /2 Active/);
    assert.match(text, /Alice Smith/);
    assert.match(text, /Online/);
    await m.unmount();
  });

  // ================================================================= dialogs
  await check("Share dialog: lists people, invites by email, removes access, explains problems", async () => {
    const people = [{ userId: "u1", name: "Me", email: "me@x", role: "owner" }, { userId: "u2", name: "Asha", email: "asha@x", role: "editor" }];
    const calls = installFetch((c) => {
      if (c.url.endsWith("/collaborators") && c.method === "GET") return { collaborators: people };
      if (c.url.endsWith("/collaborators") && c.method === "POST") return JSON.parse(String(c.body)).email === "nobody@x" ? { __status: 404, error: "No Coherence account uses that email yet" } : { ok: true };
      return { ok: true };
    });
    const toasts: string[] = [];
    let changed = 0;
    const m = await mount(<ShareDialog docId="d1" role="owner" currentUserId="u1" isLight={false} isOnline onClose={() => {}} onChanged={() => changed++} toast={(t) => toasts.push(t)} />);
    await settle();
    assert.match(m.container.textContent ?? "", /Asha[\s\S]*Editor/);
    await setValue(must(m.container, "input[type='email']"), "ravi@x");
    await act(async () => void must<HTMLSelectElement>(m.container, "select").dispatchEvent(new win.Event("change", { bubbles: true })));
    await click(qa(m.container, "button").find((b) => b.textContent?.includes("Invite"))!);
    await act(async () => void must(m.container, "form").dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true })));
    await settle();
    assert.ok(calls.some((c) => c.method === "POST" && /"ravi@x"/.test(String(c.body))), "invite sent");
    assert.ok(toasts.some((t) => /Invited ravi@x/.test(t)));
    await setValue(must(m.container, "input[type='email']"), "nobody@x");
    await act(async () => void must(m.container, "form").dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true })));
    await settle();
    assert.ok(toasts.some((t) => /No Coherence account/.test(t)), "unknown email is explained");
    await click(must(m.container, 'button[title="Remove access"]'));
    await settle();
    assert.ok(calls.some((c) => c.method === "DELETE" && /u2/.test(c.url)));
    assert.ok(changed >= 2);
    await m.unmount();
    // a viewer can see the list but not invite
    const v = await mount(<ShareDialog docId="d1" role="viewer" currentUserId="u2" isLight={false} isOnline onClose={() => {}} onChanged={() => {}} toast={() => {}} />);
    assert.equal(q(v.container, "input[type='email']"), null);
    assert.match(v.container.textContent ?? "", /Only the owner can invite/);
    await v.unmount();
  });

  await check("History dialog: create a snapshot and restore it (with confirmation)", async () => {
    let snaps = [{ id: "s1", name: "Final draft", createdAt: Date.now() - 60_000, createdBy: "Me", size: 10 }];
    const calls = installFetch((c) => {
      if (c.method === "GET") return { snapshots: snaps };
      if (c.method === "POST" && c.url.endsWith("/snapshots")) {
        snaps = [{ id: "s2", name: JSON.parse(String(c.body)).name, createdAt: Date.now(), createdBy: "Me", size: 1 }, ...snaps];
        return { ok: true };
      }
      return { ok: true };
    });
    const toasts: string[] = [];
    const m = await mount(<HistoryDialog docId="d1" role="owner" isLight={false} isOnline onClose={() => {}} toast={(t) => toasts.push(t)} />);
    await settle();
    assert.match(m.container.textContent ?? "", /Final draft/);
    await setValue(must(m.container, "input"), "Before review");
    await act(async () => void must(m.container, "form").dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true })));
    await settle();
    assert.match(m.container.textContent ?? "", /Before review/);
    await click(qa(m.container, "button").find((b) => b.textContent?.includes("Restore"))!);
    const confirmation = must(document, '[role="dialog"][aria-modal="true"]');
    // Real mouse-downs on the portal must not dismiss the underlying history.
    await act(async () => void confirmation.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true })));
    await click(must(confirmation, 'button[type="submit"]'));
    await settle();
    assert.ok(calls.some((c) => /snapshots\/s2\/restore/.test(c.url) || /snapshots\/s1\/restore/.test(c.url)), "restore requested");
    assert.ok(toasts.some((t) => /Restored/.test(t)));
    await m.unmount();
  });

  // ================================================================= editor shell + exports
  await check("header: edit the title, Share and History buttons open their dialogs, Focus button works", async () => {
    installFetch(() => ({ collaborators: [], snapshots: [] }));
    const e = await mountEditor("doc", () => {});
    const title = mustLabel<HTMLInputElement>(e.m.container, "Document title");
    assert.equal(title.value, "My Doc");
    await setValue(title, "Renamed");
    assert.equal(readTextField(e.ydoc.getMap("meta"), "title"), "Renamed", "title is stored in the shared document");
    await click(qa(e.m.container, "button").find((b) => b.textContent?.includes("Share"))!);
    assert.ok(q(document.body, '[role="dialog"][aria-label="Share document"]'));
    await act(async () => void document.body.querySelector('[role="dialog"]')!.parentElement!.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true })));
    await click(mustLabel(e.m.container, "Version history"));
    assert.ok(q(document.body, '[role="dialog"][aria-label="Version history"]'));
    await click(mustLabel(e.m.container, "Enter focus mode"));
    assert.equal(e.state.focus, true);
    await click(mustLabel(e.m.container, "Save status"));
    assert.ok(e.toasts.some((t) => /saved on this device/.test(t)));
    await e.m.unmount();
  });

  await check("export menu offers the right formats for each kind of document", async () => {
    const a = await mountEditor("doc", () => {});
    assert.deepEqual(await menuItems(a.m.container), ["PDF (print)", "Word (.docx)", "Markdown (.md)", "Plain text (.txt)"]);
    await a.m.unmount();
    const b = await mountEditor("code", (d) => getFiles(d).set("a.c", new Y.Text("x")));
    assert.deepEqual(await menuItems(b.m.container), ["Download project (.zip)"]);
    await b.m.unmount();
    const c = await mountEditor("slides", () => {});
    assert.deepEqual(await menuItems(c.m.container), ["PowerPoint (.pptx)", "PDF (print slides)"]);
    await c.m.unmount();
    const d = await mountEditor("sheet", () => {});
    assert.deepEqual(await menuItems(d.m.container), ["Excel (.xlsx) — all sheets", "CSV — current sheet"]);
    await d.m.unmount();
  });

  await check("export a document: Markdown, plain text and Word contain what was typed (and its picture)", async () => {
    installFetch(() => ({ __bytes: PNG }));
    const e = await mountEditor("doc", (d) => {
      const frag = d.getXmlFragment("default");
      const heading = new Y.XmlElement("heading");
      heading.setAttribute("level", 1 as never);
      heading.insert(0, [new Y.XmlText("Quarterly report")]);
      const para = new Y.XmlElement("paragraph");
      const t = new Y.XmlText();
      para.insert(0, [t]);
      t.insert(0, "Revenue grew ");
      t.insert(13, "strongly", { bold: {} });
      const img = new Y.XmlElement("image");
      img.setAttribute("src", "/api/media/m7");
      img.setAttribute("alt", "chart.png");
      const item = new Y.XmlElement("listItem");
      const ip = new Y.XmlElement("paragraph");
      ip.insert(0, [new Y.XmlText("first point")]);
      item.insert(0, [ip]);
      const list = new Y.XmlElement("bulletList");
      list.insert(0, [item]);
      frag.insert(0, [heading, para, img, list]);
    });
    await settle(150);
    const md = await exportAs(e.m, "Markdown (.md)");
    assert.equal(md.name, "My Doc.zip", "a Markdown export that has pictures comes as a ZIP with a media folder");
    const zip = unzipSync(await bytes(md.blob));
    const text = strFromU8(zip["document.md"]);
    assert.match(text, /^# Quarterly report/m);
    assert.match(text, /Revenue grew \*\*strongly\*\*/);
    assert.match(text, /- first point/);
    assert.match(text, /!\[chart\.png\]\(media\/1-chart\.png\)/);
    assert.deepEqual([...zip["media/1-chart.png"]], PNG);
    const txt = await exportAs(e.m, "Plain text (.txt)");
    assert.equal(txt.name, "My Doc.txt");
    const plain = await txt.blob.text();
    assert.match(plain, /QUARTERLY REPORT/);
    assert.match(plain, /Revenue grew strongly/);
    assert.match(plain, /\[Image: chart\.png\]/);
    const word = await exportAs(e.m, "Word (.docx)");
    assert.equal(word.name, "My Doc.docx");
    const dz = unzipSync(await bytes(word.blob));
    const body = strFromU8(dz["word/document.xml"]);
    assert.match(body, /Quarterly report/);
    assert.match(body, /Revenue grew/);
    assert.ok(Object.keys(dz).some((k) => k.startsWith("word/media/")), "the picture is embedded in the Word file");
    await e.m.unmount();
  });

  await check("export a code workspace as ZIP (text files + downloaded pictures)", async () => {
    installFetch(() => ({ __bytes: PNG }));
    const e = await mountEditor("code", (d) => {
      getFiles(d).set("src/main.c", new Y.Text("int main(){}\n"));
      getAssets(d).set("img/logo.png", { id: "m9", name: "logo.png", mime: "image/png", size: PNG.length });
    });
    const dl = await exportAs(e.m, "Download project (.zip)");
    assert.equal(dl.name, "My Doc.zip");
    const zip = unzipSync(await bytes(dl.blob));
    assert.equal(strFromU8(zip["src/main.c"]), "int main(){}\n");
    assert.deepEqual([...zip["img/logo.png"]], PNG);
    await e.m.unmount();
  });

  await check("export a presentation as .pptx and read it back", async () => {
    installFetch(() => ({ __bytes: PNG }));
    const base = { x: 50, y: 50, w: 300, h: 80, fontFamily: "Georgia", fontSize: 36, color: "#112233", bold: true, italic: false, underline: false, align: "center" as const, valign: "middle" as const, fill: "", stroke: "", strokeWidth: 0, radius: 0, src: "" };
    const e = await mountEditor("slides", (d) =>
      getSlides(d).push([
        slideFromData({ id: "s1", bg: "#FAFAFA", elements: [{ ...base, id: "t", type: "text", text: "Exported title" }, { ...base, id: "i", type: "image", src: "/api/media/m5", x: 400, y: 100, w: 120, h: 120 }, { ...base, id: "v", type: "video", src: "/api/media/m6" }] }),
      ])
    );
    const dl = await exportAs(e.m, "PowerPoint (.pptx)");
    assert.equal(dl.name, "My Doc.pptx");
    const back = parsePptx(await bytes(dl.blob), new win.DOMParser());
    assert.equal(back.slides.length, 1);
    assert.equal(back.slides[0].bg, "#FAFAFA");
    const els = back.slides[0].elements;
    assert.ok(els.some((x) => x.text === "Exported title" && x.fontFamily === "Georgia" && x.bold));
    assert.ok(els.some((x) => x.type === "image"), "picture downloaded from the server and embedded");
    assert.ok(e.toasts.some((t) => /video\/audio clip.*left out/.test(t)), `warns about the video: ${e.toasts.join("|")}`);
    await e.m.unmount();
  });

  await check("export a spreadsheet as .xlsx (all sheets) and .csv (current sheet)", async () => {
    const e = await mountEditor("sheet", (d) => {
      getSheets(d).push([newSheetMap("Budget", 20, 10, "a"), newSheetMap("Notes", 20, 10, "b")]);
      const s = getSheets(d).get(0);
      setCells(d, s, [{ r: 0, c: 0, raw: "Item" }, { r: 0, c: 1, raw: "Cost" }, { r: 1, c: 0, raw: "Tea" }, { r: 1, c: 1, raw: "4.5" }, { r: 2, c: 1, raw: "=B2*2" }]);
      patchStyle(d, s, { r1: 0, c1: 0, r2: 0, c2: 1 }, { b: 1 });
      setCells(d, getSheets(d).get(1), [{ r: 0, c: 0, raw: "memo" }]);
    });
    const x = await exportAs(e.m, "Excel (.xlsx) — all sheets");
    assert.equal(x.name, "My Doc.xlsx");
    const back = await importXlsx(await bytes(x.blob));
    assert.deepEqual(back.sheets.map((s) => s.name), ["Budget", "Notes"]);
    assert.equal(back.sheets[0].cells.B3, "=B2*2");
    assert.equal(back.sheets[0].fmt.A1?.b, 1);
    const c = await exportAs(e.m, "CSV — current sheet");
    assert.equal(c.name, "My Doc - Budget.csv");
    const raw = await bytes(c.blob);
    assert.deepEqual([...raw.slice(0, 3)], [0xef, 0xbb, 0xbf], "UTF-8 byte-order mark so Excel opens it correctly");
    assert.equal(strFromU8(raw.slice(3)), "Item,Cost\r\nTea,4.5\r\n,9");
    await e.m.unmount();
  });

  finish("shell, dialogs and exports (UI)");
}
main().catch((e) => {
  console.error("CRASHED:", e);
  process.exit(1);
});
