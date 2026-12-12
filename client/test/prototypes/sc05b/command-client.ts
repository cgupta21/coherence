import * as Y from "yjs";
import type { OfflineCommand } from "../sc04d/offline-branch";

export type Fence = { format: string; generation: string; revision: number; digest: string };
export type HistoryEligibility = { undo: boolean; redo: boolean };
type WriterHistory = HistoryEligibility & { base: Fence; writerId: string };
export type EditorCommand = { kind: "steps"; steps: unknown[] } | { kind: "undo" | "redo" };
type Command = { kind: "intent"; steps: unknown[] } | { kind: "undo" | "redo" };
export type Pending = { id: string; base: Fence; command: Command | OfflineCommand; writerId?: string };
export type Status = "Connecting" | "Synced" | "Saving" | "Offline" | "Recovery pending" | "Access ended";
const binaryArray = Uint8Array as typeof Uint8Array & { fromBase64?(value: string): Uint8Array<ArrayBuffer> };
export const decodeCheckpoint = (value: string) =>
  binaryArray.fromBase64?.(value) ?? Uint8Array.from(atob(value), char => char.charCodeAt(0));
const same = (a: Fence, b: Fence) => a.generation === b.generation && a.revision === b.revision && a.digest === b.digest;
const signedDigest = async (bytes: Uint8Array) => Array.from(
  new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
  byte => byte.toString(16).padStart(2, "0"),
).join("");
const fence = ({ format, generation, revision, digest }: Fence): Fence => ({ format, generation, revision, digest });
class ReplyError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfterMs = 0) { super(message); }
}
const retryHint = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(30000, value)) : 0;

export class CommandClient {
  private socket?: WebSocket;
  private lastSeq = 0;
  private ready = false;
  private closing = false;
  private offline = false;
  private connecting = false;
  private sending = false;
  private reconnect?: ReturnType<typeof setTimeout>;
  private receiptTimeout?: ReturnType<typeof setTimeout>;
  private receiptRetries = 0;
  private firstSendAt?: number;
  private watchdogMs = 1600;
  private reconnectRetries = 0;
  private submissionDelay = 0;
  private submitAfter = 0;
  private connectAfter = 0;
  private probe?: ReturnType<typeof setInterval>;
  private lastVerifiedAt = 0;
  private verifier?: { doc: Y.Doc; head: Fence };
  private verifiedBytes?: Uint8Array;
  private writer?: { generation: string; id: string; actor: number };
  private registration?: { generation: string; work: Promise<string> };
  private registrationBlocked?: Fence;
  private history?: WriterHistory;
  private historyRead?: { base: Fence; writerId: string };
  private pending: Pending | null;
  private recovery = false;
  private role = "";
  private closingGeneration?: string;
  head?: Fence;

  constructor(private readonly doc: Y.Doc, private readonly options: {
    api: string;
    socket: string;
    clientId: string;
    storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
    draftKey: string;
    status(status: Status, editable: boolean): void;
    message?(value: string): void;
    presence?(frame: { type: string; [key: string]: unknown }): void;
    committed?(receipt: Fence & { id: string }): void;
    rejected?(id: string, message: string, code: string): void;
    metadata?(value: { title: string; tags: string[] }): void;
    historyChanged?(): void;
  }) {
    this.pending = JSON.parse(options.storage.getItem(options.draftKey) ?? "null");
  }

  private status(status: Status) {
    this.options.status(status, status === "Synced" && (this.role === "owner" || this.role === "editor"));
    if (status === "Synced") this.refreshHistory();
  }

  private async request<T>(route: string, payload?: object): Promise<T> {
    const response = await fetch(this.options.api + route, {
      credentials: "include",
      ...(payload ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) } : {}),
    });
    const data = await response.json();
    if (!response.ok) throw new ReplyError(response.status, data.code, data.error ?? "Authority unavailable",
      retryHint(data.retryAfterMs) || retryHint(Number(response.headers.get("Retry-After")) * 1000));
    return data;
  }

  async connect() {
    if (this.closing || this.offline || this.socket || this.connecting) return;
    this.connecting = true;
    this.status("Connecting");
    try {
      const { ticket } = await this.request<{ ticket: string }>("/ticket", {});
      if (this.closing || this.offline) return;
      const url = new URL(this.options.socket);
      url.searchParams.set("ticket", ticket);
      const socket = new WebSocket(url);
      this.socket = socket;
      this.registrationBlocked = undefined;
      if (this.options.historyChanged) {
        // Recover the writer for the current credential and client ID.
        this.writer = undefined;
        this.registration = undefined;
        this.invalidateHistory();
      }
      this.lastSeq = 0;
      let messages = Promise.resolve();
      let queued = 0;
      socket.onmessage = event => {
        if (++queued > 128) { socket.close(); return; }
        messages = messages.then(async () => {
          if (this.socket === socket) await this.receive(JSON.parse(String(event.data)), socket);
        }).catch(() => { if (this.socket === socket) this.synchronize(); }).finally(() => { queued--; });
      };
      socket.onopen = () => {
        if (this.socket !== socket) return;
        this.probe = setInterval(() => {
          if (performance.now() - this.lastVerifiedAt >= 5000) this.send({ type: "probe" });
        }, 5000);
      };
      socket.onclose = event => {
        if (this.socket !== socket) return;
        this.socket = undefined;
        this.ready = false;
        this.stopReceiptWatchdog();
        clearInterval(this.probe);
        this.options.presence?.({ type: "roster", members: [] });
        if (!this.closing) {
          this.options.message?.("Command socket closed (" + event.code + ")");
          this.retryConnection();
        }
      };
    } catch (error) {
      this.options.message?.(error instanceof Error ? error.message : "Command connection unavailable");
      if (error instanceof ReplyError && [401, 403, 404].includes(error.status)) {
        this.status("Access ended");
        return;
      }
      if (error instanceof ReplyError) this.connectAfter = performance.now() + error.retryAfterMs;
      this.retryConnection();
    } finally { this.connecting = false; }
  }

  private retryConnection() {
    if (this.closing || this.offline) return;
    clearTimeout(this.reconnect);
    this.status("Offline");
    const floor = Math.max(this.connectAfter - performance.now(), 250 * 2 ** Math.min(this.reconnectRetries++, 5));
    this.reconnect = setTimeout(() => { void this.connect(); }, floor + Math.random() * floor);
  }

  private send(frame: object) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    if (this.socket.bufferedAmount > 256 * 1024) { this.socket.close(); return false; }
    this.socket.send(JSON.stringify(frame));
    return true;
  }

  synchronize() {
    this.ready = false;
    this.invalidateHistory();
    this.status("Connecting");
    this.send({ type: "sync" });
  }

  private async receive(frame: { type: string; seq: number; [key: string]: unknown }, socket: WebSocket) {
    if (!Number.isSafeInteger(frame.seq) || frame.seq <= this.lastSeq) return;
    const gap = frame.seq > this.lastSeq + 1;
    this.lastSeq = frame.seq;
    if (gap && frame.type !== "checkpoint") { this.synchronize(); return; }
    if (frame.type === "checkpoint" || frame.type === "revision") {
      const next = fence(frame as unknown as Fence);
      if (this.head && next.generation === this.head.generation && next.revision < this.head.revision) return;
      if (frame.type === "revision" && (!this.ready || !this.head || next.generation !== this.head.generation ||
          next.revision !== this.head.revision + 1 || frame.previousDigest !== this.head.digest)) {
        this.synchronize();
        return;
      }
      const update = decodeCheckpoint(String(frame.update));
      const previous = this.head;
      const valid = await this.validUpdate(update, next, socket);
      if (this.socket !== socket || this.closing) return;
      if (!valid || this.head !== previous) { this.synchronize(); return; }
      if (frame.type === "checkpoint") this.role = String(frame.role);
      const successor = frame.nextBase as Fence | undefined;
      if (frame.type === "revision" && successor?.format === next.format &&
          successor.generation !== next.generation && successor.revision === 0 && successor.digest === next.digest) {
        this.closingGeneration = next.generation;
      }
      this.head = next;
      this.verifiedBytes = valid;
      this.ready = true;
      this.lastVerifiedAt = performance.now();
      Y.applyUpdate(this.doc, update);
      if (frame.type === "checkpoint" && frame.metadata) {
        this.options.metadata?.(frame.metadata as { title: string; tags: string[] });
      }
      this.editorStatus();
      if (frame.type === "checkpoint" && this.pending && !this.recovery) void this.flush();
      return;
    }
    if (frame.type === "watermark") {
      if (!this.head || !same(this.head, frame as unknown as Fence)) this.synchronize();
      else {
        this.lastVerifiedAt = performance.now();
        this.refreshHistory();
      }
      return;
    }
    if (frame.type === "presence" || frame.type === "roster") {
      if (this.ready && frame.generation === this.head?.generation) this.options.presence?.(frame);
      return;
    }
    if (frame.type === "receipt") {
      const receipt = frame.receipt as Fence & { id: string };
      if (!receipt || !this.pending || receipt.id !== this.pending.id) return;
      if (this.head?.generation === receipt.generation && this.head.revision === receipt.revision && this.head.digest !== receipt.digest) {
        this.synchronize();
        return;
      }
      if (!this.ready || this.head?.generation !== receipt.generation ||
          (this.head.revision < receipt.revision)) {
        // A duplicate from a sealed generation is already durable, even if
        // the active checkpoint covered a later generation.
        const successor = frame.nextBase as Fence | undefined;
        const coversSeal = successor && this.head && successor.revision === 0 && successor.digest === receipt.digest &&
          this.head.generation === successor.generation && (this.head.revision > 0 || same(this.head, successor));
        if ((frame.duplicate !== true && !coversSeal) || this.head?.generation === receipt.generation) {
          this.synchronize();
          return;
        }
      }
      this.accepted(receipt);
    } else if (frame.type === "rejected" && frame.id === this.pending?.id) this.reject(String(frame.message), String(frame.code));
    else if (frame.type === "retry" && this.pending && frame.id === this.pending.id) this.backpressure(retryHint(frame.retryAfterMs));
  }

  private async validUpdate(update: Uint8Array, next: Fence, socket?: WebSocket) {
    const head = this.head;
    const previous = socket ? this.verifier : undefined;
    if (socket) this.verifier = undefined;
    const reused = previous?.head === head ? previous?.doc : undefined;
    const staged = reused ?? new Y.Doc({ gc: false });
    if (previous && !reused) previous.doc.destroy();
    let keep = false;
    try {
      // Validate the union before showing it. The canonical document itself
      // never contains speculative local writes.
      if (!reused) Y.applyUpdate(staged, Y.encodeStateAsUpdate(this.doc));
      Y.applyUpdate(staged, update);
      const bytes = Y.encodeStateAsUpdate(staged);
      if (await signedDigest(bytes) !== next.digest || this.head !== head) return false;
      if (socket && this.socket === socket && !this.closing) {
        this.verifier = { doc: staged, head: next };
        keep = true;
      }
      return bytes;
    } finally { if (!keep) staged.destroy(); }
  }

  submit(edit: EditorCommand) {
    if (!this.head || this.pending || !this.ready || this.role === "viewer" || !this.canStage(this.head.generation)) return false;
    const command: Command = edit.kind === "steps" ? { kind: "intent", steps: edit.steps } : edit;
    this.pending = { id: crypto.randomUUID(), base: this.head, command,
      writerId: this.writer?.generation === this.head.generation ? this.writer.id : undefined };
    this.store();
    this.status("Saving");
    void this.flush();
    return true;
  }

  registeredWriter() { return this.writer; }
  registeredRole() {
    return this.role === "owner" || this.role === "editor" || this.role === "viewer" ? this.role : undefined;
  }

  historyEligibility(): HistoryEligibility | undefined {
    const { head, writer, history } = this;
    if (!head || !history || !this.canReadHistory() || !writer ||
        history.writerId !== writer.id || history.base.format !== head.format || !same(history.base, head)) return;
    return history;
  }

  private canReadHistory() {
    return this.ready && !this.offline && !this.closing && !this.pending && !this.recovery &&
      (this.role === "owner" || this.role === "editor") &&
      this.writer !== undefined && this.head?.generation === this.writer.generation &&
      this.canStage(this.writer.generation);
  }

  private invalidateHistory() {
    this.history = undefined;
    this.historyRead = undefined;
  }

  private refreshHistory() {
    const notify = this.options.historyChanged;
    const { head, writer } = this;
    if (!notify || !head || !writer || !this.canReadHistory() || this.historyRead || this.historyEligibility()) return;
    const read = { base: head, writerId: writer.id };
    this.historyRead = read;
    void this.request<WriterHistory>("/writers/" + encodeURIComponent(writer.id) + "/history").then(history => {
      if (this.historyRead === read && this.canReadHistory() && this.head && history.writerId === this.writer?.id &&
          history.base.format === this.head.format && same(history.base, this.head)) {
        this.history = history;
        notify();
      }
    }).catch(() => {
      // Keep history controls disabled until the next checkpoint or watermark.
    }).finally(() => {
      if (this.historyRead !== read) return;
      this.historyRead = undefined;
      if (this.head !== head || this.writer !== writer) this.refreshHistory();
    });
  }

  checkpointBytes(at: Fence) { return this.head === at ? this.verifiedBytes : undefined; }

  canStage(generation: string) {
    return this.closingGeneration !== generation && (!this.head || this.head.generation === generation);
  }

  submitQueued(pending: Pending) {
    if (!this.ready || this.pending || this.recovery || !pending.writerId ||
        (this.role !== "owner" && this.role !== "editor") || pending.command.kind === "intent") return false;
    this.pending = pending;
    this.status("Saving");
    void this.flush();
    return true;
  }

  private store() {
    if (this.pending) this.options.storage.setItem(this.options.draftKey, JSON.stringify(this.pending));
    else this.options.storage.removeItem(this.options.draftKey);
  }

  private editorStatus() {
    if (this.recovery) { this.status("Recovery pending"); return; }
    if (this.pending) { this.status("Saving"); return; }
    const head = this.head;
    if (!head || !this.ready) return;
    if (!this.canStage(head.generation)) { this.status("Connecting"); return; }
    if (this.role === "viewer" || this.writer?.generation === head.generation) {
      this.reconnectRetries = 0;
      this.status("Synced");
      return;
    }
    if (this.registrationBlocked && same(this.registrationBlocked, head)) { this.status("Recovery pending"); return; }
    this.status("Connecting");
    void this.prepareWriter(head).then(() => {
      if (this.ready && this.head?.generation === head.generation && this.writer?.generation === head.generation &&
          !this.pending && this.canStage(head.generation)) {
        this.reconnectRetries = 0;
        this.status("Synced");
      }
    }).catch(error => {
      if (!this.ready || this.head?.generation !== head.generation) return;
      if (error instanceof ReplyError && [401, 403, 404].includes(error.status)) this.status("Access ended");
      else if (error instanceof ReplyError && error.status === 413) {
        this.registrationBlocked = head;
        this.status("Recovery pending");
        this.options.message?.(error.message);
      } else if (error instanceof ReplyError && error.code === "stale-revision") this.synchronize();
      else {
        if (error instanceof ReplyError) this.connectAfter = performance.now() + error.retryAfterMs;
        this.socket?.close();
      }
    });
  }

  private prepareWriter(base: Fence): Promise<string> {
    if (this.writer?.generation === base.generation) return Promise.resolve(this.writer.id);
    if (this.registration?.generation === base.generation) return this.registration.work;
    const socket = this.socket;
    const work = (async () => {
      let current = base;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (current.generation !== base.generation) {
          throw new ReplyError(409, "generation-mismatch", "The draft generation has closed");
        }
        try {
          const { writerId, actor } = await this.request<{ writerId: string; actor: number }>("/writers", { clientId: this.options.clientId, base: fence(current) });
          if (this.socket === socket && !this.closing && this.head?.generation === base.generation) {
            this.writer = { id: writerId, actor, generation: base.generation };
          }
          return writerId;
        } catch (error) {
          if (!(error instanceof ReplyError) || error.code !== "stale-revision") throw error;
          current = await this.request<Fence>("");
        }
      }
      throw new ReplyError(409, "stale-revision", "Registration is waiting for the latest checkpoint");
    })();
    const registration = { generation: base.generation, work: work.finally(() => {
      if (this.registration === registration) this.registration = undefined;
    }) };
    this.registration = registration;
    return registration.work;
  }

  private async attach(pending: Pending) {
    if (pending.writerId) return;
    if (this.writer?.generation === pending.base.generation) {
      pending.writerId = this.writer.id;
      return;
    }
    pending.writerId = await this.prepareWriter(this.head?.generation === pending.base.generation ? this.head : pending.base);
  }

  private async flush(rest = false) {
    const pending = this.pending;
    if (!pending || this.closing || this.recovery || this.sending || (!rest && (!this.ready || this.receiptTimeout))) return;
    const wait = this.submitAfter - performance.now();
    if (wait > 0) {
      if (!this.receiptTimeout) this.receiptTimeout = setTimeout(() => {
        this.receiptTimeout = undefined;
        void this.flush(rest);
      }, Math.ceil(wait));
      return;
    }
    this.sending = true;
    try {
      await this.attach(pending);
      if (pending !== this.pending || this.closing) return;
      this.store();
      if (rest) {
        const result = await this.request<{ receipt: Fence & { id: string } }>("/commands", pending);
        if (pending !== this.pending || this.closing) return;
        const checkpoint = await this.request<Fence & { role: string; update: string; metadata?: { title: string; tags: string[] } }>("");
        const update = decodeCheckpoint(checkpoint.update);
        const previous = this.head;
        const verified = await this.validUpdate(update, checkpoint);
        if (!verified || this.head !== previous) throw new Error("The recovery checkpoint changed");
        if (pending !== this.pending || this.closing) return;
        this.head = fence(checkpoint);
        this.verifiedBytes = verified;
        this.role = checkpoint.role;
        Y.applyUpdate(this.doc, update);
        if (checkpoint.metadata) this.options.metadata?.(checkpoint.metadata);
        this.accepted(result.receipt);
        if (this.socket) this.synchronize();
        else this.status("Offline");
      } else if (this.send({ type: "command", request: pending })) {
        this.firstSendAt ??= performance.now();
        this.scheduleRetry();
      }
    } catch (error) {
      if (pending !== this.pending || this.closing) return;
      if (error instanceof ReplyError && error.status === 429) this.backpressure(error.retryAfterMs, rest);
      else if (error instanceof ReplyError && error.status < 500 && error.code !== "stale-revision") {
        this.reject(error.message, error.code);
      } else this.scheduleRetry(rest);
    } finally { this.sending = false; }
  }

  private backpressure(minimum: number, rest = false) {
    clearTimeout(this.receiptTimeout);
    this.receiptTimeout = undefined;
    this.submissionDelay = Math.min(12000, Math.max(500, this.submissionDelay * 2));
    const floor = Math.max(minimum, this.submissionDelay);
    this.submitAfter = performance.now() + floor + Math.random() * floor / 2;
    this.receiptTimeout = setTimeout(() => {
      this.receiptTimeout = undefined;
      void this.flush(rest);
    }, Math.ceil(this.submitAfter - performance.now()));
  }

  private scheduleRetry(rest = false) {
    if (this.receiptTimeout) return;
    const floor = Math.min(12800, this.watchdogMs * 2 ** Math.min(this.receiptRetries, 3));
    const wait = floor + Math.random() * Math.min(500, floor / 10);
    this.receiptTimeout = setTimeout(() => {
      this.receiptTimeout = undefined;
      this.receiptRetries++;
      void this.flush(rest);
    }, wait);
  }

  private stopReceiptWatchdog() {
    clearTimeout(this.receiptTimeout);
    this.receiptTimeout = undefined;
    this.receiptRetries = 0;
    this.firstSendAt = undefined;
  }

  private accepted(receipt: Fence & { id: string }) {
    // Measure from the first send on this connection through the verified
    // durable receipt. A slow room then gets longer before the next retry.
    if (this.firstSendAt !== undefined) {
      const elapsed = performance.now() - this.firstSendAt;
      this.watchdogMs = Math.min(12800, Math.max(1600, this.watchdogMs * 0.875, elapsed * 1.5 + 150));
    }
    this.stopReceiptWatchdog();
    this.submissionDelay = this.submissionDelay > 125 ? this.submissionDelay / 2 : 0;
    this.submitAfter = performance.now() + this.submissionDelay;
    this.pending = null;
    this.store();
    this.editorStatus();
    this.options.committed?.(receipt);
  }

  private reject(message: string, code: string) {
    this.stopReceiptWatchdog();
    if (code === "history-empty") this.invalidateHistory();
    if (this.pending && this.options.rejected) {
      const { id } = this.pending;
      this.pending = null;
      this.store();
      this.options.rejected(id, message, code);
      this.editorStatus();
      return;
    }
    this.recovery = true;
    this.status("Recovery pending");
    this.options.message?.(message);
  }

  recoverOverRest() { return this.flush(true); }
  recoveryDraft() { return this.recovery && this.pending ? structuredClone(this.pending) : null; }

  archiveRecovery(bufferedText: string) {
    const draft = this.recoveryDraft();
    if (!draft) return false;
    this.options.storage.setItem(this.options.draftKey + ":archive:" + draft.id, JSON.stringify({ draft, bufferedText }));
    this.pending = null;
    this.recovery = false;
    this.store();
    this.options.message?.("");
    if (this.ready) this.synchronize();
    else this.status("Offline");
    return true;
  }

  awareness(value: unknown) {
    if (this.ready && this.head) this.send({ type: "awareness", generation: this.head.generation, value });
  }

  setOffline(value: boolean) {
    if (this.offline === value || this.closing) return;
    this.offline = value;
    if (!value) { this.retryConnection(); return; }
    const socket = this.socket;
    this.socket = undefined;
    this.ready = false;
    this.invalidateHistory();
    socket?.close();
    clearTimeout(this.reconnect);
    this.stopReceiptWatchdog();
    clearInterval(this.probe);
    this.options.presence?.({ type: "roster", members: [] });
    this.status("Offline");
  }
  close() {
    this.closing = true;
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
    clearTimeout(this.reconnect);
    this.stopReceiptWatchdog();
    clearInterval(this.probe);
    this.verifier?.doc.destroy();
    this.verifier = undefined;
    this.verifiedBytes = undefined;
  }
}
