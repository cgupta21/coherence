import * as Y from "yjs";
import type { Editor } from "@tiptap/core";
import { AnchoredSlices } from "../../../test/prototypes/sc04d/anchored-slices";
import { bindSliceEditor, type AnchoredSelection, type LiveParticipant } from "../../../test/prototypes/sc04d/slice-editor";
import { CommandClient, type Status } from "../../../test/prototypes/sc05b/command-client";
import { Outbox } from "../../../test/prototypes/sc05c/outbox";
import { api } from "@/lib/api";
import { API_URL, WS_URL } from "@/lib/config";
import { accountStorageState, commandOutboxPrefix, watchAccountStorage } from "@/lib/offlineStore";
import { initialAnchoredState, type AnchoredState } from "./state";

type Callbacks = {
  root: HTMLElement;
  docId: string;
  account: string;
  offline: boolean;
  state(value: AnchoredState): void;
  message(value: string): void;
  editor(value: Editor | null): void;
  content(text: string, words: number): void;
  metadata(value: { title: string; tags: string[] }): void;
  upload(files: File[]): void;
};

const tabSessions = new Map<string, Promise<void>>();

/** The workspace and its browser fixture use the same sequenced transport and outbox. */
export function startAnchoredSession(options: Callbacks) {
  const endpoint = new URL(API_URL || location.origin, location.href);
  const key = commandOutboxPrefix(options.account) + encodeURIComponent(endpoint.origin) + ":" + options.docId;
  const trustedTab = key + ":scope";
  const resource = "/api/docs/" + encodeURIComponent(options.docId) + "/authority";
  const socket = new URL(WS_URL, location.href);
  socket.pathname = socket.pathname.replace(/\/$/, "") + "/authority";
  socket.searchParams.set("doc", options.docId);
  const epoch = accountStorageState(options.account);
  let closed = false, forcedOffline = options.offline;
  let client: CommandClient | undefined;
  let outbox: Outbox | undefined;
  let trusted = false;
  let refresh = () => {};
  let editHistory: (redo: boolean) => void = () => {};
  let typing: (value: boolean) => void = () => {};
  let closeResources = () => {};
  let release: (() => void) | undefined;
  const stop = () => {
    if (closed) return;
    closed = true;
    closeResources();
    release?.();
  };

  async function run() {
    if (closed) return;
    if (!navigator.locks) throw new Error("This browser cannot safely open the document’s offline storage.");
    await navigator.locks.request(key, { ifAvailable: true }, async lock => {
      if (closed) return;
      if (!lock) { options.state({ ...initialAnchoredState, status: "Already open" }); return; }
      if (epoch.startsWith("pending:")) throw new Error("Account storage cleanup is in progress.");
      const local = outbox = new Outbox(key, localStorage);
      const doc = new Y.Doc({ gc: false });
      const people = new Map<string, LiveParticipant>();
      let canonical: AnchoredSlices | undefined;
      let editor: ReturnType<typeof bindSliceEditor> | undefined;
      let selection: AnchoredSelection | null = null;
      let status: Status = "Connecting";
      let editable = false, confirmed = false, storageError = false, checking = false;
      let denied = false, typed = false, chatTyping = false;
      let composing = false;
      let metadata: { title: string; tags: string[] } | undefined;
      let activityTimer: ReturnType<typeof setTimeout> | undefined;
      let awarenessTimer: ReturnType<typeof setTimeout> | undefined;
      let contentFrame = 0;
      let presenceFrame = 0;
      trusted = sessionStorage.getItem(trustedTab) === epoch;
      const protect = (work: () => void) => {
        try { work(); }
        catch (error) {
          storageError = true;
          options.message(error instanceof Error ? error.message : String(error));
        }
      };
      function updateContent() {
        if (contentFrame || closed) return;
        contentFrame = requestAnimationFrame(() => {
          contentFrame = 0;
          if (!editor || closed) return;
          const lines: string[] = [];
          editor.editor.state.doc.descendants(node => {
            if (node.isTextblock) lines.push(node.textBetween(0, node.content.size, "", "\n"));
          });
          const text = lines.join("\n");
          options.content(text, text.trim() ? text.trim().split(/\s+/).length : 0);
        });
      }
      function announce() {
        if (awarenessTimer || closed) return;
        awarenessTimer = setTimeout(() => {
          awarenessTimer = undefined;
          if (!closed) transport.awareness({ selection: local.active?.items.length ? null : selection,
            away: document.visibilityState === "hidden", typing: typed || chatTyping });
        }, 120);
      }
      typing = value => { chatTyping = value; announce(); };
      const transport = client = new CommandClient(doc, {
        api: endpoint.href.replace(/\/$/, "") + resource, socket: socket.toString(),
        clientId: local.clientId, draftKey: key,
        // This workspace persists every submission in the atomic, Web-Locked Outbox.
        storage: { getItem: () => null, setItem() {}, removeItem() {} },
        status(value, canEdit) {
          status = value;
          if (value === "Synced") { editable = canEdit; announce(); }
          if (value === "Recovery pending") {
            editable = false;
            protect(() => local.freeze("Writer registration stopped. Download your pending draft for recovery."));
          }
          if (value === "Access ended") {
            confirmed = false;
            editable = false;
            protect(() => local.freeze("This document’s write access ended. Your local draft is still available."));
          }
          queueMicrotask(render);
        },
        historyChanged() { queueMicrotask(render); },
        metadata(value) { metadata = value; if (!closed && confirmed) options.metadata(value); },
        message(value) {
          if (!value.startsWith("Command socket closed") && value !== "Failed to fetch" && !closed) options.message(value);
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
          if (!presenceFrame) presenceFrame = requestAnimationFrame(() => {
            presenceFrame = 0;
            if (!closed) {
              editor?.refreshAwareness();
              render();
            }
          });
        },
        committed(receipt) {
          protect(() => local.acknowledge(receipt.id));
          queueMicrotask(render);
        },
        rejected(id, reason, code) {
          protect(() => {
            if (code === "history-empty" && local.retireEmptyHistory(id)) return;
            local.acknowledge(id, reason, code !== "offline-conflict");
            options.message(reason);
          });
          queueMicrotask(render);
        },
      });

      const unwatch = watchAccountStorage(options.account, () => {
        if (accountStorageState(options.account) === epoch) return;
        sessionStorage.removeItem(trustedTab);
        trusted = false;
        stop();
        options.state({ ...initialAnchoredState, status: "Access ended" });
      });
      const online = () => transport.setOffline(forcedOffline || !navigator.onLine);
      const visibility = () => announce();
      window.addEventListener("offline", online);
      window.addEventListener("online", online);
      document.addEventListener("visibilitychange", visibility);
      closeResources = () => {
        unwatch();
        window.removeEventListener("offline", online);
        window.removeEventListener("online", online);
        document.removeEventListener("visibilitychange", visibility);
        clearTimeout(activityTimer);
        clearTimeout(awarenessTimer);
        cancelAnimationFrame(contentFrame);
        cancelAnimationFrame(presenceFrame);
        transport.close();
        editor?.destroy();
        canonical?.destroy();
        local.close();
        doc.destroy();
        options.editor(null);
      };

      function historyEligibility() {
        return status === "Synced" && !local.hasEdits ? transport.historyEligibility() : local.historyEligibility();
      }

      function submit(command: Parameters<Parameters<typeof bindSliceEditor>[3]>[0], position?: Parameters<Parameters<typeof bindSliceEditor>[3]>[1]) {
        if (!editor?.editor.isEditable) return;
        if (command.kind !== "steps" && command.kind !== "undo" && command.kind !== "redo") {
          options.message("This document operation is unavailable.");
          return;
        }
        if (command.kind !== "steps" && !historyEligibility()?.[command.kind]) return;
        if (command.kind !== "steps" && !local.hasEdits && status === "Synced") {
          try {
            const head = transport.head, writer = transport.registeredWriter();
            if (!head || !canonical || writer?.generation !== head.generation) throw new Error("Wait for synchronization before using history.");
            local.start(head, () => canonical!.captureCheckpoint(transport.checkpointBytes(head)), writer);
            local.enqueueHistory(command.kind);
            render();
          } catch (error) { options.message(error instanceof Error ? error.message : String(error)); }
          return;
        }
        const binding = editor;
        binding.withoutRendering(() => {
          try {
            local.enqueue(command);
            binding.project(local.branch!.model, position);
            options.message("");
            typed = true;
            announce();
            clearTimeout(activityTimer);
            activityTimer = setTimeout(() => { typed = false; announce(); }, 1200);
          } catch (error) {
            if (local.branch) binding.project(local.branch.model);
            options.message(error instanceof Error ? error.message : String(error));
          }
        });
        queueMicrotask(render);
      }
      editHistory = redo => submit({ kind: redo ? "redo" : "undo" });

      function render() {
        if (closed) return;
        if (transport.head && AnchoredSlices.hasFormat(doc)) canonical ??= new AnchoredSlices(doc);
        if (status === "Synced" && !confirmed && !checking && !denied) {
          checking = true;
          void api.me().then(({ user }) => {
            if (closed) return;
            if (user.id !== options.account) {
              denied = true;
              trusted = false;
              sessionStorage.removeItem(trustedTab);
              stop();
              options.state({ ...initialAnchoredState, status: "Access ended" });
              return;
            }
            protect(() => sessionStorage.setItem(trustedTab, epoch));
            trusted = true;
            confirmed = true;
            if (metadata) options.metadata(metadata);
            render();
          }).catch(() => {
            if (!closed) options.message("The active account could not be verified. Reconnect to retry.");
          }).finally(() => { checking = false; });
        }
        if (!composing && !storageError && confirmed && canonical && transport.head && status === "Synced") {
          const head = transport.head;
          const writer = transport.registeredWriter();
          if (!editable) protect(() => local.freeze("Your write permission ended. Your draft is still available."));
          else protect(() => {
            if (local.settle() || local.archiveClosedGeneration(head.generation)) announce();
            if (!local.hasEdits && writer?.generation === head.generation) {
              local.start(head, () => canonical!.captureCheckpoint(transport.checkpointBytes(head)), writer);
            }
            const pending = local.pending();
            if (pending) transport.submitQueued(pending);
          });
        }
        const model = !confirmed || local.active?.items.length ? local.branch?.model : canonical ?? local.branch?.model;
        const show = trusted && status !== "Access ended";
        options.root.hidden = !show;
        const active = local.active;
        const writable = Boolean(show && active && !active.blocked && !storageError &&
          transport.canStage(active.base.generation) && (editable || !transport.head));
        if (model && show) {
          if (editor) { if (!composing) editor.project(model); }
          else {
            editor = bindSliceEditor(options.root, model, options.message, submit, {
              selection(value) { selection = value; announce(); },
              participants: () => people.values(),
            }, { upload: options.upload, changed: updateContent, composition(active) {
              composing = active;
              if (!active) queueMicrotask(render);
            } });
            options.editor(editor.editor);
            updateContent();
          }
          if ((!composing || !show) && editor.editor.isEditable !== writable) {
            editor.editor.setEditable(writable);
            editor.editor.view.dom.setAttribute("aria-readonly", String(!writable));
          }
        }
        const pendingCount = local.pendingCount;
        const history = writable ? historyEligibility() : undefined;
        options.state({
          status: local.hasRecovery && status !== "Access ended" ? "Recovery pending" :
            pendingCount && status === "Synced" ? "Saving" : status,
          canEdit: writable,
          role: transport.registeredRole(),
          canUndo: history?.undo ?? false,
          canRedo: history?.redo ?? false,
          connected: confirmed && (status === "Synced" || status === "Saving"),
          pending: pendingCount,
          nearCheckpointLimit: Boolean(transport.head && (transport.checkpointBytes(transport.head)?.length ?? 0) >= 0.9 * 1024 * 1024),
          recovery: local.hasRecovery,
          downloadable: trusted && (local.hasRecovery || local.hasEdits),
          canDiscard: trusted && local.hasRecovery && !local.pending(),
          head: transport.head,
          peers: confirmed ? [...people.values()].map((peer, clientId) => ({
            clientId, userId: peer.user.id ?? peer.id, avatar: peer.user.avatar,
            name: peer.user.name, color: peer.user.color, editing: peer.typing, away: peer.away, typing: peer.typing,
          })) : [],
        });
      }
      refresh = render;
      const done = new Promise<void>(resolve => { release = resolve; });
      online();
      render();
      void transport.connect();
      await done;
    });
  }
  // React can remount before the previous Web Lock callback has released the scope.
  const lifetime = (tabSessions.get(key) ?? Promise.resolve()).then(run).catch(error => {
    if (closed) return;
    options.message(error instanceof Error ? error.message : String(error));
    options.state({ ...initialAnchoredState, status: "Recovery pending" });
    stop();
  });
  tabSessions.set(key, lifetime);
  void lifetime.finally(() => { if (tabSessions.get(key) === lifetime) tabSessions.delete(key); });
  return {
    stop,
    setOffline(value: boolean) {
      forcedOffline = value;
      client?.setOffline(value || !navigator.onLine);
    },
    history(redo: boolean) { editHistory(redo); },
    setTyping(value: boolean) { typing(value); },
    exportDraft: () => trusted && !closed ? outbox?.export() : null,
    discardDraft() { if (trusted && !closed) { outbox?.clearRecovered(); options.message(""); refresh(); } },
  };
}
