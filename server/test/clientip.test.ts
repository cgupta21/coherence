import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { normalizeIp, parseTrustedProxies, resetDebugLogCountForTesting, resolveClientIp, UNKNOWN_IP } from "../src/clientip";

const trust = (raw: string) => parseTrustedProxies(raw);

describe("client IP resolution", () => {
  test("normalizes IPv4-mapped IPv6, brackets and junk", () => {
    expect(normalizeIp("::ffff:10.0.0.5")).toBe("10.0.0.5");
    expect(normalizeIp("[::1]")).toBe("::1");
    expect(normalizeIp(" 203.0.113.9 ")).toBe("203.0.113.9");
    expect(normalizeIp("not-an-ip")).toBeNull();
    expect(normalizeIp("999.1.1.1")).toBeNull();
    expect(normalizeIp("")).toBeNull();
  });

  test("untrusted peer: X-Forwarded-For is ignored (spoofing)", () => {
    expect(resolveClientIp("198.51.100.7", "1.2.3.4", trust(""))).toBe("198.51.100.7");
    expect(resolveClientIp("198.51.100.7", "1.2.3.4", trust("10.0.0.1"))).toBe("198.51.100.7");
  });

  test("trusted peer: header is honoured, rightmost untrusted hop wins", () => {
    const t = trust("10.0.0.1, 10.0.0.2");
    expect(resolveClientIp("10.0.0.1", "203.0.113.9", t)).toBe("203.0.113.9");
    // attacker prepended 1.1.1.1; the proxy appended the real address 203.0.113.9
    expect(resolveClientIp("10.0.0.1", "1.1.1.1, 203.0.113.9", t)).toBe("203.0.113.9");
    // a chain of trusted proxies is skipped
    expect(resolveClientIp("10.0.0.1", "203.0.113.9, 10.0.0.2", t)).toBe("203.0.113.9");
  });

  test("trusted peer with a missing, malformed or all-trusted header falls back to the peer", () => {
    const t = trust("10.0.0.1");
    expect(resolveClientIp("10.0.0.1", null, t)).toBe("10.0.0.1");
    expect(resolveClientIp("10.0.0.1", "garbage", t)).toBe("10.0.0.1");
    expect(resolveClientIp("10.0.0.1", "1.1.1.1, garbage", t)).toBe("10.0.0.1");
    expect(resolveClientIp("10.0.0.1", "10.0.0.1", t)).toBe("10.0.0.1");
  });

  test("CIDR ranges (IPv4 and IPv6) and mapped peers", () => {
    const t = trust("10.0.0.0/8, 2001:db8::/32, 192.168.1.5");
    expect(t.isTrusted("10.200.3.4")).toBe(true);
    expect(t.isTrusted("11.0.0.1")).toBe(false);
    expect(t.isTrusted("2001:db8:1::5")).toBe(true);
    expect(t.isTrusted("2001:db9::1")).toBe(false);
    expect(t.isTrusted("192.168.1.5")).toBe(true);
    expect(t.isTrusted("192.168.1.6")).toBe(false);
    expect(resolveClientIp("::ffff:10.1.1.1", "198.51.100.1", t)).toBe("198.51.100.1");
    expect(parseTrustedProxies("0.0.0.0/0").isTrusted("8.8.8.8")).toBe(true);
  });

  test("invalid entries are reported and ignored (never trusted)", () => {
    const bad: string[] = [];
    const t = parseTrustedProxies("10.0.0.1, nonsense, 10.0.0.0/99, *", (e) => bad.push(e));
    expect(bad).toEqual(["nonsense", "10.0.0.0/99", "*"]);
    expect(t.size).toBe(1);
  });

  test("no verifiable peer: one shared 'unknown' bucket, headers never trusted", () => {
    expect(resolveClientIp(undefined, "1.2.3.4", trust("10.0.0.1"))).toBe(UNKNOWN_IP);
    expect(resolveClientIp(null, "1.2.3.4", trust(""))).toBe(UNKNOWN_IP);
  });

  test("DEBUG_CLIENT_IP logs first few requests when enabled, silent otherwise", () => {
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => logs.push(args.join(" "));
    try {
      // Disabled by default
      delete process.env.DEBUG_CLIENT_IP;
      resetDebugLogCountForTesting();
      resolveClientIp("10.0.0.1", "1.2.3.4", trust("10.0.0.1"));
      expect(logs.length).toBe(0);

      // Enabled: logs up to 10 times then stops
      process.env.DEBUG_CLIENT_IP = "true";
      resetDebugLogCountForTesting();
      for (let i = 0; i < 15; i++) {
        resolveClientIp("10.0.0.1", `1.2.3.${i}`, trust("10.0.0.1"));
      }
      expect(logs.length).toBe(10);
      expect(logs[0]).toContain("[clientip debug 1/10]");
      expect(logs[9]).toContain("[clientip debug 10/10]");
    } finally {
      delete process.env.DEBUG_CLIENT_IP;
      resetDebugLogCountForTesting();
      console.log = origLog;
    }
  });
});

/** End to end: real servers, real sockets, spoofed headers. */
function startServer(port: number, extra: Record<string, string>) {
  return Bun.spawn(["bun", "src/index.ts"], {
    cwd: import.meta.dir + "/..",
    env: { ...process.env, NODE_ENV: "test", DATABASE_URL: "", PGLITE_DATA_DIR: "memory://", PORT: String(port), AUTH_RATE_LIMIT_MAX: "3", ...extra },
    stdout: "ignore",
    stderr: "inherit",
  });
}
async function waitUp(port: number) {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`http://localhost:${port}/health`)).ok) return;
    } catch {}
    await Bun.sleep(100);
  }
  throw new Error("server did not start");
}
const login = (port: number, headers: Record<string, string> = {}) =>
  fetch(`http://localhost:${port}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ email: "nobody@x.dev", password: "wrong-password" }),
  }).then((r) => r.status);

describe("rate limiting end to end", () => {
  const UNTRUSTED = 4571;
  const TRUSTED = 4572;
  let a: ReturnType<typeof Bun.spawn>;
  let b: ReturnType<typeof Bun.spawn>;
  beforeAll(async () => {
    a = startServer(UNTRUSTED, {});
    b = startServer(TRUSTED, { TRUSTED_PROXIES: "127.0.0.1, ::1" });
    await Promise.all([waitUp(UNTRUSTED), waitUp(TRUSTED)]);
  }, 30_000);
  afterAll(() => {
    a.kill();
    b.kill();
  });

  test("without trusted proxies, rotating X-Forwarded-For cannot dodge the limit", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push(await login(UNTRUSTED, { "X-Forwarded-For": `203.0.113.${i + 1}` }));
    expect(statuses.slice(0, 3).every((s) => s !== 429)).toBe(true);
    expect(statuses.slice(3).every((s) => s === 429)).toBe(true);
  });

  test("with a trusted proxy, different real clients get separate buckets and one client is still limited", async () => {
    // six distinct clients through the trusted proxy: nobody is limited
    for (let i = 0; i < 6; i++) expect(await login(TRUSTED, { "X-Forwarded-For": `198.51.100.${i + 1}` })).not.toBe(429);
    // the same client repeatedly: limited after 3, even if it prepends fake addresses on the left
    const same: number[] = [];
    for (let i = 0; i < 5; i++) same.push(await login(TRUSTED, { "X-Forwarded-For": `10.9.9.${i}, 192.0.2.77` }));
    expect(same.slice(0, 3).every((s) => s !== 429)).toBe(true);
    expect(same.slice(3).every((s) => s === 429)).toBe(true);
  });
});
