import assert from "node:assert/strict";
import { readFileSync, writeFileSync, unlinkSync, mkdirSync } from "node:fs";
import { resolve, sep } from "node:path";
import { TestProcess, portAvailable } from "./process-support";

/** Corrupt only disposable build fixtures, and restore their exact bytes after every probe. */
async function main() {
  const directory = resolve(process.env.CSP_TEST_CLIENT_DIR || ""), output = resolve(process.env.CSP_TEST_OUTPUT || "");
  const owned = ["phase03b1", "phase04d", "phase05"].map(phase => resolve("../.cache", phase) + sep);
  assert.ok(owned.some(root => directory.startsWith(root)), "Use an owned isolated phase checkout");
  assert.ok(owned.some(root => output.startsWith(root)));
  await portAvailable(4691); mkdirSync(output, { recursive: true });
  const paths = { policy: resolve(directory, "security/.generated/csp-policy.json"), verification: resolve(directory, "security/.generated/csp-verification.json"), html: resolve(directory, ".next/server/app/login.html"), routes: resolve(directory, ".next/routes-manifest.json") };
  const saved = Object.fromEntries(Object.entries(paths).map(([name, file]) => [name, readFileSync(file)]));
  const results: { name: string; exit: number | null }[] = [];
  async function refuses(name: string, mutate: () => void, expected: RegExp) {
    mutate();
    const child = new TestProcess("CSP guard fixture", process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "4691"], { cwd: directory, env: { ...process.env, API_PROXY_TARGET: "http://localhost:4651", NEXT_TELEMETRY_DISABLED: "1" } });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const statuses: number[] = []; let polling = true;
    const requests = (async () => { while (polling) { try { const response = await fetch("http://localhost:4691/login", { signal: AbortSignal.timeout(250) }); statuses.push(response.status); } catch { /* Refused connections do not serve the application. */ } await new Promise(done => setTimeout(done, 50)); } })();
    try {
      await Promise.race([child.exited, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Invalid build did not refuse startup")), 10000); })]);
      polling = false; await requests;
      writeFileSync(resolve(output, name.replaceAll(" ", "-") + "-diagnostic.json"), JSON.stringify({ ...child.diagnostic(), statuses }, null, 2));
      assert.notEqual(child.exit?.code, 0); assert.ok(!statuses.includes(200), "Invalid build served a successful application response"); assert.match(child.stderr, expected);
      results.push({ name, exit: child.exit!.code });
    } finally {
      polling = false; await requests; if (timer) clearTimeout(timer); await child.stop();
      for (const [key, file] of Object.entries(paths)) writeFileSync(file, saved[key]);
    }
  }
  await refuses("missing policy", () => unlinkSync(paths.policy), /ENOENT.*csp-policy/);
  await refuses("wrong build identity", () => { const policy = JSON.parse(saved.policy.toString()); policy.buildId = "b".repeat(32); writeFileSync(paths.policy, JSON.stringify(policy)); }, /build identity differ/);
  await refuses("failed verification", () => { const verification = JSON.parse(saved.verification.toString()); verification.state = "failed"; writeFileSync(paths.verification, JSON.stringify(verification)); }, /verification is missing or incompatible/);
  await refuses("stale HTML", () => writeFileSync(paths.html, "<script>window.harmlessChangedFixture=true</script>"), /HTML differs from its verified CSP build/);
  await refuses("changed headers", () => { const routes = JSON.parse(saved.routes.toString()); const header = routes.headers.flatMap((rule: { headers: { key: string; value: string }[] }) => rule.headers).find((header: { key: string }) => header.key === "Content-Security-Policy"); header.value = "script-src 'unsafe-inline'"; writeFileSync(paths.routes, JSON.stringify(routes)); }, /Serialized CSP headers differ/);
  for (const [name, file] of Object.entries(paths)) assert.ok(readFileSync(file).equals(saved[name]), "Fixture bytes restored: " + name);
  await portAvailable(4691);
  writeFileSync(resolve(output, "evidence.json"), JSON.stringify({ results, restoredExactBytes: true, portReleased: true }, null, 2));
  console.log("PASS five real Next startup refusals; original artifacts restored and test port released");
}
void main().catch(error => { console.error(String(error)); process.exitCode = 1; });
