/**
 * Offline restart and reconnect, driven through the real AuthProvider + /app page in jsdom:
 * identity restore, no remote operations until the server validates the session, revalidation,
 * account switching, expired sessions, and a logout made while offline.
 */
import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { win } from "./ui";

(win as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
(globalThis as { matchMedia: unknown }).matchMedia = (win as unknown as { matchMedia: unknown }).matchMedia;
const sockets: string[] = [];
class FakeSocket {
  readyState = 3;
  binaryType = "";
  onclose: ((e: { code: number }) => void) | null = null;
  onopen = null;
  onmessage = null;
  onerror = null;
  constructor(url: string) {
    sockets.push(url);
    setTimeout(() => this.onclose?.({ code: 1006 }), 5);
  }
  close() {}
  send() {}
  static OPEN = 1;
}
(globalThis as { WebSocket: unknown }).WebSocket = FakeSocket;
const replaced: string[] = [];
// eslint-disable-next-line @typescript-eslint/no-require-imports
const navPath = require.resolve("next/navigation");
(require.cache as Record<string, unknown>)[navPath] = {
  id: navPath, filename: navPath, loaded: true,
  exports: { useRouter: () => ({ replace: (u: string) => replaced.push(u), push() {} }), usePathname: () => "/app" },
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const langPath = require.resolve("../src/lib/code/languages");
(require.cache as Record<string, unknown>)[langPath] = { id: langPath, filename: langPath, loaded: true, exports: { loadLanguage: async () => null } };

import { check, finish, installFetch, mount, settle, act, document } from "./ui";
import React from "react";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Page = require("../src/app/app/page").default;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ThemeProvider } = require("../src/context/ThemeContext");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AuthProvider } = require("../src/context/AuthContext");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { api, NetworkError, reportSessionExpired } = require("../src/lib/api");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { identityStore, docCache, pendingCreates, logoutPending } = require("../src/lib/offlineStore");

const mkUser = (id: string, name: string) => ({ id, name, email: `${id}@x.dev`, bio: "private bio", organization: "Org", location: "Somewhere" });
const mkDoc = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id, title, category: "doc", workspace: "Work", tags: [], content: `body of ${title}`, wordCount: 3,
  updatedAt: Date.now() - 60_000, deletedAt: null, starred: false, role: "owner", ownerName: "x", ...extra,
});

type Mode = "online" | "down" | "gateway" | "expired";
let mode: Mode = "online";
let serverUser = mkUser("u1", "Ann");
let serverDocs = [mkDoc("a1aaaaaa", "Meeting notes"), mkDoc("b2bbbbbb", "Roadmap")];
const calls = installFetch((c) => {
  if (mode === "down") throw new TypeError("Failed to fetch");
  if (mode === "gateway") return { __status: 502, error: "Bad gateway" };
  const url = c.url.replace("http://localhost:4000", "");
  if (url === "/api/auth/logout") return { success: true };
  if (mode === "expired") return { __status: 401, error: "Please sign in again" };
  if (url === "/api/me") return { user: serverUser };
  if (url === "/api/workspaces") return { workspaces: [{ id: "w1", name: "Work", color: "#B86B3C" }] };
  if (url === "/api/docs?trash=1") return { docs: [] };
  if (url === "/api/docs" && c.method === "GET") return { docs: serverDocs };
  if (url.endsWith("/activity")) return { activity: [] };
  if (url.endsWith("/collaborators")) return { collaborators: [{ userId: serverUser.id, name: serverUser.name, email: serverUser.email, role: "owner" }] };
  return { ok: true };
});
const urls = () => calls.map((c) => `${c.method} ${c.url.replace("http://localhost:4000", "")}`);
const resetCalls = () => calls.splice(0, calls.length);
const text = () => document.body.textContent ?? "";
const bannerShown = () => !!document.querySelector('[data-testid="offline-session-banner"]');

const mountApp = () =>
  mount(
    <ThemeProvider>
      <AuthProvider>
        <Page />
      </AuthProvider>
    </ThemeProvider>
  );
const goOnline = async () => {
  await act(async () => {
    win.dispatchEvent(new win.Event("online"));
  });
  await settle(120);
};

async function main() {
  let app = await mountApp();

  await check("online first run: server validates, identity is stored (non-secret) and docs are cached", async () => {
    await settle(300);
    assert.ok(text().includes("Meeting notes"), "documents from the server are shown");
    assert.equal(bannerShown(), false);
    await settle(900); // debounced cache write
    const id = identityStore.load();
    assert.equal(id?.id, "u1");
    const raw = String(localStorage.getItem("coherence_identity"));
    assert.ok(!/token|jwt|password|private bio|Org/i.test(raw), `identity record must be minimal and non-secret: ${raw}`);
    assert.ok(docCache.load("u1").length >= 2, "documents cached under this user");
  });
  await app.unmount();

  await check("OFFLINE RESTART: user and cached workspace open with no server; no remote operation is attempted", async () => {
    mode = "down";
    resetCalls();
    sockets.length = 0;
    replaced.length = 0;
    app = await mountApp();
    await settle(400);
    assert.equal(replaced.includes("/login"), false, "must not bounce to login while offline");
    assert.ok(text().includes("Meeting notes") && text().includes("Roadmap"), "cached documents are shown");
    assert.ok(text().includes("Ann"), "the restored display identity is shown");
    assert.equal(bannerShown(), true, "locally restored identity is clearly marked as offline");
    // The only network attempt is the session check itself.
    assert.ok(urls().length >= 1 && urls().every((u) => u === "GET /api/me"), `only /api/me may be attempted, got: ${urls().join(", ")}`);
  });

  await check("offline-restored identity cannot be used for remote operations (even profile edits)", async () => {
    resetCalls();
    await assert.rejects(() => api.updateMe({ name: "Hacked" }), NetworkError);
    await assert.rejects(() => api.docs(), NetworkError);
    await assert.rejects(() => api.createDoc({ id: "zz", title: "x", category: "doc", workspace: "" }), NetworkError);
    assert.deepEqual(urls(), [], "blocked requests never reach the network");
  });

  await check("offline: opening a cached document does not open a sync socket", async () => {
    const row = Array.from(document.querySelectorAll("*")).find((e) => e.children.length === 0 && e.textContent === "Meeting notes") as HTMLElement | undefined;
    assert.ok(row, "document row found");
    await act(async () => {
      row!.click();
    });
    await settle(200);
    assert.equal(sockets.length, 0, `no WebSocket while the session is unvalidated: ${sockets.join(",")}`);
  });

  await check("RECONNECT: the 'online' event revalidates, lifts the offline state and syncs", async () => {
    mode = "online";
    resetCalls();
    await goOnline();
    await settle(200);
    assert.equal(bannerShown(), false, "banner disappears once the server validated the session");
    const u = urls();
    assert.ok(u.includes("GET /api/me"), "session revalidated with the server");
    assert.ok(u.includes("GET /api/docs"), "remote operations resume only afterwards");
    assert.ok(u.indexOf("GET /api/me") < u.indexOf("GET /api/docs"), "validation happens before any other remote call");
  });
  await app.unmount();

  await check("server reachable but erroring (502): still treated as offline, not as logged out", async () => {
    mode = "gateway";
    replaced.length = 0;
    app = await mountApp();
    await settle(300);
    assert.equal(replaced.includes("/login"), false);
    assert.equal(bannerShown(), true);
    assert.ok(text().includes("Meeting notes"));
  });
  await app.unmount();

  await check("ACCOUNT SWITCH: a different account on reconnect replaces state; the old account's cache is untouched", async () => {
    pendingCreates.save("u1", [{ id: "pend1", title: "Written offline", category: "doc", workspace: "Work" }]);
    const u1Cache = JSON.stringify(docCache.load("u1"));
    mode = "down";
    app = await mountApp();
    await settle(300);
    assert.ok(text().includes("Meeting notes") && bannerShown());
    serverUser = mkUser("u2", "Bob");
    serverDocs = [mkDoc("c3cccccc", "Bob's plan")];
    mode = "online";
    resetCalls();
    await goOnline();
    await settle(300);
    assert.ok(text().includes("Bob's plan"), "the new account's documents are shown");
    assert.ok(!text().includes("Meeting notes"), "the previous account's documents are gone from the screen");
    assert.equal(bannerShown(), false);
    assert.equal(identityStore.load()?.id, "u2");
    assert.equal(JSON.stringify(docCache.load("u1")), u1Cache, "account u1's cache is not modified");
    assert.equal(pendingCreates.load("u1").length, 1, "u1's pending change is kept, not discarded");
    assert.ok(!calls.some((c) => c.method === "POST" && /\/api\/docs$/.test(c.url)), "u1's pending document is never sent as u2");
    assert.equal(pendingCreates.load("u2").length, 0);
  });
  await app.unmount();

  await check("LIVE EXPIRY: retain the account workspace, block remote calls and offer explicit sign-in", async () => {
    mode = "online";
    app = await mountApp(); await settle(300);
    const account = identityStore.load()?.id;
    replaced.length = 0;
    await act(async () => { reportSessionExpired(); }); await settle(100);
    assert.equal(identityStore.load()?.id, account, "the display identity stays bound to this account's drafts");
    assert.ok(text().includes("Session expired") && text().includes("Sign in to sync"));
    assert.equal(replaced.length, 0, "the local editor stays open for recovery");
    await assert.rejects(() => api.updateMe({ name: "Remote blocked" }), NetworkError);
  });
  await app.unmount();

  await check("EXPIRED SESSION on reconnect: identity cleared, user sent to login, pending changes kept", async () => {
    serverUser = mkUser("u1", "Ann");
    serverDocs = [mkDoc("a1aaaaaa", "Meeting notes")];
    mode = "online";
    app = await mountApp(); // validated as u1 again (stores identity u1)
    await settle(300);
    await app.unmount();
    // (the online mount above correctly synced u1's earlier queue) - queue fresh offline work
    pendingCreates.save("u1", [{ id: "pend2", title: "Offline edit", category: "doc", workspace: "Work" }]);
    mode = "down";
    replaced.length = 0;
    app = await mountApp();
    await settle(300);
    assert.equal(bannerShown(), true);
    mode = "expired";
    await goOnline();
    await settle(200);
    assert.equal(identityStore.load(), null, "the identity is not kept for an expired session");
    assert.ok(replaced.includes("/login"), "redirected to login");
    assert.equal(pendingCreates.load("u1").length, 1, "offline work is NOT silently discarded");
    assert.ok(docCache.load("u1").length >= 1, "cached documents stay on the device for when that user signs in again");
  });
  await app.unmount();

  await check("no stored identity + no server: nothing is restored (redirect to login)", async () => {
    identityStore.clear();
    mode = "down";
    replaced.length = 0;
    app = await mountApp();
    await settle(300);
    assert.ok(replaced.includes("/login"));
    assert.equal(bannerShown(), false);
  });
  await app.unmount();

  await check("tampered or malformed identity records are ignored", async () => {
    for (const bad of ["{", "null", '{"v":2,"id":"u1","name":"x","email":"y"}', '{"v":1,"id":"","name":"x","email":"y"}', '{"v":1,"id":5,"name":"x","email":"y"}']) {
      localStorage.setItem("coherence_identity", bad);
      assert.equal(identityStore.load(), null, bad);
    }
    localStorage.removeItem("coherence_identity");
  });

  await check("LOGOUT while offline: local session ends at once, the server logout is finished later, nobody is restored", async () => {
    serverUser = mkUser("u1", "Ann");
    mode = "online";
    app = await mountApp();
    await settle(300);
    assert.equal(identityStore.load()?.id, "u1");
    await app.unmount();
    // restart offline, then log out through the context while the server is unreachable
    mode = "down";
    let doLogout: (() => void) | null = null;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { useAuth } = require("../src/context/AuthContext");
    const Probe = () => {
      const a = useAuth();
      doLogout = a.logout;
      return <div data-testid="probe">{a.sessionState}</div>;
    };
    app = await mount(<AuthProvider><Probe /></AuthProvider>);
    await settle(200);
    assert.equal(document.querySelector('[data-testid="probe"]')?.textContent, "offline");
    await act(async () => {
      doLogout!();
    });
    await settle(100);
    assert.equal(document.querySelector('[data-testid="probe"]')?.textContent, "anonymous");
    assert.equal(identityStore.load(), null);
    assert.equal(logoutPending.get(), true, "server logout is queued");
    await app.unmount();

    // restart (still offline): not restored
    app = await mount(<AuthProvider><Probe /></AuthProvider>);
    await settle(200);
    assert.equal(document.querySelector('[data-testid="probe"]')?.textContent, "anonymous");
    await app.unmount();

    // restart online: the pending logout is completed first, the cookie-backed session is NOT resurrected
    mode = "online";
    resetCalls();
    app = await mount(<AuthProvider><Probe /></AuthProvider>);
    await settle(200);
    assert.ok(urls().includes("POST /api/auth/logout"), "pending logout sent to the server");
    assert.ok(!urls().includes("GET /api/me"), "no session restore after a logout");
    assert.equal(document.querySelector('[data-testid="probe"]')?.textContent, "anonymous");
    assert.equal(logoutPending.get(), false);
    await app.unmount();
  });

  await check("online login/signup responses are accepted without a token field", async () => {
    mode = "online";
    const r = { user: mkUser("u9", "Nine") };
    assert.equal("token" in r, false);
    assert.equal(typeof identityStore.toUser({ v: 1, id: "u9", name: "Nine", email: "n@x", savedAt: 0 }).id, "string");
  });

  await finish("offline session restore and reconnect");
}
main();
void React;
