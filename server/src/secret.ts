import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Values (or fragments) that must never be accepted as a signing secret. */
const KNOWN_WEAK = [
  "change-me",
  "changeme",
  "dev-only",
  "insecure",
  "test-only",
  "your-secret",
  "your_secret",
  "long-random-string",
  "replace-me",
  "example",
  "password",
  "secret",
];

/**
 * WHAT THIS VALIDATION GUARANTEES - AND WHAT IT CANNOT.
 *
 * A program cannot prove that a string is cryptographically random. Counting characters or
 * "entropy" of the text says nothing about how it was produced: a hand-typed 64-character hex string
 * can look statistically fine. So the requirement is split in two honest parts:
 *
 *  1. FORMAT / SIZE (enforced): the secret must be written in a recognised encoding whose length can
 *     CARRY at least 256 bits - 64+ hex characters (4 bits each) or 43+ base64/base64url characters
 *     (6 bits each). That is exactly what `crypto.randomBytes(32)` produces when encoded. Shorter
 *     values and free-form passphrases are refused.
 *  2. SANITY (enforced): placeholders and defaults ("change-me...", "dev-only...", "secret", ...), repeating
 *     patterns and values with very few distinct characters are refused. This catches careless
 *     values; it does not prove randomness.
 *
 * The actual security comes from GENERATING the secret with a CSPRNG, which is what the development
 * auto-generator and the documented command do:
 *   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
 */
export const REQUIRED_SECRET_BITS = 256;
const MIN_DISTINCT_CHARS = 10;

/** Bits that a string of this encoding and length can carry, or null for an unrecognised format. */
export function encodedBits(s: string): number | null {
  if (/^[0-9a-fA-F]+$/.test(s)) return s.length * 4;
  if (/^[A-Za-z0-9_-]+={0,2}$/.test(s) || /^[A-Za-z0-9+/]+={0,2}$/.test(s)) return s.replace(/=+$/, "").length * 6;
  return null;
}

/** True when the string is just a short pattern repeated (e.g. "abab...", "0123456789012345..."). */
function isRepeatingPattern(s: string): boolean {
  for (let p = 1; p <= Math.floor(s.length / 2); p++) {
    const unit = s.slice(0, p);
    if (unit.repeat(Math.ceil(s.length / p)).slice(0, s.length) === s) return true;
  }
  return false;
}

/** Returns a human-readable problem, or null when the secret passes the checks described above. */
export function jwtSecretProblem(secret: string | undefined | null): string | null {
  const s = (secret ?? "").trim();
  if (!s) return "JWT_SECRET is empty or missing";
  const lower = s.toLowerCase();
  const weak = KNOWN_WEAK.find((w) => lower.includes(w));
  if (weak) return `JWT_SECRET looks like a placeholder or default (contains "${weak}")`;
  const bits = encodedBits(s);
  if (bits === null) {
    return `JWT_SECRET must be a generated hex or base64 string (at least ${REQUIRED_SECRET_BITS} bits); free-form text is not accepted`;
  }
  if (bits < REQUIRED_SECRET_BITS) {
    return `JWT_SECRET carries only ${bits} bits; ${REQUIRED_SECRET_BITS} are required (at least 64 hex characters or 43 base64 characters)`;
  }
  if (isRepeatingPattern(s)) return "JWT_SECRET is a repeating pattern, not a random value";
  if (new Set(s).size < MIN_DISTINCT_CHARS) return "JWT_SECRET uses too few different characters to be a random value";
  return null;
}

export const GENERATE_HINT =
  'Generate one with:  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"';

export interface ResolveOptions {
  isTest: boolean;
  isProduction: boolean;
  /** where dev mode persists an auto-generated secret */
  devSecretFile: string;
}

/**
 * Decide which signing secret to use.
 *  - A configured secret is always validated (production, development, everything but tests).
 *  - Production without a secret refuses to start.
 *  - Development without a secret generates a random one and keeps it in a gitignored file,
 *    so sessions survive restarts without ever using a guessable value.
 *  - Tests get a random per-process secret (never a fixed string).
 */
export function resolveJwtSecret(env: Record<string, string | undefined>, opts: ResolveOptions): string {
  const configured = env.JWT_SECRET?.trim();
  if (opts.isTest) return configured || randomBytes(32).toString("hex");

  if (configured) {
    const problem = jwtSecretProblem(configured);
    if (problem) throw new Error(`[auth] ${problem}. ${GENERATE_HINT}`);
    return configured;
  }
  if (opts.isProduction) {
    throw new Error(`[auth] JWT_SECRET is required in production. ${GENERATE_HINT}`);
  }
  try {
    if (existsSync(opts.devSecretFile)) {
      const saved = readFileSync(opts.devSecretFile, "utf8").trim();
      if (!jwtSecretProblem(saved)) return saved;
    }
    const fresh = randomBytes(32).toString("hex");
    mkdirSync(dirname(opts.devSecretFile), { recursive: true });
    writeFileSync(opts.devSecretFile, fresh, { mode: 0o600 });
    console.warn(`[auth] JWT_SECRET not set - generated a random development secret in ${opts.devSecretFile}`);
    return fresh;
  } catch {
    console.warn("[auth] JWT_SECRET not set - using a random per-process development secret (sessions reset on restart)");
    return randomBytes(32).toString("hex");
  }
}
