import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type pg from "pg";
import { acquirePostgresInstanceLock, sessionConnectionString } from "../src/instanceLock";
import { ShutdownCoordinator } from "../src/shutdown";

/** Exercise the actual lock protocol with deterministic PostgreSQL sessions. */
class Database {
  holder: Session | null = null;
  sessions: Session[] = [];
  notifications = 0;
  connect() {
    const session = new Session(this, this.sessions.length + 1);
    this.sessions.push(session);
    return { pool: { connect: async () => session } as unknown as pg.Pool, session };
  }
}
class Session extends EventEmitter {
  applicationName = "";
  closed = false;
  successfulLocks = 0;
  constructor(readonly database: Database, readonly pid: number) { super(); }
  async query(sql: string, params: unknown[] = []) {
    if (this.closed) throw new Error("session closed");
    if (sql.startsWith("LISTEN")) return { rows: [] };
    if (sql.includes("set_config")) { this.applicationName = String(params[0]); return { rows: [] }; }
    if (sql.includes("pg_backend_pid")) return { rows: [{ pid: this.pid }] };
    if (sql.includes("pg_try_advisory_lock")) {
      const ok = !this.database.holder || this.database.holder === this;
      if (ok) { this.database.holder = this; this.successfulLocks++; }
      return { rows: [{ ok }] };
    }
    if (sql.includes("pg_locks")) {
      const holder = this.database.holder;
      return { rows: holder ? [{ pid: holder.pid, application_name: holder.applicationName }] : [] };
    }
    if (sql.includes("pg_notify")) {
      this.database.notifications++;
      for (const session of this.database.sessions) session.emit("notification", { channel: params[0], payload: params[1] });
      return { rows: [] };
    }
    if (sql === "SELECT 1") return { rows: [] };
    throw new Error(`Unexpected SQL: ${sql}`);
  }
  release(destroy: boolean) {
    expect(destroy).toBe(true); // Session locks must never leak back to an ordinary query pool.
    this.closed = true;
    if (this.database.holder === this) this.database.holder = null;
    this.emit("end");
  }
}
const until = async (condition: () => boolean) => {
  const deadline = Date.now() + 1000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("handover condition did not happen");
    await Bun.sleep(5);
  }
};
const serviceOptions = { serviceId: "srv-coherence-test", retryMs: 5, handoffTimeoutMs: 1000 };

describe("PostgreSQL deployment handover", () => {
  test("replacement waits for the old server to drain before acquiring the single instance lock", async () => {
    const database = new Database();
    const old = database.connect();
    let drainRequests = 0;
    const oldLock = await acquirePostgresInstanceLock(old.pool, 30_000, { ...serviceOptions, onHandoff: () => { drainRequests++; } });
    const next = database.connect();
    let started = false;
    const starting = acquirePostgresInstanceLock(next.pool, 30_000, { ...serviceOptions, onHandoff: () => {} }).then((lock) => { started = true; return lock; });
    await until(() => drainRequests === 1);
    await Bun.sleep(30); // Model slow saves by retaining the old session during its drain.
    expect(started).toBe(false);
    expect(database.holder).toBe(old.session);
    expect(next.session.successfulLocks).toBe(0);
    await oldLock.release();
    const nextLock = await starting;
    expect(started).toBe(true);
    expect(database.holder).toBe(next.session);
    expect(next.session.successfulLocks).toBe(1);
    expect(database.notifications).toBe(1);
    await nextLock.release();
    expect(database.holder).toBeNull();
  });

  test("unrelated services and older servers cannot be taken over", async () => {
    const database = new Database();
    const old = database.connect();
    let drainRequests = 0;
    const oldLock = await acquirePostgresInstanceLock(old.pool, 30_000, { ...serviceOptions, onHandoff: () => { drainRequests++; } });
    await expect(acquirePostgresInstanceLock(database.connect().pool, 30_000, {
      ...serviceOptions, serviceId: "srv-other-service", onHandoff: () => {},
    })).rejects.toThrow(/Another Coherence server instance/);
    await expect(acquirePostgresInstanceLock(database.connect().pool)).rejects.toThrow(/Another Coherence server instance/);
    expect(drainRequests).toBe(0);
    expect(database.notifications).toBe(0);
    expect(database.holder).toBe(old.session);
    // The deployed version from before this fix publishes no cooperative service identity.
    old.session.applicationName = "";
    await expect(acquirePostgresInstanceLock(database.connect().pool, 30_000, {
      ...serviceOptions, onHandoff: () => {},
    })).rejects.toThrow(/one stop\/resume first/);
    await oldLock.release();
  });

  test("timeout leaves the holder untouched and destroys the waiting session", async () => {
    const database = new Database();
    const old = database.connect();
    const oldLock = await acquirePostgresInstanceLock(old.pool, 30_000, { ...serviceOptions, onHandoff: () => {} });
    const next = database.connect();
    await expect(acquirePostgresInstanceLock(next.pool, 30_000, {
      ...serviceOptions, handoffTimeoutMs: 15, onHandoff: () => {},
    })).rejects.toThrow(/Timed out/);
    expect(database.holder).toBe(old.session);
    expect(next.session.closed).toBe(true);
    await oldLock.release();
  });

  test("malformed or misdirected messages are ignored and connection loss stops the holder without reacquisition", async () => {
    const database = new Database();
    const old = database.connect();
    let draining = 0;
    let lost = 0;
    const lock = await acquirePostgresInstanceLock(old.pool, 30_000, {
      ...serviceOptions, onHandoff: () => { draining++; }, onLost: () => { lost++; },
    });
    const message = (request: unknown) => old.session.emit("notification", { channel: "coherence_instance_handoff", payload: JSON.stringify(request) });
    message({ serviceId: "unrelated", holderPid: old.session.pid, requesterPid: 2 });
    message({ serviceId: serviceOptions.serviceId, holderPid: 100, requesterPid: 2 });
    message({ serviceId: serviceOptions.serviceId, holderPid: old.session.pid, requesterPid: old.session.pid });
    message({ serviceId: serviceOptions.serviceId, holderPid: old.session.pid });
    message({ serviceId: serviceOptions.serviceId, holderPid: old.session.pid, requesterPid: -1 });
    message({ serviceId: serviceOptions.serviceId, holderPid: old.session.pid, requesterPid: "2" });
    old.session.emit("notification", { channel: "coherence_instance_handoff", payload: "{" });
    expect(draining).toBe(0);
    old.session.emit("error", new Error("connection lost"));
    old.session.emit("end");
    expect(lost).toBe(1);
    expect(database.sessions.length).toBe(1);
    expect(old.session.successfulLocks).toBe(1);
    await lock.release();
    expect(lost).toBe(1);
  });
});

describe("Shutdown coordination", () => {
  test("drain waits for accepted work, including work that rejects", async () => {
    const coordinator = new ShutdownCoordinator();
    let finish!: () => void;
    const work = coordinator.track(new Promise<void>((resolve) => { finish = resolve; }));
    let drained = false;
    coordinator.request("handoff");
    const draining = coordinator.finishWork().then(() => { drained = true; });
    await Bun.sleep(10);
    expect(drained).toBe(false);
    const rejected = coordinator.track(Promise.reject(new Error("request failed")));
    await expect(rejected).rejects.toThrow("request failed");
    finish();
    await work;
    await draining;
    expect(drained).toBe(true);
  });
  test("an early request waits for registration, duplicate requests do not drain twice, lock loss interrupts a drain", () => {
    const coordinator = new ShutdownCoordinator();
    const events: string[] = [];
    coordinator.request("handoff");
    coordinator.register((reason) => events.push(reason));
    coordinator.request("handoff");
    coordinator.request("signal");
    expect(events).toEqual(["handoff"]);
    coordinator.request("lock-lost");
    coordinator.request("lock-lost");
    expect(events).toEqual(["handoff", "lock-lost"]);
    expect(coordinator.reason).toBe("lock-lost");
  });
});

describe("Session connection routing", () => {
  test("uses the matching direct Neon endpoint and preserves database, credentials and TLS configuration", () => {
    const result = new URL(sessionConnectionString("postgresql://user:pass@ep-example-pooler.us-east-2.aws.neon.tech/project?sslmode=verify-full"));
    expect(result.hostname).toBe("ep-example.us-east-2.aws.neon.tech");
    expect(result.pathname).toBe("/project");
    expect(result.username).toBe("user");
    expect(result.password).toBe("pass");
    expect(result.searchParams.get("sslmode")).toBe("verify-full");
    expect(sessionConnectionString("postgresql://user:pass@localhost/main", "postgresql://user:pass@localhost/override")).toBe("postgresql://user:pass@localhost/override");
    expect(() => sessionConnectionString("postgresql://user:pass@aws-0-eu.pooler.supabase.com:6543/main")).toThrow(/PG_SESSION_URL/);
    expect(() => sessionConnectionString("not a url with a password")).toThrow(/valid PostgreSQL connection URLs/);
  });
});
