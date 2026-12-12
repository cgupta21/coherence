import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { CODE_FORMAT_CLOSE } from "../../../../server/src/codeWorkspace";
import { LEGACY_MIGRATED_CLOSE } from "../../../../server/src/documentFormat";
import { MAX_SYNC_FRAME_BYTES, MAX_SYNC_PAYLOAD_BYTES } from "../../../../server/src/syncLimits";

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const MSG_CHAT = 2;
const MSG_ACK = 3;
const MSG_HEARTBEAT = 4;
const MSG_ROLE = 5;

export interface ChatMessage {
  id: string;
  docId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: number;
  editedAt?: number;
  deletedAt?: number;
  mentions?: string[];
}

export interface ChatBroadcastEvent {
  type: "message" | "edit" | "delete";
  message?: ChatMessage;
  messageId?: string;
  docId?: string;
  deletedAt?: number;
}

/**
 * offline    – no connection (browser offline, forced offline, or server unreachable)
 * connecting – trying to reach the server
 * syncing    – socket open, exchanging missing CRDT updates
 * synced     – local and server state are identical
 * blocked    – this code draft requires a compatible server or manual recovery
 * oversized  – synchronization exceeded the frame limit; export/reduce and retry explicitly
 */
export type SyncStatus = "offline" | "connecting" | "syncing" | "synced" | "blocked" | "auth-required" | "oversized" | "legacy-recovery";
export class IncompatibleCodeWorkspace extends Error {}
export class LegacyDraftRequiresRecovery extends Error {}
export class AuthenticationRequired extends Error {}
export class CollaborationAccessDenied extends Error {}

export interface SyncSnapshot {
  readonly role?: "owner" | "editor" | "viewer";
  readonly status: SyncStatus;
  readonly pendingLocal: boolean;
  readonly awarenessStates: ReadonlyArray<readonly [number, Record<string, unknown>]>;
}

interface Options {
  /**
   * Full ws:// URL including the doc id (called on every (re)connect).
   * Supports returning a Promise for ticket-authenticated connections.
   */
  getUrl: () => string | Promise<string>;
  /** Optional socket factory (Node scripts/tests can add an Authorization header). Defaults to `new WebSocket(url)`. */
  createSocket?: (url: string) => WebSocket;
  /** Called when the server keeps refusing us — caller should verify auth / access. */
  onAccessProblem?: () => void;
  onAuthenticationRequired?: () => void;
  /** Override heartbeat timing for deterministic transport tests. */
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
}

export class SyncProvider {
  readonly awareness: awarenessProtocol.Awareness;
  status: SyncStatus = "offline";
  /** True when local edits exist that the server has not been reconciled with yet. */
  pendingLocal = false;
  private role?: "owner" | "editor" | "viewer";
  private ws: WebSocket | null = null;
  private opening = false;
  private generation = 0;
  private wantConnection = false;
  private forcedOffline = false;
  private blocked = false;
  private legacyRecovery = false;
  private sizeBlocked = false;
  private authenticationRequired = false;
  private retry = 0;
  private failedBeforeOpen = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  private chatListeners = new Set<(event: ChatBroadcastEvent) => void>();
  private beforeRemote = new Set<() => void>();
  private remoteHolds = 0;
  private deferredRemote: Array<() => void> = [];
  private deferredBytes = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private awarenessTimer: ReturnType<typeof setTimeout> | null = null;
  private presenceSignature = "";
  private lastReceived = 0;
  private destroyed = false;
  private lastLocalState: Record<string, unknown> | null = null;
  private revision = 0;
  private ackSequence = 0;
  private awaitingAck: { sequence: number; revision: number } | null = null;
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private receivedState = false;
  private sentState = false;
  private snapshot: SyncSnapshot;

  constructor(readonly doc: Y.Doc, private opts: Options) {
    this.awareness = new awarenessProtocol.Awareness(doc);
    this.snapshot = this.readSnapshot();

    doc.on("update", this.onDocUpdate);
    this.awareness.on("update", this.onAwarenessUpdate);

    if (typeof window !== "undefined") {
      window.addEventListener("online", this.onBrowserOnline);
      window.addEventListener("offline", this.onBrowserOffline);
      window.addEventListener("beforeunload", this.onBrowserUnload);
      window.addEventListener("pagehide", this.onBrowserUnload);
      window.addEventListener("pageshow", this.onBrowserOnline);
    }
  }

  // ---- public API ----
  /** Stable between notifications; immutable input for React and React Compiler. */
  getSnapshot = (): SyncSnapshot => this.snapshot;

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  onChat(fn: (event: ChatBroadcastEvent) => void) {
    this.chatListeners.add(fn);
    return () => {
      this.chatListeners.delete(fn);
    };
  }

  onBeforeRemoteUpdate(fn: () => void) {
    this.beforeRemote.add(fn);
    return () => { this.beforeRemote.delete(fn); };
  }


  /** Keep remote document rendering out of an active native IME composition. */
  holdRemoteUpdates() {
    this.remoteHolds++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.remoteHolds--;
      while (!this.remoteHolds && this.deferredRemote.length) this.deferredRemote.shift()!();
      this.refreshStatus();
    };
  }

  connect() {
    this.wantConnection = true;
    this.open();
  }

  /** Caller must first validate a newly authenticated session with the server. */
  resumeAfterAuthentication() {
    if (!this.authenticationRequired) return;
    this.authenticationRequired = false;
    this.connect();
  }

  /** Explicit retry after reducing/exporting a large local draft. Never discards it. */
  retryAfterSizeReduction(): boolean {
    if (!this.sizeBlocked || Y.encodeStateAsUpdate(this.doc).byteLength > MAX_SYNC_PAYLOAD_BYTES) return false;
    this.sizeBlocked = false;
    this.connect();
    return true;
  }

  disconnect() {
    this.wantConnection = false;
    this.closeSocket();
    this.refreshStatus();
  }

  setForcedOffline(value: boolean) {
    if (this.forcedOffline === value) return;
    this.forcedOffline = value;
    if (value) this.closeSocket();
    else this.open(true);
    this.refreshStatus();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.wantConnection = false;
    this.doc.off("update", this.onDocUpdate);
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.onBrowserOnline);
      window.removeEventListener("offline", this.onBrowserOffline);
      window.removeEventListener("beforeunload", this.onBrowserUnload);
      window.removeEventListener("pagehide", this.onBrowserUnload);
      window.removeEventListener("pageshow", this.onBrowserOnline);
    }
    this.closeSocket();
    this.awareness.off("update", this.onAwarenessUpdate);
    this.awareness.destroy();
    this.lastLocalState = null;
    this.snapshot = this.readSnapshot();
    this.listeners.clear();
    this.chatListeners.clear();
    this.beforeRemote.clear();
  }

  // ---- internals ----
  private get browserOnline() {
    return typeof navigator === "undefined" ? true : navigator.onLine !== false;
  }

  /** Bumped on every change so React can subscribe with useSyncExternalStore. */
  version = 0;

  private readSnapshot(): SyncSnapshot {
    return {
      status: this.status,
      pendingLocal: this.pendingLocal,
      role: this.role,
      awarenessStates: Array.from(this.awareness.getStates().entries()),
    };
  }

  private emit() {
    this.version++;
    this.snapshot = this.readSnapshot();
    this.listeners.forEach((l) => l());
  }

  private setStatus(s: SyncStatus) {
    if (this.status !== s) {
      this.status = s;
      this.emit();
    }
  }

  private refreshStatus() {
    if (this.legacyRecovery) return this.setStatus("legacy-recovery");
    if (this.blocked) return this.setStatus("blocked");
    if (this.authenticationRequired) return this.setStatus("auth-required");
    if (this.sizeBlocked) return this.setStatus("oversized");
    if (this.forcedOffline || !this.browserOnline) return this.setStatus("offline");
    if (!this.ws) return this.setStatus(this.wantConnection ? "connecting" : "offline");
    if (this.ws.readyState === WebSocket.OPEN) {
      return this.setStatus(this.synced && !this.deferredRemote.length ? "synced" : "syncing");
    }
    return this.setStatus("connecting");
  }

  private synced = false;

  private send(msg: Uint8Array) {
    if (msg.byteLength > MAX_SYNC_FRAME_BYTES) { this.blockOversized(); return; }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        // Y.Doc retains edits; reconnect and exchange state rather than grow an
        // unbounded browser transport queue on a slow or broken network.
        if (this.ws.bufferedAmount > 16 * 1024 * 1024) { this.reconnect(); return; }
        this.ws.send(msg);
      } catch {
        this.reconnect();
      }
    }
  }

  private reconnect() {
    this.closeSocket();
    this.retry++;
    this.open();
  }

  private armWatchdog() {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => this.reconnect(), 15_000);
  }

  /** A server persistence acknowledgement, ordered after our updates on this socket. */
  private requestAck() {
    if (!this.receivedState || !this.sentState || this.awaitingAck || this.ackTimer || !this.ws) return;
    this.ackTimer = setTimeout(() => {
      this.ackTimer = null;
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const sequence = ++this.ackSequence;
      this.awaitingAck = { sequence, revision: this.revision };
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_ACK);
      encoding.writeVarUint(enc, sequence);
      this.send(encoding.toUint8Array(enc));
      this.armWatchdog();
    }, 150);
  }

  private async open(immediate = false) {
    if (this.destroyed || this.blocked || this.legacyRecovery || this.sizeBlocked || this.authenticationRequired || !this.wantConnection || this.forcedOffline || !this.browserOnline) {
      this.refreshStatus();
      return;
    }
    if (this.ws || this.opening) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!immediate && this.retry > 0) {
      const delay = Math.min(10_000, 500 * 2 ** (this.retry - 1));
      this.timer = setTimeout(() => {
        this.timer = null;
        this.open(true);
      }, delay);
      this.refreshStatus();
      return;
    }

    this.opening = true;
    const generation = ++this.generation;
    this.refreshStatus();
    this.armWatchdog();
    let url: string;
    try {
      url = await this.opts.getUrl();
    } catch (error) {
      if (generation !== this.generation) return;
      if (error instanceof AuthenticationRequired) {
        this.requireAuthentication();
        return;
      }
      if (error instanceof CollaborationAccessDenied) {
        this.wantConnection = false;
        this.closeSocket();
        this.refreshStatus();
        this.opts.onAccessProblem?.();
        return;
      }
      if (error instanceof IncompatibleCodeWorkspace) {
        this.blockCodeSync();
        return;
      }
      if (error instanceof LegacyDraftRequiresRecovery) {
        this.preserveLegacyDraft();
        return;
      }
      this.opening = false;
      this.retry++;
      this.open();
      return;
    }

    if (generation !== this.generation) return;
    if (this.destroyed || !this.wantConnection || this.forcedOffline || !this.browserOnline) {
      this.opening = false;
      this.refreshStatus();
      return;
    }

    let ws: WebSocket;
    try {
      ws = this.opts.createSocket ? this.opts.createSocket(url) : new WebSocket(url);
    } catch {
      this.opening = false;
      this.retry++;
      this.open();
      return;
    }
    this.opening = false;
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    this.synced = false;
    let opened = false;
    this.refreshStatus();

    ws.onopen = () => {
      if (this.ws !== ws) return;
      opened = true;
      this.lastReceived = Date.now();
      this.heartbeat = setInterval(() => {
        if (this.ws !== ws) return;
        if (Date.now() - this.lastReceived > (this.opts.heartbeatTimeoutMs ?? 45_000)) { this.reconnect(); return; }
        const ping = encoding.createEncoder();
        encoding.writeVarUint(ping, MSG_HEARTBEAT);
        this.send(encoding.toUint8Array(ping));
      }, this.opts.heartbeatIntervalMs ?? 15_000);
      this.retry = 0;
      this.failedBeforeOpen = 0;
      this.refreshStatus();
      // 1) ask the server what we are missing
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.writeSyncStep1(enc, this.doc);
      this.send(encoding.toUint8Array(enc));
      // 2) announce presence (bump local clock on open/reconnect so peers apply the update)
      const local = this.awareness.getLocalState() ?? this.lastLocalState;
      if (local !== null) {
        this.lastLocalState = local;
        this.awareness.setLocalState(local);
      }
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.lastReceived = Date.now();
      try {
        const decoder = decoding.createDecoder(new Uint8Array(ev.data as ArrayBuffer));
        const type = decoding.readVarUint(decoder);
        if (type === MSG_SYNC) {
          if (decoding.peekVarUint(decoder) !== syncProtocol.messageYjsSyncStep1) {
            if (this.remoteHolds) {
              const size = ev.data.byteLength;
              if (this.deferredRemote.length >= 4096 || this.deferredBytes + size > 32 * 1024 * 1024) { this.reconnect(); return; }
              this.deferredBytes += size;
              this.deferredRemote.push(() => {
                this.deferredBytes -= size;
                if (this.ws === ws) ws.onmessage?.(ev);
              });
              this.refreshStatus();
              return;
            }
            this.beforeRemote.forEach((flush) => flush());
          }
          const reply = encoding.createEncoder();
          encoding.writeVarUint(reply, MSG_SYNC);
          const syncType = syncProtocol.readSyncMessage(decoder, reply, this.doc, this);
          if (encoding.length(reply) > 1) this.send(encoding.toUint8Array(reply));
          if (syncType === syncProtocol.messageYjsSyncStep1) {
            this.sentState = true;
            this.requestAck();
          }
          if (syncType === syncProtocol.messageYjsSyncStep2 && !this.receivedState) {
            this.receivedState = true;
            this.requestAck();
          }
        } else if (type === MSG_ACK) {
          const sequence = decoding.readVarUint(decoder);
          const accepted = !decoding.hasContent(decoder) || decoding.readVarUint(decoder) === 1;
          if (sequence !== this.awaitingAck?.sequence) return;
          const revision = this.awaitingAck.revision;
          this.awaitingAck = null;
          if (this.watchdog) clearTimeout(this.watchdog);
          this.watchdog = null;
          if (!accepted) {
            this.pendingLocal = true;
            this.synced = false;
            this.refreshStatus();
            this.emit();
            this.opts.onAccessProblem?.();
            return;
          }
          if (revision === this.revision) {
            this.synced = true;
            this.pendingLocal = false;
            this.refreshStatus();
            this.emit();
          } else this.requestAck();
        } else if (type === MSG_ROLE) {
          const role = decoding.readVarString(decoder);
          if (role !== "owner" && role !== "editor" && role !== "viewer") throw new Error("Invalid document role");
          this.role = role;
          this.emit();
        } else if (type === MSG_AWARENESS) {
          awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), this);
        } else if (type === MSG_CHAT) {
          try {
            const raw = decoding.readVarString(decoder);
            const ev = JSON.parse(raw) as ChatBroadcastEvent;
            this.chatListeners.forEach((fn) => fn(ev));
          } catch {
            /* ignore malformed chat message */
          }
        }
      } catch {
        // A broken frame must not leave an apparently healthy but stalled connection.
        this.reconnect();
      }
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      if (ev.code === 4401) {
        this.requireAuthentication();
        return;
      }
      if (ev.code === CODE_FORMAT_CLOSE) {
        this.blockCodeSync();
        return;
      }
      if (ev.code === LEGACY_MIGRATED_CLOSE) { this.preserveLegacyDraft(); return; }
      if (ev.code === 1009) { this.blockOversized(); return; }
      this.closeSocket();
      if (ev.code === 4401 || ev.code === 4403) {
        this.wantConnection = false;
        this.opts.onAccessProblem?.();
      } else if (!opened) {
        this.failedBeforeOpen++;
        if (this.failedBeforeOpen === 2) this.opts.onAccessProblem?.();
      }
      this.retry++;
      this.refreshStatus();
      this.open();
    };

    ws.onerror = () => {
      /* onclose follows and handles the retry */
    };
  }

  private blockCodeSync() {
    this.blocked = true;
    this.synced = false;
    this.pendingLocal = true;
    this.closeSocket();
    this.refreshStatus();
  }

  private preserveLegacyDraft() {
    this.legacyRecovery = true;
    this.synced = false;
    this.pendingLocal = true;
    this.closeSocket();
    this.refreshStatus();
  }

  private requireAuthentication() {
    this.authenticationRequired = true;
    this.wantConnection = false;
    this.closeSocket();
    this.refreshStatus();
    this.opts.onAuthenticationRequired?.();
  }

  private blockOversized() {
    this.sizeBlocked = true;
    this.pendingLocal = true;
    this.wantConnection = false;
    this.closeSocket();
    this.refreshStatus();
  }

  private closeSocket() {
    // Reconnects exchange the full CRDT state; never replay frames from an old socket.
    this.deferredRemote = [];
    this.deferredBytes = 0;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    if (this.awarenessTimer) clearTimeout(this.awarenessTimer);
    this.awarenessTimer = null;
    this.generation++;
    this.opening = false;
    if (this.ackTimer) clearTimeout(this.ackTimer);
    if (this.watchdog) clearTimeout(this.watchdog);
    this.ackTimer = this.watchdog = null;
    this.awaitingAck = null;
    this.receivedState = false;
    this.sentState = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const ws = this.ws;
    if (ws) {
      this.ws = null;
      ws.onclose = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.close();
    }
    awarenessProtocol.removeAwarenessStates(this.awareness,
      [...this.awareness.getStates().keys()].filter((id) => id !== this.doc.clientID), this);
    this.synced = false;
  }

  private onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this) return; // came from the server
    this.revision++;
    this.pendingLocal = true;
    this.synced = false;
    this.refreshStatus();
    this.emit();
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeUpdate(enc, update);
    this.send(encoding.toUint8Array(enc));
    this.requestAck();
  };

  private onAwarenessUpdate = (
    _changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown
  ) => {
    if (origin !== "local") {
      this.emit(); // remote presence changed
      return;
    }
    const local = this.awareness.getLocalState();
    if (local !== null) {
      this.lastLocalState = local;
    }
    const announce = () => {
      this.awarenessTimer = null;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_AWARENESS);
      encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
      this.send(encoding.toUint8Array(enc));
    };
    const presence = { ...local };
    delete presence.cursor;
    delete presence.selection;
    // Sheet/slide/file selections can change in several successive field writes.
    // Coalesce their final state as well as relative cursor movement, staying below
    // the server's ephemeral budget without delaying durable edits or Away/typing.
    for (const key of ["file", "slide", "selected", "sheetActive", "sheetRange", "sheetEditing"]) delete presence[key];
    if (typeof presence.editing === "string") delete presence.editing;
    const signature = JSON.stringify(presence);
    if (local === null || signature !== this.presenceSignature) {
      if (this.awarenessTimer) clearTimeout(this.awarenessTimer);
      this.presenceSignature = signature;
      announce(); // status changes and disconnects are immediate
    } else if (!this.awarenessTimer) {
      this.awarenessTimer = setTimeout(announce, 50); // coalesce pointer/selection and typing bursts
    }
    this.emit();
  };

  private onBrowserOnline = () => {
    this.retry = 0;
    this.open(true);
    this.refreshStatus();
  };

  private onBrowserOffline = () => {
    this.closeSocket();
    this.refreshStatus();
  };

  private onBrowserUnload = () => {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], "local");
      this.closeSocket();
    }
  };
}
