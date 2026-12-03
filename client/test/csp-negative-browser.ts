/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { BrowserContext } from "@playwright/test";
import { sha256 } from "./csp-inventory";

/** Parser-executed local fixtures; DevTools is used only to observe outcomes. */
export async function negativePolicies(context: BrowserContext, origin: string, enforcing: string) {
  const results: any[] = [];
  const driver = `window.probe={driver:true};
    try{Function('window.probe.eval=true')()}catch{}
    const b=document.createElement('button');b.setAttribute('onclick','window.probe.handler=true');document.body.append(b);b.click();
    const s=document.createElement('script');s.src='http://127.0.0.1:4690/external.js';document.head.append(s);
    try{new Worker('data:text/javascript,postMessage(1)').onmessage=()=>window.probe.worker=true}catch{}
    const o=document.createElement('object');o.data='http://127.0.0.1:4690/object.html';document.body.append(o);
    const f=document.createElement('iframe');f.src='http://127.0.0.1:4690/frame.html';document.body.append(f);
    new FontFace('ForbiddenFixture','url(http://127.0.0.1:4690/font.woff2)').load().then(()=>window.probe.font=true).catch(()=>{});
    const sink=document.createElement('iframe');sink.name='formSink';document.body.append(sink);
    const form=document.createElement('form');form.action='http://127.0.0.1:4690/form';form.target='formSink';document.body.append(form);form.submit();`;
  async function fixture(name: string, policy: string, html: string) {
    const page = await context.newPage(), requests: string[] = [];
    await page.addInitScript(() => {
      (window as any).fixtureViolations = [];
      document.addEventListener("securitypolicyviolation", e => (window as any).fixtureViolations.push({ directive: e.effectiveDirective, disposition: e.disposition, category: e.blockedURI.startsWith("http") ? "external" : e.blockedURI }));
    });
    await page.route("http://127.0.0.1:4690/**", async route => {
      requests.push(new URL(route.request().url()).pathname);
      await route.fulfill({ status: 200, contentType: "text/javascript", body: "window.probe.external=true" });
    });
    await page.route(origin + "/csp-fixture-driver.js", route => route.fulfill({ status: 200, contentType: "text/javascript", body: driver }));
    const url = origin + "/terms-of-service?csp-fixture=" + name;
    await page.route(url, route => route.fulfill({ status: 200, headers: { "Content-Type": "text/html", "Content-Security-Policy": policy, "X-Content-Type-Options": "nosniff" }, body: "<!doctype html><html><head></head><body>" + html + "</body></html>" }));
    await page.goto(url); await page.waitForTimeout(600);
    const observed = await page.evaluate(() => ({ probe: (window as any).probe || {}, allowed: !!(window as any).hashAllowed, stale: !!(window as any).staleAllowed, wrongNonce: !!(window as any).wrongNonce, violations: (window as any).fixtureViolations }));
    await page.close(); return { name, ...observed, requests };
  }
  const unauthorized = "window.probe.inline=true";
  // Initialize probe in the driver before the unauthorized parser script.
  const body = `<script>${driver}</script><script>${unauthorized}</script>`;
  const actual = await fixture("actual-policy", enforcing, `<script src="/csp-fixture-driver.js"></script><script>${unauthorized}</script>`);
  assert.equal(actual.probe.driver, true);
  assert.equal(!!actual.probe.inline, /script-src [^;]*'unsafe-inline'/.test(enforcing), "Record the actual inline-script outcome");
  for (const field of ["eval", "handler", "external", "worker", "font"]) assert.equal(!!actual.probe[field], false, field);
  assert.deepEqual(actual.requests, []);
  for (const directive of ["script-src", "script-src-attr", "script-src-elem", "worker-src", "object-src", "frame-src", "font-src", "form-action"]) assert.ok(actual.violations.some((v: any) => v.directive === directive && v.disposition === "enforce"), directive);
  results.push(actual);

  const hashPolicy = enforcing.replace(/script-src [^;]+/, `script-src 'self' 'sha256-${sha256(driver)}'`);
  const hashed = await fixture("proposed-hashes", hashPolicy, body);
  assert.equal(hashed.probe.driver, true); assert.equal(!!hashed.probe.inline, false);
  assert.deepEqual(hashed.requests, []); results.push(hashed);
  const valid = "window.hashAllowed=true";
  const currentHash = enforcing.replace(/script-src [^;]+/, `script-src 'self' 'sha256-${sha256(valid)}'`);
  const correct = await fixture("correct-hash", currentHash, `<script>${valid}</script>`);
  assert.equal(correct.allowed, true); results.push(correct);
  const stale = await fixture("stale-hash-html-pair", currentHash, "<script>window.staleAllowed=true</script>");
  assert.equal(stale.stale, false); assert.ok(stale.violations.some((v: any) => v.directive === "script-src-elem")); results.push(stale);
  const nonce = randomBytes(24).toString("base64");
  const noncePolicy = enforcing.replace(/script-src [^;]+/, `script-src 'self' 'nonce-${nonce}'`);
  const nonceResult = await fixture("request-nonce-model", noncePolicy, `<script nonce="${nonce}">${valid}</script><script nonce="incorrect-fixture-nonce">window.wrongNonce=true</script>`);
  assert.equal(nonceResult.allowed, true); assert.equal(nonceResult.wrongNonce, false); results.push(nonceResult);

  const parent = await context.newPage();
  await parent.route(origin + "/csp-parent-driver.js", route => route.fulfill({ status: 200, contentType: "text/javascript", body: 'window.embeddedMarker=false;addEventListener("message",e=>{if(e.data==="embedded-fixture")window.embeddedMarker=true})' }));
  await parent.route(origin + "/csp-child-driver.js", route => route.fulfill({ status: 200, contentType: "text/javascript", body: 'parent.postMessage("embedded-fixture","*")' }));
  await parent.route(origin + "/csp-frame-parent", route => route.fulfill({ status: 200, headers: { "Content-Type": "text/html", "Content-Security-Policy": enforcing }, body: '<script src="/csp-parent-driver.js"></script><iframe src="/csp-frame-child"></iframe>' }));
  await parent.route(origin + "/csp-frame-child", route => route.fulfill({ status: 200, headers: { "Content-Type": "text/html", "Content-Security-Policy": enforcing, "X-Frame-Options": "DENY" }, body: '<script src="/csp-child-driver.js"></script><p>Embedding fixture</p>' }));
  await parent.goto(origin + "/csp-frame-parent"); await parent.waitForTimeout(600);
  assert.equal(await parent.evaluate(() => (window as any).embeddedMarker), false);
  const child = parent.frames().find(frame => frame !== parent.mainFrame());
  assert.ok(child);
  assert.match(child.url(), /^chrome-error:\/\//, "Browser refused the framed document");
  assert.doesNotMatch(await child.locator("body").innerText().catch(() => ""), /Embedding fixture/);
  results.push({ name: "ancestor-embedding", markerExecuted: false, childDocumentVisible: false, browserErrorDocument: true }); await parent.close();
  return results;
}
