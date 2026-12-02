import { testFetch as fetch } from "./process-helper";
import { assertPortAvailable, stopChild, waitForHealth } from "./process-helper";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { checkRateLimitForTesting, resetRateLimitsForTesting } from "../src/api";

const PORT = 4556;
const BASE = `http://localhost:${PORT}`;
let proc: ReturnType<typeof Bun.spawn>;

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
      AUTH_RATE_LIMIT_MAX: "1000",
      CLIENT_ORIGIN: "http://localhost:3000",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  await waitForHealth(proc, PORT);
});
afterAll(async () => { await stopChild(proc); });

const api = async (
  path: string,
  token: string | null,
  method = "GET",
  body?: unknown,
  extraHeaders: Record<string, string> = {},
) => {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const session = res.headers
    .getSetCookie()
    .find((h) => h.startsWith("coherence_token=") && !/Max-Age=0/i.test(h))
    ?.split(";")[0]
    .slice("coherence_token=".length);
  return { status: res.status, data: (await res.json()) as any, session };
};

const signup = async (name: string) => {
  const r = await api("/api/auth/signup", null, "POST", {
    name,
    email: `${name.toLowerCase()}@security-test.dev`,
    password: "password123",
  });
  expect(r.status).toBe(200);
  expect(r.data.token).toBeUndefined(); // the JWT is only ever in the HttpOnly cookie
  return r.session as string;
};

describe("Security: Authorization (IDOR)", () => {
  test("user cannot read another user's document", async () => {
    const tokenA = await signup("UserA");
    const tokenB = await signup("UserB");

    // User A creates a document
    const createRes = await api(
      "/api/docs",
      tokenA,
      "POST",
      { title: "Private Doc", category: "doc" },
    );
    expect(createRes.status).toBe(200);
    const docId = createRes.data.doc.id;

    // User B tries to read User A's document
    const readRes = await api(`/api/docs/${docId}`, tokenB, "GET");
    expect(readRes.status).toBe(404); // Not found (no access)
  });

  test("user cannot update another user's document", async () => {
    const tokenA = await signup("UserA2");
    const tokenB = await signup("UserB2");

    const createRes = await api(
      "/api/docs",
      tokenA,
      "POST",
      { title: "Private Doc 2", category: "doc" },
    );
    expect(createRes.status).toBe(200);
    const docId = createRes.data.doc.id;

    // User B tries to star User A's document
    const patchRes = await api(`/api/docs/${docId}`, tokenB, "PATCH", {
      starred: true,
    });
    expect(patchRes.status).toBe(404); // No access
  });

  test("user cannot delete another user's document", async () => {
    const tokenA = await signup("UserA3");
    const tokenB = await signup("UserB3");

    const createRes = await api(
      "/api/docs",
      tokenA,
      "POST",
      { title: "Private Doc 3", category: "doc" },
    );
    expect(createRes.status).toBe(200);
    const docId = createRes.data.doc.id;

    // User B tries to delete User A's document
    const delRes = await api(`/api/docs/${docId}`, tokenB, "DELETE");
    expect(delRes.status).toBe(403); // Forbidden (no access)
  });

  test("owner can read their own document", async () => {
    const tokenA = await signup("UserA4");

    const createRes = await api(
      "/api/docs",
      tokenA,
      "POST",
      { title: "Own Doc", category: "doc" },
    );
    expect(createRes.status).toBe(200);
    const docId = createRes.data.doc.id;

    const readRes = await api(`/api/docs/${docId}`, tokenA, "GET");
    expect(readRes.status).toBe(200);
    expect(readRes.data.doc.title).toBe("Own Doc");
  });
});

describe("Security: CSRF Origin/Referer check", () => {
  test("POST with matching Origin header is allowed", async () => {
    const token = await signup("CSRFUser");
    const res = await api(
      "/api/docs",
      token,
      "POST",
      { title: "CSRF Test", category: "doc" },
      { Origin: "http://localhost:3000" },
    );
    expect(res.status).toBe(200);
  });

  test("POST with different Origin header is allowed for Bearer token auth (no cookie CSRF)", async () => {
    const token = await signup("CSRFUser2");
    const res = await api(
      "/api/docs",
      token,
      "POST",
      { title: "CSRF Test 2", category: "doc" },
      { Origin: "http://evil.com" },
    );
    expect(res.status).toBe(200);
  });

  test("POST with different Referer header is allowed for Bearer token auth (no cookie CSRF)", async () => {
    const token = await signup("CSRFUser3");
    const res = await api(
      "/api/docs",
      token,
      "POST",
      { title: "CSRF Test 3", category: "doc" },
      { Referer: "http://evil.com/" },
    );
    expect(res.status).toBe(200);
  });

  test("GET requests are not subject to Origin check", async () => {
    const token = await signup("CSRFUser4");
    const createRes = await api(
      "/api/docs",
      token,
      "POST",
      { title: "GET Test", category: "doc" },
      { Origin: "http://localhost:3000" },
    );
    expect(createRes.status).toBe(200);
    const docId = createRes.data.doc.id;

    // GET with different origin should still work (no state change)
    const readRes = await api(`/api/docs/${docId}`, token, "GET", undefined, {
      Origin: "http://evil.com",
    });
    expect(readRes.status).toBe(200);
  });
});

describe("Security: Rate limiting", () => {
  beforeEach(() => {
    resetRateLimitsForTesting();
  });

  const TEST_MAX = 3;

  test("rate limit rejects requests after max", async () => {
    const ip = "127.0.0.1";
    const results = [];
    for (let i = 0; i < 6; i++) {
      const rl = checkRateLimitForTesting("auth", ip, TEST_MAX);
      results.push(rl.allowed);
    }
    const allowed = results.filter(Boolean).length;
    const denied = results.filter((x) => !x).length;
    expect(allowed).toBe(TEST_MAX);
    expect(denied).toBeGreaterThan(0);
  });

  test("different IPs have separate rate limits", async () => {
    const rl1 = checkRateLimitForTesting("auth", "1.1.1.1", TEST_MAX);
    const rl2 = checkRateLimitForTesting("auth", "2.2.2.2", TEST_MAX);
    expect(rl1.allowed).toBe(true);
    expect(rl2.allowed).toBe(true);
  });

  test("rate limit resets after reset", async () => {
    const ip = "127.0.0.1";
    // Exhaust the limit
    for (let i = 0; i < TEST_MAX; i++) {
      checkRateLimitForTesting("auth", ip, TEST_MAX);
    }
    const blocked = checkRateLimitForTesting("auth", ip, TEST_MAX);
    expect(blocked.allowed).toBe(false);

    // Reset and verify
    resetRateLimitsForTesting();
    const allowed = checkRateLimitForTesting("auth", ip, TEST_MAX);
    expect(allowed.allowed).toBe(true);
  });
});

describe("Security: Input validation", () => {
  test("oversized JSON body is rejected", async () => {
    const token = await signup("BodySizeUser");
    const bigBody = { title: "x".repeat(2000000), category: "doc" }; // ~2MB
    const res = await api("/api/docs", token, "POST", bigBody);
    // Should be rejected by body size limit (413)
    expect([413, 400]).toContain(res.status);
  });

  test("invalid JSON body is rejected", async () => {
    const token = await signup("InvalidJSONUser");
    const res = await fetch(BASE + "/api/docs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        Origin: "http://localhost:3000",
      },
      body: "not valid json{{{",
    });
    expect(res.status).toBe(400);
  });

  test("missing auth token returns 401", async () => {
    const res = await api("/api/me", null, "GET");
    expect(res.status).toBe(401);
  });
});

describe("Security: CORS headers", () => {
  test("browser media preflight permits the upload filename and credentials", async () => {
    const res = await fetch(BASE + "/api/docs/doc1/media", {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:3000",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,x-file-name",
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:3000");
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    const allowed = res.headers.get("Access-Control-Allow-Headers")!.toLowerCase().split(/,\s*/);
    expect(allowed).toContain("content-type");
    expect(allowed).toContain("x-file-name");
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("POST");
  });

  test("CORS header matches exact origin, not wildcard", async () => {
    const res = await fetch(BASE + "/api/docs", {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:3000",
        "Access-Control-Request-Method": "POST",
      },
    });
    const allowOrigin = res.headers.get("Access-Control-Allow-Origin");
    expect(allowOrigin).toBe("http://localhost:3000");
    expect(allowOrigin).not.toBe("*");
  });
});

describe("login and signup responses never contain the session JWT", () => {
  const post = (path: string, body: unknown) =>
    fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  test("signup: profile only in the body, JWT only in the HttpOnly cookie", async () => {
    const res = await post("/api/auth/signup", { name: "NoTok", email: "notok@security-test.dev", password: "password123" });
    expect(res.status).toBe(200);
    const raw = await res.text();
    const body = JSON.parse(raw);
    expect(Object.keys(body)).toEqual(["user"]);
    expect(body.user.email).toBe("notok@security-test.dev");
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith("coherence_token="))!;
    expect(cookie).toMatch(/HttpOnly/i);
    const jwt = cookie.split(";")[0].slice("coherence_token=".length);
    expect(jwt.split(".").length).toBe(3);
    expect(raw).not.toContain(jwt); // nowhere in the body, under any key
  });

  test("login: same guarantee, and the cookie it sets authenticates", async () => {
    const res = await post("/api/auth/login", { email: "notok@security-test.dev", password: "password123" });
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(Object.keys(JSON.parse(raw))).toEqual(["user"]);
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith("coherence_token="))!;
    expect(cookie).toMatch(/HttpOnly/i);
    const jwt = cookie.split(";")[0].slice("coherence_token=".length);
    expect(raw).not.toContain(jwt);
    const me = await fetch(`${BASE}/api/me`, { headers: { Cookie: `coherence_token=${jwt}` } });
    expect(me.status).toBe(200);
  });
});
