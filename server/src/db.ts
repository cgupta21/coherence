import { readFileSync, mkdirSync } from "node:fs";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { acquirePgliteDirLock, acquirePostgresInstanceLock, guardEnabled, sessionConnectionString } from "./instanceLock";
import { shutdown } from "./shutdown";
import { experimentalAuthorityEnabled } from "./authorityPreview";

/**
 * PostgreSQL data layer.
 *
 * Two ways to run, both speaking PostgreSQL:
 *   1. DATABASE_URL is set  -> a real PostgreSQL server (Neon, Supabase,
 *      Railway, local postgres, ...). Uses node-postgres.
 *   2. DATABASE_URL is unset -> an embedded PostgreSQL (PGlite) persisted in
 *      ./data/pglite, so the project runs out of the box with no install.
 *
 * The exported `db` object is intentionally tiny and async. All queries use
 * PostgreSQL's numbered placeholders ($1, $2, ...).
 */

// int8 (BIGINT) and numeric arrive as strings by default; our epoch-ms
// timestamps and counters are safely represented as JS numbers.
const asNumber = (value: string) => Number(value);

type TransactionQuery = <T>(sql: string, params?: unknown[]) => Promise<T[]>;

export interface Queryable {
  transaction<T>(work: (query: TransactionQuery) => Promise<T>): Promise<T>;
  /** Run a query and return all rows. PostgreSQL supports an execution deadline;
   * embedded PGlite cannot interrupt a native read and uses the sweep retirement budget. */
  query<T = any>(sql: string, params?: unknown[], options?: { timeoutMs: number }): Promise<T[]>;
  /** Run a query and return the first row (or null). */
  get<T = any>(sql: string, params?: unknown[]): Promise<T | null>;
  /** Run a write and return the number of affected rows. */
  run(sql: string, params?: unknown[]): Promise<number>;
  /** Execute a multi-statement SQL script (schema/migrations). */
  exec(sql: string): Promise<void>;
}

const schemaSql = readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");
let closeConnection: () => Promise<void> = async () => {};
export const closeDatabase = () => closeConnection();
let poolSnapshot = (): { total: number | null; idle: number | null; waiting: number | null } => ({ total: null, idle: null, waiting: null });
const deadlineStats = { operations: 0, statements: 0 };
/** Aggregate internal pool state; contains no SQL, addresses or credentials. */
export const databaseDiagnostics = () => ({ engine: dbEngine, pool: poolSnapshot(), deadlines: { ...deadlineStats } });

async function createPostgres(connectionString: string): Promise<Queryable> {
  const enabled = guardEnabled(process.env);
  const lockConnectionString = enabled ? sessionConnectionString(connectionString, process.env.PG_SESSION_URL) : null;
  pg.types.setTypeParser(20, asNumber); // BIGINT   -> number
  pg.types.setTypeParser(1700, asNumber); // NUMERIC -> number

  const needsSsl =
    process.env.PGSSL === "true" ||
    /sslmode=(require|verify-ca|verify-full)/i.test(connectionString);

  const pool = new pg.Pool({
    connectionString,
    max: Number(process.env.PG_POOL_MAX ?? 10),
    connectionTimeoutMillis: Number(process.env.PG_CONNECT_TIMEOUT_MS ?? 15_000),
    idleTimeoutMillis: Number(process.env.PG_IDLE_TIMEOUT_MS ?? 30_000),
    keepAlive: true,
    ...(needsSsl ? { ssl: { rejectUnauthorized: process.env.PGSSL_STRICT === "true" } } : {}),
  });

  pool.on("error", (err) => {
    console.error("[db] idle PostgreSQL client error (connection will be replaced):", err.message);
  });
  poolSnapshot = () => ({ total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount });

  const lockNeedsSsl = process.env.PGSSL === "true" || /sslmode=(require|verify-ca|verify-full)/i.test(lockConnectionString ?? "");
  const lockPool = lockConnectionString ? new pg.Pool({
    connectionString: lockConnectionString,
    max: 1,
    connectionTimeoutMillis: Number(process.env.PG_CONNECT_TIMEOUT_MS ?? 15_000),
    query_timeout: 15_000,
    keepAlive: true,
    ...(lockNeedsSsl ? { ssl: { rejectUnauthorized: process.env.PGSSL_STRICT === "true" } } : {}),
  }) : null;
  lockPool?.on("error", () => shutdown.request("lock-lost"));
  let lock: Awaited<ReturnType<typeof acquirePostgresInstanceLock>> | null = null;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    // Finish application queries before releasing the independent lock session.
    try { await pool.end(); }
    finally {
      await lock?.release();
      await lockPool?.end();
    }
  })();
  try {
    // Check the database and acquire ownership before touching the schema.
    await pool.query("SELECT 1");
    if (lockPool) lock = await acquirePostgresInstanceLock(lockPool, 30_000, {
      serviceId: process.env.RENDER_SERVICE_ID?.trim() || undefined,
      onHandoff: () => shutdown.request("handoff"),
      onLost: () => shutdown.request("lock-lost"),
    });
    await pool.query(schemaSql);
    closeConnection = close;
  } catch (error) {
    await close();
    throw error;
  }

  return {
    async transaction(work) {
      const client = await pool.connect();
      let discard = false;
      try {
        await client.query("BEGIN");
        const result = await work(async <T>(sql: string, params: unknown[] = []) =>
          (await client.query(sql, normalizeParams(params))).rows as T[]);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { discard = true; }
        throw error;
      } finally { client.release(discard); }
    },
    async query<T>(sql: string, params: unknown[] = [], options?: { timeoutMs: number }) {
      if (!options) return (await pool.query(sql, normalizeParams(params))).rows as T[];
      if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0 || options.timeoutMs > 2_147_483_647) throw new Error("Invalid query deadline");
      const timeoutMs = Math.ceil(options.timeoutMs);
      const client = await pool.connect();
      let failure: Error | undefined;
      deadlineStats.operations++;
      // A short transaction keeps SET LOCAL and the read on the same backend even
      // through a transaction pooler. COMMIT restores its previous setting. Bound
      // execution and caller wait; failure destroys the connection/transaction.
      const query = async (text: string, values: unknown[] = []) => {
        deadlineStats.statements++;
        // Installed pg supports per-query query_timeout; its QueryConfig types lag it.
        const config = { text, values, query_timeout: timeoutMs };
        return client.query(config);
      };
      try {
        await query("BEGIN");
        await query(`SET LOCAL statement_timeout = '${timeoutMs}ms'`);
        const result = await query(sql, normalizeParams(params));
        await query("COMMIT");
        return result.rows as T[];
      } catch (error) {
        failure = error instanceof Error ? error : new Error("Database deadline operation failed");
        throw error;
      } finally { client.release(failure); }
    },
    async get<T>(sql: string, params: unknown[] = []) {
      const result = await pool.query(sql, normalizeParams(params));
      return (result.rows[0] as T | undefined) ?? null;
    },
    async run(sql: string, params: unknown[] = []) {
      const result = await pool.query(sql, normalizeParams(params));
      return result.rowCount ?? 0;
    },
    async exec(sql: string) {
      await pool.query(sql);
    },
  };
}

async function createPGlite(dataDir: string): Promise<Queryable> {
  const parsers = { 20: asNumber, 1700: asNumber };
  const memory = dataDir === "" || /^(:memory:|memory:\/\/|memory)$/i.test(dataDir);
  const client = memory
    ? new PGlite({ parsers })
    : new PGlite(dataDir, { parsers });

  await client.waitReady;
  await client.exec(schemaSql);
  closeConnection = () => client.close();

  return {
    transaction: (work) => client.transaction((tx) => work(async <T>(sql: string, params: unknown[] = []) =>
      (await tx.query<T>(sql, normalizeParams(params))).rows)),
    async query<T>(sql: string, params: unknown[] = []) {
      const result = await client.query(sql, normalizeParams(params));
      return result.rows as T[];
    },
    async get<T>(sql: string, params: unknown[] = []) {
      const result = await client.query(sql, normalizeParams(params));
      return (result.rows[0] as T | undefined) ?? null;
    },
    async run(sql: string, params: unknown[] = []) {
      const result = await client.query(sql, normalizeParams(params));
      return result.affectedRows ?? 0;
    },
    async exec(sql: string) {
      await client.exec(sql);
    },
  };
}

/** node-postgres accepts Buffer for BYTEA; convert raw Uint8Arrays safely. */
function normalizeParams(params: unknown[]): unknown[] {
  return params.map((value) =>
    value instanceof Uint8Array && !Buffer.isBuffer(value) ? Buffer.from(value) : value
  );
}

// Tests always use an isolated in-memory embedded PostgreSQL, even when the
// developer's shell has DATABASE_URL configured for a real server.
const isTest = process.env.NODE_ENV === "test" || process.env.BUN_TEST === "1";
// TEST_DATABASE_URL is an explicit opt-in for tests that need a real PostgreSQL (concurrency tests).
const databaseUrl = isTest ? process.env.TEST_DATABASE_URL?.trim() || "" : process.env.DATABASE_URL?.trim();
const pgliteDir = process.env.PGLITE_DATA_DIR?.trim() || (isTest ? "" : "./data/pglite");

// Validate CLIENT_ORIGIN is not a wildcard (CORS security).
const clientOrigin = process.env.CLIENT_ORIGIN ?? "http://localhost:3000";
if (clientOrigin === "*" || clientOrigin === "") {
  throw new Error(
    "[db] CLIENT_ORIGIN must be set to an exact origin (not '*' or empty) " +
    "for CORS security. Example: http://localhost:3000",
  );
}

export const dbEngine: "postgres" | "pglite" = databaseUrl ? "postgres" : "pglite";

// Preflight before a replacement can ask the healthy owner to drain or run DDL.
if (experimentalAuthorityEnabled) {
  const { loadAuthorityCompiler } = await import("./authorityCompiler");
  await loadAuthorityCompiler();
}

if (!databaseUrl) {
  const isMemory = pgliteDir === "" || /^(:memory:|memory:\/\/|memory)$/i.test(pgliteDir);
  if (!isMemory) {
    try {
      mkdirSync(pgliteDir, { recursive: true });
    } catch {
      /* the embedded filesystem will report a clearer error if this fails */
    }
    // The embedded database must never be opened by two processes at once.
    if (guardEnabled(process.env)) acquirePgliteDirLock(`${pgliteDir.replace(/[\\/]+$/, "")}.lock`);
  }
  console.log(`[db] DATABASE_URL not set - using embedded PostgreSQL (PGlite) at ${pgliteDir || ":memory:"}`);
} else {
  console.log("[db] using PostgreSQL via DATABASE_URL");
}

export const db: Queryable = databaseUrl
  ? await createPostgres(databaseUrl)
  : await createPGlite(pgliteDir);

export const now = () => Date.now();
export const uid = () => crypto.randomUUID();
