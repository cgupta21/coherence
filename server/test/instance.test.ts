import { afterAll, describe, expect, test } from "bun:test";
import { captureChild, stopChild, waitForExit, waitForHealth } from "./process-helper";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquirePgliteDirLock, guardEnabled } from "../src/instanceLock";

const tmp = mkdtempSync(join(tmpdir(), "coh-inst-"));
const children: ReturnType<typeof Bun.spawn>[] = [];
afterAll(async () => { await Promise.all(children.map(stopChild)); rmSync(tmp, { recursive: true, force: true }); expect(existsSync(tmp)).toBe(false); });

describe("single-instance guard configuration", () => {
  test("enabled by default", () => {
    expect(guardEnabled({})).toBe(true);
    expect(guardEnabled({ SINGLE_INSTANCE_LOCK: "on" })).toBe(true);
  });
  test("can be switched off outside production only", () => {
    expect(guardEnabled({ SINGLE_INSTANCE_LOCK: "off", NODE_ENV: "development" })).toBe(false);
    expect(guardEnabled({ SINGLE_INSTANCE_LOCK: "off", NODE_ENV: "test" })).toBe(false);
    expect(() => guardEnabled({ SINGLE_INSTANCE_LOCK: "off", NODE_ENV: "production" })).toThrow(/cannot be turned off in production/);
    expect(() => guardEnabled({ SINGLE_INSTANCE_LOCK: "0", NODE_ENV: "production" })).toThrow();
    expect(() => guardEnabled({ SINGLE_INSTANCE_LOCK: "false", NODE_ENV: "production" })).toThrow();
  });
  test("the refusal explains the deployment model", () => {
    try {
      guardEnabled({ SINGLE_INSTANCE_LOCK: "off", NODE_ENV: "production" });
    } catch (e) {
      expect(String(e)).toMatch(/ONE server instance per database/);
      expect(String(e)).toMatch(/no horizontal scaling/);
    }
  });
});

describe("embedded database lock file", () => {
  test("a live process holding the lock blocks a second one; stale locks are taken over", () => {
    const lock = join(tmp, "a.lock");
    // held by a live process that is not us (parent shell / init)
    writeFileSync(lock, `${process.ppid}\n`);
    expect(() => acquirePgliteDirLock(lock)).toThrow(/already using this embedded database/);
    // a dead PID is stale
    writeFileSync(lock, "999999\n");
    expect(() => acquirePgliteDirLock(lock)).not.toThrow();
    // our own PID may re-acquire (restart inside the same process)
    expect(() => acquirePgliteDirLock(lock)).not.toThrow();
  });
});

describe("two real servers on one embedded data directory", () => {
  const start = (port: number, dir: string) => {
    const child = Bun.spawn(["bun", "src/index.ts"], {
      cwd: import.meta.dir + "/..",
      env: { ...process.env, NODE_ENV: "test", DATABASE_URL: "", PGLITE_DATA_DIR: dir, PORT: String(port) },
      stdout: "pipe",
      stderr: "pipe",
    });
    children.push(child); captureChild(child); return child;
  };

  test("the second server refuses to start; after the first exits the lock is released", async () => {
    const dir = join(tmp, "pglite");
    const a = start(4731, dir);
    await waitForHealth(a, 4731);
    expect(existsSync(`${dir}.lock`)).toBe(true);

    const b = start(4732, dir);
    const code = await waitForExit(b, "duplicate PGlite owner refusal", 20_000);
    expect(code).not.toBe("running");
    expect(code).not.toBe(0);
    expect(captureChild(b).stderr).toMatch(/already using this embedded database/);

    a.kill();
    await a.exited;
    // Windows terminates subprocesses forcibly, without running exit handlers.
    // The next server must recover its stale PID lock in that case.
    if (process.platform !== "win32") expect(existsSync(`${dir}.lock`)).toBe(false);

    const c = start(4733, dir);
    await waitForHealth(c, 4733);
    expect((await fetch("http://localhost:4733/health", { signal: AbortSignal.timeout(1000) })).ok).toBe(true);
    c.kill();
    await c.exited;
  }, 90_000);
});
