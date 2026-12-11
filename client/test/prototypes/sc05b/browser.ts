import * as Y from "yjs";
import { AnchoredSlices } from "../sc04d/anchored-slices";
import { bindSliceEditor, type AnchoredSelection, type LiveParticipant } from "../sc04d/slice-editor";
import { CommandClient, type Fence } from "./command-client";

type Config = { document: string; user: string; tab: string; backend: string };
const config = (window as Window & { sc05bFixture?: Config }).sc05bFixture;
if (!config || !["localhost", "127.0.0.1"].includes(location.hostname) || !config.document.startsWith("sc05b-")) {
  throw new Error("The real-time command editor requires a synthetic loopback fixture");
}
const backend = new URL(config.backend);
if (backend.hostname !== "127.0.0.1" && backend.hostname !== "localhost") throw new Error("Expected a synthetic backend");
const status = document.querySelector<HTMLElement>("#status")!;
const warning = document.querySelector<HTMLElement>("#warning")!;
const presence = document.querySelector<HTMLElement>("#presence")!;
const editorRoot = document.querySelector<HTMLElement>("#editor")!;
const download = document.querySelector<HTMLButtonElement>("#download-recovery")!;
const archive = document.querySelector<HTMLButtonElement>("#archive-recovery")!;
const doc = new Y.Doc({ gc: false });
const people = new Map<string, LiveParticipant>();
let model: AnchoredSlices | undefined;
let editor: ReturnType<typeof bindSliceEditor> | undefined;
let selection: AnchoredSelection | null = null;
let sentGeneration = "";
const draftKey = ["sc05b", config.document, config.user, config.tab].join(":");
let bufferedText = sessionStorage.getItem(draftKey + ":typing") ?? "";
let restoreFocus = false;

function queueTyping(event: KeyboardEvent) {
  if (status.textContent !== "Saving" || !restoreFocus || event.isComposing ||
      event.ctrlKey || event.altKey || event.metaKey || Array.from(event.key).length !== 1 ||
      (event.target !== document.body && !editorRoot.contains(event.target as Node))) return;
  event.preventDefault();
  if (bufferedText.length + event.key.length > 4096) {
    warning.textContent = "The typing buffer is full. Wait for the current edit to save.";
    return;
  }
  bufferedText += event.key;
  sessionStorage.setItem(draftKey + ":typing", bufferedText);
}

function peers(frame: { type: string; [key: string]: unknown }) {
  if (frame.type === "roster") people.clear();
  const members = frame.type === "roster"
    ? frame.members as { participant: string; value: Omit<LiveParticipant, "id"> | null }[]
    : [{ participant: String(frame.participant), value: frame.value as Omit<LiveParticipant, "id"> | null }];
  for (const { participant, value } of members) {
    if (!value) people.delete(participant);
    else people.set(participant, { ...value, id: participant });
  }
  presence.textContent = [...people.values()].map(person => person.user.name).sort().join(", ");
  editor?.refreshAwareness();
}

const changes: (Fence & { id: string })[] = [];
const client = new CommandClient(doc, {
  api: backend.origin + "/api/docs/" + encodeURIComponent(config.document) + "/authority",
  socket: (backend.protocol === "https:" ? "wss://" : "ws://") + backend.host + "/ws/authority?doc=" + encodeURIComponent(config.document),
  clientId: config.tab, storage: sessionStorage, draftKey,
  status(value, editable) {
    status.textContent = value;
    download.hidden = value !== "Recovery pending";
    archive.hidden = download.hidden;
    if (value === "Synced" && warning.textContent?.startsWith("Command socket closed")) warning.textContent = "";
    editorRoot.dataset.generation = client.head?.generation ?? "";
    editorRoot.dataset.revision = String(client.head?.revision ?? "");
    if (!editor && AnchoredSlices.hasFormat(doc)) {
      model = new AnchoredSlices(doc);
      editor = bindSliceEditor(editorRoot, model, message => { warning.textContent = message; }, command => {
        if (command.kind === "steps" || command.kind === "undo" || command.kind === "redo") {
          restoreFocus = Boolean(editor?.editor.view.hasFocus());
          if (!client.submit(command)) warning.textContent = "Wait for the pending command before editing";
        } else warning.textContent = "This command is unavailable";
      }, { selection(value) {
        selection = value;
        client.awareness({ selection, typing: status.textContent === "Saving" });
      }, participants: () => people.values() });
    }
    editor?.editor.setEditable(editable);
    if (editable && restoreFocus) editor?.editor.view.focus();
    if (editable && bufferedText) queueMicrotask(() => {
      const text = bufferedText;
      if (!text || status.textContent !== "Synced" || !editor?.editor.isEditable) return;
      bufferedText = "";
      sessionStorage.removeItem(draftKey + ":typing");
      if (!editor.editor.commands.insertContent({ type: "text", text })) {
        bufferedText = text;
        sessionStorage.setItem(draftKey + ":typing", text);
        warning.textContent = "Buffered text remains available for recovery";
      }
    });
    if (client.head && sentGeneration !== client.head.generation) {
      sentGeneration = client.head.generation;
      client.awareness({ selection });
    }
  },
  message(value) { warning.textContent = value; },
  presence: peers,
  committed(receipt) { changes.push(receipt); warning.textContent = ""; },
});

Object.assign(window, { sc05bClient: client, sc05bReceipts: changes });
download.addEventListener("click", () => {
  const draft = client.recoveryDraft();
  if (!draft) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify({ draft, bufferedText })], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "coherence-command-recovery.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
});
archive.addEventListener("click", () => {
  try {
    if (!client.archiveRecovery(bufferedText)) return;
    bufferedText = "";
    sessionStorage.removeItem(draftKey + ":typing");
  } catch {
    warning.textContent = "The browser could not archive this draft. Download it before continuing.";
  }
});
document.addEventListener("keydown", queueTyping, true);
window.addEventListener("pagehide", () => {
  document.removeEventListener("keydown", queueTyping, true);
  client.close(); editor?.destroy(); model?.destroy(); doc.destroy();
}, { once: true });
void client.connect();
