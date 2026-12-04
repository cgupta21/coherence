import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readinessMessage, readinessUrl, warmServer } from "../src/lib/readiness";
import { api, ApiError, NetworkError, request, setUnauthorizedHandler } from "../src/lib/api";
import { authenticationFeedback } from "../src/lib/authFeedback";

test("readiness routing, coalescing, failure, retry, offline and bounded body reads", async () => {
  const original = globalThis.fetch;
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let calls = 0;
  assert.equal(readinessUrl(""), "/api/health");
  assert.equal(readinessUrl("http://localhost:4000/"), "http://localhost:4000/api/health");
  try {
    globalThis.fetch = async (_url, options) => {
      calls++;
      assert.equal(_url, readinessUrl());
      assert.equal(options?.credentials, "omit");
      assert.equal(options?.cache, "no-store");
      await new Promise(r => setTimeout(r, 30));
      return new Response("ok");
    };
    const first = warmServer({ force: true });
    assert.equal(first, warmServer({ force: true }));
    assert.equal((await first).state, "ready");
    await warmServer(); assert.equal(calls, 1);
    globalThis.fetch = async () => new Response("starting", { status: 503 });
    assert.equal((await warmServer({ force: true })).state, "unavailable");
    globalThis.fetch = async () => { throw new TypeError("sensitive backend details"); };
    assert.equal((await warmServer({ force: true })).state, "network-error");
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: false } });
    assert.equal((await warmServer({ force: true })).state, "offline");
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
    // Native fetch proves that the deadline also covers an unfinished response body.
    const server = createServer((_req, res) => { res.writeHead(200); res.write("o"); });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const address = server.address() as { port: number };
    globalThis.fetch = (_url, options) => original(`http://127.0.0.1:${address.port}`, options);
    try {
      assert.equal((await warmServer({ force: true, timeoutMs: 80 })).state, "timeout");
      await assert.rejects(request("/api/auth/login", "POST", {}, { timeoutMs: 80 }), (e: unknown) => e instanceof NetworkError && e.kind === "timeout");
    } finally { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); }
    globalThis.fetch = async () => new Response("ok");
    assert.equal((await warmServer({ force: true })).state, "ready");
    assert.equal(readinessMessage("checking"), "Getting things ready…");
    assert.equal(readinessMessage("ready"), "");
    assert.equal(readinessMessage("unavailable"), "Unable to connect. Please try again.");
    assert.equal(readinessMessage("timeout"), "Unable to connect. Please try again.");
    assert.equal(readinessMessage("network-error"), "Unable to connect. Please try again.");
  } finally {
    globalThis.fetch = original;
    if (navigatorDescriptor) Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
});

test("authentication feedback separates causes without disclosing raw errors", () => {
  for (const status of [401, 409, 429, 502, 503, 500]) {
    const message = authenticationFeedback(new ApiError(status, "private connection string"));
    assert.ok(message.length > 15); assert.ok(!message.includes("private"));
  }
  assert.match(authenticationFeedback(new ApiError(401, "x")), /incorrect/);
  assert.match(authenticationFeedback(new ApiError(503, "x")), /starting/);
  assert.match(authenticationFeedback(new NetworkError("x", "timeout")), /timed out/);
  assert.match(authenticationFeedback(new NetworkError("x")), /Cannot reach/);
});

test("wrong credentials do not trigger the protected-session expiry handler", async () => {
  const original = globalThis.fetch;
  let expiries = 0;
  setUnauthorizedHandler(() => { expiries++; });
  globalThis.fetch = async () => new Response('{"error":"Unauthorized"}', { status: 401 });
  try {
    await assert.rejects(api.login({ email: "fixture@example.test", password: "fixture" }), ApiError);
    assert.equal(expiries, 0);
    await assert.rejects(request("/api/docs"), ApiError);
    assert.equal(expiries, 1);
  } finally { globalThis.fetch = original; setUnauthorizedHandler(null); }
});

test("authentication palette meets normal-text and focus contrast targets", () => {
  const luminance = (hex: string) => {
    const rgb = hex.match(/\w\w/g)!.map(v => parseInt(v, 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  };
  const ratio = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
  for (const [foreground, background] of [["FFFFFF", "98532F"], ["98958A", "191A18"], ["D8C7A5", "131413"], ["F3C6AA", "191A18"], ["6B685F", "FFFFFF"]]) assert.ok(ratio(foreground, background) >= 4.5, `${foreground}/${background}`);
  for (const background of ["FFFFFF", "131413", "191A18"]) assert.ok(ratio("B86B3C", background) >= 3);
});
