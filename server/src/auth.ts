import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { db } from "./db";
import { resolveJwtSecret } from "./secret";
import { invalidateSessions } from "./session";

// Validate / resolve the signing secret before anything else runs (see secret.ts).
const IS_TEST = process.env.NODE_ENV === "test" || process.env.BUN_TEST === "1";
const SECRET = resolveJwtSecret(process.env, {
  isTest: IS_TEST,
  isProduction: process.env.NODE_ENV === "production",
  devSecretFile: fileURLToPath(new URL("../data/.jwt-secret", import.meta.url)),
});

const b64url = (buf: Buffer | string) =>
  Buffer.from(buf).toString("base64url");

const sign = (data: string) =>
  createHmac("sha256", SECRET).update(data).digest();

export function createToken(userId: string, tokenVersion: number, ttlSeconds = 60 * 60 * 24 * 7) {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({ sub: userId, tv: tokenVersion, exp: Math.floor(Date.now() / 1000) + ttlSeconds, jti: randomUUID() })
  );
  const sig = b64url(sign(`${header}.${payload}`));
  return `${header}.${payload}.${sig}`;
}

export function verifyToken(token: string | null | undefined): { userId: string | null; tokenVersion: number | null; expiresAt: number | null } {
  if (!token) return { userId: null, tokenVersion: null, expiresAt: null };
  const parts = token.split(".");
  if (parts.length !== 3) return { userId: null, tokenVersion: null, expiresAt: null };
  const [h, p, s] = parts;
  const expected = sign(`${h}.${p}`);
  let given: Buffer;
  try {
    given = Buffer.from(s, "base64url");
  } catch {
    return { userId: null, tokenVersion: null, expiresAt: null };
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { userId: null, tokenVersion: null, expiresAt: null };
  try {
    const payload = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
    if (!Number.isSafeInteger(payload.exp) || payload.exp <= Date.now() / 1000) return { userId: null, tokenVersion: null, expiresAt: null };
    return {
      userId: typeof payload.sub === "string" ? payload.sub : null,
      tokenVersion: Number.isSafeInteger(payload.tv) && payload.tv >= 0 ? payload.tv : null,
      expiresAt: payload.exp * 1000,
    };
  } catch {
    return { userId: null, tokenVersion: null, expiresAt: null };
  }
}

/** Verify that the token's version matches the user's current token_version. */
export function verifyTokenVersion(user: UserRow | null, tokenVersion: number | null): boolean {
  if (!user || tokenVersion === null) return false;
  return user.token_version === tokenVersion;
}

/** Increment the user's token version, invalidating all existing tokens. */
export async function rotateTokenVersion(userId: string): Promise<void> {
  await db.run("UPDATE users SET token_version = token_version + 1 WHERE id = $1", [userId]);
  invalidateSessions(userId);
}

export interface UserRow {
  id: string;
  name: string;
  email: string;
  avatar: string | null;
  provider: string;
  bio: string;
  organization: string;
  location: string;
  token_version: number;
}

const USER_FIELDS = "id,name,email,avatar,provider,bio,organization,location,token_version";

export async function getUser(id: string): Promise<UserRow | null> {
  return db.get<UserRow>(`SELECT ${USER_FIELDS} FROM users WHERE id = $1`, [id]);
}

export const hashPassword = (pw: string) => Bun.password.hash(pw);
export const checkPassword = (pw: string, hash: string) => Bun.password.verify(pw, hash);

export type Role = "owner" | "editor" | "viewer";

/** Resolve a user's role on a document. Returns null if no access. */
export async function roleFor(docId: string, userId: string): Promise<Role | null> {
  const doc = await db.get<{ owner_id: string }>(
    "SELECT owner_id FROM documents WHERE id = $1",
    [docId]
  );
  if (!doc) return null;
  if (doc.owner_id === userId) return "owner";
  const c = await db.get<{ role: "editor" | "viewer" }>(
    "SELECT role FROM document_collaborators WHERE doc_id = $1 AND user_id = $2",
    [docId, userId]
  );
  return c?.role ?? null;
}

// ---------- Cookies & Sessions ----------
const isProduction = process.env.NODE_ENV === "production";
const cookieSameSiteNone = process.env.COOKIE_SAMESITE_NONE === "true";

export function parseCookies(header: string | null | undefined): Record<string, string> {
  if (!header) return {};
  const cookies: Record<string, string> = {};
  for (const pair of header.split(";")) {
    const idx = pair.indexOf("=");
    if (idx < 0) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function createSessionCookie(token: string): string {
  const secure = isProduction || cookieSameSiteNone;
  const sameSite = cookieSameSiteNone ? "None" : "Lax";
  return `coherence_token=${token}; HttpOnly; SameSite=${sameSite}; Path=/; Max-Age=2592000${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie(): string {
  const secure = isProduction || cookieSameSiteNone;
  const sameSite = cookieSameSiteNone ? "None" : "Lax";
  return `coherence_token=; HttpOnly; SameSite=${sameSite}; Path=/; Max-Age=0${secure ? "; Secure" : ""}`;
}

export function createOAuthStateCookie(state: string): string {
  const secure = isProduction || cookieSameSiteNone;
  const sameSite = cookieSameSiteNone ? "None" : "Lax";
  return `coherence_oauth_state=${state}; HttpOnly; SameSite=${sameSite}; Path=/api/auth; Max-Age=600${secure ? "; Secure" : ""}`;
}

export function clearOAuthStateCookie(): string {
  const secure = isProduction || cookieSameSiteNone;
  const sameSite = cookieSameSiteNone ? "None" : "Lax";
  return `coherence_oauth_state=; HttpOnly; SameSite=${sameSite}; Path=/api/auth; Max-Age=0${secure ? "; Secure" : ""}`;
}

// ---------- OAuth State & Account Linking ----------
export interface OAuthStatePayload {
  provider: "google" | "github";
  exp: number;
  nonce: string;
  redirectUrl?: string;
}

export function createOAuthState(provider: "google" | "github", redirectUrl?: string): string {
  const payload = b64url(
    JSON.stringify({
      provider,
      exp: Math.floor(Date.now() / 1000) + 600, // 10 minutes
      nonce: crypto.randomUUID(),
      redirectUrl,
    })
  );
  const sig = b64url(sign(`oauth:${payload}`));
  return `${payload}.${sig}`;
}

export function verifyOAuthState(
  state: string | null | undefined,
  expectedProvider: "google" | "github"
): { valid: boolean; redirectUrl?: string; nonce?: string; exp?: number } {
  if (!state) return { valid: false };
  const parts = state.split(".");
  if (parts.length !== 2) return { valid: false };
  const [p, s] = parts;
  const expectedSig = sign(`oauth:${p}`);
  let givenSig: Buffer;
  try {
    givenSig = Buffer.from(s, "base64url");
  } catch {
    return { valid: false };
  }
  if (givenSig.length !== expectedSig.length || !timingSafeEqual(givenSig, expectedSig)) {
    return { valid: false };
  }
  try {
    const data: OAuthStatePayload = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
    if (typeof data.exp !== "number" || data.exp < Date.now() / 1000) return { valid: false };
    if (data.provider !== expectedProvider) return { valid: false };
    return { valid: true, redirectUrl: data.redirectUrl, nonce: data.nonce, exp: data.exp };
  } catch {
    return { valid: false };
  }
}

export interface OAuthProfile {
  id: string;
  email: string;
  /** true only when the provider explicitly verified this address */
  emailVerified: boolean;
  /** True only when the provider is authoritative for an address it has verified. */
  allowEmailLink?: boolean;
  name: string;
  avatar?: string | null;
}

/** Thrown when an OAuth sign-in must not be linked to an existing account. */
export class OAuthLinkError extends Error {}

// ---- one-time OAuth state ----
// States are HMAC-signed and short-lived. A state that has been used once is remembered until it
// would have expired anyway, so a replayed callback is rejected.
//
// DEPLOYMENT CONSTRAINT: this memory is PROCESS-LOCAL. Replay protection is therefore only complete
// when exactly one server instance handles OAuth callbacks - which is the supported deployment model
// (the server refuses to start a second instance against the same database; see instanceLock.ts).
// Independently of that, the state is also bound to the browser by the HttpOnly state cookie, which
// the callback clears, so a replayed URL without that cookie fails on any instance. Distributed
// one-time consumption (a shared store such as the database or Redis) is NOT implemented.
const usedStates = new Map<string, number>();
function pruneUsedStates(nowSec: number) {
  for (const [nonce, exp] of usedStates) if (exp < nowSec) usedStates.delete(nonce);
}

/**
 * Full OAuth callback check. Requires: a state cookie that exists and exactly equals the `state`
 * query value, a valid signature and expiry, the right provider, and a state that was not used
 * before. Consumes the state on success.
 */
export function consumeOAuthState(
  cookieHeader: string | null | undefined,
  state: string | null | undefined,
  provider: "google" | "github"
): boolean {
  const cookieState = parseCookies(cookieHeader)["coherence_oauth_state"];
  if (!cookieState || !state) return false;
  const a = Buffer.from(cookieState);
  const b = Buffer.from(state);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  const v = verifyOAuthState(state, provider);
  if (!v.valid || !v.nonce || typeof v.exp !== "number") return false;
  const nowSec = Date.now() / 1000;
  pruneUsedStates(nowSec);
  if (usedStates.has(v.nonce)) return false;
  usedStates.set(v.nonce, v.exp);
  return true;
}

export function findLinkedOAuthUser(provider: "google" | "github", profileId: string) {
  return db.get<UserRow>(
    `SELECT ${USER_FIELDS} FROM users WHERE id =
       (SELECT user_id FROM oauth_accounts WHERE provider = $1 AND provider_user_id = $2)`,
    [provider, profileId]
  );
}

class OAuthBindingExists extends Error {}

export async function findOrCreateOAuthUser(
  provider: "google" | "github",
  profile: OAuthProfile,
  seedFn: (userId: string, name: string, write: (sql: string, params: unknown[]) => Promise<unknown>) => void | Promise<void>
): Promise<UserRow> {
  const linked = await findLinkedOAuthUser(provider, profile.id);
  if (linked) return linked;
  const email = profile.email.trim().toLowerCase();
  const userName = profile.name.trim() || email.split("@")[0] || "User";
  try {
    return await db.transaction(async query => {
      const [created] = await query<UserRow>(
        `INSERT INTO users (id, name, email, password_hash, avatar, provider, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (email) DO NOTHING
         RETURNING ${USER_FIELDS}`,
        [crypto.randomUUID(), userName, email, `oauth:${provider}:${crypto.randomUUID()}`, profile.avatar ?? null, provider, Date.now()]
      );
      const user = created ?? (await query<UserRow>(`SELECT ${USER_FIELDS} FROM users WHERE email = $1 FOR UPDATE`, [email]))[0];
      if (!user) throw new OAuthLinkError("The account changed during sign-in. Please try again.");
      if (!created && !profile.emailVerified) {
        throw new OAuthLinkError("The email address from this provider is not verified, so it cannot be linked to an existing account");
      }
      if (!created && profile.allowEmailLink === false) {
        throw new OAuthLinkError("This Google email cannot be linked automatically. Sign in with your existing Coherence method.");
      }
      const [binding] = await query(
        `INSERT INTO oauth_accounts (id, user_id, provider, provider_user_id, email, created_at)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (provider, provider_user_id) DO NOTHING RETURNING user_id`,
        [crypto.randomUUID(), user.id, provider, profile.id, email, Date.now()]
      );
      // Roll back any provisional user when another callback bound this provider identity first.
      if (!binding) throw new OAuthBindingExists();
      if (created) await seedFn(user.id, userName + "'s Workspace", query);
      else if (profile.avatar && profile.avatar !== user.avatar) {
        await query("UPDATE users SET avatar = $1 WHERE id = $2", [profile.avatar, user.id]);
        user.avatar = profile.avatar;
      }
      return user;
    });
  } catch (error) {
    if (!(error instanceof OAuthBindingExists)) throw error;
    const winner = await findLinkedOAuthUser(provider, profile.id);
    if (winner) return winner;
    throw new OAuthLinkError("The account changed during sign-in. Please try again.");
  }
}
