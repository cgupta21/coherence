import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { SyncProvider } from "../../../src/lib/sync/SyncProvider";
import { initializeRichBody, RichBodyDoc, sc04bDraftName } from "./crdt-model";
import { bindRichEditor } from "./editor";
import type { MovePlacement } from "./placements";
import type { CanonicalRichBody, RichCategory } from "./rich-body";

type Config = { prefix: string; apiOrigin: string; socketOrigin: string };
type Listed = { id: string; title: string; category: string };
type FixtureWindow = Window & {
  sc04bConfig?: Config;
  sc03Metrics?: () => { localMs: number[]; projectionMs: number[] };
  sc04bApi?: {
    moveSlot: (move: MovePlacement) => void;
    getCanonical: () => CanonicalRichBody;
    undo: () => boolean;
    redo: () => boolean;
  };
};

const host = window as FixtureWindow;
const config = host.sc04bConfig;
if (
  !config ||
  location.origin !== config.apiOrigin ||
  location.hostname !== "localhost" ||
  new URL(config.socketOrigin).hostname !== "localhost" ||
  !config.prefix.startsWith("SC04B-")
) {
  throw new Error("This editor requires an isolated SC-04B fixture session");
}

async function request(path: string, data?: unknown) {
  const response = await fetch(
    path,
    data === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) },
  );
  if (!response.ok) throw new Error(path + " returned " + response.status);
  return response.json();
}

const menu = document.querySelector<HTMLElement>("#fixtures")!;
const body = document.querySelector<HTMLElement>("#editor")!;
const status = document.querySelector<HTMLElement>("#connection")!;
const presence = document.querySelector<HTMLElement>("#presence")!;
const alertEl = document.querySelector<HTMLElement>("#warning")!;
const undoBtn = document.querySelector<HTMLButtonElement>("#undo")!;
const redoBtn = document.querySelector<HTMLButtonElement>("#redo")!;
const report = (text: string) => { alertEl.textContent = text; };

let close: (() => void) | undefined;
let epoch = 0;

async function open(fixture: Listed, user: { id: string; name: string }) {
  const generation = ++epoch;
  close?.();
  delete host.sc03Metrics;
  delete host.sc04bApi;
  status.title = status.textContent = "Connecting";
  presence.textContent = "";
  report("");
  body.replaceChildren();
  undoBtn.onclick = redoBtn.onclick = null;

  const doc = new Y.Doc();
  const persistence = new IndexeddbPersistence(sc04bDraftName(user.id, fixture.id), doc);
  const provider = new SyncProvider(doc, {
    getUrl: async () => {
      const { ticket } = await request("/api/ws-ticket", { docId: fixture.id });
      return config!.socketOrigin + "/ws?" + new URLSearchParams({ doc: fixture.id, ticket });
    },
  });
  provider.awareness.setLocalStateField("user", { id: user.id, name: user.name, color: "#7A533C" });

  let mounting = false;
  let model: RichBodyDoc | undefined;
  let binding: ReturnType<typeof bindRichEditor> | undefined;

  const update = () => {
    const state = provider.getSnapshot();
    if (!binding && !mounting && state.status === "synced") {
      mounting = true;
      try {
        const category = (fixture.category === "note" ? "note" : "doc") as RichCategory;
        initializeRichBody(doc, category);
        model = new RichBodyDoc(doc, category);
        binding = bindRichEditor(body, model, provider, report);
        const activeBinding = binding;
        host.sc03Metrics = () => ({ localMs: activeBinding.localMs, projectionMs: activeBinding.projectionMs });
        host.sc04bApi = {
          moveSlot: (move: MovePlacement) => activeBinding.moveSlot(move),
          getCanonical: () => activeBinding.getCanonical(),
          undo: () => activeBinding.undo(false),
          redo: () => activeBinding.undo(true),
        };
        undoBtn.onclick = () => { activeBinding.undo(false); activeBinding.editor.view.focus(); };
        redoBtn.onclick = () => { activeBinding.undo(true); activeBinding.editor.view.focus(); };
      } catch (error) { report(error instanceof Error ? error.message : String(error)); }
    }
    const current = provider.getSnapshot();
    const name = current.status === "offline"
      ? "Offline — changes saved locally"
      : current.status === "synced" && binding
        ? "Synced"
        : current.status === "synced"
          ? "Preparing fixture"
          : current.status;
    status.title = status.textContent = name;
    const peers = new Set(current.awarenessStates.map(([, s]) => (s.user as { id?: string } | undefined)?.id).filter(Boolean));
    presence.textContent = peers.size + " Active";
  };

  const unsubscribe = provider.subscribe(update);
  close = () => {
    unsubscribe();
    binding?.destroy();
    model?.destroy();
    provider.destroy();
    void persistence.destroy();
    doc.destroy();
  };
  await persistence.whenSynced;
  if (epoch === generation) provider.connect();
}

async function main() {
  const [{ user }, { docs }] = await Promise.all([request("/api/me"), request("/api/docs")]);
  for (const fixture of docs as Listed[]) {
    if (!fixture.title.startsWith(config!.prefix) || !["doc", "note"].includes(fixture.category)) continue;
    const button = document.createElement("button");
    const title = document.createElement("h2");
    title.textContent = fixture.title;
    button.append(title);
    button.addEventListener("click", () => void open(fixture, user).catch(error => report(String(error))));
    menu.append(button);
  }
}

void main().catch(error => report(String(error)));
