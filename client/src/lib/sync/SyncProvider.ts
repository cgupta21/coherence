import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const MSG_CHAT = 2;

export interface ChatMessage {
  id: string;
  docId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: number;
  editedAt?: number;
  deletedAt?: number;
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
 */
export type SyncStatus = "offline" | "connecting" | "syncing" | "synced";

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
}

export class SyncProvider {
  readonly awareness: awarenessProtocol.Awareness;
  status: SyncStatus = "offline";
  /** True when local edits exist that the server has not been reconciled with yet. */
  pendingLocal = false;
  private ws: WebSocket | null = null;
  private opening = false;
  private wantConnection = false;
  private forcedOffline = false;
  private retry = 0;
  private failedBeforeOpen = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  private chatListeners = new Set<(event: ChatBroadcastEvent) => void>();
  private destroyed = false;
  private lastLocalState: Record<string, unknown> | null = null;

  constructor(readonly doc: Y.Doc, private opts: Options) {
    this.awareness = new awarenessProtocol.Awareness(doc);

    doc.on("update", this.onDocUpdate);
    this.awareness.on("update", this.onAwarenessUpdate);

    if (typeof window !== "undefined") {
      window.addEventListener("online", this.onBrowserOnline);
      window.addEventListener("offline", this.onBrowserOffline);
      window.addEventListener("beforeunload", this.onBrowserUnload);
      window.addEventListener("pagehide", this.onBrowserUnload);
    }
  }

  // ---- public API ----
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

  connect() {
    this.wantConnection = true;
    this.open();
  }

  setForcedOffline(value: boolean) {
    if (this.forcedOffline === value) return;
    this.forcedOffline = value;
    if (value) this.closeSocket();
    else this.open(true);
    this.refreshStatus();
  }

  destroy() {
    this.destroyed = true;
    this.wantConnection = false;
    this.doc.off("update", this.onDocUpdate);
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.onBrowserOnline);
      window.removeEventListener("offline", this.onBrowserOffline);
      window.removeEventListener("beforeunload", this.onBrowserUnload);
      window.removeEventListener("pagehide", this.onBrowserUnload);
    }
    this.closeSocket();
    this.awareness.off("update", this.onAwarenessUpdate);
    this.awareness.destroy();
    this.listeners.clear();
    this.chatListeners.clear();
  }

  // ---- internals ----
  private get browserOnline() {
    return typeof navigator === "undefined" ? true : navigator.onLine !== false;
  }

  /** Bumped on every change so React can subscribe with useSyncExternalStore. */
  version = 0;

  private emit() {
    this.version++;
    this.listeners.forEach((l) => l());
  }

  private setStatus(s: SyncStatus) {
    if (this.status !== s) {
      this.status = s;
      this.emit();
    }
  }

  private refreshStatus() {
    if (this.forcedOffline || !this.browserOnline) return this.setStatus("offline");
    if (!this.ws) return this.setStatus(this.wantConnection ? "connecting" : "offline");
    if (this.ws.readyState === WebSocket.OPEN) {
      return this.setStatus(this.synced ? "synced" : "syncing");
    }
    return this.setStatus("connecting");
  }

  private synced = false;

  private send(msg: Uint8Array) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(msg);
  }

  private async open(immediate = false) {
    if (this.destroyed || !this.wantConnection || this.forcedOffline || !this.browserOnline) {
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
    let url: string;
    try {
      url = await this.opts.getUrl();
    } catch {
      this.opening = false;
      this.retry++;
      this.open();
      return;
    }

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
      opened = true;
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
      const decoder = decoding.createDecoder(new Uint8Array(ev.data as ArrayBuffer));
      const type = decoding.readVarUint(decoder);
      if (type === MSG_SYNC) {
        const reply = encoding.createEncoder();
        encoding.writeVarUint(reply, MSG_SYNC);
        const syncType = syncProtocol.readSyncMessage(decoder, reply, this.doc, this);
        if (encoding.length(reply) > 1) this.send(encoding.toUint8Array(reply));
        if (syncType === syncProtocol.messageYjsSyncStep2 && !this.synced) {
          // We now have everything the server had; our own diff was sent in reply to its step 1.
          this.synced = true;
          this.pendingLocal = false;
          this.refreshStatus();
        }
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
    };

    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.synced = false;
      if (!opened) {
        this.failedBeforeOpen++;
        if (this.failedBeforeOpen === 2 || ev.code === 4403) this.opts.onAccessProblem?.();
      }
      this.retry++;
      this.refreshStatus();
      this.open();
    };

    ws.onerror = () => {
      /* onclose follows and handles the retry */
    };
  }

  private closeSocket() {
    this.opening = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const ws = this.ws;
    if (ws) {
      this.ws = null;
      ws.onclose = null;
      ws.onmessage = null;
      ws.onerror = null;
      if (ws.readyState === WebSocket.OPEN) {
        const local = this.awareness.getLocalState();
        if (local !== null) this.lastLocalState = local;
        try {
          awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], "local");
        } catch {
          /* ignore */
        }
      }
      ws.close();
    }
    this.synced = false;
  }

  private onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this) return; // came from the server
    if (!(this.ws && this.ws.readyState === WebSocket.OPEN && this.synced)) {
      this.pendingLocal = true;
      this.emit();
    }
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeUpdate(enc, update);
    this.send(encoding.toUint8Array(enc));
  };

  private onAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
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
    const changed = added.concat(updated, removed);
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_AWARENESS);
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
    this.send(encoding.toUint8Array(enc));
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
