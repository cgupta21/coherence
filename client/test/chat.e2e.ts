/**
 * End-to-end check of real-time Chat exchange between two real clients across the real server.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";
import { SyncProvider, type ChatBroadcastEvent } from "../src/lib/sync/SyncProvider";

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

const req = async (path: string, method = "GET", body?: unknown, token?: string): Promise<Record<string, any>> => {
  const res = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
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
      const events: ChatBroadcastEvent[] = [];
      p.onChat((ev) => events.push(ev));
      p.connect();
      return { d, p, events };
    };

    const A = mk(aToken, "Ann");
    const B = mk(bToken, "Bob");

    await until(() => A.p.status === "synced" && B.p.status === "synced", "both clients synced");
    console.log("✓ clients connected to room");

    // 1. Ann sends message -> Bob receives live
    const m1 = (await req(`/api/docs/${doc.id}/chat`, "POST", { text: "Hello Bob from Ann" }, aToken)).message;
    assert.equal(m1.text, "Hello Bob from Ann");
    await until(() => B.events.length >= 1, "Bob receives live chat from Ann");
    assert.equal(B.events[0].type, "message");
    assert.equal(B.events[0].message?.text, "Hello Bob from Ann");
    console.log("✓ real-time delivery: Ann -> Bob");

    // 2. Bob (viewer) replies -> Ann receives live
    const m2 = (await req(`/api/docs/${doc.id}/chat`, "POST", { text: "Hey Ann, viewer here!" }, bToken)).message;
    await until(() => A.events.length >= 2, "Ann receives live chat from Bob");
    assert.equal(A.events[1].message?.text, "Hey Ann, viewer here!");
    console.log("✓ real-time delivery: Bob (viewer) -> Ann");

    // 3. Bob edits his message -> Ann receives live edit
    await req(`/api/docs/${doc.id}/chat/${m2.id}`, "PATCH", { text: "Hey Ann, viewer here! (edited)" }, bToken);
    await until(() => A.events.length >= 3, "Ann receives edit event");
    assert.equal(A.events[2].type, "edit");
    assert.equal(A.events[2].message?.text, "Hey Ann, viewer here! (edited)");
    console.log("✓ real-time edit: Bob edits own message");

    // 4. Ann (doc owner) deletes Bob's message -> Bob receives live delete
    await req(`/api/docs/${doc.id}/chat/${m2.id}`, "DELETE", undefined, aToken);
    await until(() => B.events.some((e) => e.type === "delete"), "Bob receives delete event");
    const delEvent = B.events.find((e) => e.type === "delete")!;
    assert.equal(delEvent.type, "delete");
    assert.equal(delEvent.messageId, m2.id);
    console.log("✓ real-time delete: Ann (owner) deletes Bob's message");

    // 5. Chat history check
    const history = (await req(`/api/docs/${doc.id}/chat`, "GET", undefined, aToken)).messages;
    assert.equal(history.length, 2);
    assert.equal(history[0].text, "Hello Bob from Ann");
    assert.equal(history[1].text, ""); // deleted text is blanked
    assert.ok(history[1].deletedAt);
    console.log("✓ history and soft-delete verified");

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
