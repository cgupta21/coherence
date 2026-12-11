import * as Y from "yjs";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { SyncProvider } from "../../../src/lib/sync/SyncProvider";
import type { Fence, OfflineDraft, Submission } from "./authority";
import { RichBodyDoc, type RichPlan } from "./crdt-model";
import { bindRichEditor } from "./editor";
import type { RichCategory } from "./rich-body";
import { AnchoredSlices } from "../sc04d/anchored-slices";
import { bindSliceEditor, type SelectionPositions } from "../sc04d/slice-editor";
import { applySliceSteps } from "../sc04d/slice-steps";

type Checkpoint = Fence & { update: string };
type Config = { capability: string; fixture: string; writer: string; category: RichCategory };
type SavedDraft = OfflineDraft & { selection?: SelectionPositions };
const config = (window as Window & { sc04bAuthority?: Config }).sc04bAuthority;
if (!config || location.hostname !== "127.0.0.1" || !config.fixture.startsWith("SC04B-")) {
  throw new Error("The command editor requires an isolated loopback session");
}

const status = document.querySelector<HTMLElement>("#status")!;
const warning = document.querySelector<HTMLElement>("#warning")!;
const retry = document.querySelector<HTMLButtonElement>("#retry")!;
const recovery = document.querySelector<HTMLButtonElement>("#recovery")!;
const archive = document.querySelector<HTMLButtonElement>("#archive")!;
const refresh = document.querySelector<HTMLButtonElement>("#refresh")!;
const acknowledge = document.querySelector<HTMLButtonElement>("#acknowledge")!;
const removedContent = document.querySelector<HTMLButtonElement>("#removed-content")!;
const draftKey = ["sc04b-command-draft", config.fixture, config.writer].map(encodeURIComponent).join(":");
const fromBase64 = (value: string) => Uint8Array.from(atob(value), character => character.charCodeAt(0));
const toBase64 = (bytes: Uint8Array) => {
  let value = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    value += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(value);
};
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
function downloadJSON(name: string, value: unknown) {
  const uri = URL.createObjectURL(new Blob([JSON.stringify(value)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = uri;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(uri), 0);
}

async function request<T>(route: string, payload?: object): Promise<T> {
  const response = await fetch(route, {
    ...(payload ? { method: "POST", body: JSON.stringify(payload) } : {}),
    headers: { Authorization: "Bearer " + config!.capability, "Content-Type": "application/json" },
    credentials: "omit",
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message ?? result.code);
  return result;
}

async function start() {
  const attached = await request<Checkpoint & { writer: string }>("/attach", {});
  if (attached.writer !== config!.writer) throw new Error("The writer capability does not match this draft vault");
  let head: Checkpoint = attached;
  let pending: SavedDraft | null = JSON.parse(localStorage.getItem(draftKey) ?? "null");
  let busy = false;
  const doc = new Y.Doc({ gc: false });
  Y.applyUpdate(doc, fromBase64(head.update));
  const model = AnchoredSlices.hasFormat(doc) ? new AnchoredSlices(doc) : new RichBodyDoc(doc, config!.category);
  // The shared editor still uses the existing composition and awareness
  // hooks. This instance never connects or transports a local Yjs update.
  const provider = model instanceof RichBodyDoc
    ? new SyncProvider(doc, { getUrl: async () => { throw new Error("This fixture only sends commands"); } })
    : undefined;

  const show = () => {
    binding.editor.setEditable(!pending && !busy);
    status.textContent = busy ? "Saving" : pending ? "Recovery pending" : "Synced";
    retry.disabled = busy || !pending;
    recovery.disabled = !pending;
    archive.disabled = busy || !pending;
    refresh.disabled = busy;
    acknowledge.disabled = busy || Boolean(pending);
    if (model instanceof AnchoredSlices) {
      removedContent.hidden = !model.layout().removed.length && !model.detachedDrafts().length;
    }
  };

  const fetchHead = async () => {
    let latest = await request<Checkpoint>("/checkpoint");
    if (latest.generation !== head.generation) {
      const attached = await request<Checkpoint & { writer: string }>("/attach", {});
      if (attached.writer !== config!.writer) throw new Error("The writer capability does not match this draft vault");
      latest = attached;
    }
    Y.applyUpdate(doc, fromBase64(latest.update));
    head = latest;
  };

  async function sendOriginal() {
    if (!pending || busy) return;
    const editing = binding.editor.view.hasFocus();
    let accepted = false;
    busy = true;
    show();
    try {
      localStorage.setItem(draftKey, JSON.stringify(pending));
      const original = pending.pending[0];
      const result = await request<{ receipt: Fence & { id: string } }>("/submit", original);
      if (result.receipt.id !== original.id || result.receipt.generation !== original.base.generation) {
        throw new Error("The authority returned a different command receipt");
      }
      await fetchHead();
      const selection = pending.selection;
      if (selection && head.generation === result.receipt.generation && head.revision === result.receipt.revision &&
          head.digest === result.receipt.digest) {
        const view = binding.editor.view;
        const { doc } = view.state;
        view.dispatch(view.state.tr.setSelection(selection.node
          ? NodeSelection.create(doc, selection.anchor)
          : TextSelection.between(doc.resolve(selection.anchor), doc.resolve(selection.head))));
      }
      localStorage.removeItem(draftKey);
      pending = null;
      warning.textContent = "";
      accepted = true;
    } catch (error) {
      warning.textContent = describe(error);
    } finally {
      busy = false;
      show();
      if (accepted && editing) binding.editor.view.focus();
    }
  }

  const submit = (command: Submission["command"], plan?: RichPlan, selection?: SavedDraft["selection"]) => {
    if (pending || busy) return;
    const snapshot = new Y.Doc({ gc: !(model instanceof AnchoredSlices) });
    try {
      Y.applyUpdate(snapshot, fromBase64(head.update));
      if (model instanceof AnchoredSlices && command.kind === "steps") {
        const draftModel = new AnchoredSlices(snapshot);
        try { applySliceSteps(draftModel, command.steps, () => crypto.randomUUID()); }
        finally { draftModel.destroy(); }
      } else if (plan) {
        const draftModel = new RichBodyDoc(snapshot, config!.category);
        try { draftModel.apply(plan.ops); }
        finally { draftModel.destroy(); }
      }
      const { generation, revision, digest } = head;
      const base = { generation, revision, digest };
      const draft = {
        document: config!.fixture, base, update: toBase64(Y.encodeStateAsUpdate(snapshot)),
        pending: [{ id: crypto.randomUUID(), base, command }],
        selection,
      };
      pending = draft;
      void sendOriginal();
    } catch (error) {
      warning.textContent = describe(error);
    } finally { snapshot.destroy(); }
  };

  const element = document.querySelector<HTMLElement>("#editor")!;
  const report = (message: string) => { warning.textContent = message; };
  const binding = model instanceof AnchoredSlices
    ? bindSliceEditor(element, model, report, (command, selection) => submit(command, undefined, selection))
    : bindRichEditor(element, model, provider!, report, submit);
  retry.onclick = () => { void sendOriginal(); };
  refresh.onclick = async () => {
    if (busy) return;
    busy = true;
    show();
    try { await fetchHead(); }
    catch (error) { warning.textContent = describe(error); }
    finally { busy = false; show(); }
  };
  acknowledge.onclick = async () => {
    if (busy || pending) return;
    busy = true;
    show();
    try {
      const { generation, revision, digest } = head;
      await request("/acknowledge", { base: { generation, revision, digest }, pending: 0, undoThrough: revision });
      warning.textContent = "Checkpoint acknowledged and undo closed";
    } catch (error) { warning.textContent = describe(error); }
    finally { busy = false; show(); }
  };
  recovery.onclick = () => {
    if (pending) downloadJSON("coherence-sc04b-recovery.json", pending);
  };
  removedContent.onclick = () => {
    if (!(model instanceof AnchoredSlices)) return;
    const removed = model.layout().removed.map(({ id }) => ({ id, content: model.recover(id)?.toJSON() }));
    downloadJSON("coherence-sc04d-removed-content.json", { removed, detached: model.detachedDrafts() });
  };
  archive.onclick = async () => {
    if (!pending || busy) return;
    busy = true;
    show();
    try {
      await fetchHead();
      const id = pending.pending[0].id;
      localStorage.setItem(draftKey + ":archive:" + id, JSON.stringify(pending));
      localStorage.removeItem(draftKey);
      pending = null;
      warning.textContent = "";
    } catch (error) { warning.textContent = describe(error); }
    finally { busy = false; show(); }
  };
  window.addEventListener("pagehide", () => {
    binding.destroy();
    provider?.destroy();
    model.destroy();
    doc.destroy();
  }, { once: true });
  show();
}

async function mount() {
  if (!navigator.locks) throw new Error("This browser cannot exclusively lock the offline draft");
  await navigator.locks.request(draftKey, { ifAvailable: true }, async lock => {
    if (!lock) throw new Error("This writer's draft is already open in another tab");
    const closed = new Promise<void>(done => window.addEventListener("pagehide", () => done(), { once: true }));
    await start();
    await closed;
  });
}

void mount().catch(error => { warning.textContent = describe(error); });
