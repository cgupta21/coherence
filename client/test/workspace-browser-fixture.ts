import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, type BrowserContext, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { portAvailable, redact, TestProcess } from "./process-support";

const webPort = 4786, apiPort = 4787;
export const app = "http://localhost:" + webPort, backend = "http://localhost:" + apiPort;
const secret = randomBytes(32).toString("hex"), password = randomBytes(18).toString("hex");
const scope = { Origin: app };
export const timeout = 16_000;
export const anchor = (page: Page) => page.locator('[data-editor-format="anchored-slices/1"] .tiptap');
export const sync = (page: Page) => expect(page.getByTitle("Synced", { exact: true })).toBeVisible({ timeout });
export const content = (page: Page) => anchor(page).evaluate(node => {
  const { state } = (node as HTMLElement & { editor: Editor }).editor;
  return state.doc.textBetween(0, state.doc.content.size, "\n");
});
export const position = (page: Page) => anchor(page).evaluate(node => {
  const { anchor, head } = (node as HTMLElement & { editor: Editor }).editor.state.selection;
  return { anchor, head };
});

export async function edge(page: Page, where: "Home" | "End") {
  await anchor(page).focus();
  await page.keyboard.press(`Control+${where}`);
}

export async function signup(context: BrowserContext, name: string) {
  const email = name.toLowerCase() + "@example.test";
  const response = await context.request.post(app + "/api/auth/signup", { headers: scope, data: { name, email, password } });
  assert.equal(response.status(), 200, redact(await response.text(), [secret, password]));
  return email;
}

export async function create(page: Page, kind: string, title: string) {
  await expect(page.getByTestId("offline-session-banner")).toHaveCount(0, { timeout });
  await page.locator("aside").filter({ has: page.getByRole("button", { name: "Collapse Sidebar", exact: true }) })
    .getByRole("button", { name: "New", exact: true }).click();
  const menu = page.getByRole("menu");
  const option = menu.getByRole("menuitem").filter({ has: page.getByText(kind, { exact: true }) });
  await expect(option).toBeVisible({ timeout: 5000 });
  const [result] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/docs" && response.request().method() === "POST", { timeout }),
    (async () => {
      await option.click();
      await expect(page.getByRole("textbox", { name: "Document title" })).toHaveValue(title, { timeout: 5000 });
    })(),
  ]).catch(async error => {
    console.error(await page.evaluate(() => ({
      online: navigator.onLine, title: (document.querySelector('[aria-label="Document title"]') as HTMLInputElement)?.value,
      queue: Object.keys(localStorage).filter(key => key.startsWith("coherence_pending_")).map(key => JSON.parse(localStorage.getItem(key)!)),
      notices: [...document.querySelectorAll('[role="status"], [role="alert"]')].map(node => node.textContent),
      location: location.pathname,
    })));
    throw error;
  });
  assert.equal(result.status(), 200);
  const doc = (await result.json()).doc as { id: string; contentFormat?: string };
  assert.equal(doc.contentFormat, undefined);
  return doc.id;
}

export async function migrate(page: Page) {
  const button = page.getByRole("button", { name: "Migrate editor", exact: true });
  await expect(button).toBeEnabled({ timeout });
  const legacyTypes = await page.locator(".tiptap").evaluate(node => {
    const state = (node as HTMLElement & { editor: Editor }).editor.state;
    const doc = state.plugins.map(plugin => plugin.getState(state)?.doc).find(candidate => candidate?.share);
    return doc ? { roots: [...doc.share.keys()], metadata: [...doc.getMap("meta").keys()], title: doc.getMap("meta").get("title") } : null;
  });
  await button.click();
  const [response] = await Promise.all([
    page.waitForResponse(reply => new URL(reply.url()).pathname.endsWith("/authority/migrate") && reply.request().method() === "POST", { timeout }),
    page.getByRole("dialog", { name: "Enable the experimental editor?" }).getByRole("button", { name: "Migrate document" }).click(),
  ]);
  assert.equal(response.status(), 200, response.ok() ? undefined : redact(await response.text(), [password, secret]) + " " + JSON.stringify(legacyTypes));
  await expect(anchor(page)).toBeEditable({ timeout: 35_000 });
  await sync(page);
}

export async function invite(page: Page, email: string, role: "editor" | "viewer") {
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Share document" });
  await dialog.getByPlaceholder("teammate@email.com").fill(email);
  await dialog.getByRole("combobox", { name: "Invitation role", exact: true }).selectOption(role);
  await dialog.getByRole("button", { name: "Invite" }).click();
  await expect(dialog.getByText(email, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
}

export async function openWorkspace(page: Page) {
  const response = await page.goto(app + "/app");
  assert.equal(response?.status(), 200);
  assert.match(response?.headers()["content-security-policy"] ?? "", /(?:^|; )script-src /);
  await expect(page.getByRole("region", { name: "Document browser" })).toBeVisible({ timeout });
  const cookies = page.getByRole("button", { name: "I Accept", exact: true });
  if (await cookies.isVisible()) await cookies.click();
}

export const redactWorkspace = (value: string) => redact(value, [password, secret]);

export async function withWorkspace(run: (front: TestProcess, service: TestProcess) => Promise<void>, options?: {
  databaseUrl: string;
  preload: string;
  metricsPath: string;
}) {
  if (options) {
    const url = new URL(options.databaseUrl);
    assert.equal(url.protocol, "postgresql:");
    assert.equal(url.hostname, "127.0.0.1");
    assert.match(url.pathname, /^\/coherence_sc06c_[a-z0-9_]+$/);
  }
  const children: TestProcess[] = [];
  await Promise.all([portAvailable(webPort), portAvailable(apiPort)]);
  const directory = mkdtempSync(join(tmpdir(), "coherence-workspace-browser-"));
  const cwd = resolve(".");
  const db = join(directory, "database");
  const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1", DATABASE_URL: "", TEST_DATABASE_URL: "", PG_SESSION_URL: "",
    API_PROXY_TARGET: backend, NEXT_PUBLIC_API_URL: app, NEXT_PUBLIC_WS_URL: backend.replace(/^http/, "ws") + "/ws" };
  const service = new TestProcess("backend", "bun", ["--no-env-file",
    ...(options ? ["--preload", options.preload] : []), "src/index.ts"], {
    cwd: resolve("../server"),
    env: { ...env, NODE_ENV: "test", COHERENCE_EXPERIMENTAL_AUTHORITY: "1", COHERENCE_EXPERIMENTAL_MIGRATION: "1",
      PGLITE_DATA_DIR: db, CLIENT_ORIGIN: app, JWT_SECRET: secret, PORT: String(apiPort), SINGLE_INSTANCE_LOCK: "on",
      ...(options ? { TEST_DATABASE_URL: options.databaseUrl, PGSSL: "false",
        SC06C_METRICS_PATH: options.metricsPath } : {}) },
  }, [password, secret]);
  children.push(service);
  try {
    await service.ready(backend + "/health", "Coherence server listening", 20_000);
    console.info("isolated backend ready");
    const front = new TestProcess("workspace", process.execPath, ["node_modules/next/dist/bin/next", "dev", "--webpack",
      "--hostname", "127.0.0.1", "--port", String(webPort)], {
      cwd, env: { ...env, NODE_ENV: "development" },
    });
    children.push(front);
    await front.ready(app + "/login", "Ready in", 90_000);
    console.info("Webpack workspace ready");
    await run(front, service);
  } catch (error) {
    for (const child of children) {
      if (child.stderr) console.error(redact(child.stderr.slice(0, 6500), [password, secret]));
    }
    throw error;
  } finally {
    const cleanup = await Promise.allSettled(children.reverse().map(async child => {
      try { await child.stop(); }
      catch { await child.stop({ direct: true }); }
    }));
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    if (service.exit) rmSync(directory, { recursive: true, force: true });
    for (const result of cleanup) if (result.status === "rejected") throw result.reason;
  }
}
