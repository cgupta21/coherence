/**
 * Single-instance guard.
 *
 * Coherence is designed to run as ONE server process per database. These parts of the system are
 * process-local by design: live collaboration rooms (Yjs), rate limiting, OAuth one-time-state
 * memory, and the in-flight upload memory budget. Running two instances against the same data would
 * split collaborators across instances (edits from one never reach the other), double the rate
 * limits, and allow an OAuth callback to be replayed on the other instance.
 *
 * Rather than silently misbehave, the server refuses to start when another instance is already
 * running against the same database:
 *   - PostgreSQL: a session-level advisory lock held on a dedicated connection for the life of the
 *     process (released automatically by PostgreSQL if the process dies).
 *   - Embedded PGlite: a PID lock file next to the data directory (PGlite itself must never be
 *     opened by two processes).
 * SINGLE_INSTANCE_LOCK=off disables the guard for development/testing only; it is refused in production.
 */
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import type pg from "pg";

// Two 32-bit keys ("COHE", "RENC") identifying the lock in pg_try_advisory_lock(int, int).
const KEY_A = 0x434f4845;
const KEY_B = 0x52454e43;

const MULTI_INSTANCE_HELP =
  "Coherence supports ONE server instance per database: live collaboration, rate limiting and OAuth " +
  "replay protection are kept in that process's memory. Stop the other instance, or deploy a single " +
  "replica (no horizontal scaling).";

export function guardEnabled(env: Record<string, string | undefined>): boolean {
  const mode = (env.SINGLE_INSTANCE_LOCK ?? "on").trim().toLowerCase();
  if (mode === "off" || mode === "false" || mode === "0") {
    if (env.NODE_ENV === "production") {
      throw new Error("[deploy] SINGLE_INSTANCE_LOCK cannot be turned off in production. " + MULTI_INSTANCE_HELP);
    }
    console.warn("[deploy] SINGLE_INSTANCE_LOCK is off - running a second instance against this database will corrupt collaboration state.");
    return false;
  }
  return true;
}

async function tryLock(client: pg.PoolClient): Promise<boolean> {
  const r = await client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1::int, $2::int) AS ok", [KEY_A, KEY_B]);
  return r.rows[0]?.ok === true;
}

/** Hold the advisory lock for the life of the process; exits the process if another instance takes over. */
export async function acquirePostgresInstanceLock(pool: pg.Pool, heartbeatMs = 30_000): Promise<void> {
  let client = await pool.connect();
  if (!(await tryLock(client))) {
    client.release();
    throw new Error("[deploy] Another Coherence server instance is already running against this database. " + MULTI_INSTANCE_HELP);
  }
  client.on("error", () => {
    /* handled by the heartbeat below */
  });

  const beat = async () => {
    try {
      await client.query("SELECT 1");
    } catch {
      // The connection holding the lock died (network blip, DB restart): the lock is gone. Re-take it
      // on a fresh connection; if another instance grabbed it meanwhile, stop rather than split-brain.
      try {
        client.release(true);
      } catch {
        /* already gone */
      }
      try {
        client = await pool.connect();
        if (!(await tryLock(client))) {
          console.error("[deploy] Lost the single-instance lock to another server instance. Exiting. " + MULTI_INSTANCE_HELP);
          process.exit(1);
        }
        client.on("error", () => {});
      } catch {
        /* database still unreachable; try again next beat */
      }
    }
  };
  setInterval(() => void beat(), heartbeatMs).unref();
}

/** PID lock file for the embedded database. `lockPath` is placed next to (not inside) the data directory. */
export function acquirePgliteDirLock(lockPath: string): void {
  if (existsSync(lockPath)) {
    const pid = Number(readFileSync(lockPath, "utf8").split("\n")[0]);
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && isAlive(pid)) {
      throw new Error(
        `[deploy] Another Coherence server (process ${pid}) is already using this embedded database. ` +
          `${MULTI_INSTANCE_HELP} (If that process is not actually running, delete ${lockPath}.)`
      );
    }
  }
  writeFileSync(lockPath, `${process.pid}\n`);
  const release = () => {
    try {
      if (readFileSync(lockPath, "utf8").split("\n")[0] === String(process.pid)) unlinkSync(lockPath);
    } catch {
      /* already removed */
    }
  };
  process.on("exit", release);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"; // exists but owned by someone else
  }
}
