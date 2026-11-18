/**
 * Single-instance guard.
 *
 * Coherence is designed to run as ONE server process per database. These parts of the system are
 * process-local by design: live collaboration rooms (Yjs), rate limiting, OAuth one-time-state
 * memory, and the in-flight upload memory budget. Running two instances against the same data would
 * split collaborators across instances (edits from one never reach the other), double the rate
 * limits, and allow an OAuth callback to be replayed on the other instance.
 *
 * The server refuses overlapping owners. Replacements for the same Render service may ask the
 * owner to drain and release ownership before they start:
 *   - PostgreSQL: a session-level advisory lock held on a dedicated connection while active
 *     (released automatically by PostgreSQL if the process dies).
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

const HANDOFF_CHANNEL = "coherence_instance_handoff";

/** Neon transaction pooling cannot hold the session lock or LISTEN subscription. */
export function sessionConnectionString(connectionString: string, explicit?: string): string {
  const selected = explicit?.trim() || connectionString;
  let url: URL;
  try { url = new URL(selected); }
  catch { throw new Error("[deploy] DATABASE_URL and PG_SESSION_URL must be valid PostgreSQL connection URLs"); }
  if (url.hostname.endsWith(".neon.tech") && url.hostname.includes("-pooler.")) {
    url.hostname = url.hostname.replace("-pooler.", ".");
    return url.toString();
  }
  if (url.hostname.endsWith(".pooler.supabase.com") && url.port === "6543") {
    throw new Error("[deploy] Set PG_SESSION_URL to a direct PostgreSQL or session-mode connection. Transaction pooling cannot hold Coherence's instance lock.");
  }
  return selected;
}

async function tryLock(client: pg.PoolClient): Promise<boolean> {
  const r = await client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1::int, $2::int) AS ok", [KEY_A, KEY_B]);
  return r.rows[0]?.ok === true;
}

interface LockOptions {
  serviceId?: string;
  handoffTimeoutMs?: number;
  retryMs?: number;
  onHandoff?: () => void;
  onLost?: () => void;
}

/** Only a replacement for the same Render service may request a graceful handover. */
export async function acquirePostgresInstanceLock(pool: pg.Pool, heartbeatMs = 30_000, options: LockOptions = {}): Promise<{ release: () => Promise<void> }> {
  const client = await pool.connect();
  const serviceId = options.serviceId;
  const applicationName = serviceId ? `coherence:${serviceId}` : "coherence";
  if (applicationName.length > 63) {
    client.release(true);
    throw new Error("[deploy] Render service identifier is too long for the instance lock");
  }
  let active = false;
  let released = false;
  let lost = false;
  let handoffRequested = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const lose = () => {
    if (released || lost) return;
    lost = true;
    if (timer) clearInterval(timer);
    if (active) {
      console.error("[deploy] Database session holding the instance lock was lost. Stopping this server.");
      if (options.onLost) options.onLost();
      else process.exit(1);
    }
  };
  client.on("error", lose);
  client.on("end", lose);

  try {
    // Publish identity only after LISTEN is ready, so contenders cannot miss the handover request.
    await client.query(`LISTEN ${HANDOFF_CHANNEL}`);
    await client.query("SELECT set_config('application_name', $1, false)", [applicationName]);
    const ownPid = (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    client.on("notification", (notification: pg.Notification) => {
      if (!active || released || lost || handoffRequested || !serviceId || notification.channel !== HANDOFF_CHANNEL) return;
      try {
        const request = JSON.parse(notification.payload ?? "");
        if (request.serviceId === serviceId && request.holderPid === ownPid &&
            Number.isInteger(request.requesterPid) && request.requesterPid > 0 && request.requesterPid !== ownPid) {
          handoffRequested = true;
          console.log("[deploy] Replacement for this Render service requested handover. Draining the old server.");
          options.onHandoff?.();
        }
      } catch { /* Ignore malformed or unrelated notifications. */ }
    });

    if (!(await tryLock(client))) {
      const requestHandoff = async () => {
        const holder = (await client.query<{ pid: number; application_name: string }>(
          `SELECT a.pid, a.application_name FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
           WHERE l.locktype = 'advisory' AND l.granted AND l.classid = $1::oid AND l.objid = $2::oid
             AND l.objsubid = 2 AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
          [KEY_A, KEY_B],
        )).rows[0];
        if (!serviceId || !options.onHandoff || (holder && holder.application_name !== applicationName)) {
          throw new Error("[deploy] Another Coherence server instance is already running against this database. " +
            "If this is the previous Render deploy, install the handover update with one stop/resume first. " + MULTI_INSTANCE_HELP);
        }
        if (holder) {
          await client.query("SELECT pg_notify($1, $2)", [HANDOFF_CHANNEL, JSON.stringify({ serviceId, holderPid: holder.pid, requesterPid: ownPid })]);
        }
      };
      await requestHandoff();
      console.log("[deploy] Waiting for the previous Render instance to finish saving and release its lock…");
      const deadline = Date.now() + (options.handoffTimeoutMs ?? 90_000);
      let lastRequest = Date.now();
      while (!(await tryLock(client))) {
        if (lost) throw new Error("[deploy] Database connection was lost while waiting for handover");
        if (Date.now() >= deadline) throw new Error("[deploy] Timed out waiting for the old Render instance to stop. " + MULTI_INSTANCE_HELP);
        // Retry a missed notification, and re-check identity if another contender acquired ownership.
        if (Date.now() - lastRequest >= 1000) {
          await requestHandoff();
          lastRequest = Date.now();
        }
        await new Promise((resolve) => setTimeout(resolve, options.retryMs ?? 250));
      }
    }
    if (lost) throw new Error("[deploy] Database connection was lost during startup");
    active = true;
    timer = setInterval(() => {
      client.query("SELECT 1").catch(lose);
    }, heartbeatMs);
    timer.unref();
    return {
      release: async () => {
        if (released) return;
        released = true;
        if (timer) clearInterval(timer);
        // Destroy this dedicated session: PostgreSQL releases all its advisory locks and LISTEN state.
        client.release(true);
      },
    };
  } catch (error) {
    released = true;
    client.release(true);
    throw error;
  }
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
