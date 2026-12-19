/**
 * End-to-end check of the browser SyncProvider against the real server.
 * Run from /client:  npm run test:sync   (needs `bun` on PATH; starts its own server + temp DB)
 */
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { IndexeddbPersistence } from "y-indexeddb";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";
import { SyncProvider } from "../src/lib/sync/SyncProvider";
import { openChatRelay } from "../../scripts/test-chat-relay";

const PORT = 4602;
const BASE = `http://localhost:${PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, label: string, ms = 5000) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error(`timeout: ${label}`);
    await sleep(20);
  }
};
const post = async (path: string, body: unknown, token?: string, chatTab?: string): Promise<Record<string, any>> => {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(chatTab ? { "X-Coherence-Chat-Session": chatTab } : {}) },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as Record<string, any>;
  if (json.token !== undefined) throw new Error("API must not return the session token in the response body");
  // the session JWT is delivered only in the HttpOnly cookie; read it from there
  const cookie = res.headers.getSetCookie().find((h) => h.startsWith("coherence_token="));
  return cookie ? { ...json, token: cookie.split(";")[0].slice("coherence_token=".length) } : json;
};

async function main() {
  const serverCwd = fileURLToPath(new URL("../../server", import.meta.url));
  const server = spawn("bun", ["src/index.ts"], {
    cwd: serverCwd,
    env: { ...process.env, NODE_ENV: "test", AUTH_RATE_LIMIT_MAX: "1000", PORT: String(PORT), DATABASE_URL: "", PGLITE_DATA_DIR: "memory://", JWT_SECRET: randomBytes(32).toString("hex") },
    stdio: "inherit",
  });
  try {
    for (let i = 0; i < 200; i++) {
      try {
        if ((await fetch(`${BASE}/health`)).ok) break;
      } catch {}
      await sleep(100);
    }
    const a = (await post("/api/auth/signup", { name: "Ann", email: "ann@t.dev", password: "password123" })).token;
    const b = (await post("/api/auth/signup", { name: "Bob", email: "bob@t.dev", password: "password123" })).token;
    const doc = (await post("/api/docs", { title: "T", category: "doc", workspace: "" }, a)).doc;
    await post(`/api/docs/${doc.id}/collaborators`, { email: "bob@t.dev", role: "editor" }, a);

    const mk = (token: string, name: string, d = new Y.Doc()) => {
      const p = new SyncProvider(d, {
        getUrl: () => `ws://localhost:${PORT}/ws?doc=${doc.id}`,
        // credentials travel in a header, never in the URL
        createSocket: (url) => new (WebSocket as any)(url, { headers: { Authorization: `Bearer ${token}` } }),
      });
      p.awareness.setLocalStateField("user", { id: name, name, color: "#fff" });
      p.connect();
      return { d, p, t: d.getText("content") };
    };
    const A = mk(a, "Ann");
    const B = mk(b, "Bob");
    await until(() => A.p.status === "synced" && B.p.status === "synced", "both synced");
    await until(() => A.p.awareness.getStates().size === 2, "presence visible");
    console.log("✓ connect + presence");

    A.t.insert(0, "Hello");
    await until(() => B.t.toString() === "Hello", "live edit reaches B");
    console.log("✓ real-time edit");

    B.p.setForcedOffline(true);
    assert.equal(B.p.status, "offline");
    B.t.insert(5, " from Bob offline");
    assert.equal(B.p.pendingLocal, true);
    A.t.insert(0, ">> ");
    await until(() => A.p.awareness.getStates().size === 1, "Bob's presence disappears for Ann");
    assert.equal(B.t.toString(), "Hello from Bob offline"); // Bob keeps working offline
    console.log("✓ offline editing + presence cleanup");

    B.p.setForcedOffline(false);
    await until(() => B.p.status === "synced", "Bob re-synced");
    await until(() => A.t.toString() === B.t.toString(), "texts converge");
    assert.ok(A.t.toString().includes(">> "));
    assert.ok(A.t.toString().includes("from Bob offline"));
    assert.equal(B.p.pendingLocal, false);
    console.log("✓ reconnect merge:", JSON.stringify(A.t.toString()));

    // Both clients edit the same offset before receiving each other's update.
    A.p.setForcedOffline(true); B.p.setForcedOffline(true);
    A.t.insert(3, "[Ann]"); B.t.insert(3, "[Bob]");
    A.p.setForcedOffline(false); B.p.setForcedOffline(false);
    await until(() => A.p.status === "synced" && B.p.status === "synced", "same-line edits acknowledged");
    assert.equal(A.t.toString(), B.t.toString());
    assert.match(A.t.toString(), /\[Ann\]/); assert.match(A.t.toString(), /\[Bob\]/);

    // Persist an offline edit, destroy the whole client, then hydrate a fresh client from IndexedDB.
    const cacheName = `provider-reload-${doc.id}`;
    const cache = new IndexeddbPersistence(cacheName, B.d);
    await cache.whenSynced;
    B.p.setForcedOffline(true);
    B.t.insert(B.t.length, " [offline reload]");
    await cache.set("write-barrier", 1);
    B.p.destroy(); await cache.destroy(); B.d.destroy();
    A.t.insert(0, "[online meanwhile] ");
    const restored = new Y.Doc();
    const restoredCache = new IndexeddbPersistence(cacheName, restored);
    await restoredCache.whenSynced;
    assert.match(restored.getText("content").toString(), /offline reload/);
    const R = mk(b, "Bob", restored);
    await until(() => R.p.status === "synced" && A.p.status === "synced", "offline reload acknowledged");
    assert.equal(R.t.toString(), A.t.toString());
    assert.match(R.t.toString(), /online meanwhile/); assert.match(R.t.toString(), /offline reload/);
    R.p.destroy(); await restoredCache.destroy(); restored.destroy();
    console.log("✓ simultaneous same-line edits + offline IndexedDB reload");

    A.p.destroy();
    A.d.destroy();

    // ---- ticket-authenticated connections (browser production flow) ----
    const mkTicket = (token: string, name: string) => {
      const d = new Y.Doc();
      const p = new SyncProvider(d, {
        getUrl: async () => {
          const res = await post("/api/ws-ticket", { docId: doc.id }, token);
          return `ws://localhost:${PORT}/ws?doc=${doc.id}&ticket=${res.ticket}`;
        },
      });
      p.awareness.setLocalStateField("user", { id: name, name, color: "#fff" });
      p.connect();
      return { d, p };
    };
    const tA = mkTicket(a, "Ann");
    const tB = mkTicket(b, "Bob");
    await until(() => {
      const states = Array.from(tA.p.awareness.getStates().values());
      return states.some((s: any) => s.user?.name === "Bob");
    }, "Ann sees Bob by username via ticket flow", 3000);
    await until(() => {
      const states = Array.from(tB.p.awareness.getStates().values());
      return states.some((s: any) => s.user?.name === "Ann");
    }, "Bob sees Ann by username via ticket flow", 3000);
    console.log("✓ ticket flow: presence with usernames synchronized within 3s");

    // Chat now uses a separate authenticated SSE relay, with tab-local notifications.
    const aTab = crypto.randomUUID(), bTab = crypto.randomUUID();
    const relay = await openChatRelay(BASE, doc.id, b, bTab);
    try {
      const messageId = crypto.randomUUID();
      const chat = await post(`/api/docs/${doc.id}/chat`, { id: messageId, text: "Please review @bob" }, a, aTab);
      const bob = await fetch(`${BASE}/api/me`, { headers: { Authorization: `Bearer ${b}` } }).then(res => res.json()) as { user: { id: string } };
      assert.equal(chat.message.id, messageId);
      assert.deepEqual(chat.message.mentions, [bob.user.id]);
      await until(() => relay.events.length === 1, "live chat mention reaches Bob");
      assert.deepEqual(relay.events[0], { type: "message", message: chat.message });
      const retry = await post(`/api/docs/${doc.id}/chat`, { id: messageId, text: "Please review @bob" }, a, aTab);
      assert.deepEqual(retry.message, chat.message);
      const next = await post(`/api/docs/${doc.id}/chat`, { text: "Next message" }, a, aTab);
      await until(() => relay.events.length >= 2, "subsequent relay message received");
      assert.deepEqual(relay.events, [{ type: "message", message: chat.message }, { type: "message", message: next.message }]);
      const inbox = await fetch(`${BASE}/api/notifications`, { headers: { Authorization: `Bearer ${b}` } }).then(res => res.json()) as { unreadCount: number; notifications: unknown[] };
      assert.equal(inbox.unreadCount, 0);
      assert.deepEqual(inbox.notifications, []);
    } finally { await relay.close(); }
    console.log("✓ live chat mentions + deduplicated relay + no durable notification inbox");

    tB.p.destroy();
    await until(() => {
      const states = Array.from(tA.p.awareness.getStates().values());
      return !states.some((s: any) => s.user?.name === "Bob");
    }, "Bob removed from Ann presence on disconnect", 3000);
    console.log("✓ ticket flow: peer removal on disconnect");
    tA.p.destroy();
    console.log("\nALL PROVIDER CHECKS PASSED");
  } finally {
    server.kill();
  }
}
main().then(
  () => process.exit(0),
  (e) => {
    console.error("FAILED:", e);
    process.exit(1);
  }
);
