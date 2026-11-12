import { readFileSync, mkdirSync } from "node:fs";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { acquirePgliteDirLock, acquirePostgresInstanceLock, guardEnabled } from "./instanceLock";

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

export interface Queryable {
  /** Run a query and return all rows. */
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Run a query and return the first row (or null). */
  get<T = any>(sql: string, params?: unknown[]): Promise<T | null>;
  /** Run a write and return the number of affected rows. */
  run(sql: string, params?: unknown[]): Promise<number>;
  /** Execute a multi-statement SQL script (schema/migrations). */
  exec(sql: string): Promise<void>;
}

const schemaSql = readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");

async function createPostgres(connectionString: string): Promise<Queryable> {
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

  // Fail fast on a bad DATABASE_URL instead of on the first request.
  await pool.query("SELECT 1");
  // One server instance per database (see instanceLock.ts) - checked before touching the schema.
  if (guardEnabled(process.env)) await acquirePostgresInstanceLock(pool);
  await pool.query(schemaSql);

  return {
    async query<T>(sql: string, params: unknown[] = []) {
      const result = await pool.query(sql, normalizeParams(params));
      return result.rows as T[];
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

  return {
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
