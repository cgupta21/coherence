import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, expect, type BrowserContext } from "@playwright/test";
import { portAvailable, TestProcess } from "./process-support";

const app = "http://localhost:4770", backend = "http://localhost:4771";
const password = randomBytes(18).toString("hex"), secret = randomBytes(32).toString("hex");
const output = resolve("../.cache/account-deletion");
const children: TestProcess[] = [];
const headers = { Origin: app };

async function signup(context: BrowserContext, name: string) {
  const response = await context.request.post(app + "/api/auth/signup", { headers,
    data: { name, email: name.toLowerCase() + "@example.test", password } });
  assert.equal(response.status(), 200);
  return (await response.json()).user as { id: string; email: string };
}

async function main() {
  await portAvailable(4770);
  await portAvailable(4771);
  mkdirSync(output, { recursive: true });
  const env = { ...process.env, API_PROXY_TARGET: backend, NEXT_TELEMETRY_DISABLED: "1", DATABASE_URL: "", TEST_DATABASE_URL: "", PG_SESSION_URL: "" };
  const server = new TestProcess("Deletion backend", "bun", ["--no-env-file", "src/index.ts"], {
    cwd: resolve("../server"), env: { ...env, NODE_ENV: "development", PGLITE_DATA_DIR: "memory://", JWT_SECRET: secret, PORT: "4771", CLIENT_ORIGIN: app },
  }, [secret, password]);
  children.push(server);
  await server.ready(backend + "/health", "Coherence server listening");
  const front = new TestProcess("Deletion frontend", process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "4770"], {
    cwd: process.cwd(), env,
  });
  children.push(front);
  await front.ready(app + "/login", "Ready in");
  const browser = await chromium.launch({ executablePath: ["C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync) });
  try {
    const owner = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const peer = await browser.newContext();
    const identity = await signup(owner, "Maya");
    const collaborator = await signup(peer, "Arjun");
    const oldSession = await browser.newContext({ storageState: await owner.storageState() });
    const created = await owner.request.post(app + "/api/docs", { headers, data: { title: "Deletion collaboration fixture" } });
    assert.equal(created.status(), 200);
    const { doc } = await created.json() as { doc: { id: string } };
    const share = await owner.request.post(app + "/api/docs/" + doc.id + "/collaborators", { headers,
      data: { email: collaborator.email, role: "editor" } });
    assert.equal(share.status(), 200);
    const a = await owner.newPage(), b = await peer.newPage();
    await a.setViewportSize({ width: 1440, height: 850 });
    const closed = b.waitForEvent("websocket", ws => ws.url().includes("doc=" + doc.id)).then(ws => ws.waitForEvent("close"));
    void closed.catch(() => {});
    for (const page of [a, b]) {
      await page.goto(app + "/app");
      await page.getByRole("heading", { name: "Deletion collaboration fixture", exact: true }).click();
      await expect(page.locator(".tiptap")).toBeEditable({ timeout: 15000 });
    }
    await Promise.all([a.locator(".tiptap").focus(), b.locator(".tiptap").focus()]);
    await Promise.all([a.keyboard.insertText("Owner draft"), b.keyboard.insertText("Peer draft")]);
    await expect(b.locator(".tiptap")).toContainText("Owner draft");
    await expect(a.locator(".tiptap")).toContainText("Peer draft");
    const offline = await oldSession.newPage();
    await offline.goto(app + "/app");
    await offline.getByRole("heading", { name: "Deletion collaboration fixture", exact: true }).click();
    await expect(offline.locator(".tiptap")).toContainText("Peer draft");
    await oldSession.setOffline(true);
    await offline.locator(".tiptap").press("End");
    await offline.locator(".tiptap").pressSequentially(" Retained offline draft");
    await expect(offline.locator(".tiptap")).toContainText("Retained offline draft");

    const page = await owner.newPage();
    await page.goto(app + "/profile");
    await expect(page.getByRole("button", { name: "Delete Account", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Dark theme" }).click();
    await page.getByRole("button", { name: "Delete Account", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading")).toHaveText("Permanently delete your account?");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expect(dialog.getByRole("button", { name: "Delete account permanently" })).toBeDisabled();
    await expect(dialog.getByLabel("Current password")).toHaveCount(0);
    await expect(dialog.getByRole("link", { name: "Sign in again" })).toHaveCount(0);
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
    await page.screenshot({ path: resolve(output, "delete-account-dark-mobile.png") });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete Account", exact: true })).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole("button", { name: "Light theme" }).click();
    await page.getByRole("button", { name: "Delete Account", exact: true }).click();
    await page.screenshot({ path: resolve(output, "delete-account-light-desktop.png") });
    const confirmation = dialog.getByLabel("Type DELETE to confirm");
    const submit = dialog.getByRole("button", { name: "Delete account permanently" });
    await confirmation.fill("delete");
    await expect(submit).toBeDisabled();
    await confirmation.fill("DELETE");
    await expect(submit).toBeEnabled();
    const challenge = page.waitForResponse(response => response.url().endsWith("/api/me/delete-account/challenge") && response.request().method() === "POST");
    await Promise.all([b.keyboard.insertText(" Last in-flight edit"),
      submit.click()]);
    assert.equal((await challenge).status(), 200);
    await expect(page.getByRole("status").filter({ hasText: "Your account was deleted." })).toBeVisible({ timeout: 15000 });
    const local = await page.evaluate(async ({ id }) => ({
      databases: (await indexedDB.databases()).filter(db => db.name?.startsWith("coherence-account-v2:" + id + ":")).length,
      docs: localStorage.getItem("coherence_docs_" + id),
    }), identity);
    assert.deepEqual(local, { databases: 0, docs: null });
    await closed;
    await oldSession.setOffline(false);
    assert.equal((await oldSession.request.get(app + "/api/me")).status(), 401);
    assert.equal((await peer.request.get(app + "/api/docs/" + doc.id)).status(), 404);
    assert.equal((await peer.request.post(app + "/api/docs", { headers, data: { id: doc.id } })).status(), 409);
    assert.equal((await peer.request.get(app + "/api/me")).status(), 200);
    console.log("PASS responsive dark/light session-only confirmation, challenge issuance, live edit convergence, active WebSocket revocation, offline reconnect, local cleanup and id retirement");
  } finally { await browser.close(); }
}

void main().catch(error => { console.error(String(error)); process.exitCode = 1; }).finally(async () => {
  for (const child of children.reverse()) await child.stop();
});
