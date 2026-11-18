/**
 * Concurrency, locking and migration tests against a REAL PostgreSQL server.
 * Set PG_TEST_URL to a connection string for a server where databases can be created, e.g.
 *   PG_TEST_URL=postgresql://postgres:pw@localhost:5432/postgres bun test test/postgres.test.ts
 * Without it these tests are reported as skipped (and a notice is printed) - they never pass silently.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import pg from "pg";

const PG_URL = process.env.PG_TEST_URL?.trim();
if (!PG_URL) {
  console.warn("\n[postgres.test] PG_TEST_URL is not set: the real-PostgreSQL tests below are SKIPPED, not passed.\n");
}
const suite = PG_URL ? describe : describe.skip;

const MB = 1024 * 1024;
const ORIGIN = "http://localhost:3000";
const SCHEMA = readFileSync(import.meta.dir + "/../db/schema.sql", "utf8");
const JWT = "ab".repeat(8) + "cd".repeat(8) + "ef".repeat(8) + "01".repeat(8);

let admin: pg.Pool; // connected to the server's default database: used only to CREATE/DROP the test database
let dbPool: pg.Pool; // connected to the per-run test database
let dbName = "";
let dbUrl = "";
const procs: ReturnType<typeof Bun.spawn>[] = [];

/** Pools must have an error listener: a terminated idle connection is otherwise an uncaught exception. */
const mkPool = (connectionString: string, max: number) => {
  const pool = new pg.Pool({ connectionString, max });
  pool.on("error", () => {});
  return pool;
};

const urlFor = (name: string) => {
  const u = new URL(PG_URL!);
  u.pathname = `/${name}`;
  return u.toString();
};

function spawnApp(port: number, env: Record<string, string> = {}) {
  const p = Bun.spawn(["bun", "src/index.ts"], {
    cwd: import.meta.dir + "/..",
    env: {
      ...process.env,
      NODE_ENV: "test",
      TEST_DATABASE_URL: dbUrl,
      PORT: String(port),
      JWT_SECRET: JWT,
      MAX_MEDIA_MB: "1",
      MAX_DOC_MEDIA_MB: "3",
      PG_SESSION_URL: "", // Never inherit a developer's production lock connection in isolated tests.
      RENDER_SERVICE_ID: "",
      SINGLE_INSTANCE_LOCK: "on",
      ...env,
    },
    stdout: "ignore",
    stderr: "pipe",
  });
  procs.push(p);
  return p;
}
async function waitUp(port: number, p?: ReturnType<typeof Bun.spawn>) {
  for (let i = 0; i < 150; i++) {
    if (p && p.exitCode !== null) throw new Error(`server on ${port} exited (${p.exitCode})`);
    try {
      if ((await fetch(`http://localhost:${port}/health`)).ok) return;
    } catch {}
    await Bun.sleep(100);
  }
  throw new Error(`server on ${port} did not start`);
}

beforeAll(async () => {
  if (!PG_URL) return;
  admin = mkPool(PG_URL, 2);
  dbName = `coh_test_${Date.now()}_${Math.floor(Math.random() * 1e5)}`;
  await admin.query(`CREATE DATABASE ${dbName}`);
  dbUrl = urlFor(dbName);
  dbPool = mkPool(dbUrl, 4);
}, 30_000);

afterAll(async () => {
  for (const p of procs) p.kill();
  await Promise.all(procs.map((p) => p.exited.catch(() => {}))); // their connections are gone before we drop the database
  if (!PG_URL) return;
  await dbPool?.end().catch(() => {});
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch(() => {});
  await admin.end();
});

suite("single-instance guard (PostgreSQL advisory lock)", () => {
  test("a second instance against the same database refuses to start; the lock is freed when the first stops", async () => {
    const a = spawnApp(4701);
    await waitUp(4701, a);

    const b = spawnApp(4702);
    const code = await Promise.race([b.exited, Bun.sleep(15_000).then(() => "running" as const)]);
    expect(code).not.toBe("running");
    expect(code).not.toBe(0);
    const err = await new Response(b.stderr).text();
    expect(err).toMatch(/Another Coherence server instance is already running/);
    expect(err).toMatch(/ONE server instance per database/);

    // the first instance is unaffected
    expect((await fetch("http://localhost:4701/health")).ok).toBe(true);

    // when the holder exits, PostgreSQL releases the lock and a new instance can start
    a.kill();
    await a.exited;
    await Bun.sleep(500);
    const c = spawnApp(4703);
    await waitUp(4703, c);
    c.kill();
    await c.exited;
  }, 60_000);

  test("a Render replacement acquires ownership after the old server saves and retires", async () => {
    const service = { RENDER_SERVICE_ID: "srv-postgres-handover-test" };
    const old = spawnApp(4704, service);
    await waitUp(4704, old);
    const signup = await fetch("http://localhost:4704/api/auth/signup", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Handover", email: "handover@t.dev", password: "password123" }),
    });
    expect(signup.status).toBe(200);
    const cookie = signup.headers.getSetCookie().find((value) => value.startsWith("coherence_token="))!.split(";")[0];
    const create = await fetch("http://localhost:4704/api/docs", {
      method: "POST", headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Saved before replacement", category: "note", workspace: "" }),
    });
    expect(create.status).toBe(200);
    const id = ((await create.json()) as any).doc.id;
    const next = spawnApp(4705, service);
    try {
      await waitUp(4705, next);
      expect(old.exitCode).toBeNull();
      expect(await (await fetch("http://localhost:4704/health")).text()).toBe("retired");
      expect((await fetch("http://localhost:4704/api/docs", { headers: { Cookie: cookie } })).status).toBe(503);
      const saved = await fetch(`http://localhost:4705/api/docs/${id}`, { headers: { Cookie: cookie } });
      expect(saved.status).toBe(200);
      expect(((await saved.json()) as any).doc.title).toBe("Saved before replacement");
      const owners = await dbPool.query("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND granted AND classid = $1::oid AND objid = $2::oid AND objsubid = 2 AND database = (SELECT oid FROM pg_database WHERE datname = current_database())", [0x434f4845, 0x52454e43]);
      expect(owners.rows[0].n).toBe(1);
    } finally {
      old.kill();
      next.kill();
      await Promise.all([old.exited, next.exited]);
    }
  }, 60_000);
});

suite("document media quota under concurrency (real PostgreSQL)", () => {
  const cookieFrom = (r: Response) => r.headers.getSetCookie().find((c) => c.startsWith("coherence_token="))!.split(";")[0];
  let cookie = "";
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const file = (size: number) => {
    const b = new Uint8Array(size);
    b.set(PNG);
    return b;
  };
  const uploadTo = (port: number, doc: string, body: Uint8Array, mime = "image/png") =>
    fetch(`http://localhost:${port}/api/docs/${doc}/media`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": mime, "X-File-Name": "f.bin" },
      body,
    });
  const newDoc = async (port: number) => {
    const r = await fetch(`http://localhost:${port}/api/docs`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Q", category: "note", workspace: "" }),
    });
    return ((await r.json()) as any).doc.id as string;
  };
  const counters = async (doc: string) => {
    const r = await dbPool.query(
      `SELECT d.media_bytes::int AS counter, COALESCE((SELECT SUM(size) FROM media WHERE doc_id = d.id), 0)::int AS actual,
              (SELECT COUNT(*) FROM media WHERE doc_id = d.id)::int AS n FROM documents d WHERE d.id = $1`,
      [doc]
    );
    return r.rows[0] as { counter: number; actual: number; n: number };
  };

  let A: ReturnType<typeof Bun.spawn>;
  let B: ReturnType<typeof Bun.spawn>;
  beforeAll(async () => {
    // Two INDEPENDENT server processes on one database (the guard is switched off for this test only;
    // it cannot be switched off in production).
    A = spawnApp(4711, { SINGLE_INSTANCE_LOCK: "off" });
    await waitUp(4711, A);
    B = spawnApp(4712, { SINGLE_INSTANCE_LOCK: "off" });
    await waitUp(4712, B);
    const r = await fetch("http://localhost:4711/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Quota", email: "quota@t.dev", password: "password123" }),
    });
    cookie = cookieFrom(r); // same JWT secret on both instances: the session works on either
  }, 90_000);

  test("two independent instances: concurrent uploads can never exceed the document quota", async () => {
    const doc = await newDoc(4711);
    const size = Math.floor(0.9 * MB); // quota is 3 MB: exactly 3 fit
    const results = await Promise.all(Array.from({ length: 16 }, (_, i) => uploadTo(i % 2 ? 4712 : 4711, doc, file(size))));
    const ok = results.filter((r) => r.status === 200).length;
    const refused = results.filter((r) => r.status === 413).length;
    expect(ok).toBe(3);
    expect(ok + refused).toBe(16);
    const c = await counters(doc);
    expect(c.actual).toBeLessThanOrEqual(3 * MB);
    expect(c.n).toBe(3);
    expect(c.counter).toBe(c.actual); // the counter always equals the stored bytes
    // both instances really took part
    const viaA = await uploadTo(4711, doc, file(size));
    const viaB = await uploadTo(4712, doc, file(size));
    expect([viaA.status, viaB.status]).toEqual([413, 413]);
  }, 60_000);

  test("repeated rounds from both instances still never exceed the quota", async () => {
    const doc = await newDoc(4712);
    for (let round = 0; round < 4; round++) {
      await Promise.all(Array.from({ length: 10 }, (_, i) => uploadTo(i % 2 ? 4712 : 4711, doc, file(400 * 1024))));
      const c = await counters(doc);
      expect(c.actual).toBeLessThanOrEqual(3 * MB);
      expect(c.counter).toBe(c.actual);
    }
    // 3 MB / 400 KB = 7 files fit (2.8 MB)
    expect((await counters(doc)).n).toBe(7);
  }, 60_000);

  test("failed uploads never consume quota", async () => {
    const doc = await newDoc(4711);
    for (let i = 0; i < 8; i++) {
      expect((await uploadTo(i % 2 ? 4712 : 4711, doc, new TextEncoder().encode("<script>x</script>"))).status).toBe(415);
      expect((await uploadTo(4711, doc, new Uint8Array(MB + 10))).status).toBe(413);
      expect((await uploadTo(4712, doc, new Uint8Array(0))).status).toBe(400);
    }
    expect(await counters(doc)).toEqual({ counter: 0, actual: 0, n: 0 });
    // and the full quota is still available afterwards
    const ok = await Promise.all(Array.from({ length: 3 }, () => uploadTo(4711, doc, file(MB - 1024))));
    expect(ok.every((r) => r.status === 200)).toBe(true);
  }, 60_000);

  test("permissions are unchanged: another user cannot upload to the document", async () => {
    const doc = await newDoc(4711);
    const r = await fetch("http://localhost:4712/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Other", email: "other@t.dev", password: "password123" }),
    });
    const other = cookieFrom(r);
    const res = await fetch(`http://localhost:4711/api/docs/${doc}/media`, {
      method: "POST",
      headers: { Cookie: other, Origin: ORIGIN, "Content-Type": "image/png" },
      body: file(100),
    });
    expect(res.status).toBe(404);
    expect((await counters(doc)).counter).toBe(0);
  });

  test("SQL level: the reservation statement is atomic across independent connections (two pools)", async () => {
    const userId = (await dbPool.query("SELECT id FROM users LIMIT 1")).rows[0].id as string;
    const doc = await newDoc(4711);
    const stmt = `WITH reserved AS (
        UPDATE documents SET media_bytes = media_bytes + $5::bigint
         WHERE id = $2::text AND media_bytes + $5::bigint <= $9::bigint RETURNING id)
      INSERT INTO media (id, doc_id, name, mime, size, data, created_by, created_at)
      SELECT $1::text, reserved.id, $3::text, $4::text, $5::int, $6::bytea, $7::text, $8::bigint FROM reserved`;
    const poolA = mkPool(dbUrl, 8);
    const poolB = mkPool(dbUrl, 8);
    const quota = 1000;
    const run = (pool: pg.Pool, i: number, owner = userId) =>
      pool.query(stmt, [`sql-${doc}-${i}`, doc, "n", "application/octet-stream", 100, Buffer.alloc(100), owner, Date.now(), quota]).then((r) => r.rowCount ?? 0);
    const counts = await Promise.all(Array.from({ length: 40 }, (_, i) => run(i % 2 ? poolA : poolB, i)));
    expect(counts.filter((n) => n === 1).length).toBe(10); // 1000 / 100
    const c = await counters(doc);
    expect(c).toEqual({ counter: 1000, actual: 1000, n: 10 });
    await poolA.end();
    await poolB.end();
  }, 60_000);

  test("CONTROL: the old check-then-insert design DOES overshoot the quota under the same load (the tests can detect the bug)", async () => {
    const userId = (await dbPool.query("SELECT id FROM users LIMIT 1")).rows[0].id as string;
    const doc = await newDoc(4711);
    const poolA = mkPool(dbUrl, 8);
    const poolB = mkPool(dbUrl, 8);
    const quota = 1000;
    const naive = async (pool: pg.Pool, i: number) => {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const used = Number((await c.query("SELECT COALESCE(SUM(size),0)::int AS n FROM media WHERE doc_id = $1", [doc])).rows[0].n);
        await c.query("SELECT pg_sleep(0.05)"); // the window in which another uploader checks too
        if (used + 100 <= quota) {
          await c.query(
            "INSERT INTO media (id, doc_id, name, mime, size, data, created_by, created_at) VALUES ($1,$2,'n','x/y',100,$3,$4,1)",
            [`naive-${doc}-${i}`, doc, Buffer.alloc(100), userId]
          );
        }
        await c.query("COMMIT");
      } finally {
        c.release();
      }
    };
    await Promise.all(Array.from({ length: 16 }, (_, i) => naive(i % 2 ? poolA : poolB, i)));
    const total = Number((await dbPool.query("SELECT COALESCE(SUM(size),0)::int AS n FROM media WHERE doc_id = $1", [doc])).rows[0].n);
    expect(total).toBeGreaterThan(quota); // the race is real: without the atomic reservation the quota is exceeded
    await poolA.end();
    await poolB.end();
  }, 30_000);

  test("SQL level: a failing INSERT rolls the reservation back (nothing is leaked)", async () => {
    const doc = await newDoc(4711);
    const before = await counters(doc);
    await expect(
      dbPool.query(
        `WITH reserved AS (UPDATE documents SET media_bytes = media_bytes + 500 WHERE id = $1 RETURNING id)
         INSERT INTO media (id, doc_id, name, mime, size, data, created_by, created_at)
         SELECT 'rollback-test', reserved.id, 'n', 'x/y', 500, '\\x00'::bytea, 'no-such-user', 1 FROM reserved`,
        [doc]
      )
    ).rejects.toThrow(); // foreign-key violation
    expect(await counters(doc)).toEqual(before);
  });

  test("migration: a database without the counter is upgraded and back-filled; drift is repaired", async () => {
    const doc = await newDoc(4711);
    await uploadTo(4711, doc, file(1000));
    await uploadTo(4712, doc, file(2000));
    expect((await counters(doc)).counter).toBe(3000);

    // simulate an old database: no counter column at all, media rows present
    await dbPool.query("DROP VIEW IF EXISTS shared_with_me"); // the view (SELECT d.*) depends on the column; the schema recreates it
    await dbPool.query("ALTER TABLE documents DROP COLUMN media_bytes");
    // run the shipped schema (what every server start does)
    const c = mkPool(dbUrl, 1);
    await c.query(SCHEMA);
    expect((await counters(doc)).counter).toBe(3000); // back-filled from the existing media rows

    // simulate drift and re-run: repaired
    await dbPool.query("UPDATE documents SET media_bytes = 17 WHERE id = $1", [doc]);
    await c.query(SCHEMA);
    expect((await counters(doc)).counter).toBe(3000);
    // idempotent
    await c.query(SCHEMA);
    expect((await counters(doc)).counter).toBe(3000);
    await c.end();
  }, 30_000);
});
