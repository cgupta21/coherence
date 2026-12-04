import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname, basename } from "node:path";
import vm from "node:vm";
import { contentSecurityPolicy } from "../security/csp";
import { loadBuildPolicy, validateBuildPolicy } from "../security/build-policy";
import { collectInlineScripts } from "../../scripts/csp-build-lib.mjs";
const base = { apiOrigin: "https://api.example.test", wsOrigin: "wss://api.example.test" };
test("production removes evaluation, handlers, objects and blob workers while retaining static hydration", () => {
  const csp = contentSecurityPolicy({ ...base, production: true, scriptHashes: ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="] });
  assert.ok(!csp.includes("unsafe-eval")); assert.ok(csp.includes("script-src-attr 'none'")); assert.ok(csp.includes("object-src 'none'")); assert.match(csp, /worker-src 'self';/); assert.match(csp, /script-src 'self' 'sha256-/); assert.ok(!/script-src [^;]*unsafe-inline/.test(csp));
});

test("build policy rejects incomplete, malformed, duplicate or empty hash inventories", () => {
  const valid = { format: 1, state: "ready", buildId: "a".repeat(32), scriptHashes: ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="] };
  assert.deepEqual(validateBuildPolicy(valid), valid);
  for (const patch of [{ state: "collecting" }, { buildId: "wrong" }, { scriptHashes: [] }, { scriptHashes: ["bad hash"] }, { scriptHashes: [...valid.scriptHashes, ...valid.scriptHashes] }]) assert.throws(() => validateBuildPolicy({ ...valid, ...patch }));
});

test("startup refuses missing policy, failed verification, a different build, stale HTML and changed serialized headers", () => {
  const parent = resolve("../.cache"); mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(resolve(parent, "csp-policy-test-"));
  try {
    assert.throws(() => loadBuildPolicy("phase-production-server", directory));
    mkdirSync(resolve(directory, "security/.generated"), { recursive: true });
    mkdirSync(resolve(directory, ".next/server/app"), { recursive: true });
    const html = "<script>window.harmless=true</script>", buildId = "a".repeat(32);
    const policy = { format: 1, state: "ready", buildId, scriptHashes: ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="] };
    const csp = contentSecurityPolicy({ ...base, production: true, scriptHashes: policy.scriptHashes });
    const verification = { state: "verified", buildId, scriptHashes: policy.scriptHashes, headers: { csp }, pages: [{ file: "server/app/index.html", sha256: createHash("sha256").update(html).digest("hex") }] };
    const write = (file: string, value: unknown) => writeFileSync(resolve(directory, file), JSON.stringify(value));
    write("security/.generated/csp-policy.json", policy);
    write("security/.generated/csp-verification.json", verification);
    writeFileSync(resolve(directory, ".next/BUILD_ID"), buildId);
    writeFileSync(resolve(directory, ".next/server/app/index.html"), html);
    write(".next/routes-manifest.json", { headers: [{ headers: [{ key: "Content-Security-Policy", value: csp }] }] });
    assert.deepEqual(loadBuildPolicy("phase-production-server", directory), policy);
    write("security/.generated/csp-verification.json", { ...verification, state: "failed" });
    assert.throws(() => loadBuildPolicy("phase-production-server", directory));
    write("security/.generated/csp-verification.json", verification);
    writeFileSync(resolve(directory, ".next/BUILD_ID"), "b".repeat(32));
    assert.throws(() => loadBuildPolicy("phase-production-server", directory));
    writeFileSync(resolve(directory, ".next/BUILD_ID"), buildId);
    writeFileSync(resolve(directory, ".next/server/app/index.html"), "<script>window.changed=true</script>");
    assert.throws(() => loadBuildPolicy("phase-production-server", directory));
    writeFileSync(resolve(directory, ".next/server/app/index.html"), html);
    write(".next/routes-manifest.json", { headers: [{ headers: [{ key: "Content-Security-Policy", value: "script-src 'unsafe-inline'" }] }] });
    assert.throws(() => loadBuildPolicy("phase-production-server", directory));
  } finally {
    if (dirname(directory) !== parent || !basename(directory).startsWith("csp-policy-test-")) throw new Error("Unexpected disposable test path");
    rmSync(directory, { recursive: true });
  }
});
test("scoped build artifacts under .next/server are hashed and incomplete route coverage is rejected", () => {
  const parent = resolve("../.cache"); mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(resolve(parent, "csp-scoped-test-"));
  try {
    mkdirSync(resolve(directory, "security/.generated"), { recursive: true });
    mkdirSync(resolve(directory, ".next/server/pages"), { recursive: true });
    writeFileSync(resolve(directory, "package.json"), JSON.stringify({ name: "csp-scoped-test" }));
    mkdirSync(resolve(directory, "node_modules/jsdom"), { recursive: true });
    writeFileSync(resolve(directory, "node_modules/jsdom/index.js"), `module.exports = require(${JSON.stringify(resolve("node_modules/jsdom"))});\n`);
    writeFileSync(resolve(directory, ".next/app-path-routes-manifest.json"), JSON.stringify({
      "/page": "/",
      "/app/page": "/app",
    }));
    const scriptA = "console.log('root')";
    const scriptB = "console.log('app')";
    const htmlA = `<html><script>${scriptA}</script></html>`;
    const htmlB = `<html><script>${scriptB}</script></html>`;
    const html404 = `<html><script>console.log('404')</script></html>`;
    const html500 = `<html><script>console.log('500')</script></html>`;
    writeFileSync(resolve(directory, ".next/server/pages/404.html"), html404);
    writeFileSync(resolve(directory, ".next/server/pages/500.html"), html500);
    // Missing /page and /app/page HTML files -> must fail coverage check with actual missing routes
    assert.throws(() => collectInlineScripts(directory), /missing route\(s\): \/, \/app/i);
    // Scoped build artifacts placed under .next/server/route-cache/APP_PAGE/... -> must be collected and verified
    mkdirSync(resolve(directory, ".next/server/route-cache/APP_PAGE/hash1/$"), { recursive: true });
    mkdirSync(resolve(directory, ".next/server/route-cache/APP_PAGE/hash2/$"), { recursive: true });
    writeFileSync(resolve(directory, ".next/server/route-cache/APP_PAGE/hash1/$.html"), htmlA);
    writeFileSync(resolve(directory, ".next/server/route-cache/APP_PAGE/hash1/$.meta"), JSON.stringify({ routeCache: { owner: { sourceRoute: "/page" } } }));
    writeFileSync(resolve(directory, ".next/server/route-cache/APP_PAGE/hash2/$/app.html"), htmlB);
    writeFileSync(resolve(directory, ".next/server/route-cache/APP_PAGE/hash2/$/app.meta"), JSON.stringify({ routeCache: { owner: { sourceRoute: "/app/page" } } }));
    const collected = collectInlineScripts(directory);
    assert.equal(collected.pages.length, 4);
    assert.ok(collected.pages.some((p: { file: string }) => p.file === "server/route-cache/APP_PAGE/hash1/$.html"));
    assert.ok(collected.pages.some((p: { file: string }) => p.file === "server/route-cache/APP_PAGE/hash2/$/app.html"));
    const buildId = "c".repeat(32);
    const policy = { format: 1, state: "ready", buildId, scriptHashes: collected.scriptHashes };
    const csp = contentSecurityPolicy({ ...base, production: true, scriptHashes: policy.scriptHashes });
    writeFileSync(resolve(directory, "security/.generated/csp-policy.json"), JSON.stringify(policy));
    writeFileSync(resolve(directory, "security/.generated/csp-verification.json"), JSON.stringify({ state: "verified", buildId, scriptHashes: policy.scriptHashes, headers: { csp }, pages: collected.pages }));
    writeFileSync(resolve(directory, ".next/BUILD_ID"), buildId);
    writeFileSync(resolve(directory, ".next/routes-manifest.json"), JSON.stringify({ headers: [{ headers: [{ key: "Content-Security-Policy", value: csp }] }] }));
    assert.deepEqual(loadBuildPolicy("phase-production-server", directory), policy);
    // Traversal path outside server/ must still be rejected
    writeFileSync(resolve(directory, "security/.generated/csp-verification.json"), JSON.stringify({ state: "verified", buildId, scriptHashes: policy.scriptHashes, headers: { csp }, pages: [{ file: "server/../package.json", sha256: "0".repeat(64) }] }));
    assert.throws(() => loadBuildPolicy("phase-production-server", directory));
  } finally {
    if (dirname(directory) !== parent || !basename(directory).startsWith("csp-scoped-test-")) throw new Error("Unexpected disposable test path");
    rmSync(directory, { recursive: true });
  }
});
test("development keeps debugging evaluation and policies retain API, WS, local worker and media access", () => {
  const csp = contentSecurityPolicy({ ...base, production: false });
  assert.ok(csp.includes("unsafe-eval")); assert.ok(csp.includes("worker-src 'self' blob:")); assert.ok(csp.includes("connect-src 'self' https://api.example.test wss://api.example.test")); assert.ok(csp.includes("frame-src 'self' blob: https://api.example.test")); assert.ok(csp.includes("form-action 'self'")); assert.ok(csp.includes("font-src 'self'"));
});
test("report-only experiments distinguish the legacy enforcing policy and stricter inline candidate", () => {
  assert.ok(contentSecurityPolicy({ ...base, production: true, legacy: true }).includes("unsafe-eval"));
  const strict = contentSecurityPolicy({ ...base, production: true, inlineScripts: false }); assert.ok(!strict.includes("unsafe-eval")); assert.ok(!strict.split(";")[1].includes("unsafe-inline"));
  const styles = contentSecurityPolicy({ ...base, production: true, inlineStyles: false });
  assert.ok(styles.includes("style-src-elem 'self'"));
  assert.ok(styles.includes("style-src-attr 'none'"));
});
test("offline shell eligibility refuses old permissive CSP headers and private responses", () => {
  const scope = { self: { addEventListener() {} }, URL, Response };
  const sandbox = vm.createContext(scope);
  vm.runInContext(readFileSync("public/sw.js", "utf8") + "\nthis.checkPublic = publicResponse;", sandbox);
  const check = (sandbox as unknown as { checkPublic: (response: Response, url: string, kind: string) => boolean }).checkPublic;
  const url = "https://app.example.test/app";
  function response(extra: Record<string, string>) { const r = new Response("public shell", { headers: { "Content-Type": "text/html", "X-Coherence-Public-Shell": "1", ...extra } }); Object.defineProperty(r, "url", { value: url }); return r; }
  const csp = contentSecurityPolicy({ ...base, production: true, scriptHashes: ["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="] });
  assert.equal(check(response({ "Content-Security-Policy": csp }), url, "document"), false);
  assert.equal(check(response({ "X-Coherence-CSP": "2", "Content-Security-Policy": csp }), url, "document"), true);
  assert.equal(check(response({ "X-Coherence-CSP": "1", "Content-Security-Policy": csp }), url, "document"), false);
  assert.equal(check(response({ "X-Coherence-CSP": "2", "Content-Security-Policy": csp + "; script-src 'unsafe-eval'" }), url, "document"), false);
  assert.equal(check(response({ "X-Coherence-CSP": "2", "Content-Security-Policy": csp, "Cache-Control": "private, no-store" }), url, "document"), false);
  assert.equal(check(response({ "X-Coherence-CSP": "2", "Content-Security-Policy": csp, "Content-Security-Policy-Report-Only": "script-src 'self'" }), url, "document"), false);
  assert.equal(check(response({ "X-Coherence-CSP": "2", "Content-Security-Policy": contentSecurityPolicy({ ...base, production: true }) }), url, "document"), false);
});
