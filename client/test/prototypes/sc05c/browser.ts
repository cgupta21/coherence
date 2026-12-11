import * as Y from "yjs";
import { accountStoragePaused, accountStorageState, commandOutboxPrefix, watchAccountStorage } from "../../../src/lib/offlineStore";
import { AnchoredSlices } from "../sc04d/anchored-slices";
import { bindSliceEditor, type AnchoredSelection, type LiveParticipant } from "../sc04d/slice-editor";
import { CommandClient, type Fence, type Status } from "../sc05b/command-client";
import { Outbox, writeUpdate } from "./outbox";

type Config = { document: string; user: string; backend: string };
const config = (window as Window & { sc05bFixture?: Config }).sc05bFixture;
if (!config || !["127.0.0.1", "localhost"].includes(location.hostname) || !/^sc05b-(doc|note)-\d+$/.test(config.document)) {
  throw new Error("Offline command editing requires a synthetic loopback fixture");
}
const backend = new URL(config.backend);
if (!["127.0.0.1", "localhost"].includes(backend.hostname)) throw new Error("Expected a synthetic backend");
const key = commandOutboxPrefix(config.user) + encodeURIComponent(backend.origin) + ":" + config.document;
const trustedTab = key + ":scope";
const documentId = encodeURIComponent(config.document);
const accountId = config.user;
const status = document.querySelector<HTMLElement>("#status")!;
const warning = document.querySelector<HTMLElement>("#warning")!;
const presence = document.querySelector<HTMLElement>("#presence")!;
const root = document.querySelector<HTMLElement>("#editor")!;
const download = document.querySelector<HTMLButtonElement>("#download-recovery")!;
const archive = document.querySelector<HTMLButtonElement>("#archive-recovery")!;
const message = (value: string) => { warning.textContent = value; };

async function open() {
  if (!navigator.locks) throw new Error("This browser cannot safely lock the document outbox");
  await navigator.locks.request(key, { ifAvailable: true }, async lock => {
    if (!lock) {
      status.textContent = "Open in another tab";
      return;
    }
    const outbox = new Outbox(key, localStorage);
    const doc = new Y.Doc({ gc: false });
    let canonical: AnchoredSlices | undefined;
    let editor: ReturnType<typeof bindSliceEditor> | undefined;
    const people = new Map<string, LiveParticipant>();
    const receipts: (Fence & { id: string })[] = [];
    let selection: AnchoredSelection | null = null;
    let currentStatus: Status = "Connecting";
    let authorized = false;
    let identityCheck: Promise<void> | undefined;
    let editable = false;
    let storageError = false;
    let ended = false;
    const storageEpoch = accountStorageState(accountId);
    if (accountStoragePaused(accountId)) throw new Error("Account storage cleanup is in progress");
    let offlineIdentity = sessionStorage.getItem(trustedTab) === storageEpoch;
    const storage = { getItem: () => null, setItem() {}, removeItem() {} };
    const protect = (operation: () => void) => {
      try { operation(); }
      catch (error) { storageError = true; message(String(error)); }
    };
    const client = new CommandClient(doc, {
      api: backend.origin + "/api/docs/" + documentId + "/authority",
      socket: backend.origin.replace(/^http/, "ws") + "/ws/authority?doc=" + documentId,
      clientId: outbox.clientId, storage, draftKey: key,
      status(value, canEdit) {
        currentStatus = value;
        if (value === "Synced") editable = canEdit;
        if (value === "Access ended") {
          authorized = false;
          editable = false;
          protect(() => outbox.freeze("This session can no longer write to the document. The local draft was retained."));
        }
        queueMicrotask(refresh);
      },
      message(value) {
        if (!value.startsWith("Command socket closed") && value !== "Failed to fetch") message(value);
      },
      presence(frame) {
        if (frame.type === "roster") people.clear();
        const members = frame.type === "roster"
          ? frame.members as { participant: string; value: Omit<LiveParticipant, "id"> | null }[]
          : [{ participant: String(frame.participant), value: frame.value as Omit<LiveParticipant, "id"> | null }];
        for (const { participant, value } of members) {
          if (value) people.set(participant, { ...value, id: participant });
          else people.delete(participant);
        }
        presence.textContent = [...people.values()].map(person => person.user.name).sort().join(", ");
        editor?.refreshAwareness();
      },
      committed(receipt) {
        protect(() => outbox.acknowledge(receipt.id));
        receipts.push(receipt);
        queueMicrotask(refresh);
      },
      rejected(id, reason, code) {
        protect(() => outbox.acknowledge(id, reason, code !== "offline-conflict"));
        message(reason);
        queueMicrotask(refresh);
      },
    });
    const end = () => {
      ended = true;
      editor?.destroy();
      editor = undefined;
      client.close();
      outbox.close();
      root.hidden = true;
      download.hidden = archive.hidden = true;
      status.textContent = "Access ended";
      message("");
    };
    const stopWatching = watchAccountStorage(accountId, () => {
      if (accountStorageState(accountId) !== storageEpoch) {
        sessionStorage.removeItem(trustedTab);
        end();
      }
    });

    function show(model: AnchoredSlices) {
      if (editor) { editor.project(model); return; }
      editor = bindSliceEditor(root, model, message, (command, position) => {
        if (!editor?.editor.isEditable) return;
        if (command.kind !== "steps" && command.kind !== "undo" && command.kind !== "redo") {
          message("This operation is unavailable offline");
          return;
        }
        if (command.kind !== "steps" && !outbox.active?.items.length && currentStatus === "Synced") {
          if (!client.submit(command)) message("Wait for synchronization before using online history");
          return;
        }
        const binding = editor;
        binding.withoutRendering(() => {
          try {
            outbox.enqueue(command);
            binding.project(outbox.branch!.model, position);
            message("");
          } catch (error) {
            if (outbox.branch) binding.project(outbox.branch.model);
            message(error instanceof Error ? error.message : String(error));
          }
        });
        queueMicrotask(refresh);
      }, {
        selection(value) {
          selection = value;
          // Do not send speculative source IDs to live peers.
          if (!outbox.active?.items.length) client.awareness({ selection });
        },
        participants: () => people.values(),
      });
    }
    const bold = document.querySelector<HTMLButtonElement>("#offline-bold");
    bold?.addEventListener("mousedown", event => event.preventDefault());
    bold?.addEventListener("click", () => {
      if (editor?.editor.isEditable) editor.editor.chain().focus().toggleBold().run();
    });

    function refresh() {
      if (ended) return;
      if (client.head && AnchoredSlices.hasFormat(doc)) canonical ??= new AnchoredSlices(doc);
      if (currentStatus === "Synced" && !authorized && !identityCheck) {
        identityCheck = fetch(backend.origin + "/api/me", { credentials: "include" }).then(async response => {
          const result = response.ok ? await response.json() : null;
          if (result?.user?.id !== accountId) {
            sessionStorage.removeItem(trustedTab);
            end();
            return;
          }
          sessionStorage.setItem(trustedTab, storageEpoch);
          offlineIdentity = true;
          authorized = true;
          refresh();
        }).catch(() => { identityCheck = undefined; });
      }
      if (!storageError && authorized && canonical && client.head && currentStatus === "Synced") {
        const head = client.head;
        const committedModel = canonical;
        const writer = client.registeredWriter();
        if (!editable) {
          protect(() => outbox.freeze("Your write permission ended. The local draft was retained."));
        } else {
          protect(() => {
            // Try the original queued requests even after a generation change.
            // The authority can still acknowledge already committed receipts.
            if (outbox.settle() || outbox.archiveClosedGeneration(head.generation)) {
              show(committedModel);
              client.awareness({ selection });
            }
            if (!outbox.active?.items.length && writer?.generation === head.generation) {
              outbox.start(head, writeUpdate(Y.encodeStateAsUpdate(doc)), writer);
            }
            const pending = outbox.pending();
            if (pending) client.submitQueued(pending);
          });
        }
      }
      const model = outbox.active?.items.length ? outbox.branch?.model : canonical ?? outbox.branch?.model;
      const canShow = offlineIdentity && currentStatus !== "Access ended";
      root.hidden = !canShow;
      if (canShow && model) show(model);
      editor?.editor.setEditable(Boolean(outbox.active && !outbox.active.blocked &&
        currentStatus !== "Access ended" && !storageError && (editable || !client.head)));
      const offline = currentStatus === "Offline" || currentStatus === "Connecting";
      status.textContent = outbox.hasRecovery ? "Recovery pending" : offline && outbox.active
        ? "Offline" : currentStatus;
      root.dataset.revision = String(client.head?.revision ?? "");
      root.dataset.generation = client.head?.generation ?? "";
      root.dataset.pending = String(outbox.active?.items.filter(item => !item.outcome).length ?? 0);
      root.dataset.outboxBytes = String(outbox.size);
      download.hidden = !offlineIdentity || (!outbox.active?.items.length && !outbox.hasRecovery);
      archive.hidden = !offlineIdentity || !(outbox.active?.blocked || (outbox.hasRecovery && !outbox.pending()));
    }

    Object.assign(window, { sc05bClient: client, sc05bReceipts: receipts });
    download.addEventListener("click", () => {
      if (ended || !offlineIdentity) return;
      const draft = outbox.export();
      if (!draft) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(draft)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "coherence-offline-recovery.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    });
    archive.textContent = "Discard local recovery draft";
    archive.addEventListener("click", () => {
      if (ended || !offlineIdentity || !window.confirm("Permanently discard this local recovery draft? Download it first if you need the edits.")) return;
      protect(() => outbox.clearRecovered());
      message("");
      refresh();
    });
    refresh();
    void client.connect();
    await new Promise<void>(resolve => window.addEventListener("pagehide", () => {
      stopWatching(); client.close(); editor?.destroy(); canonical?.destroy(); if (!ended) outbox.close(); doc.destroy(); resolve();
    }, { once: true }));
  });
}
void open().catch(error => { status.textContent = "Recovery pending"; message(String(error)); });
