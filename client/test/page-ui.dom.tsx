/** The whole /app page with a fake server: sections, search, creating every kind, panels, focus mode. */
import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { win } from "./ui";
import { docCache, pendingCreates, wsCache } from "../src/lib/offlineStore";
import { timelineDayStart } from "../src/lib/time";

// ---- environment the page expects from Next.js and the browser
let compactLayout = false;
const mediaSubscribers = new Set<() => void>();
(win as unknown as { matchMedia: unknown }).matchMedia = (query: string) => ({
  matches: query === "(max-width: 1279px)" && compactLayout,
  addEventListener(_event: string, callback: () => void) { if (query === "(max-width: 1279px)") mediaSubscribers.add(callback); },
  removeEventListener(_event: string, callback: () => void) { mediaSubscribers.delete(callback); },
  addListener() {}, removeListener() {},
});
(globalThis as { matchMedia: unknown }).matchMedia = (win as unknown as { matchMedia: unknown }).matchMedia;
class FakeSocket {
  readyState = 3;
  binaryType = "";
  onclose: ((e: { code: number }) => void) | null = null;
  onopen = null;
  onmessage = null;
  onerror = null;
  constructor() {
    setTimeout(() => this.onclose?.({ code: 1006 }), 5);
  }
  close() {}
  send() {}
  static OPEN = 1;
}
(globalThis as { WebSocket: unknown }).WebSocket = FakeSocket;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const navPath = require.resolve("next/navigation");
(require.cache as Record<string, unknown>)[navPath] = { id: navPath, filename: navPath, loaded: true, exports: { useRouter: () => ({ replace() {}, push() {} }), usePathname: () => "/app" } };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const langPath = require.resolve("../src/lib/code/languages");
(require.cache as Record<string, unknown>)[langPath] = { id: langPath, filename: langPath, loaded: true, exports: { loadLanguage: async () => null } };

import { check, click, document, finish, installFetch, key, mount, must, mustLabel, pointer, q, qa, setValue, settle, byLabel, act } from "./ui";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Page = require("../src/app/app/page").default;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ThemeProvider } = require("../src/context/ThemeContext");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AuthProvider } = require("../src/context/AuthContext");

const user = { id: "u1", name: "Chandan K", email: "c@x.dev", bio: "", organization: "", location: "" };
const mk = (id: string, category: string, title: string, extra: Record<string, unknown> = {}) => ({
  id, title, category, workspace: "Work", tags: [], content: `body of ${title}`, wordCount: 3, updatedAt: Date.now() - 60_000, deletedAt: null as number | null, starred: false, role: "owner", ownerName: "Chandan K", collaboratorCount: 0, ...extra,
});
let docs = [mk("a1aaaaaa", "doc", "Meeting notes", { collaboratorCount: 1 }), mk("b2bbbbbb", "code", "Compiler project"), mk("c3cccccc", "slides", "Pitch deck"), mk("d4dddddd", "sheet", "Budget 2026"), mk("e5eeeeee", "note", "Idea")];
const sharedMembers = new Map<string, { userId: string; name: string; email: string; role: string }[]>([
  ["a1aaaaaa", [{ userId: "u2", name: "Friend", email: "friend@sharing.test", role: "editor" }]],
]);
let trash: typeof docs = [];
let failCreate = false;
let activityHistoryEnabled = false;
const fixtureDay = timelineDayStart(Date.now()) + 12 * 60 * 60 * 1000;
const timelineHistory = Array.from({ length: 60 }, (_, index) => ({ id: 60 - index, text: `History event ${60 - index}`, at: fixtureDay - index * 1000 }));
const calls = installFetch((c) => {
  const url = c.url.replace("http://localhost:4000", "");
  if (url === "/api/me") return { user };
  if (url === "/api/workspaces") return { workspaces: [{ id: "w1", name: "Work", color: "#B86B3C" }] };
  if (url === "/api/docs?trash=1") return { docs: trash };
  if (url === "/api/docs" && c.method === "GET") return { docs };
  if (url === "/api/docs" && c.method === "POST") {
    if (failCreate) return { __status: 502, error: "Server is waking up" };
    const b = JSON.parse(String(c.body));
    const created = mk(b.id, b.category, b.title, { workspace: b.workspace });
    docs = [created, ...docs];
    return { doc: created };
  }
  if (/^\/api\/docs\/[^/]+$/.test(url) && c.method === "DELETE") {
    const id = url.split("/").pop();
    const d = docs.find((x) => x.id === id)!;
    docs = docs.filter((x) => x.id !== id);
    trash = [{ ...d, deletedAt: Date.now() }, ...trash];
    return { ok: true };
  }
  if (/\/restore$/.test(url)) {
    const id = url.split("/")[3];
    const d = trash.find((x) => x.id === id)!;
    trash = trash.filter((x) => x.id !== id);
    docs = [{ ...d, deletedAt: null }, ...docs];
    return { doc: d };
  }
  if (c.method === "PATCH") return { doc: docs[0] };
  if (/\/activity(?:\?|$)/.test(url)) {
    if (!activityHistoryEnabled) return { activity: [], hasMore: false };
    const cursor = new URL(c.url, "http://localhost:4000").searchParams.get("before");
    const rows = cursor ? timelineHistory.filter((entry) => entry.id < Number(cursor)) : timelineHistory;
    return { activity: rows.slice(0, 50), hasMore: rows.length > 50 };
  }
  const sharing = /^\/api\/docs\/([^/]+)\/collaborators(?:\/([^/]+))?$/.exec(url);
  if (sharing) {
    const [, id, target] = sharing;
    let members = sharedMembers.get(id) ?? [];
    if (c.method === "GET") return { collaborators: [{ userId: user.id, name: user.name, email: user.email, role: "owner" }, ...members] };
    if (c.method === "POST") {
      const body = JSON.parse(String(c.body));
      members = [{ userId: "u2", name: "Friend", email: body.email, role: body.role }];
    }
    if (c.method === "DELETE") members = members.filter((member) => member.userId !== target);
    sharedMembers.set(id, members);
    docs = docs.map((doc) => doc.id === id ? { ...doc, collaboratorCount: members.length } : doc);
    return { ok: true };
  }
  if (url.endsWith("/collaborators")) return { collaborators: [{ userId: "u1", name: "Chandan K", email: "c@x.dev", role: "owner" }] };
  return {};
});

const titles = (c: HTMLElement) => qa(c, "[data-doc-title], h3.truncate, .truncate").map((e) => e.textContent).filter((t) => /Meeting|Compiler|Pitch|Budget|Idea|Untitled/.test(t ?? ""));
const sidebarBtn = (c: HTMLElement, label: string) => qa(c, "button").find((b) => b.textContent?.includes(label))!;
const listShows = (c: HTMLElement, text: string) => (c.textContent ?? "").includes(text);
const newKind = async (c: HTMLElement, label: string) => {
  const trigger = qa(c, '[aria-haspopup="menu"]').find((b) => b.textContent?.includes("New"))!;
  await click(trigger);
  await click(qa(c, '[role="menuitem"]').find((i) => i.textContent?.includes(label))!);
  for (let i = 0; i < 40; i++) {
    await settle(50);
    if (q(c, '[role="grid"], .ProseMirror, [data-slide], aside input, [aria-label="Spreadsheet grid"]') || (c.textContent ?? "").includes("Explorer") || (c.textContent ?? "").includes("No slides yet")) break;
  }
};

async function main() {
  localStorage.setItem("coherence_token", "tok");
  const m = await mount(
    <ThemeProvider>
      <AuthProvider>
        <Page />
      </AuthProvider>
    </ThemeProvider>
  );
  await settle(400);
  const c = m.container;

  await check("the full app shows activity beyond eight entries and loads older history", async () => {
    activityHistoryEnabled = true;
    await click(qa(c, "h3").find((element) => element.textContent === "Compiler project")!); await settle(50);
    await click(qa(c, "h3").find((element) => element.textContent === "Meeting notes")!); await settle(80);
    const timeline = mustLabel(c, "Collaborators and sync timeline");
    assert.ok(Array.from(timeline.querySelectorAll("p")).some((entry) => entry.textContent === "History event 11"), "the page must not truncate the server's first page to eight entries");
    const older = Array.from(timeline.querySelectorAll("button")).find((button) => button.textContent === "Load older activity")!;
    await click(older); await settle(50);
    assert.ok(Array.from(timeline.querySelectorAll("p")).some((entry) => entry.textContent === "History event 1"));
    assert.equal(Array.from(timeline.querySelectorAll("button")).some((button) => button.textContent === "Load older activity"), false);
    activityHistoryEnabled = false;
  });

  await check("failed creation keeps the local document and retry queue", async () => {
    failCreate = true;
    await newKind(c, "Quick note");
    await settle(80);
    assert.ok(listShows(c, "Untitled Quick Note"));
    const queue = JSON.parse(localStorage.getItem("coherence_pending_u1") ?? "[]");
    assert.equal(queue.length, 1);
    assert.equal(queue[0].category, "note");
    failCreate = false;
    await act(async () => { win.dispatchEvent(new win.Event("focus")); });
    await settle(120);
    assert.equal(JSON.parse(localStorage.getItem("coherence_pending_u1") ?? "[]").length, 0);
    assert.ok(docs.some((d) => d.id === queue[0].id));
  });

  await check("loads the signed-in user's documents of every kind", async () => {
    for (const t of ["Meeting notes", "Compiler project", "Pitch deck", "Budget 2026", "Idea"]) assert.ok(listShows(c, t), `lists “${t}”`);
    assert.ok(listShows(c, "Chandan K") && listShows(c, "c@x.dev"), "user card");
    assert.ok(calls.some((x) => x.url.endsWith("/api/docs") && x.method === "GET"));
  });

  await check("sections filter by kind: Code, Presentations, Spreadsheets, Quick Notes", async () => {
    await click(sidebarBtn(c, "Code Workspaces"));
    assert.ok(listShows(c, "Compiler project") && !listShows(c, "Pitch deck") && !listShows(c, "Budget 2026"));
    await click(sidebarBtn(c, "Presentations"));
    assert.ok(listShows(c, "Pitch deck") && !listShows(c, "Compiler project"));
    await click(sidebarBtn(c, "Spreadsheets"));
    assert.ok(listShows(c, "Budget 2026") && !listShows(c, "Pitch deck"));
    await click(sidebarBtn(c, "Quick Notes"));
    assert.ok(listShows(c, "Idea") && !listShows(c, "Budget 2026"));
    await click(sidebarBtn(c, "All Documents"));
    assert.ok(listShows(c, "Meeting notes") && listShows(c, "Budget 2026"));
  });

  await check("search looks inside titles and content", async () => {
    const box = must<HTMLInputElement>(c, 'input[placeholder^="Search"]');
    await setValue(box, "Compiler");
    assert.ok(listShows(c, "Compiler project") && !listShows(c, "Meeting notes"));
    await setValue(box, "body of Pitch");
    assert.ok(listShows(c, "Pitch deck") && !listShows(c, "Compiler project"), "content is searched too");
    await setValue(box, "");
    assert.ok(listShows(c, "Meeting notes"));
  });

  await check("the document list can be hidden and shown again (more room for the editor)", async () => {
    const list = () => must(c, '[role="separator"]').previousElementSibling as HTMLElement;
    assert.ok(byLabel(c, "Hide document list"));
    await click(mustLabel(c, "Hide document list"));
    assert.ok(byLabel(c, "Show document list"), "a thin rail with a button to bring it back");
    assert.equal(q(c, '[role="separator"]'), null, "no resize handle while hidden");
    await click(mustLabel(c, "Show document list"));
    assert.ok(list(), "list is back");
  });

  await check("drag the divider to resize the list; the width is remembered; double-click resets", async () => {
    const handle = () => must(c, '[role="separator"]');
    const width = () => must<HTMLElement>(c, '[aria-label="Document browser"]').style.width;
    assert.equal(width(), "300px");
    await pointer(handle(), "pointerdown", { clientX: 400 });
    await act(async () => void win.dispatchEvent(Object.assign(new win.MouseEvent("pointermove", { clientX: 500 }), {})));
    assert.equal(width(), "400px", "wider by the distance dragged");
    await act(async () => void win.dispatchEvent(new win.MouseEvent("pointermove", { clientX: 9000 })));
    assert.equal(width(), "560px", "never wider than 560");
    await act(async () => void win.dispatchEvent(new win.MouseEvent("pointermove", { clientX: -9000 })));
    assert.equal(width(), "200px", "never narrower than 200");
    await act(async () => void win.dispatchEvent(new win.MouseEvent("pointerup")));
    await settle(400);
    assert.equal(localStorage.getItem("coherence_list_width"), "200");
    await act(async () => void handle().dispatchEvent(new win.MouseEvent("dblclick", { bubbles: true })));
    assert.equal(width(), "300px", "double-click resets");
  });

  await check("New → each kind opens the right editor right away", async () => {
    await newKind(c, "Spreadsheet");
    assert.ok(calls.some((x) => x.method === "POST" && x.url.endsWith("/api/docs") && JSON.parse(String(x.body)).category === "sheet"), "server told about the new spreadsheet");
    assert.ok(q(c, '[role="grid"]'), "spreadsheet grid is shown");
    await newKind(c, "Code workspace");
    assert.ok(listShows(c, "Explorer") && listShows(c, "Empty workspace"), "code explorer");
    await newKind(c, "Presentation");
    assert.ok(listShows(c, "No slides yet") || q(c, "[data-slide]"), "slide editor");
    await newKind(c, "Document");
    assert.ok(q(c, ".ProseMirror"), "rich-text editor");
    assert.ok(listShows(c, "Untitled Document") && listShows(c, "Untitled Spreadsheet") && listShows(c, "Untitled Presentation") && listShows(c, "Untitled Code Workspace"));
  });

  await check("Focus mode hides sidebar, list and right panel — and Exit focus brings them back", async () => {
    assert.ok(byLabel(c, "Hide document list"));
    await click(mustLabel(c, "Enter focus mode"));
    assert.ok(byLabel(c, "Show document list"), "list collapsed");
    assert.ok(byLabel(c, "Exit focus") || byLabel(c, "Leave focus mode"));
    await click(mustLabel(c, "Leave focus mode"));
    assert.ok(byLabel(c, "Hide document list"), "list restored");
    // if the list was hidden before focus mode, it stays hidden afterwards
    await click(mustLabel(c, "Hide document list"));
    await click(mustLabel(c, "Enter focus mode"));
    await click(mustLabel(c, "Leave focus mode"));
    assert.ok(byLabel(c, "Show document list"), "previous layout is restored exactly");
    await click(mustLabel(c, "Show document list"));
  });

  await check("star, delete to Trash, see it there, restore it", async () => {
    await click(sidebarBtn(c, "All Documents"));
    await click(qa(c, 'button[title="Add to starred"]')[0]);
    await settle(50);
    assert.ok(calls.some((x) => x.method === "PATCH" && /starred/.test(String(x.body))), "star saved");
    await click(qa(c, 'button[title="Delete document"]').find((b) => b.closest("[class*='cursor-pointer']")?.textContent?.includes("Idea"))!);
    await settle(80);
    assert.ok(calls.some((x) => x.method === "DELETE"), "delete sent");
    await click(sidebarBtn(c, "Trash"));
    await settle(50);
    assert.ok(listShows(c, "Idea"), "it is in the Trash");
    await click(must(c, 'button[title="Restore"]'));
    await settle(80);
    await click(sidebarBtn(c, "All Documents"));
    assert.ok(listShows(c, "Idea"), "restored into the list again");
  });

  await check("document sharing badges update immediately when access is removed or added", async () => {
    await click(sidebarBtn(c, "All Documents"));
    const badge = () => must(c, '[data-document-id="a1aaaaaa"] [data-sharing-status]');
    assert.equal(badge().textContent, "Shared", "an owner's shared document is labelled in the list");
    assert.equal(must(c, '[data-document-id="d4dddddd"] [data-sharing-status]').textContent, "Personal");
    await click(must(c, '[data-document-id="a1aaaaaa"] h3'));
    await settle(80);
    await click(qa(c, "button").find((button) => button.textContent === "Share")!);
    const dialog = must(c, '[role="dialog"][aria-label="Share document"]');
    await settle(50);
    await click(mustLabel(dialog, "Remove access"));
    await settle(80);
    assert.equal(badge().textContent, "Personal", "removing the last collaborator updates the list without a reload");
    await setValue(must(dialog, 'input[type="email"]'), "friend@sharing.test");
    await click(must(dialog, 'button[type="submit"]'));
    await settle(80);
    assert.equal(badge().textContent, "Shared", "inviting someone updates the list without a reload");
    assert.match(badge().getAttribute("title") ?? "", /1 collaborator/);
    await click(mustLabel(dialog, "Close"));
  });

  await check("workspace creation uses an accessible app dialog with cancel, errors and retry", async () => {
    win.prompt = () => { throw new Error("Workspace creation must not use a browser prompt"); };
    let failWorkspace = true;
    const workspaceCalls = installFetch((cc) => {
      const url = cc.url.replace("http://localhost:4000", "");
      if (url === "/api/workspaces" && cc.method === "POST") {
        if (failWorkspace) return { __status: 503, error: "Please try again" };
        return { workspace: { id: "w2", name: "Side project", color: "#7A8B6F" } };
      }
      return { docs, user, workspaces: [], doc: docs[0], collaborators: [], activity: [] };
    });
    const trigger = mustLabel(c, "Create Workspace");
    await act(async () => trigger.focus());
    await click(trigger);
    let dialog = must(document, '[role="dialog"][aria-modal="true"]');
    let input = must<HTMLInputElement>(dialog, "input");
    assert.equal(document.activeElement, input, "name input receives focus");
    assert.equal(must<HTMLButtonElement>(dialog, 'button[type="submit"]').disabled, true, "blank names cannot be submitted");
    await setValue(input, "Cancelled workspace");
    await key(input, "Escape");
    assert.equal(q(document, '[role="dialog"]'), null, "Escape dismisses the dialog");
    assert.equal(document.activeElement, trigger, "focus returns to the create button");
    assert.equal(workspaceCalls.filter((call) => call.method === "POST" && call.url.endsWith("/api/workspaces")).length, 0, "cancel sends no creation request");

    await click(trigger);
    dialog = must(document, '[role="dialog"][aria-modal="true"]');
    input = must<HTMLInputElement>(dialog, "input");
    assert.equal(input.value, "", "reopening starts with a fresh form");
    await setValue(input, "  Side project  ");
    await click(must(dialog, 'button[type="submit"]'));
    await settle(80);
    assert.equal(must(dialog, '[role="alert"]').textContent, "Please try again");
    assert.equal(input.value, "  Side project  ", "failed creation preserves the entered name");
    assert.ok(dialog.isConnected, "errors keep the dialog open for retry");

    failWorkspace = false;
    await click(must(dialog, 'button[type="submit"]'));
    await settle(80);
    assert.ok(listShows(c, "Side project"));
    assert.equal(q(document, '[role="dialog"]'), null, "successful creation closes the dialog");
    const requests = workspaceCalls.filter((call) => call.method === "POST" && call.url.endsWith("/api/workspaces"));
    assert.equal(requests.length, 2, "one request per submission");
    assert.equal(JSON.parse(String(requests[1].body)).name, "Side project", "names are trimmed before sending");
  });

  await check("workspace renaming pre-fills the current name, retries failures, and keeps documents and cached assignments", async () => {
    let failRename = true;
    let workspace = { id: "w1", name: "Work", color: "#B86B3C" };
    const renameCalls = installFetch((cc) => {
      const url = cc.url.replace("http://localhost:4000", "");
      if (url === "/api/workspaces/w1" && cc.method === "PATCH") {
        if (failRename) return { __status: 503, error: "Rename unavailable" };
        const previousName = workspace.name;
        workspace = { ...workspace, name: JSON.parse(String(cc.body)).name };
        docs = docs.map((item) => item.workspace === previousName ? { ...item, workspace: workspace.name } : item);
        return { workspace, previousName, documentsMoved: true };
      }
      return { docs, user, workspaces: [workspace, { id: "w2", name: "Side project", color: "#7A8B6F" }], doc: docs[0], collaborators: [], activity: [] };
    });
    const trigger = mustLabel(c, "Rename workspace Work");
    await click(trigger.parentElement!.querySelector("button")!);
    await click(trigger);
    let dialog = must(document, '[role="dialog"]');
    assert.match(dialog.textContent ?? "", /Rename workspace/);
    let input = must<HTMLInputElement>(dialog, "input");
    assert.equal(input.value, "Work");
    assert.equal(document.activeElement, input);
    assert.equal(must<HTMLButtonElement>(dialog, 'button[type="submit"]').disabled, true);
    await setValue(input, "Cancelled");
    await key(input, "Escape");
    assert.equal(renameCalls.filter((call) => call.method === "PATCH").length, 0);
    await click(trigger);
    dialog = must(document, '[role="dialog"]');
    input = must<HTMLInputElement>(dialog, "input");
    await setValue(input, "  Team project  ");
    await click(must(dialog, 'button[type="submit"]'));
    await settle(80);
    assert.equal(must(dialog, '[role="alert"]').textContent, "Rename unavailable");
    assert.equal(input.value, "  Team project  ");
    const queueBefore = pendingCreates.load(user.id);
    pendingCreates.save(user.id, [{ id: "rename-pending", category: "doc", title: "Offline draft", workspace: "Work" }]);
    failRename = false;
    await click(must(dialog, 'button[type="submit"]'));
    await settle(80);
    assert.equal(q(document, '[role="dialog"]'), null);
    assert.ok(mustLabel(c, "Rename workspace Team project"));
    assert.equal(byLabel(c, "Rename workspace Work"), null);
    assert.ok(listShows(c, "Meeting notes"), "selected folder keeps its documents after rename");
    assert.equal(wsCache.load(user.id).find((item) => item.id === "w1")?.name, "Team project");
    assert.ok(docCache.load(user.id).filter((item) => item.role === "owner").every((item) => item.workspace !== "Work"));
    assert.equal(docCache.load(user.id).find((item) => item.title === "Meeting notes")?.workspace, "Team project");
    assert.equal(pendingCreates.load(user.id).find((item) => item.id === "rename-pending")?.workspace, "Team project");
    assert.equal(JSON.parse(String(renameCalls.filter((call) => call.method === "PATCH")[1].body)).name, "Team project");
    // Restore the folder name for the deletion and compact-layout scenarios below.
    await click(mustLabel(c, "Rename workspace Team project"));
    await setValue(must(document, '[role="dialog"] input'), "Work");
    await click(must(document, '[role="dialog"] button[type="submit"]'));
    await settle(80);
    pendingCreates.save(user.id, queueBefore);
  });

  await check("workspace deletion confirms, handles failures, and preserves documents", async () => {
    win.confirm = () => { throw new Error("Workspace deletion must use an app dialog"); };
    let failDelete = true;
    const workspaceCalls = installFetch((cc) => {
      const url = cc.url.replace("http://localhost:4000", "");
      if (url === "/api/workspaces/w1" && cc.method === "DELETE") {
        if (failDelete) return { __status: 503, error: "Workspace deletion unavailable" };
        docs = docs.map((item) => item.workspace === "Work" ? { ...item, workspace: "" } : item);
        return { id: "w1", name: "Work", documentsUnassigned: true };
      }
      return { docs, user, workspaces: [{ id: "w1", name: "Work", color: "#B86B3C" }, { id: "w2", name: "Side project", color: "#7A8B6F" }], doc: docs[0], collaborators: [], activity: [] };
    });
    // Select the folder before deleting, so a successful deletion returns to All Documents.
    const trigger = mustLabel(c, "Delete workspace Work");
    await click(trigger.parentElement!.querySelector("button")!);
    await act(async () => trigger.focus());
    await click(trigger);
    let dialog = must(document, '[role="dialog"][aria-modal="true"]');
    assert.match(dialog.textContent ?? "", /documents will be kept/);
    assert.equal(document.activeElement, must(dialog, '[data-cancel]'), "cancel receives initial focus");
    await key(document.activeElement!, "Escape");
    assert.equal(q(document, '[role="dialog"]'), null);
    assert.equal(document.activeElement, trigger, "focus returns after cancellation");
    assert.equal(workspaceCalls.filter((call) => call.method === "DELETE").length, 0);

    await click(trigger);
    dialog = must(document, '[role="dialog"]');
    await click(must(dialog, 'button[type="submit"]'));
    await settle(80);
    assert.ok(byLabel(c, "Delete workspace Work"), "failed deletion keeps the workspace");
    assert.equal(workspaceCalls.filter((call) => call.method === "DELETE").length, 1, JSON.stringify(workspaceCalls));
    assert.match(c.textContent ?? "", /Workspace deletion unavailable/, `status: ${q(c, '[role="status"]')?.textContent}`);

    failDelete = false;
    await click(trigger);
    await click(must(document, '[role="dialog"] button[type="submit"]'));
    await settle(80);
    assert.equal(byLabel(c, "Delete workspace Work"), null, "deleted workspace leaves the sidebar");
    assert.ok(byLabel(c, "Delete workspace Side project"), "other folders remain");
    assert.ok(listShows(c, "Meeting notes") && listShows(c, "Idea"), "documents remain visible in All Documents");
    assert.equal(workspaceCalls.filter((call) => call.method === "DELETE").length, 2);
    assert.equal(workspaceCalls.filter((call) => call.method === "DELETE" && call.url.includes("/api/docs/")).length, 0, "no documents are deleted");
    assert.ok(!wsCache.load(user.id).some((workspace) => workspace.id === "w1"), "deleted folder stays removed for offline startup");
  });

  await check("compact workspace drawers keep the editor mounted, close on selection and restore desktop panels", async () => {
    await act(async () => { compactLayout = true; mediaSubscribers.forEach((notify) => notify()); });
    const title = mustLabel(c, "Document title");
    await click(mustLabel(c, "Open documents"));
    let drawer = must(document, '[role="dialog"][aria-modal="true"]');
    assert.equal(drawer.querySelector("h2")?.textContent, "Documents");
    assert.equal(document.activeElement, mustLabel(drawer, "Close Documents"));
    assert.ok(title.closest("[inert]"), "background editor is inert while a drawer is open");
    assert.equal(mustLabel(c, "Document title"), title, "opening a drawer keeps the editing session mounted");
    await key(drawer, "Escape");
    assert.equal(q(document, '[role="dialog"]'), null);
    assert.equal(title.closest("[inert]"), null);

    await click(mustLabel(c, "Open workspace navigation"));
    drawer = must(document, '[role="dialog"]');
    await click(Array.from(drawer.querySelectorAll("button")).find((button) => button.textContent === "All Documents")!);
    drawer = must(document, '[role="dialog"]');
    assert.equal(drawer.querySelector("h2")?.textContent, "Documents");
    await click(must(drawer, "h3"));
    assert.equal(q(document, '[role="dialog"]'), null, "choosing a document returns to the editor");
    await click(mustLabel(c, "Open people and chat"));
    drawer = must(document, '[role="dialog"]');
    assert.ok(byLabel(drawer, "Chat Tab"), "chat is available on small screens");
    await act(async () => { compactLayout = false; mediaSubscribers.forEach((notify) => notify()); });
    assert.equal(q(document, '[role="dialog"]'), null, "desktop panels are no longer modal after resize");
    assert.ok(mustLabel(c, "Document title").isConnected);
  });

  void titles;
  void document;
  finish("the app page (UI)");
}
main().catch((e) => {
  console.error("CRASHED:", e);
  process.exit(1);
});
