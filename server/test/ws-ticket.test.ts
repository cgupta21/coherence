import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { consumeWsTicket, createWsTicket } from "../src/ticket";

describe("ticket.ts unit tests", () => {
  test("creates and consumes a valid ticket", () => {
    const deadline = Date.now() + 10000;
    const ticket = createWsTicket({ userId: "user1", tokenVersion: 0, expiresAt: deadline }, "docA", 5000);
    expect(typeof ticket).toBe("string");
    expect(consumeWsTicket(ticket, "docA")).toEqual({ userId: "user1", tokenVersion: 0, expiresAt: deadline });
  });

  test("rejects reused ticket (single-use)", () => {
    const deadline = Date.now() + 10000;
    const ticket = createWsTicket({ userId: "user1", tokenVersion: 0, expiresAt: deadline }, "docA", 5000);
    expect(consumeWsTicket(ticket, "docA")).toEqual({ userId: "user1", tokenVersion: 0, expiresAt: deadline });
    expect(consumeWsTicket(ticket, "docA")).toBeNull();
  });

  test("rejects expired ticket", async () => {
    const deadline = Date.now() + 10000;
    const ticket = createWsTicket({ userId: "user1", tokenVersion: 0, expiresAt: deadline }, "docA", 10);
    await Bun.sleep(20);
    expect(consumeWsTicket(ticket, "docA")).toBeNull();
  });

  test("rejects ticket for wrong document", () => {
    const deadline = Date.now() + 10000;
    const ticket = createWsTicket({ userId: "user1", tokenVersion: 0, expiresAt: deadline }, "docA", 5000);
    expect(consumeWsTicket(ticket, "docB")).toBeNull();
  });

  test("rejects non-existent ticket", () => {
    expect(consumeWsTicket("not-a-real-ticket", "docA")).toBeNull();
  });
});

const PORT = 4635;
const BASE = `http://localhost:${PORT}`;
const WS = `ws://localhost:${PORT}`;
const ORIGIN = "http://localhost:3000";
let proc: ReturnType<typeof Bun.spawn>;

beforeAll(async () => {
  proc = Bun.spawn(["bun", "src/index.ts"], {
    cwd: import.meta.dir + "/..",
    env: {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: "",
      PGLITE_DATA_DIR: "memory://",
      PORT: String(PORT),
      CLIENT_ORIGIN: ORIGIN,
      WS_REVALIDATE_MS: "250",
    },
    stdout: "ignore",
    stderr: "inherit",
  });
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) return;
    } catch {}
    await Bun.sleep(100);
  }
  throw new Error("server did not start");
}, 30_000);

afterAll(() => proc.kill());

const j = { "Content-Type": "application/json" };
async function signup(name: string) {
  const r = await fetch(`${BASE}/api/auth/signup`, {
    method: "POST",
    headers: j,
    body: JSON.stringify({ name, email: `${name.toLowerCase()}@ticket.dev`, password: "password123" }),
  });
  const body = (await r.json()) as any;
  const session = r.headers.getSetCookie().find((h) => h.startsWith("coherence_token="))!.split(";")[0].slice("coherence_token=".length);
  return { token: session, id: body.user.id as string };
}

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const cookie = (t: string) => ({ Cookie: `coherence_token=${t}`, Origin: ORIGIN });

async function mkdoc(token: string) {
  const r = await fetch(`${BASE}/api/docs`, {
    method: "POST",
    headers: { ...j, ...bearer(token) },
    body: JSON.stringify({ title: "WS Ticket", category: "note", workspace: "" }),
  });
  return ((await r.json()) as any).doc.id as string;
}

function open(url: string, headers?: Record<string, string>, keep = false) {
  return new Promise<{ result: "open" | "rejected"; ws: WebSocket }>((resolve) => {
    const ws = new WebSocket(url, headers ? ({ headers } as any) : undefined);
    ws.onopen = () => {
      if (!keep) ws.close();
      resolve({ result: "open", ws });
    };
    ws.onerror = () => resolve({ result: "rejected", ws });
  });
}

describe("WebSocket Auth Ticket Protocol", () => {
  let owner: { token: string; id: string };
  let stranger: { token: string; id: string };
  let doc1: string;
  let doc2: string;

  beforeAll(async () => {
    owner = await signup("TicketOwner");
    stranger = await signup("TicketStranger");
    doc1 = await mkdoc(owner.token);
    doc2 = await mkdoc(owner.token);
  });

  async function getTicket(userToken: string, docId: string) {
    const r = await fetch(`${BASE}/api/ws-ticket`, {
      method: "POST",
      headers: { ...j, Cookie: `coherence_token=${userToken}`, Origin: ORIGIN },
      body: JSON.stringify({ docId }),
    });
    return r;
  }

  test("valid ticket works", async () => {
    const res = await getTicket(owner.token, doc1);
    expect(res.status).toBe(200);
    const { ticket } = (await res.json()) as any;
    expect(typeof ticket).toBe("string");
    expect(ticket.length).toBeGreaterThan(10);

    const wsRes = await open(`${WS}/ws?doc=${doc1}&ticket=${ticket}`, { Origin: ORIGIN });
    expect(wsRes.result).toBe("open");
  });

  test("reused ticket rejected", async () => {
    const res = await getTicket(owner.token, doc1);
    const { ticket } = (await res.json()) as any;

    // First use must succeed
    const first = await open(`${WS}/ws?doc=${doc1}&ticket=${ticket}`, { Origin: ORIGIN });
    expect(first.result).toBe("open");

    // Second use must be rejected (single-use consumed)
    const second = await open(`${WS}/ws?doc=${doc1}&ticket=${ticket}`, { Origin: ORIGIN });
    expect(second.result).toBe("rejected");
  });

  test("expired ticket rejected", async () => {
    // Generate an already-expired ticket
    const expiredTicket = createWsTicket({ userId: owner.id, tokenVersion: 0, expiresAt: Date.now() + 10000 }, doc1, -1000);
    const wsRes = await open(`${WS}/ws?doc=${doc1}&ticket=${expiredTicket}`, { Origin: ORIGIN });
    expect(wsRes.result).toBe("rejected");
  });

  test("ticket for another document rejected", async () => {
    // Request ticket bound to doc1
    const res = await getTicket(owner.token, doc1);
    const { ticket } = (await res.json()) as any;

    // Attempt to connect to doc2 with doc1's ticket
    const wsRes = await open(`${WS}/ws?doc=${doc2}&ticket=${ticket}`, { Origin: ORIGIN });
    expect(wsRes.result).toBe("rejected");
  });

  test("user without access cannot obtain a ticket", async () => {
    const res = await getTicket(stranger.token, doc1);
    expect(res.status).toBe(403);
  });

  test("a ticket cannot be combined with a different authenticated user", async () => {
    const { ticket } = await (await getTicket(owner.token, doc1)).json() as any;
    expect((await open(`${WS}/ws?doc=${doc1}&ticket=${ticket}`,bearer(stranger.token))).result).toBe("rejected");
    expect((await open(`${WS}/ws?doc=${doc1}&ticket=${ticket}`)).result).toBe("rejected");
  });

  test("ticket handshake with a foreign Origin is rejected", async () => {
    const res = await getTicket(owner.token, doc1);
    const { ticket } = (await res.json()) as any;
    const wsRes = await open(`${WS}/ws?doc=${doc1}&ticket=${ticket}`, { Origin: "https://evil.example" });
    expect(wsRes.result).toBe("rejected");
  });

  test("logout rejects an unused ticket and old credentials across two devices", async () => {
    const account = await signup("TicketLogout");
    const id = await mkdoc(account.token);
    const { ticket } = await (await getTicket(account.token, id)).json() as any;
    const devices = await Promise.all([open(`${WS}/ws?doc=${id}`, bearer(account.token), true), open(`${WS}/ws?doc=${id}`, bearer(account.token), true)]);
    const closed = devices.map(({ws}) => new Promise<number>(r => { ws.onclose = e => r(e.code); }));
    expect((await fetch(BASE+"/api/auth/logout",{method:"POST",headers:cookie(account.token)})).status).toBe(200);
    expect(await Promise.all(closed)).toEqual([4401,4401]);
    expect((await open(`${WS}/ws?doc=${id}&ticket=${ticket}`)).result).toBe("rejected");
    expect((await open(`${WS}/ws?doc=${id}`,bearer(account.token))).result).toBe("rejected");
  });
});
