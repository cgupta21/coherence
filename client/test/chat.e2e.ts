/**
 * End-to-end check of real-time Chat exchange between two real clients across the real server.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";
import { SyncProvider } from "../src/lib/sync/SyncProvider";
import { openChatRelay } from "../../scripts/test-chat-relay";

const PORT = 4603;
const BASE = `http://localhost:${PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, label: string, ms = 5000) => {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > ms) throw new Error(`timeout: ${label}`);
    await sleep(20);
  }
};

const req = async (path: string, method = "GET", body?: unknown, token?: string, tab?: string): Promise<Record<string, any>> => {
  const res = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(tab ? { "X-Coherence-Chat-Session": tab } : {}) },
    body: body ? JSON.stringify(body) : undefined,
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
    env: { ...process.env, PORT: String(PORT), DATABASE_URL: "", PGLITE_DATA_DIR: ":memory:", JWT_SECRET: randomBytes(32).toString("hex") },
    stdio: "inherit",
  });

  try {
    for (let i = 0; i < 50; i++) {
      try {
        if ((await fetch(`${BASE}/health`)).ok) break;
      } catch {}
      await sleep(100);
    }

    const aToken = (await req("/api/auth/signup", "POST", { name: "Ann", email: "ann@chat.dev", password: "password123" })).token;
    const bToken = (await req("/api/auth/signup", "POST", { name: "Bob", email: "bob@chat.dev", password: "password123" })).token;
    const doc = (await req("/api/docs", "POST", { title: "Chat Doc", category: "doc", workspace: "" }, aToken)).doc;
    await req(`/api/docs/${doc.id}/collaborators`, "POST", { email: "bob@chat.dev", role: "viewer" }, aToken);

    const mk = (token: string, name: string) => {
      const d = new Y.Doc();
      const p = new SyncProvider(d, {
        getUrl: () => `ws://localhost:${PORT}/ws?doc=${doc.id}`,
        // credentials travel in a header, never in the URL
        createSocket: (url) => new (WebSocket as any)(url, { headers: { Authorization: `Bearer ${token}` } }),
      });
      p.awareness.setLocalStateField("user", { id: name, name, color: "#fff" });
      p.connect();
      return { d, p };
    };

    const A = mk(aToken, "Ann");
    const B = mk(bToken, "Bob");

    await until(() => A.p.status === "synced" && B.p.status === "synced", "both clients synced");
    console.log("✓ clients connected to room");

    const aTab = crypto.randomUUID(), bTab = crypto.randomUUID();
    const aRelay = await openChatRelay(BASE, doc.id, aToken, aTab);
    const bRelay = await openChatRelay(BASE, doc.id, bToken, bTab);
    try {
      // 1. Ann sends message -> Bob receives live over SSE
      const m1 = (await req(`/api/docs/${doc.id}/chat`, "POST", { text: "Hello Bob from Ann" }, aToken, aTab)).message;
      assert.equal(m1.text, "Hello Bob from Ann");
      await until(() => bRelay.events.length === 1 && aRelay.events.length === 1, "Bob receives live chat from Ann");
      assert.deepEqual(bRelay.events[0], { type: "message", message: m1 });
      assert.deepEqual(aRelay.events[0], bRelay.events[0]);
      console.log("✓ real-time delivery: Ann -> Bob");

      // 2. Bob (viewer) replies -> Ann receives live
      const m2 = (await req(`/api/docs/${doc.id}/chat`, "POST", { text: "Hey Ann, viewer here!" }, bToken, bTab)).message;
      assert.equal(m2.text, "Hey Ann, viewer here!");
      await until(() => aRelay.events.length === 2, "Ann receives live chat from Bob");
      assert.deepEqual(aRelay.events[1], { type: "message", message: m2 });
      console.log("✓ real-time delivery: Bob (viewer) -> Ann");

      // 3. Bob edits his message -> Ann receives live edit
      const edit = await req(`/api/docs/${doc.id}/chat/${m2.id}`, "PATCH", { text: "Hey Ann, viewer here! (edited)" }, bToken, bTab);
      assert.equal(edit.message.text, "Hey Ann, viewer here! (edited)");
      await until(() => aRelay.events.length === 3, "Ann receives edit event");
      assert.deepEqual(aRelay.events[2], { type: "edit", message: edit.message });
      console.log("✓ real-time edit: Bob edits own message");

      // 4. Ann (doc owner) deletes Bob's message -> Bob receives live delete
      const deleted = await req(`/api/docs/${doc.id}/chat/${m2.id}`, "DELETE", undefined, aToken, aTab);
      assert.equal(deleted.success, true);
      await until(() => bRelay.events.some((e) => e.type === "delete"), "Bob receives delete event");
      const delEvent = bRelay.events.find((e) => e.type === "delete")!;
      assert.equal(delEvent.messageId, m2.id);
      console.log("✓ real-time delete: Ann (owner) deletes Bob's message");

      // 5. A same-tab reconnect can reconcile known messages; a fresh tab cannot.
      const path = `/api/docs/${doc.id}/chat?known=${m1.id},${m2.id}`;
      const history = (await req(path, "GET", undefined, aToken, aTab)).messages;
      assert.equal(history.length, 2);
      assert.equal(history[0].text, "Hello Bob from Ann");
      assert.equal(history[1].text, ""); // deleted text is blanked
      assert.ok(history[1].deletedAt);
      assert.deepEqual((await req(path, "GET", undefined, aToken, crypto.randomUUID())).messages, []);
      assert.deepEqual((await req(`/api/docs/${doc.id}/chat`, "GET", undefined, aToken, aTab)).messages, []);
      console.log("✓ same-tab reconciliation, fresh-tab isolation and soft-delete verified");
    } finally { await Promise.all([aRelay.close(), bRelay.close()]); }

    A.p.destroy();
    B.p.destroy();
    console.log("\nALL CHAT E2E CHECKS PASSED");
  } finally {
    server.kill();
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error("FAILED:", err);
    process.exit(1);
  }
);
