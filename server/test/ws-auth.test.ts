import { testFetch as fetch } from "./process-helper";
import { assertPortAvailable, stopChild, waitForHealth } from "./process-helper";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { db, now, uid } from "../src/db";
import { findOrCreateOAuthUser, rotateTokenVersion } from "../src/auth";
import { getRoom, kickAllForUser, revalidateConnections } from "../src/sync";

/** End to end: real server, real WebSocket handshakes. */
const PORT = 4591;
const BASE = `http://localhost:${PORT}`;
const WS = `ws://localhost:${PORT}`;
const ORIGIN = "http://localhost:3000";
let proc: ReturnType<typeof Bun.spawn>;

beforeAll(async () => {
  await assertPortAvailable(PORT);
  proc = Bun.spawn(["bun", "src/index.ts"], {
    cwd: import.meta.dir + "/..",
    env: { ...process.env, NODE_ENV: "test", JWT_SECRET: "ws-auth-synthetic", DATABASE_URL: "", PGLITE_DATA_DIR: "memory://", PORT: String(PORT), CLIENT_ORIGIN: ORIGIN, WS_REVALIDATE_MS: "250" },
    stdout: "pipe",
    stderr: "pipe",
  });
  await waitForHealth(proc, PORT);
}, 30_000);
afterAll(async () => { await stopChild(proc); });

const j = { "Content-Type": "application/json" };
async function signup(name: string) {
  const r = await fetch(`${BASE}/api/auth/signup`, {
    method: "POST",
    headers: j,
    body: JSON.stringify({ name, email: `${name.toLowerCase()}@ws.dev`, password: "password123" }),
  });
  const body = (await r.json()) as any;
  expect(body.token).toBeUndefined();
  const session = r.headers.getSetCookie().find((h) => h.startsWith("coherence_token="))!.split(";")[0].slice("coherence_token=".length);
  return { token: session, id: body.user.id as string };
}
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const cookie = (t: string) => ({ Cookie: `coherence_token=${t}` });
async function mkdoc(token: string) {
  const r = await fetch(`${BASE}/api/docs`, { method: "POST", headers: { ...j, ...bearer(token) }, body: JSON.stringify({ title: "WS", category: "note", workspace: "" }) });
  return ((await r.json()) as any).doc.id as string;
}

/** Open a socket; resolves with how it ended. Keeps it open when `keep` is set. */
function open(url: string, headers?: Record<string, string>, keep = false) {
  return new Promise<{ result: "open" | "rejected"; ws: WebSocket; closed: Promise<number> }>((resolve) => {
    const ws = new WebSocket(url, headers ? ({ headers } as any) : undefined);
    const closed = new Promise<number>((r) => (ws.onclose = (e) => r(e.code)));
    ws.onopen = () => {
      if (!keep) ws.close();
      resolve({ result: "open", ws, closed });
    };
    ws.onerror = () => resolve({ result: "rejected", ws, closed });
  });
}

describe("WebSocket authentication", () => {
  let owner: { token: string; id: string };
  let stranger: { token: string; id: string };
  let docId: string;
  beforeAll(async () => {
    owner = await signup("WsOwner");
    stranger = await signup("WsStranger");
    docId = await mkdoc(owner.token);
  });

  test("real JWT expiry ends existing sockets, REST, direct handshakes and unused tickets", async () => {
    const u = await signup("NaturalExpiry");
    const doc = await mkdoc(u.token);
    const exp = Math.floor(Date.now()/1000)+2;
    const h = Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url");
    const p = Buffer.from(JSON.stringify({sub:u.id,tv:0,exp})).toString("base64url");
    const token = `${h}.${p}.${createHmac("sha256","ws-auth-synthetic").update(`${h}.${p}`).digest("base64url")}`;
    const ticketResponse = await fetch(BASE+"/api/ws-ticket", {method:"POST",headers:{...j,...bearer(token)},body:JSON.stringify({docId:doc})});
    expect(ticketResponse.status).toBe(200);
    const { ticket } = await ticketResponse.json() as any;
    const live = await open(`${WS}/ws?doc=${doc}`, bearer(token), true);
    expect(live.result).toBe("open");
    expect(await live.closed).toBe(4401);
    expect(Date.now()).toBeGreaterThanOrEqual(exp*1000);
    expect(Date.now()-exp*1000).toBeLessThan(1000);
    expect((await fetch(BASE+"/api/me",{headers:bearer(token)})).status).toBe(401);
    expect((await open(`${WS}/ws?doc=${doc}`, bearer(token))).result).toBe("rejected");
    expect((await open(`${WS}/ws?doc=${doc}&ticket=${ticket}`)).result).toBe("rejected");
  });

  test("a Bearer header on the handshake is accepted (scripts and tests)", async () => {
    expect((await open(`${WS}/ws?doc=${docId}`, bearer(owner.token))).result).toBe("open");
  });

  test("a browser-style handshake (session cookie + matching Origin) is accepted", async () => {
    expect((await open(`${WS}/ws?doc=${docId}`, { ...cookie(owner.token), Origin: ORIGIN })).result).toBe("open");
  });

  test("a valid JWT in the URL is NOT accepted", async () => {
    expect((await open(`${WS}/ws?doc=${docId}&token=${owner.token}`)).result).toBe("rejected");
    expect((await open(`${WS}/ws?token=${owner.token}&doc=${docId}`, { Origin: ORIGIN })).result).toBe("rejected");
  });

  test("cookie auth without an Origin header is refused (cross-site hijacking defence)", async () => {
    expect((await open(`${WS}/ws?doc=${docId}`, cookie(owner.token))).result).toBe("rejected");
  });

  test("cookie auth from a foreign Origin is refused", async () => {
    expect((await open(`${WS}/ws?doc=${docId}`, { ...cookie(owner.token), Origin: "https://evil.example" })).result).toBe("rejected");
  });

  test("a Bearer client that sends a foreign Origin is also refused", async () => {
    expect((await open(`${WS}/ws?doc=${docId}`, { ...bearer(owner.token), Origin: "https://evil.example" })).result).toBe("rejected");
  });

  test("no credentials, garbage credentials and a tampered token are refused", async () => {
    expect((await open(`${WS}/ws?doc=${docId}`)).result).toBe("rejected");
    expect((await open(`${WS}/ws?doc=${docId}`, bearer("garbage"))).result).toBe("rejected");
    expect((await open(`${WS}/ws?doc=${docId}`, { ...cookie("garbage"), Origin: ORIGIN })).result).toBe("rejected");
    const tampered = owner.token.slice(0, -3) + (owner.token.endsWith("aaa") ? "bbb" : "aaa");
    expect((await open(`${WS}/ws?doc=${docId}`, bearer(tampered))).result).toBe("rejected");
  });

  test("permissions are checked before joining: strangers, unknown and missing documents are refused", async () => {
    expect((await open(`${WS}/ws?doc=${docId}`, bearer(stranger.token))).result).toBe("rejected");
    expect((await open(`${WS}/ws?doc=does-not-exist`, bearer(owner.token))).result).toBe("rejected");
    expect((await open(`${WS}/ws`, bearer(owner.token))).result).toBe("rejected");
  });

  test("a deleted document cannot be joined", async () => {
    const id = await mkdoc(owner.token);
    expect((await open(`${WS}/ws?doc=${id}`, bearer(owner.token))).result).toBe("open");
    const del = await fetch(`${BASE}/api/docs/${id}`, { method: "DELETE", headers: bearer(owner.token) });
    expect(del.status).toBe(200);
    expect((await open(`${WS}/ws?doc=${id}`, bearer(owner.token))).result).toBe("rejected");
  });

  test("revocation: removing a collaborator closes their live socket (4403) and blocks rejoining", async () => {
    const guest = await signup("WsGuest");
    const id = await mkdoc(owner.token);
    const add = await fetch(`${BASE}/api/docs/${id}/collaborators`, { method: "POST", headers: { ...j, ...bearer(owner.token) }, body: JSON.stringify({ email: "wsguest@ws.dev", role: "editor" }) });
    expect(add.status).toBe(200);
    const live = await open(`${WS}/ws?doc=${id}`, bearer(guest.token), true);
    expect(live.result).toBe("open");
    const rm = await fetch(`${BASE}/api/docs/${id}/collaborators/${guest.id}`, { method: "DELETE", headers: bearer(owner.token) });
    expect(rm.status).toBe(200);
    expect(await live.closed).toBe(4403);
    expect((await open(`${WS}/ws?doc=${id}`, bearer(guest.token))).result).toBe("rejected");
  });

  test("revocation: logout ends the user's live sockets (4401) and the old session stops working", async () => {
    const u = await signup("WsLogout");
    const id = await mkdoc(u.token);
    const live = await open(`${WS}/ws?doc=${id}`, { ...cookie(u.token), Origin: ORIGIN }, true);
    expect(live.result).toBe("open");
    const out = await fetch(`${BASE}/api/auth/logout`, { method: "POST", headers: { ...cookie(u.token), Origin: ORIGIN } });
    expect(out.status).toBe(200);
    expect(await live.closed).toBe(4401);
    expect((await open(`${WS}/ws?doc=${id}`, { ...cookie(u.token), Origin: ORIGIN })).result).toBe("rejected");
  });

  test("profile saves and avatar changes keep existing editor sockets and session credentials valid", async () => {
    const u = await signup("WsProfile");
    const id = await mkdoc(u.token);
    const headers = { ...cookie(u.token), Origin: ORIGIN };
    const live = await open(`${WS}/ws?doc=${id}`, headers, true);
    expect(live.result).toBe("open");
    let ended = false;
    void live.closed.then(() => { ended = true; });
    try {
      const changes = [
        { path: "/api/me", method: "PATCH", type: "application/json", body: JSON.stringify({ name: "Updated", bio: "Still editing", organization: "Team", location: "India" }) },
        { path: "/api/me", method: "PATCH", type: "application/json", body: JSON.stringify({ avatar: "/avatars/code-fox.svg" }) },
        { path: "/api/me/avatar", method: "PUT", type: "image/png", body: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]) },
        { path: "/api/me", method: "PATCH", type: "application/json", body: JSON.stringify({ avatar: null }) },
      ];
      for (const change of changes) {
        const saved = await fetch(`${BASE}${change.path}`, {
          method: change.method, headers: { ...headers, "Content-Type": change.type }, body: change.body,
        });
        expect(saved.status).toBe(200);
        expect(saved.headers.get("Set-Cookie")).toBeNull();
        expect((await fetch(`${BASE}/api/me`, { headers })).status).toBe(200);
        expect((await fetch(`${BASE}/api/docs`, { headers: bearer(u.token) })).status).toBe(200);
        // Let the real server's periodic session check run against the open editor.
        await Bun.sleep(600);
        expect(ended).toBe(false);
        expect(live.ws.readyState).toBe(WebSocket.OPEN);
      }
      expect((await open(`${WS}/ws?doc=${id}`, headers)).result).toBe("open");
      const out = await fetch(`${BASE}/api/auth/logout`, { method: "POST", headers });
      expect(out.status).toBe(200);
      expect(await live.closed).toBe(4401);
    } finally {
      live.ws.close();
    }
  });
});

/**
 * The periodic re-check, exercised in-process: access is removed straight in the database (as
 * could happen from another server instance), with no immediate kick.
 */
describe("live connection revalidation", () => {
  const closes: { code?: number; reason?: string }[] = [];
  const fakeConn = (docId: string, userId: string, tokenVersion: number, role: any) => {
    const rec: { code?: number; reason?: string } = {};
    closes.push(rec);
    return {
      data: { docId, userId, userName: "x", role, tokenVersion, expiresAt: Date.now() + 60000, controlled: new Set<number>() },
      close(code: number, reason: string) {
        rec.code = code;
        rec.reason = reason;
      },
      sendBinary() {},
    } as any;
  };
  async function fixture(tag: string) {
    const owner = await findOrCreateOAuthUser("google", { id: `o-${tag}-${uid()}`, email: `o-${tag}-${uid()}@t.dev`, emailVerified: true, name: "O" }, () => {});
    const guest = await findOrCreateOAuthUser("google", { id: `g-${tag}-${uid()}`, email: `g-${tag}-${uid()}@t.dev`, emailVerified: true, name: "G" }, () => {});
    const docId = uid();
    await db.run(
      `INSERT INTO documents (id, owner_id, title, category, workspace, tags, document_state, content_text, word_count, created_at, updated_at)
       VALUES ($1,$2,'T','note','','[]',NULL,'',0,$3,$3)`,
      [docId, owner.id, now()]
    );
    await db.run("INSERT INTO document_collaborators (doc_id, user_id, role, created_at) VALUES ($1,$2,'editor',$3)", [docId, guest.id, now()]);
    const room = await getRoom(docId);
    return { owner, guest, docId, room };
  }

  test("a connection that still has access is left alone and its role is refreshed", async () => {
    const { guest, docId, room } = await fixture("ok");
    const c = fakeConn(docId, guest.id, guest.token_version, "viewer");
    room.conns.add(c);
    await db.run("UPDATE document_collaborators SET role = 'editor' WHERE doc_id = $1 AND user_id = $2", [docId, guest.id]);
    expect(await revalidateConnections()).toBe(0);
    expect(c.data.role).toBe("editor");
  });

  test("collaborator removed in the DB -> closed with 4403", async () => {
    const { guest, docId, room } = await fixture("rm");
    const c = fakeConn(docId, guest.id, guest.token_version, "editor");
    room.conns.add(c);
    await db.run("DELETE FROM document_collaborators WHERE doc_id = $1 AND user_id = $2", [docId, guest.id]);
    await revalidateConnections();
    expect(closes[closes.length - 1].code).toBe(4403);
  });

  test("document soft-deleted in the DB -> everyone closed with 4403", async () => {
    const { owner, docId, room } = await fixture("del");
    const c = fakeConn(docId, owner.id, owner.token_version, "owner");
    room.conns.add(c);
    await db.run("UPDATE documents SET deleted_at = $1 WHERE id = $2", [now(), docId]);
    await revalidateConnections();
    expect(closes[closes.length - 1].code).toBe(4403);
  });

  test("session version rotated in the DB -> closed with 4401", async () => {
    const { guest, docId, room } = await fixture("tv");
    const c = fakeConn(docId, guest.id, guest.token_version, "editor");
    room.conns.add(c);
    await rotateTokenVersion(guest.id);
    await revalidateConnections();
    expect(closes[closes.length - 1].code).toBe(4401);
  });

  test("kickAllForUser closes only that user's sockets", async () => {
    const { owner, guest, docId, room } = await fixture("kick");
    const a = fakeConn(docId, guest.id, guest.token_version, "editor");
    const b = fakeConn(docId, owner.id, owner.token_version, "owner");
    room.conns.add(a);
    room.conns.add(b);
    kickAllForUser(guest.id);
    expect(closes[closes.length - 2].code).toBe(4401);
    expect(closes[closes.length - 1].code).toBeUndefined();
  });
});
