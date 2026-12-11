import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, expect, type BrowserContext, type Page } from "@playwright/test";
import * as Y from "yjs";
import { AnchoredSlices } from "./prototypes/sc04d/anchored-slices";
import { readDocumentSnapshot } from "./prototypes/sc04e/read-document";
import { anchor, content, edge, migrate, sync } from "./workspace-browser-fixture";
import { portAvailable, redact, TestProcess } from "./process-support";

const frontendOrigin = "http://127.0.0.1:4786", backendOrigin = "http://127.0.0.1:4787";
const approval = "sc06e-local-qualification";
const password = randomBytes(18).toString("hex"), jwtSecret = randomBytes(32).toString("hex");
const signupKey = randomBytes(32).toString("hex");
const headers = { Origin: frontendOrigin };
const serverDir = resolve("../server");
const target = new URL(process.env.SC06E_PREVIEW_TEST_DATABASE_URL ?? "");
const clientDir = resolve(process.env.SC06E_PREVIEW_CLIENT_DIR ?? ".");
assert.equal(target.protocol, "postgresql:");
assert.equal(target.hostname, "127.0.0.1");
assert.ok(target.port);
assert.equal(target.username, "coherence_preview_sc06e");
assert.equal(target.pathname, "/coherence_preview_sc06e");
assert.equal(target.search, "");
assert.equal(target.hash, "");
const identity = new URL(target);
identity.password = "";
const hashes = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const env: NodeJS.ProcessEnv = {
  ...process.env, NODE_ENV: "production", BUN_TEST: "", NEXT_TELEMETRY_DISABLED: "1",
  API_PROXY_TARGET: backendOrigin, NEXT_PUBLIC_API_URL: "", NEXT_PUBLIC_WS_URL: "ws://127.0.0.1:4787/ws",
};
const frontConfig = { approval, frontendOrigin, backendOrigin };
const statePath = (id: string) => "/api/docs/" + id;
type State = { document_state: Buffer; content_text: string; generation: string; revision: string; digest: string;
  receipts: string; commands: string; latest_proof: string | null };
type Observer = {
  connect(): Promise<void>;
  end(): Promise<void>;
  query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
};
const { Client } = createRequire(resolve(serverDir, "package.json"))("pg");
const database: Observer = new Client({ connectionString: target.toString(), connectionTimeoutMillis: 5_000, query_timeout: 5_000 });

async function settled(id: string, expected: string, category: "doc" | "note"): Promise<State> {
  const { rows: [state] } = await database.query<State>(`SELECT d.document_state, d.content_text, h.generation, h.revision, h.digest,
    (SELECT count(*) FROM document_command_receipts r WHERE r.doc_id = d.id) AS receipts,
    (SELECT count(*) FROM document_command_entries e WHERE e.doc_id = d.id) AS commands,
    (SELECT digest FROM document_command_receipts r WHERE r.doc_id = d.id AND r.generation = h.generation AND r.revision = h.revision) AS latest_proof
    FROM documents d JOIN document_command_heads h ON h.doc_id = d.id WHERE d.id = $1`, [id]);
  assert.ok(state);
  assert.equal(state.content_text, expected);
  assert.equal(hashes(state.document_state), state.digest);
  const projection = readDocumentSnapshot(state.document_state, category);
  assert.equal(projection.format, "anchored-slices");
  assert.equal(projection.summary.text, expected);
  assert.equal(Number(state.receipts), Number(state.revision));
  assert.equal(Number(state.commands), Number(state.revision));
  if (Number(state.revision) > 0) assert.equal(state.latest_proof, state.digest);
  return state;
}

function model<T>(state: State, read: (value: AnchoredSlices) => T): T {
  const doc = new Y.Doc({ gc: false });
  Y.applyUpdate(doc, state.document_state);
  const slices = new AnchoredSlices(doc);
  try { return read(slices); }
  finally { slices.destroy(); doc.destroy(); }
}

async function post(context: BrowserContext, path: string, data: unknown, status = 200, provision = false) {
  const response = await context.request.post(frontendOrigin + path, {
    headers: provision ? { ...headers, "X-Coherence-Preview-Key": signupKey } : headers, data,
  });
  assert.equal(response.status(), status, path + " " + redact(await response.text(), [password, jwtSecret, signupKey]));
  return response.json();
}

async function open(page: Page, title: string, reload = true) {
  if (reload) {
    const response = await page.goto(frontendOrigin + "/app", { waitUntil: "domcontentloaded" });
    assert.equal(response?.headers()["x-coherence-csp"], "2");
    const csp = response?.headers()["content-security-policy"] ?? "";
    assert.match(csp, /script-src [^;]*'sha256-/);
    assert.doesNotMatch(csp, /'unsafe-eval'/);
  }
  const consent = page.getByRole("button", { name: "I Accept", exact: true });
  if (await consent.isVisible()) await consent.click();
  await page.getByRole("heading", { name: title, exact: true }).click({ timeout: 30_000 });
}

async function main() {
  await Promise.all([portAvailable(4786), portAvailable(4787)]);
  await database.connect();
  const processes: TestProcess[] = [];
  const errors: string[] = [];
  let expectedDisconnect = false;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const start = async (enabled: boolean) => {
    const backend = new TestProcess("production Bun", "bun", ["--no-env-file", "src/index.ts"], { cwd: serverDir, env: {
      ...env, PORT: "4787", CLIENT_ORIGIN: frontendOrigin, APP_URL: frontendOrigin, JWT_SECRET: jwtSecret,
      SINGLE_INSTANCE_LOCK: "on", DATABASE_URL: target.toString(), PG_SESSION_URL: target.toString(),
      COHERENCE_EXPERIMENTAL_AUTHORITY: "1", COHERENCE_EXPERIMENTAL_MIGRATION: "1",
      COHERENCE_AUTHORITY_PREVIEW: JSON.stringify({ ...frontConfig, database: identity.toString() }),
      COHERENCE_PREVIEW_SIGNUP_KEY: signupKey,
      COHERENCE_PREVIEW_ENABLED: enabled ? "1" : "",
      COHERENCE_PREVIEW_MIGRATION: enabled ? "1" : "",
    } }, [password, jwtSecret, signupKey, target.password]);
    processes.push(backend);
    await backend.ready(backendOrigin + "/health", "Coherence server listening", 20_000);
    return backend;
  };
  try {
    const { rows: [empty] } = await database.query<{ present: string | null }>("SELECT to_regclass('public.documents') AS present");
    assert.equal(empty?.present, null, "use a fresh disposable preview database");
    let backend = await start(true);
    const frontend = new TestProcess("production Next", process.execPath, ["node_modules/next/dist/bin/next", "start",
      "--hostname", "127.0.0.1", "--port", "4786"], { cwd: clientDir, env: {
      ...env, COHERENCE_AUTHORITY_PREVIEW: JSON.stringify(frontConfig),
    } });
    processes.push(frontend);
    await frontend.ready(frontendOrigin + "/login", "Ready in");
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
      "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    ].find(existsSync) });
    const [owner, peer] = await Promise.all([0, 1].map(() =>
      browser!.newContext({ viewport: { width: 1450, height: 900 }, serviceWorkers: "block" })));
    const [a, b] = await Promise.all([owner.newPage(), peer.newPage()]);
    for (const page of [a, b]) {
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", event => {
        const value = event.text();
        if (/Yjs was already imported|violates the following Content Security Policy/i.test(value) ||
            (event.type() === "error" && !expectedDisconnect && !/^Failed to load resource:/.test(value))) errors.push(value);
      });
      page.on("websocket", socket => {
        const url = new URL(socket.url());
        if (url.origin !== "ws://127.0.0.1:4787") errors.push("unexpected WebSocket origin");
        socket.on("socketerror", error => {
          if (!expectedDisconnect) errors.push(error);
        });
      });
    }
    await post(owner, "/api/auth/signup", { name: "Unprovisioned", email: "unprovisioned@example.test", password }, 403);
    assert.equal((await owner.request.get(frontendOrigin + "/api/auth/google")).status(), 404);
    assert.equal((await owner.request.get(frontendOrigin + "/api/auth/github")).status(), 404);
    for (const [session, name] of [[owner, "Owner"], [peer, "Peer"]] as const) {
      await post(session, "/api/auth/signup", { name, email: name.toLowerCase() + "@example.test", password }, 200, true);
      assert.ok((await session.cookies()).some(cookie => cookie.name === "coherence_token" && cookie.secure && cookie.httpOnly));
    }
    const checks: { id: string; title: string; category: "doc" | "note"; text: string; saved: State }[] = [];
    for (const category of ["doc", "note"] as const) {
      const title = "Preview " + category;
      const { doc } = await post(owner, "/api/docs", { category, title });
      assert.equal(doc.authorityPreviewApproval, approval);
      const path = statePath(doc.id);
      await post(owner, path + "/collaborators", { email: "peer@example.test", role: "editor" });
      await open(a, title);
      const legacy = a.locator(".tiptap");
      await expect(legacy).toBeEditable();
      await legacy.focus();
      await a.keyboard.insertText("AlphaBravo");
      await sync(a);
      await migrate(a);
      await expect.poll(() => content(a)).toBe("AlphaBravo");
      await open(b, title);
      await expect.poll(() => content(b)).toBe("AlphaBravo");
      await sync(b);
      const initial = await settled(doc.id, "AlphaBravo", category);
      const point = model(initial, slices => {
        const block = slices.layout().root[0];
        assert.ok("slices" in block);
        return slices.sourcePoint(block.slices[0].source, 5);
      });
      expectedDisconnect = true;
      await peer.setOffline(true);
      await expect(b.getByTitle("Offline — changes saved locally")).toBeVisible();
      await edge(b, "End");
      await b.keyboard.insertText(" Peer");
      await expect.poll(() => content(b)).toBe("AlphaBravo Peer");
      assert.deepEqual(await settled(doc.id, "AlphaBravo", category), initial);
      await edge(a, "Home");
      for (let i = 0; i < 5; i++) await a.keyboard.press("ArrowRight");
      await a.keyboard.press("Enter");
      await expect.poll(() => content(a)).toBe("Alpha\nBravo");
      await sync(a);
      await peer.setOffline(false);
      const text = "Alpha\nBravo Peer";
      for (const page of [a, b]) {
        await expect.poll(() => content(page), { timeout: 25_000 }).toBe(text);
        await sync(page);
      }
      expectedDisconnect = false;
      await a.getByRole("button", { name: "Undo (Ctrl+Z)", exact: true }).click();
      await expect.poll(() => content(b)).toBe("AlphaBravo Peer");
      await sync(a);
      await a.getByRole("button", { name: "Redo (Ctrl+Y)", exact: true }).click();
      await expect.poll(() => content(b)).toBe(text);
      await sync(a);
      const saved = await settled(doc.id, text, category);
      assert.equal(Number(saved.revision), 4);
      model(saved, slices => {
        const selected = slices.position(point);
        assert.ok(selected);
        const blocks = slices.index().spans;
        assert.equal(selected.block, blocks[1].id);
        assert.equal(selected.offset, 0);
        assert.match(slices.document.child(1).textContent, /^B/);
      });
      checks.push({ id: doc.id, title, category, text, saved });
      console.log("PASS production preview " + category + " exact offline merge, selective undo/redo, source identity and durable receipts");
    }

    const { id, saved, text, category } = checks[1], path = statePath(id);
    const checkpoint = () => owner.request.get(frontendOrigin + path + "/authority");
    assert.equal((await checkpoint()).status(), 200);
    const drift = Buffer.from(saved.document_state);
    drift[drift.length - 1] ^= 1;
    try {
      await database.query("UPDATE documents SET document_state = $2 WHERE id = $1", [id, drift]);
      const broken = await checkpoint();
      assert.equal(broken.status(), 409);
      assert.equal((await broken.json()).code, "checkpoint-integrity");
    } finally {
      await database.query("UPDATE documents SET document_state = $2 WHERE id = $1", [id, saved.document_state]);
    }
    assert.equal((await checkpoint()).status(), 200);
    assert.deepEqual(await settled(id, text, category), saved);
    console.log("PASS warm authority rejects same-length checkpoint drift and reopens the exact restored bytes");

    await a.goto(frontendOrigin + "/login");
    await b.close();
    expectedDisconnect = true;
    await backend.stop({ direct: true });
    backend = await start(false);
    expectedDisconnect = false;
    await post(owner, "/api/auth/signup", { name: "Gate off", email: "gateoff@example.test", password }, 403);
    for (const item of checks) {
      const path = statePath(item.id);
      const { doc } = await (await owner.request.get(frontendOrigin + path)).json();
      assert.equal(doc.contentFormat, "anchored-slices/1");
      assert.equal(doc.experimentalAuthority, undefined);
      assert.equal((await owner.request.get(frontendOrigin + path + "/authority")).status(), 404);
      await post(owner, "/api/ws-ticket", { docId: item.id }, 409);
      assert.deepEqual(await settled(item.id, item.text, item.category), item.saved);
    }
    await open(a, checks[0].title);
    await expect(a.getByText("The editor for this document format is unavailable.", { exact: true }).first()).toBeVisible();
    await expect(anchor(a)).toHaveCount(0);
    expectedDisconnect = true;
    await backend.stop({ direct: true });
    await start(true);
    expectedDisconnect = false;
    await open(a, checks[0].title);
    await expect.poll(() => content(a)).toBe(checks[0].text);
    await sync(a);
    assert.deepEqual(await settled(checks[0].id, checks[0].text, checks[0].category), checks[0].saved);
    console.log("PASS old flags cannot activate production, rollback fences legacy writers, and forward restart preserves accepted bytes");
    assert.deepEqual(errors, []);
    assert.doesNotMatch(processes.map(process => process.stderr + process.stdout).join("\n"), /Yjs was already imported/i);
    console.log("PASS production CSP, browser exceptions, WebSocket error and duplicate Yjs checks");
  } finally {
    const cleanup = await Promise.allSettled([
      browser?.close(),
      ...processes.reverse().map(process => process.stop({ direct: true })),
      database.end(),
    ]);
    for (const result of cleanup) {
      if (result.status === "rejected") {
        console.error("Preview cleanup failed:", redact(String(result.reason), [password, jwtSecret, signupKey, target.password]));
        process.exitCode = 1;
      }
    }
  }
}

main().catch(error => {
  console.error(redact(error instanceof Error ? error.stack ?? error.message : String(error), [password, jwtSecret, signupKey, target.password]));
  process.exitCode = 1;
});
