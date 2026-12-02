import { testFetch as fetch } from "./process-helper";
import { assertPortAvailable, stopChild, waitForHealth } from "./process-helper";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";

const PORT = 4595;
const BASE = `http://localhost:${PORT}`;
const WS = `ws://localhost:${PORT}`;
let proc: ReturnType<typeof Bun.spawn>;

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;

interface UserAccount {
  id: string;
  name: string;
  email: string;
  token: string;
}

class CollaboratorClient {
  doc = new Y.Doc();
  awareness: awarenessProtocol.Awareness;
  ws: WebSocket | null = null;
  synced = false;

  constructor(public user: UserAccount, public docId: string) {
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.awareness.setLocalStateField("user", {
      id: user.id,
      name: user.name,
      color: "#" + user.id.slice(0, 6),
    });

    this.awareness.on(
      "update",
      ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (origin !== "local") return;
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        const changed = added.concat(updated, removed);
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_AWARENESS);
        encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
        this.ws.send(encoding.toUint8Array(enc));
      }
    });
  }

  connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.synced = false;
      const ws = new WebSocket(`${WS}/ws?doc=${this.docId}`, {
        headers: { Authorization: `Bearer ${this.user.token}` },
      } as any);
      ws.binaryType = "arraybuffer";
      this.ws = ws;

      const timeout = setTimeout(() => reject(new Error(`Connect timeout for ${this.user.name}`)), 5000);

      ws.onerror = (e) => {
        clearTimeout(timeout);
        reject(new Error(`WebSocket error for ${this.user.name}`));
      };

      ws.onopen = () => {
        // 1. Sync step 1
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_SYNC);
        syncProtocol.writeSyncStep1(enc, this.doc);
        ws.send(encoding.toUint8Array(enc));

        // 2. Announce presence (bump clock on connect/reconnect)
        const local = this.awareness.getLocalState();
        if (local !== null) {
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
          if (encoding.length(reply) > 1) ws.send(encoding.toUint8Array(reply));
          if (syncType === syncProtocol.messageYjsSyncStep2 && !this.synced) {
            this.synced = true;
            clearTimeout(timeout);
            resolve();
          }
        } else if (type === MSG_AWARENESS) {
          awarenessProtocol.applyAwarenessUpdate(
            this.awareness,
            decoding.readVarUint8Array(decoder),
            this
          );
        }
      };
    });
  }

  disconnect() {
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.close();
    }
    this.synced = false;
  }

  /** Return set of unique userIds currently active in this client's view (including self) */
  getActiveUserIds(): Set<string> {
    const userIds = new Set<string>();
    // Self is online if connected
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      userIds.add(this.user.id);
    }
    this.awareness.getStates().forEach((state, clientID) => {
      const u = (state as { user?: { id: string } }).user;
      if (u?.id) userIds.add(u.id);
    });
    return userIds;
  }

  getActiveCount(): number {
    return this.getActiveUserIds().size;
  }

  isUserOnline(userId: string): boolean {
    return this.getActiveUserIds().has(userId);
  }
}

const until = async (fn: () => boolean, timeoutMs = 5000, desc = "condition"): Promise<void> => {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for ${desc} after ${timeoutMs}ms`);
    }
    await Bun.sleep(50);
  }
};

describe("Multi-user presence (10 collaborators)", () => {
  const users: UserAccount[] = [];
  let docId: string;
  const clients: CollaboratorClient[] = [];

  beforeAll(async () => {
    await assertPortAvailable(PORT);
    proc = Bun.spawn(["bun", "src/index.ts"], {
      cwd: import.meta.dir + "/..",
      env: {
        ...process.env,
        NODE_ENV: "test",
        DATABASE_URL: "",
        PGLITE_DATA_DIR: "memory://",
        PORT: String(PORT),
        JWT_SECRET: "test-secret",
        MAX_MEDIA_MB: "1",
        CLIENT_ORIGIN: "http://localhost:3000",
        AUTH_RATE_LIMIT_MAX: "1000",
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    await waitForHealth(proc, PORT);

    // 1. Register 10 distinct users
    for (let i = 0; i < 10; i++) {
      const name = `CollabUser${i}`;
      const email = `collab${i}@presence.test`;
      const res = await fetch(`${BASE}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, password: "Password123!" }),
      });
      const data = (await res.json()) as any;
      const cookie = res.headers.getSetCookie().find((h) => h.startsWith("coherence_token="));
      const token = cookie!.split(";")[0].slice("coherence_token=".length);
      users.push({ id: data.user.id, name, email, token });
    }

    // 2. User 0 creates document
    const docRes = await fetch(`${BASE}/api/docs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${users[0].token}`,
      },
      body: JSON.stringify({ title: "Multi-User Presence Document", category: "note" }),
    });
    const docData = (await docRes.json()) as any;
    docId = docData.doc.id;

    // 3. User 0 invites Users 1..9 as collaborators
    for (let i = 1; i < 10; i++) {
      const inviteRes = await fetch(`${BASE}/api/docs/${docId}/collaborators`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${users[0].token}`,
        },
        body: JSON.stringify({ email: users[i].email, role: "editor" }),
      });
      expect(inviteRes.status).toBe(200);
    }
  }, 30_000);

  afterAll(async () => {
    for (const c of clients) c.disconnect();
    await stopChild(proc);
  });

  test("10 users connect simultaneously and see all 10 users Online with active count 10", async () => {
    for (let i = 0; i < 10; i++) {
      clients.push(new CollaboratorClient(users[i], docId));
    }

    // Connect all 10 simultaneously
    await Promise.all(clients.map((c) => c.connect()));

    // Wait until every client sees all 10 active users
    await until(
      () => clients.every((c) => c.getActiveCount() === 10),
      10_000,
      "all 10 clients to see active count 10"
    );

    // Verify each user sees their own status and every other collaborator as Online
    for (let i = 0; i < 10; i++) {
      const c = clients[i];
      expect(c.getActiveCount()).toBe(10);
      for (const u of users) {
        expect(c.isUserOnline(u.id)).toBe(true);
      }
    }
  }, 15_000);

  test("single user disconnects: that user becomes Offline for all remaining 9 users, active count is 9", async () => {
    const userToDisconnect = users[4];
    clients[4].disconnect();

    // Remaining 9 clients must observe active count = 9 and user 4 offline
    const remainingClients = clients.filter((_, idx) => idx !== 4);

    await until(
      () => remainingClients.every((c) => c.getActiveCount() === 9 && !c.isUserOnline(userToDisconnect.id)),
      10_000,
      "all 9 remaining clients to see user 4 offline and active count 9"
    );

    for (const c of remainingClients) {
      expect(c.getActiveCount()).toBe(9);
      expect(c.isUserOnline(userToDisconnect.id)).toBe(false);
      // All other users must still be Online
      for (let i = 0; i < 10; i++) {
        if (i !== 4) expect(c.isUserOnline(users[i].id)).toBe(true);
      }
    }
  }, 15_000);

  test("disconnected user reconnects: status returns to Online for everyone, active count is 10", async () => {
    await clients[4].connect();

    await until(
      () => clients.every((c) => c.getActiveCount() === 10 && c.isUserOnline(users[4].id)),
      10_000,
      "all 10 clients to see user 4 back online and active count 10"
    );

    for (const c of clients) {
      expect(c.getActiveCount()).toBe(10);
      for (const u of users) {
        expect(c.isUserOnline(u.id)).toBe(true);
      }
    }
  }, 15_000);

  test("multiple users disconnect simultaneously: presence lists and active counts remain accurate", async () => {
    // Disconnect users 2, 5, 8 simultaneously
    const droppedIndices = [2, 5, 8];
    for (const idx of droppedIndices) {
      clients[idx].disconnect();
    }

    const remainingClients = clients.filter((_, idx) => !droppedIndices.includes(idx));
    expect(remainingClients.length).toBe(7);

    await until(
      () =>
        remainingClients.every(
          (c) =>
            c.getActiveCount() === 7 &&
            droppedIndices.every((idx) => !c.isUserOnline(users[idx].id))
        ),
      10_000,
      "all remaining clients to see active count 7"
    );

    for (const c of remainingClients) {
      expect(c.getActiveCount()).toBe(7);
      for (const idx of droppedIndices) {
        expect(c.isUserOnline(users[idx].id)).toBe(false);
      }
      for (let i = 0; i < 10; i++) {
        if (!droppedIndices.includes(i)) {
          expect(c.isUserOnline(users[i].id)).toBe(true);
        }
      }
    }
  }, 15_000);

  test("multiple users reconnect simultaneously: all 10 users return to Online for everyone", async () => {
    const droppedIndices = [2, 5, 8];
    await Promise.all(droppedIndices.map((idx) => clients[idx].connect()));

    await until(
      () => clients.every((c) => c.getActiveCount() === 10),
      10_000,
      "all 10 clients to see active count 10 after simultaneous reconnect"
    );

    for (const c of clients) {
      expect(c.getActiveCount()).toBe(10);
      for (const u of users) {
        expect(c.isUserOnline(u.id)).toBe(true);
      }
    }
  }, 15_000);

  test("duplicate connections for same user: closing one tab does not mark user Offline, active count stays 10", async () => {
    // User 1 opens a second browser tab / connection
    const user1Tab2 = new CollaboratorClient(users[1], docId);
    await user1Tab2.connect();

    // Active count of unique collaborators must remain 10 (not 11)
    await Bun.sleep(500);
    for (const c of clients) {
      expect(c.getActiveCount()).toBe(10);
      expect(c.isUserOnline(users[1].id)).toBe(true);
    }

    // User 1 closes Tab 1
    clients[1].disconnect();

    // User 1 should STILL be Online via Tab 2, and active count must remain 10!
    await Bun.sleep(500);
    const otherClients = clients.filter((_, idx) => idx !== 1);
    for (const c of otherClients) {
      expect(c.isUserOnline(users[1].id)).toBe(true);
      expect(c.getActiveCount()).toBe(10);
    }

    // User 1 closes Tab 2
    user1Tab2.disconnect();

    // Now User 1 should be Offline, active count drops to 9
    await until(
      () => otherClients.every((c) => c.getActiveCount() === 9 && !c.isUserOnline(users[1].id)),
      10_000,
      "user 1 to become offline after closing both tabs"
    );

    for (const c of otherClients) {
      expect(c.getActiveCount()).toBe(9);
      expect(c.isUserOnline(users[1].id)).toBe(false);
    }

    // Reconnect client 1 for clean state
    await clients[1].connect();
    await until(
      () => clients.every((c) => c.getActiveCount() === 10),
      10_000,
      "user 1 to return online"
    );
  }, 15_000);

  test("repeated reconnects without stale or ghost users", async () => {
    // Repeatedly disconnect and reconnect client 3 five times
    for (let cycle = 1; cycle <= 5; cycle++) {
      clients[3].disconnect();
      const remainingClients = clients.filter((_, idx) => idx !== 3);
      await until(
        () => remainingClients.every((c) => c.getActiveCount() === 9 && !c.isUserOnline(users[3].id)),
        10_000,
        `cycle ${cycle}: client 3 to become offline`
      );

      await clients[3].connect();
      await until(
        () => clients.every((c) => c.getActiveCount() === 10 && c.isUserOnline(users[3].id)),
        10_000,
        `cycle ${cycle}: client 3 to return online`
      );

      // Verify no ghost IDs exist
      for (const c of clients) {
        expect(c.getActiveCount()).toBe(10);
        const userIds = c.getActiveUserIds();
        expect(userIds.size).toBe(10);
        for (const u of users) {
          expect(userIds.has(u.id)).toBe(true);
        }
      }
    }
  }, 30_000);

  test("two users connecting to the same document: both Online, one disconnects: Offline, reconnects: Online again", async () => {
    // Create an isolated doc for 2 users
    const docRes = await fetch(`${BASE}/api/docs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${users[0].token}`,
      },
      body: JSON.stringify({ title: "Two User Doc", category: "note" }),
    });
    const twoUserDocId = ((await docRes.json()) as any).doc.id;

    await fetch(`${BASE}/api/docs/${twoUserDocId}/collaborators`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${users[0].token}`,
      },
      body: JSON.stringify({ email: users[1].email, role: "editor" }),
    });

    const clientA = new CollaboratorClient(users[0], twoUserDocId);
    const clientB = new CollaboratorClient(users[1], twoUserDocId);

    try {
      // Connect both simultaneously
      await Promise.all([clientA.connect(), clientB.connect()]);

      await until(
        () =>
          clientA.getActiveCount() === 2 &&
          clientB.getActiveCount() === 2 &&
          clientA.isUserOnline(users[1].id) &&
          clientB.isUserOnline(users[0].id),
        10_000,
        "both users to see each other Online and active count 2"
      );

      expect(clientA.getActiveCount()).toBe(2);
      expect(clientB.getActiveCount()).toBe(2);
      expect(clientA.isUserOnline(users[0].id)).toBe(true);
      expect(clientA.isUserOnline(users[1].id)).toBe(true);
      expect(clientB.isUserOnline(users[0].id)).toBe(true);
      expect(clientB.isUserOnline(users[1].id)).toBe(true);

      // Disconnect user B
      clientB.disconnect();

      await until(
        () => clientA.getActiveCount() === 1 && !clientA.isUserOnline(users[1].id),
        10_000,
        "client A to see user B Offline and active count 1"
      );
      expect(clientA.getActiveCount()).toBe(1);
      expect(clientA.isUserOnline(users[0].id)).toBe(true);
      expect(clientA.isUserOnline(users[1].id)).toBe(false);

      // Reconnect user B
      await clientB.connect();

      await until(
        () =>
          clientA.getActiveCount() === 2 &&
          clientB.getActiveCount() === 2 &&
          clientA.isUserOnline(users[1].id) &&
          clientB.isUserOnline(users[0].id),
        10_000,
        "both users to see each other Online again and active count 2"
      );
      expect(clientA.getActiveCount()).toBe(2);
      expect(clientB.getActiveCount()).toBe(2);
      expect(clientA.isUserOnline(users[1].id)).toBe(true);
      expect(clientB.isUserOnline(users[0].id)).toBe(true);
    } finally {
      clientA.disconnect();
      clientB.disconnect();
    }
  }, 20_000);
});

