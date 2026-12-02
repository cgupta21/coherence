import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { contentSecurityPolicy } from "../security/csp";
const base = { apiOrigin: "https://api.example.test", wsOrigin: "wss://api.example.test" };
test("production removes evaluation, handlers, objects and blob workers while retaining static hydration", () => {
  const csp = contentSecurityPolicy({ ...base, production: true });
  assert.ok(!csp.includes("unsafe-eval")); assert.ok(csp.includes("script-src-attr 'none'")); assert.ok(csp.includes("object-src 'none'")); assert.match(csp, /worker-src 'self';/); assert.match(csp, /script-src 'self' 'unsafe-inline';/);
});
test("development keeps debugging evaluation and policies retain API, WS, local worker and media access", () => {
  const csp = contentSecurityPolicy({ ...base, production: false });
  assert.ok(csp.includes("unsafe-eval")); assert.ok(csp.includes("worker-src 'self' blob:")); assert.ok(csp.includes("connect-src 'self' https://api.example.test wss://api.example.test")); assert.ok(csp.includes("frame-src 'self' blob: https://api.example.test")); assert.ok(csp.includes("form-action 'self'")); assert.ok(csp.includes("font-src 'self'"));
});
test("report-only experiments distinguish the legacy enforcing policy and stricter inline candidate", () => {
  assert.ok(contentSecurityPolicy({ ...base, production: true, legacy: true }).includes("unsafe-eval"));
  const strict = contentSecurityPolicy({ ...base, production: true, inlineScripts: false }); assert.ok(!strict.includes("unsafe-eval")); assert.ok(!strict.split(";")[1].includes("unsafe-inline"));
});
test("offline shell eligibility refuses old permissive CSP headers and private responses", () => {
  const scope = { self: { addEventListener() {} }, URL, Response };
  const sandbox = vm.createContext(scope);
  vm.runInContext(readFileSync("public/sw.js", "utf8") + "\nthis.checkPublic = publicResponse;", sandbox);
  const check = (sandbox as unknown as { checkPublic: (response: Response, url: string, kind: string) => boolean }).checkPublic;
  const url = "https://app.example.test/app";
  function response(extra: Record<string, string>) { const r = new Response("public shell", { headers: { "Content-Type": "text/html", "X-Coherence-Public-Shell": "1", ...extra } }); Object.defineProperty(r, "url", { value: url }); return r; }
  const csp = contentSecurityPolicy({ ...base, production: true });
  assert.equal(check(response({ "Content-Security-Policy": csp }), url, "document"), false);
  assert.equal(check(response({ "X-Coherence-CSP": "1", "Content-Security-Policy": csp }), url, "document"), true);
  assert.equal(check(response({ "X-Coherence-CSP": "1", "Content-Security-Policy": csp + "; script-src 'unsafe-eval'" }), url, "document"), false);
  assert.equal(check(response({ "X-Coherence-CSP": "1", "Content-Security-Policy": csp, "Cache-Control": "private, no-store" }), url, "document"), false);
});
