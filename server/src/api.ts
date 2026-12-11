import { createHash, randomBytes } from "node:crypto";
import {
  acknowledgeCommandWriter, AUTHORITY_REQUEST_BYTES, captureCommandSnapshot, commandCheckpoint, commandHistory, commandSocketAccess,
  CommandAuthorityError, historySnapshot, migrateLegacyDocument, originalLegacyCheckpoint, permanentlyDeleteDocument,
  readCommandArchive, registerCommandWriter, restoreCommandArchive, restoreCommandSnapshot, restoreTrashedDocument, updateCommandMetadata,
  sealCommandGeneration, submitCommand, trashCommandDocument, writeCommandMedia,
} from "./commandAuthority";
import { COMMAND_DOCUMENT_FORMAT, LEGACY_DOCUMENT_FORMAT } from "./documentFormat";
import { authorityPreview, authorityProduction, experimentalAuthorityEnabled, experimentalMigrationEnabled, previewSignupAuthorized } from "./authorityPreview";
import { publishCommandEvent } from "./commandEvents";
import { evictAuthorityReplay } from "./authorityCompiler";
import { db, now, uid } from "./db";
import {
  checkPassword,
  clearOAuthStateCookie,
  clearSessionCookie,
  consumeOAuthState,
  createOAuthState,
  createOAuthStateCookie,
  createSessionCookie,
  createToken,
  findOrCreateOAuthUser,
  getUser,
  hashPassword,
  OAuthLinkError,
  parseCookies,
  roleFor,
  verifyToken,
  verifyTokenVersion,
  rotateTokenVersion,
  type Role,
  type UserRow,
} from "./auth";
import {
  applySnapshot,
  broadcastChat,
  fenceAccountSockets,
  initialDoc,
  kickAllForUser,
  kickUser,
  liveState,
  updateRole,
  withLegacyMigrationFence,
} from "./sync";
import { isCategory, isRich, type Category } from "./kinds";
import { CODE_FORMAT } from "./codeWorkspace";
import { parseTrustedProxies, resolveClientIp } from "./clientip";
import { BodyTooLargeError, ByteBudget, matchesDeclaredType, readBodyBytes, reservationBytes } from "./upload";
import { resolveUploadLimits } from "./limits";
import { githubIdentity, googleIdentity, pickGithubEmail } from "./oauth";
import { createCommandWsTicket, createWsTicket } from "./ticket";
import { sessionFresh, type Session } from "./session";
import { chatMembers, chatMentionIds, chatNotificationInsert, visibleChatMention } from "./mentions";
import { retainActivityDay, timelineDayStart } from "./activityRetention";
import { workspacePresence } from "./workspacePresence";

export const ORIGIN = (process.env.CLIENT_ORIGIN ?? "http://localhost:3000").trim().replace(/\/+$/, "");
console.log("[config] CLIENT_ORIGIN:", process.env.CLIENT_ORIGIN);
console.log("[config] ORIGIN:", ORIGIN);
const IS_PRODUCTION = process.env.NODE_ENV === "production";

// ---------- Rate limiting (in-memory, per process) ----------
const RATE_LIMIT_WINDOW_MS = 60_000;
const IS_TEST = process.env.NODE_ENV === "test" || process.env.BUN_TEST === "1";
const envInt = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};
const AUTH_RATE_LIMIT_MAX = envInt("AUTH_RATE_LIMIT_MAX", IS_TEST ? 1000 : 10); // signup/login/OAuth per IP per window
const DOC_CREATE_RATE_LIMIT_MAX = envInt("DOC_CREATE_RATE_LIMIT_MAX", IS_TEST ? 1000 : 30); // doc creates per IP per window
const UPLOAD_RATE_LIMIT_MAX = envInt("UPLOAD_RATE_LIMIT_MAX", IS_TEST ? 1000 : 60); // uploads per IP per window

const TRUSTED_PROXIES = parseTrustedProxies(process.env.TRUSTED_PROXIES, (entry) =>
  console.warn(`[security] ignoring invalid TRUSTED_PROXIES entry: "${entry}"`)
);

type RateLimitEntry = { ip: string; count: number; resetAt: number };
const rateLimitMaps = new Map<string, RateLimitEntry[]>();

/** Exported for testing: reset all rate-limit state. */
export const resetRateLimitsForTesting = () => {
  rateLimitMaps.clear();
};

/** Exported for testing: check rate limit directly. */
export const checkRateLimitForTesting = (
  mapKey: string,
  ip: string,
  max: number,
) => checkRateLimit(mapKey, ip, max);

/** Exported for testing: the identity used for rate limiting. */
export const clientIpFor = (req: Request, peerIp: string | null | undefined) =>
  resolveClientIp(peerIp, req.headers.get("x-forwarded-for"), TRUSTED_PROXIES);

function checkRateLimit(
  mapKey: string,
  ip: string,
  max: number,
): { allowed: boolean; remaining: number } {
  const now = Date.now();
  let entries = rateLimitMaps.get(mapKey);
  if (!entries) {
    entries = [];
    rateLimitMaps.set(mapKey, entries);
  }
  // Prune expired entries
  entries = entries.filter((e) => e.resetAt > now);
  rateLimitMaps.set(mapKey, entries);

  const ipEntry = entries.find((e) => e.ip === ip);
  if (!ipEntry) {
    entries.push({ ip, count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    rateLimitMaps.set(mapKey, entries);
    return { allowed: true, remaining: max - 1 };
  }
  if (ipEntry.count >= max) {
    return { allowed: false, remaining: 0 };
  }
  ipEntry.count++;
  return { allowed: true, remaining: max - ipEntry.count };
}

// ---------- Cross-origin request validation ----------
// Reject state-changing requests (POST/PATCH/DELETE) that arrive from a
// different origin, to defend against CSRF when cookies are used.
// Unauthenticated routes (signup/login/OAuth) are exempt — they don't use
// cookies yet. Requests with a Bearer Authorization header are exempt —
// tokens are not vulnerable to cookie-based CSRF.
// Requests with neither Origin nor Referer on authenticated cookie-based
// state-changing methods are rejected.
function validateOrigin(req: Request, method: string, isAuthenticated: boolean): void {
  if (!isAuthenticated) return;
  if (method === "GET" || method === "OPTIONS" || method === "HEAD") return;
  // Bearer token auth is not vulnerable to cookie CSRF — skip Origin check.
  if (req.headers.get("authorization")?.startsWith("Bearer ")) return;
  const origin = req.headers.get("origin");
  const referer = req.headers.get("referer");
  const allowedOrigin = ORIGIN;

  let requestOrigin: string | null = null;
  if (origin) {
    requestOrigin = origin;
  } else if (referer) {
    try {
      requestOrigin = new URL(referer).origin;
    } catch {
      requestOrigin = null;
    }
  }

  if (requestOrigin === null) {
    // No Origin or Referer header: cannot verify same-origin. Reject.
    throw new HttpError(403, "Missing Origin or Referer header");
  }
  if (requestOrigin !== allowedOrigin) {
    throw new HttpError(403, "Cross-origin request not allowed");
  }
}

// ---------- Body size limits ----------
// Size limits are validated once at startup (a bad value stops the server instead of silently disabling a limit).
const LIMITS = resolveUploadLimits(process.env);
const MAX_JSON_BODY_BYTES = LIMITS.json;

async function readBodyWithLimit(req: Request, maximum = MAX_JSON_BODY_BYTES): Promise<string> {
  try {
    return new TextDecoder().decode(await readBodyBytes(req, maximum));
  } catch (e) {
    if (e instanceof BodyTooLargeError) {
      const limit = maximum === MAX_JSON_BODY_BYTES ? `${maximum / 1024 / 1024} MB` : `${maximum} bytes`;
      throw new HttpError(413, `Request body too large (max ${limit})`);
    }
    throw e;
  }
}

export const corsHeaders = (req: Request): Record<string, string> => {
  const origin = req.headers.get("origin");
  const allowed =
    origin && origin === ORIGIN ? origin : ORIGIN;
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-File-Name",
    "Access-Control-Allow-Methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Credentials": "true",
    Vary: "Origin",
  };
};

export const securityHeaders = (isProd: boolean = IS_PRODUCTION): Record<string, string> => {
  const hsts = isProd ? "max-age=31536000; includeSubDomains" : "";
  return {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    ...(hsts ? { "Strict-Transport-Security": hsts } : {}),
    "X-Frame-Options": "DENY",
  };
};

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const bad = (m: string) => new HttpError(400, m);
const forbidden = (m = "You do not have permission to do that") => new HttpError(403, m);
const notFound = (m = "Not found") => new HttpError(404, m);

const WORKSPACE_COLORS = ["#B86B3C", "#7A8B6F", "#5C7A9A", "#D8C7A5", "#9A5C7A", "#6F8B8B"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// ---------- serialisers ----------
interface DocRow {
  id: string;
  owner_id: string;
  owner_name: string;
  title: string;
  category: string;
  content_format: string;
  workspace: string;
  tags: string;
  cover_image: string | null;
  content_text: string;
  word_count: number;
  updated_at: number;
  deleted_at: number | null;
  role: Role;
  starred: boolean;
  collaborator_count: number;
}

const serializeDoc = (r: DocRow) => ({
  id: r.id,
  title: r.title,
  category: r.category,
  ...(r.content_format !== LEGACY_DOCUMENT_FORMAT ? { contentFormat: r.content_format } : {}),
  ...(experimentalAuthorityEnabled && isRich(r.category) ? {
    experimentalAuthority: true,
    ...(authorityPreview ? { authorityPreviewApproval: authorityPreview.approval } : {}),
    ...(authorityProduction ? { authorityProductionApproval: authorityProduction.approval } : {}),
    ...(experimentalMigrationEnabled ? { experimentalMigration: true } : {}),
  } : {}),
  workspace: r.workspace,
  tags: JSON.parse(r.tags || "[]") as string[],
  // Stop sending the former default cover, including for existing welcome documents.
  coverImage: r.cover_image === "/image_20261007_225227.jpg" ? undefined : r.cover_image ?? undefined,
  content: r.content_text,
  wordCount: r.word_count,
  updatedAt: r.updated_at,
  deletedAt: r.deleted_at,
  starred: !!r.starred,
  role: r.role,
  ownerName: r.owner_name,
  collaboratorCount: r.collaborator_count,
});

const DOC_SELECT = `
  SELECT d.id, d.title, d.category, d.owner_id, d.content_format, d.workspace, d.tags,
         d.cover_image, d.content_text, d.word_count, d.updated_at, d.deleted_at, u.name AS owner_name,
         CASE WHEN d.owner_id = $1 THEN 'owner' ELSE c.role END AS role,
         EXISTS(SELECT 1 FROM favorites s WHERE s.doc_id = d.id AND s.user_id = $1) AS starred,
         (SELECT COUNT(*)::int FROM document_collaborators collaborators
          WHERE collaborators.doc_id = d.id AND collaborators.user_id <> d.owner_id) AS collaborator_count
  FROM documents d
  JOIN users u ON u.id = d.owner_id
  LEFT JOIN document_collaborators c ON c.doc_id = d.id AND c.user_id = $1
`;

async function getDocFor(docId: string, userId: string): Promise<DocRow> {
  const row = await db.get<DocRow>(
    `${DOC_SELECT} WHERE d.id = $2 AND (d.owner_id = $1 OR c.user_id IS NOT NULL)`,
    [userId, docId]
  );
  if (!row) throw notFound("Document not found");
  return row;
}

const logActivity = (docId: string, userId: string | null, action: string) =>
  db.run(
    "INSERT INTO activity (doc_id, user_id, action, created_at) VALUES ($1, $2, $3, $4)",
    [docId, userId, action, now()]
  );

// ---------- seeding for new accounts ----------
const WELCOME = `Coherence is a **real-time**, *offline-first* collaborative workspace.

## Try this
- [ ] Open this document in a second browser window and type in both
- [ ] Click **Go offline** in the right panel, keep typing, then go back online
- [ ] Press **Share** to invite a teammate by email
- [ ] Open **History** and create a snapshot you can restore later

> Every keystroke is saved on your device first, then synced. Edits made offline merge automatically.
`;

async function seedAccount(userId: string, workspaceName: string) {
  const names = [workspaceName || "My Workspace", "Quick Notes"];
  for (let i = 0; i < names.length; i++) {
    await db.run(
      "INSERT INTO workspaces (id, owner_id, name, color, created_at) VALUES ($1, $2, $3, $4, $5)",
      [uid(), userId, names[i], WORKSPACE_COLORS[i % WORKSPACE_COLORS.length], now()]
    );
  }
  await createDocument(userId, {
    title: "Welcome to Coherence",
    category: "doc",
    workspace: names[0],
    content: WELCOME,
    tags: ["Getting-Started"],
  });
}

async function createDocument(
  userId: string,
  o: {
    id?: string;
    title: string;
    category: string;
    workspace: string;
    content?: string;
    tags?: string[];
    cover?: string;
    clientInitialized?: boolean;
  }
) {
  const id = o.id ?? uid();
  const t = now();
  const markdown = o.content ?? "";
  const tags = o.tags ?? [];
  const initial = initialDoc(o.title, markdown, tags, o.category, !o.clientInitialized);
  await db.run(
    `INSERT INTO documents
       (id, owner_id, title, category, workspace, tags, cover_image,
        document_state, content_text, word_count, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      id,
      userId,
      o.title,
      o.category,
      o.workspace,
      JSON.stringify(tags),
      o.cover ?? null,
      Buffer.from(initial.state),
      initial.text,
      initial.count,
      t,
      t,
    ]
  );
  await logActivity(id, userId, "Document created");
  return id;
}

// ---------- router ----------
type ApiSession = Session & { credentialBinding: string };
type Ctx = { req: Request; url: URL; params: string[]; user: UserRow | null; session: ApiSession | null; body: any };
type Handler = (c: Ctx) => unknown | Promise<unknown>;
interface RouteOpts {
  /** body is not JSON (file upload): the handler reads req itself */
  raw?: boolean;
  authority?: boolean;
}
const routes: { method: string; re: RegExp; auth: boolean; fn: Handler; opts: RouteOpts }[] = [];
const route = (method: string, path: string, auth: boolean, fn: Handler, opts: RouteOpts = {}) =>
  routes.push({ method, re: new RegExp(`^${path.replace(/:\w+/g, "([^/]+)")}$`), auth, fn, opts });

const needUser = (c: Ctx) => c.user!;

// The backend has one active database owner. Drain admitted mutations before
// erasing account references, including mentions written by other accounts.
const mutations = new Set<Promise<void>>();
let accountDeletion = false;
let deletionEpoch = 0;
const DELETE_ACCOUNT = "/api/me/delete-account";
const DELETE_ACCOUNT_CHALLENGE = DELETE_ACCOUNT + "/challenge";
const DELETION_CHALLENGE_TTL_MS = 2 * 60_000;
// Only the active backend issues/consumes these challenges. A restart invalidates them.
const deletionChallenges = new Map<string, { userId: string; challenge: string; expiresAt: number }>();

async function runMutation(epoch: number, work: () => unknown | Promise<unknown>) {
  if (accountDeletion || epoch !== deletionEpoch) throw new HttpError(503, "Account cleanup in progress. Try again shortly.");
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  mutations.add(pending);
  try { return await work(); }
  finally { mutations.delete(pending); finish(); }
}

export async function runSocketCommand<T>(work: () => Promise<T>): Promise<T> {
  return await runMutation(deletionEpoch, work) as T;
}

async function drainMutations() {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all(mutations),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new HttpError(503, "Pending changes are still saving. Try again shortly.")), 5000);
      }),
    ]);
  } finally { clearTimeout(timeout); }
}

// --- auth ---
route("POST", "/api/auth/signup", false, async ({ body, req }) => {
  if (authorityPreview && !previewSignupAuthorized(authorityPreview, req.headers.get("X-Coherence-Preview-Key"))) {
    throw new HttpError(403, "Preview accounts must be provisioned by the operator");
  }
  const name = String(body.name ?? "").trim();
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");
  if (!name) throw bad("Please enter your name");
  if (!EMAIL_RE.test(email)) throw bad("Please enter a valid email address");
  if (password.length < 8) throw bad("Password must be at least 8 characters");
  if (await db.get("SELECT 1 FROM users WHERE email = $1", [email]))
    throw new HttpError(409, "An account with this email already exists");
  const id = uid();
  try {
    await db.run(
      `INSERT INTO users (id, name, email, password_hash, provider, created_at)
       VALUES ($1, $2, $3, $4, 'local', $5)`,
      [id, name, email, await hashPassword(password), now()]
    );
  } catch (err) {
    // unique_violation: a concurrent signup won the race
    if ((err as { code?: string }).code === "23505")
      throw new HttpError(409, "An account with this email already exists");
    throw err;
  }
  await seedAccount(id, String(body.workspaceName ?? "").trim().slice(0, 60));
  const newUser = await getUser(id);
  const token = createToken(id, newUser!.token_version);
  const user = await getUser(id);
  return new Response(JSON.stringify({ user }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Set-Cookie": createSessionCookie(token),
    },
  });
});

route("POST", "/api/auth/login", false, async ({ body }) => {
  const email = String(body.email ?? "").trim().toLowerCase();
  const row = await db.get<{ id: string; password_hash: string; token_version: number }>(
    "SELECT id, password_hash, token_version FROM users WHERE email = $1",
    [email]
  );
  if (!row || !(await checkPassword(String(body.password ?? ""), row.password_hash)))
    throw new HttpError(401, "Incorrect email or password");
  const token = createToken(row.id, row.token_version);
  const user = await getUser(row.id);
  return new Response(JSON.stringify({ user }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Set-Cookie": createSessionCookie(token),
    },
  });
});

route("POST", "/api/auth/logout", false, async ({ req }) => {
  // Rotate token version if a valid session cookie is present, invalidating
  // all existing tokens for that user.
  const cookies = parseCookies(req.headers.get("cookie"));
  const token = cookies["coherence_token"] || null;
  if (token) {
    const tokenPayload = verifyToken(token);
    if (tokenPayload.userId) {
      const user = await getUser(tokenPayload.userId);
      if (user && verifyTokenVersion(user, tokenPayload.tokenVersion)) {
        await rotateTokenVersion(user.id);
        kickAllForUser(user.id); // end live sync sockets opened with the old session
      }
    }
  }
  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Set-Cookie": clearSessionCookie(),
    },
  });
});

// --- OAuth 2.0 (Google & GitHub) ---
// ---------- OAuth helpers ----------
/** Redirect back to the login page with an error and drop the (now useless) state cookie. */
function oauthFail(clientOrigin: string, message: string): Response {
  const headers = new Headers();
  headers.set("Location", `${clientOrigin}/login?error=${encodeURIComponent(message)}`);
  headers.append("Set-Cookie", clearOAuthStateCookie());
  return new Response(null, { status: 302, headers });
}

/** Provider endpoints. They can only be overridden in test mode (to point at a mock provider). */
const providerUrl = (envName: string, fallback: string) =>
  (IS_TEST && process.env[envName]?.trim()) || fallback;

route("GET", "/api/auth/google", false, ({ url }) => {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new HttpError(
      503,
      "Google OAuth is not configured on the server. Please set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in server/.env"
    );
  }
  const callbackUrl = process.env.GOOGLE_CALLBACK_URL || `${url.origin}/api/auth/google/callback`;
  const state = createOAuthState("google");
  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", callbackUrl);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "openid email profile");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("prompt", "select_account");

  return new Response(null, {
    status: 302,
    headers: {
      Location: authUrl.toString(),
      "Set-Cookie": createOAuthStateCookie(state),
    },
  });
});

route("GET", "/api/auth/google/callback", false, async ({ req, url }) => {
  const clientOrigin = (process.env.CLIENT_ORIGIN || process.env.APP_URL || "http://localhost:3000").trim().replace(/\/+$/, "");
  const error = url.searchParams.get("error");
  if (error) {
    return oauthFail(clientOrigin, `Google sign-in was cancelled: ${error}`);
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  // The state cookie must exist, equal the state exactly, carry a valid signature and expiry, and be unused.
  if (!consumeOAuthState(req.headers.get("cookie"), state, "google")) {
    return oauthFail(clientOrigin, "Invalid or expired OAuth state (CSRF check failed)");
  }

  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const callbackUrl = process.env.GOOGLE_CALLBACK_URL || `${url.origin}/api/auth/google/callback`;
  if (!clientId || !clientSecret) {
    return oauthFail(clientOrigin, "Google OAuth credentials missing on server");
  }

  const tokenRes = await fetch(providerUrl("GOOGLE_TOKEN_URL", "https://oauth2.googleapis.com/token"), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: code || "",
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: callbackUrl,
      grant_type: "authorization_code",
    }),
  });
  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    console.error("[oauth:google] Token exchange failed:", errText);
    return oauthFail(clientOrigin, "Failed to exchange authorization code with Google");
  }
  const tokenData = (await tokenRes.json()) as { access_token?: string };
  if (!tokenData.access_token) {
    return oauthFail(clientOrigin, "No access token received from Google");
  }

  const userRes = await fetch(providerUrl("GOOGLE_USERINFO_URL", "https://www.googleapis.com/oauth2/v3/userinfo"), {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });
  if (!userRes.ok) {
    return oauthFail(clientOrigin, "Failed to retrieve user profile from Google");
  }
  const googleUser = (await userRes.json()) as Record<string, unknown>;
  const identity = googleIdentity(googleUser);
  if (!identity.ok) return oauthFail(clientOrigin, identity.reason);

  let user;
  try {
    user = await findOrCreateOAuthUser(
      "google",
      { id: identity.id, email: identity.email, emailVerified: identity.emailVerified, name: identity.name, avatar: identity.avatar },
      seedAccount
    );
  } catch (e) {
    if (e instanceof OAuthLinkError) return oauthFail(clientOrigin, e.message);
    throw e;
  }

  const token = createToken(user.id, user.token_version);

  const headers = new Headers();
  headers.set("Location", `${clientOrigin}/app`);
  headers.append("Set-Cookie", createSessionCookie(token));
  headers.append("Set-Cookie", clearOAuthStateCookie());

  return new Response(null, { status: 302, headers });
});

route("GET", "/api/auth/github", false, ({ url }) => {
  const clientId = process.env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new HttpError(
      503,
      "GitHub OAuth is not configured on the server. Please set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in server/.env"
    );
  }
  const callbackUrl = process.env.GITHUB_CALLBACK_URL || `${url.origin}/api/auth/github/callback`;
  const state = createOAuthState("github");
  const authUrl = new URL("https://github.com/login/oauth/authorize");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", callbackUrl);
  authUrl.searchParams.set("scope", "user:email");
  authUrl.searchParams.set("state", state);

  return new Response(null, {
    status: 302,
    headers: {
      Location: authUrl.toString(),
      "Set-Cookie": createOAuthStateCookie(state),
    },
  });
});

route("GET", "/api/auth/github/callback", false, async ({ req, url }) => {
  const clientOrigin = (process.env.CLIENT_ORIGIN || process.env.APP_URL || "http://localhost:3000").trim().replace(/\/+$/, "");
  const error = url.searchParams.get("error");
  if (error) {
    return oauthFail(clientOrigin, `GitHub sign-in was cancelled: ${error}`);
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  // The state cookie must exist, equal the state exactly, carry a valid signature and expiry, and be unused.
  if (!consumeOAuthState(req.headers.get("cookie"), state, "github")) {
    return oauthFail(clientOrigin, "Invalid or expired OAuth state (CSRF check failed)");
  }

  const clientId = process.env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    return oauthFail(clientOrigin, "GitHub OAuth credentials missing on server");
  }

  const tokenRes = await fetch(providerUrl("GITHUB_TOKEN_URL", "https://github.com/login/oauth/access_token"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code: code || "",
    }),
  });
  if (!tokenRes.ok) {
    return oauthFail(clientOrigin, "Failed to exchange authorization code with GitHub");
  }
  const tokenData = (await tokenRes.json()) as { access_token?: string; error?: string };
  if (!tokenData.access_token) {
    return oauthFail(clientOrigin, tokenData.error || "No access token received from GitHub");
  }

  const userRes = await fetch(providerUrl("GITHUB_API_URL", "https://api.github.com") + "/user", {
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      "User-Agent": "Coherence-App",
    },
  });
  if (!userRes.ok) {
    return oauthFail(clientOrigin, "Failed to retrieve user profile from GitHub");
  }
  const ghUser = (await userRes.json()) as Record<string, unknown>;
  if (typeof ghUser.id !== "number" && typeof ghUser.id !== "string") {
    return oauthFail(clientOrigin, "Incomplete profile data received from GitHub");
  }

  // Always ask GitHub for the verified address list; the profile's `email` field is never trusted.
  let verifiedEmail: string | null = null;
  try {
    const emailsRes = await fetch(providerUrl("GITHUB_API_URL", "https://api.github.com") + "/user/emails", {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        "User-Agent": "Coherence-App",
      },
    });
    if (emailsRes.ok) verifiedEmail = pickGithubEmail(await emailsRes.json());
  } catch {
    /* provider failure: continue without a verified email (no account linking, noreply identity) */
  }

  const identity = githubIdentity(ghUser, verifiedEmail);
  if (!identity.ok) return oauthFail(clientOrigin, identity.reason);

  let user;
  try {
    user = await findOrCreateOAuthUser(
      "github",
      { id: identity.id, email: identity.email, emailVerified: identity.emailVerified, name: identity.name, avatar: identity.avatar },
      seedAccount
    );
  } catch (e) {
    if (e instanceof OAuthLinkError) return oauthFail(clientOrigin, e.message);
    throw e;
  }

  const token = createToken(user.id, user.token_version);

  const headers = new Headers();
  headers.set("Location", `${clientOrigin}/app`);
  headers.append("Set-Cookie", createSessionCookie(token));
  headers.append("Set-Cookie", clearOAuthStateCookie());

  return new Response(null, { status: 302, headers });
});

route("GET", "/api/me", true, (c) => ({ user: needUser(c) }));

route("POST", DELETE_ACCOUNT_CHALLENGE, true, ({ user, session, body }) => {
  const { userId, credentialBinding, expiresAt } = session!;
  if (body?.email !== user!.email) throw bad("Confirm deletion for the account shown in the dialog");
  const issuedAt = now();
  for (const [key, entry] of deletionChallenges) {
    if (entry.expiresAt <= issuedAt) deletionChallenges.delete(key);
  }
  const challenge = randomBytes(32).toString("base64url");
  deletionChallenges.set(credentialBinding, {
    userId, challenge, expiresAt: Math.min(issuedAt + DELETION_CHALLENGE_TTL_MS, expiresAt),
  });
  return { challenge };
});

route("POST", DELETE_ACCOUNT, true, async ({ user, session, body }) => {
  if (body?.confirmation !== "DELETE" || body.email !== user!.email) {
    throw bad("Confirm deletion for the account shown in the dialog");
  }
  const { userId: id, credentialBinding, tokenVersion } = session!;
  const entry = deletionChallenges.get(credentialBinding);
  if (!entry || entry.userId !== id || entry.expiresAt <= now() || entry.challenge !== body.challenge) {
    throw new HttpError(409, "Deletion confirmation is invalid or expired. Confirm again to retry.");
  }
  if (accountDeletion) throw new HttpError(503, "Account cleanup in progress. Try again shortly.");
  // Accept once, before the first await, including when the deletion transaction later rolls back.
  deletionChallenges.delete(credentialBinding);
  accountDeletion = true;
  deletionEpoch++;
  let unfence: ReturnType<typeof fenceAccountSockets> | undefined;
  let committed = false;
  try {
    await drainMutations();
    const owned = await db.query<{ id: string }>("SELECT id FROM documents WHERE owner_id = $1", [id]);
    unfence = fenceAccountSockets(id, owned.map(row => row.id));
    publishCommandEvent({ kind: "access", userId: id });
    for (const row of owned) publishCommandEvent({ kind: "access", docId: row.id });
    await db.transaction(async query => {
      const [account] = await query<{ token_version: number | string }>(
        "SELECT token_version FROM users WHERE id = $1 FOR UPDATE", [id]);
      if (!account || Number(account.token_version) !== tokenVersion || !sessionFresh(session!)) {
        throw new HttpError(401, "Please sign in again");
      }
      await query("DELETE FROM activity WHERE user_id = $1", [id]);
      await query("UPDATE chat_messages SET mentions = mentions - $1::text WHERE mentions ? $1::text AND user_id <> $1", [id]);
      await query(`UPDATE documents d SET media_bytes = (
        SELECT COALESCE(SUM(m.size), 0) FROM media m WHERE m.doc_id = d.id AND m.created_by <> $1
      ) WHERE d.owner_id <> $1 AND EXISTS (SELECT 1 FROM media m WHERE m.doc_id = d.id AND m.created_by = $1)`, [id]);
      await query("INSERT INTO erased_document_ids (id) SELECT id FROM documents WHERE owner_id = $1 ON CONFLICT DO NOTHING", [id]);
      await query("DELETE FROM users WHERE id = $1", [id]);
    });
    committed = true;
    await evictAuthorityReplay();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error("[account deletion] database operation failed");
    throw new HttpError(500, "Account deletion could not be confirmed. Try again if you can still sign in.");
  } finally {
    try { await unfence?.(committed); }
    finally { accountDeletion = false; }
  }
  const headers = new Headers({ "Cache-Control": "no-store", "Content-Type": "application/json" });
  headers.append("Set-Cookie", clearSessionCookie());
  headers.append("Set-Cookie", clearOAuthStateCookie());
  return new Response(JSON.stringify({ success: true }), { headers });
});

async function profileResponse(userId: string) {
  const user = await getUser(userId);
  if (!user) throw notFound("User not found");
  // Display profile edits keep existing cookies, API tokens and live sockets valid.
  // Session version rotation and cookies are managed by authentication routes.
  return { user };
}

route("PATCH", "/api/me", true, async ({ user, body }) => {
  const u = user!;
  const name = body.name !== undefined ? String(body.name).trim() : u.name;
  if (!name) throw bad("Name cannot be empty");
  const avatar =
    body.avatar !== undefined
      ? body.avatar
        ? String(body.avatar).trim().slice(0, 2000)
        : null
      : u.avatar;
  if (avatar?.startsWith("/avatars/") && !/^\/avatars\/(pixel-cat|code-fox|space-bot|quest-frog)\.svg$/.test(avatar)) throw bad("Choose one of the available avatars");
  if (avatar?.startsWith("/api/avatars/") && avatar !== u.avatar) throw bad("Upload your own avatar");
  await db.run(
    `WITH updated AS (
      UPDATE users SET name = $1, bio = $2, organization = $3, location = $4, avatar = $5 WHERE id = $6 RETURNING id
    ) DELETE FROM user_avatars WHERE user_id IN (SELECT id FROM updated) AND $7::boolean`,
    [
      name.slice(0, 80),
      String(body.bio ?? u.bio).slice(0, 300),
      String(body.organization ?? u.organization).slice(0, 80),
      String(body.location ?? u.location).slice(0, 80),
      avatar,
      u.id,
      body.avatar !== undefined && avatar !== u.avatar,
    ]
  );
  return profileResponse(u.id);
});

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const avatarBudget = new ByteBudget(24 * 1024 * 1024);
route("PUT", "/api/me/avatar", true, async ({ req, user }) => {
  const mime = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!["image/png", "image/jpeg", "image/webp"].includes(mime)) throw new HttpError(415, "Choose a PNG, JPEG or WebP image");
  const release = avatarBudget.tryReserve(reservationBytes(Number(req.headers.get("content-length")), MAX_AVATAR_BYTES));
  if (!release) throw new HttpError(503, "The server is busy receiving pictures. Please retry shortly.");
  try {
    let bytes: Uint8Array;
    try { bytes = await readBodyBytes(req, MAX_AVATAR_BYTES); }
    catch (error) { if (error instanceof BodyTooLargeError) throw new HttpError(413, "Avatar images can be up to 2 MB"); throw error; }
    if (!bytes.length) throw bad("Choose a picture to upload");
    if (!matchesDeclaredType(mime, bytes)) throw new HttpError(415, "The picture's contents don't match its type");
    const revision = uid();
    const avatar = `/api/avatars/${user!.id}?v=${revision}`;
    await db.run(`WITH updated AS (
      UPDATE users SET avatar = $2 WHERE id = $1 RETURNING id
    ) INSERT INTO user_avatars (user_id, mime, data, revision)
      SELECT id, $3::text, $4::bytea, $5::text FROM updated
      ON CONFLICT (user_id) DO UPDATE SET mime = EXCLUDED.mime, data = EXCLUDED.data, revision = EXCLUDED.revision`,
      [user!.id, avatar, mime, bytes, revision]);
    return profileResponse(user!.id);
  } finally { release(); }
}, { raw: true });

route("GET", "/api/avatars/:id", true, async ({ params, url }) => {
  const avatar = await db.get<{ mime: string; data: Uint8Array; revision: string }>("SELECT mime, data, revision FROM user_avatars WHERE user_id = $1", [params[0]]);
  if (!avatar || (url.searchParams.has("v") && url.searchParams.get("v") !== avatar.revision)) throw notFound("Avatar not found");
  return new Response(avatar.data, { headers: {
    "Content-Type": avatar.mime,
    "Content-Length": String(avatar.data.byteLength),
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Content-Security-Policy": "sandbox; default-src 'none'",
  } });
});

// --- ws-ticket ---
route("POST", "/api/ws-ticket", true, async ({ user, session, body }) => {
  const docId = String(body?.docId ?? body?.doc ?? "").trim();
  if (!docId) throw bad("Document ID required");
  const role = await roleFor(docId, user!.id);
  const deleted = await db.get<{ deleted_at: number | null; category: string; content_format: string }>(
    "SELECT deleted_at, category, content_format FROM documents WHERE id = $1",
    [docId]
  );
  if (!role || !deleted || deleted.deleted_at) {
    throw new HttpError(403, "Access denied");
  }
  const current = await getUser(user!.id);
  if (!session || !sessionFresh(session) || !verifyTokenVersion(current, session.tokenVersion)) {
    throw new HttpError(401, "Please sign in again");
  }
  if (deleted.content_format === COMMAND_DOCUMENT_FORMAT) {
    throw new CommandAuthorityError(409, "legacy-migrated", "This document uses the new format. Keep your local draft for reconciliation.");
  }
  requireLegacyFormat(deleted);
  const ticket = createWsTicket(session, docId);
  return { ticket, ...(deleted.category === "code" ? { codeFormat: CODE_FORMAT } : {}) };
});

// --- workspaces ---
route("POST", "/api/presence", true, async ({ user, body }) => {
  const tabId = String(body?.tabId ?? "");
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(tabId)) throw bad("Valid tab ID required");
  if (body?.leave === true) workspacePresence.remove(user!.id, tabId);
  else if (!workspacePresence.touch(user!.id, tabId, body?.away === true)) throw new HttpError(429, "Too many active tabs");
  return { ok: true };
});

route("GET", "/api/docs/:id/presence", true, async ({ user, params }) => {
  await getDocFor(params[0], user!.id);
  const members = await db.query<{ id: string }>(
    `SELECT owner_id AS id FROM documents WHERE id = $1
     UNION SELECT user_id AS id FROM document_collaborators WHERE doc_id = $1`, [params[0]]);
  return { members: workspacePresence.states(members.map((member) => member.id)) };
});

route("GET", "/api/workspaces", true, async (c) => ({
  workspaces: await db.query(
    "SELECT id, name, color FROM workspaces WHERE owner_id = $1 ORDER BY created_at",
    [needUser(c).id]
  ),
}));

route("POST", "/api/workspaces", true, async ({ user, body }) => {
  const name = String(body.name ?? "").trim().slice(0, 60);
  if (!name) throw bad("Workspace name required");
  const count = await db.get<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM workspaces WHERE owner_id = $1",
    [user!.id]
  );
  const n = count?.n ?? 0;
  const ws = { id: uid(), name, color: WORKSPACE_COLORS[n % WORKSPACE_COLORS.length] };
  await db.run(
    "INSERT INTO workspaces (id, owner_id, name, color, created_at) VALUES ($1, $2, $3, $4, $5)",
    [ws.id, user!.id, ws.name, ws.color, now()]
  );
  return { workspace: ws };
});

route("PATCH", "/api/workspaces/:id", true, async ({ user, params, body }) => {
  const name = String(body.name ?? "").trim();
  if (!name) throw bad("Workspace name required");
  if (name.length > 60) throw bad("Workspace names can be up to 60 characters");
  // Keep the folder and its document assignments together in one atomic update.
  // Older accounts can have duplicate folder names: their documents stay with
  // the remaining folder, just as they do when a duplicate folder is deleted.
  const result = await db.get<{
    id: string; previous_name: string; name: string | null; color: string | null; documents_moved: boolean;
  }>(
    `WITH original AS MATERIALIZED (
       SELECT id, name FROM workspaces WHERE id = $1 AND owner_id = $2 FOR UPDATE
     ), renamed AS (
       UPDATE workspaces w SET name = $3
       WHERE w.id IN (SELECT id FROM original)
         AND (w.name = $3 OR NOT EXISTS (
           SELECT 1 FROM workspaces other WHERE other.owner_id = $2 AND other.name = $3 AND other.id <> $1
         ))
       RETURNING id, name, color
     ), moved AS (
       UPDATE documents SET workspace = $3
       WHERE owner_id = $2 AND workspace <> $3 AND workspace IN (SELECT name FROM original)
         AND EXISTS (SELECT 1 FROM renamed)
         AND NOT EXISTS (
           SELECT 1 FROM workspaces w JOIN original o ON w.name = o.name
           WHERE w.owner_id = $2 AND w.id <> $1
         )
       RETURNING id
     )
     SELECT o.id, o.name AS previous_name, r.name, r.color,
       (o.name <> $3 AND r.id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM workspaces w WHERE w.owner_id = $2 AND w.name = o.name AND w.id <> $1
       )) AS documents_moved
     FROM original o LEFT JOIN renamed r ON r.id = o.id`,
    [params[0], user!.id, name],
  );
  if (!result) throw notFound("Workspace not found");
  if (result.name === null) throw new HttpError(409, "You already have a workspace with that name");
  return {
    workspace: { id: result.id, name: result.name, color: result.color },
    previousName: result.previous_name,
    documentsMoved: result.documents_moved,
  };
});

route("DELETE", "/api/workspaces/:id", true, async ({ user, params }) => {
  // Workspaces group documents by name. Preserve documents, and keep their
  // assignment if another workspace with the same name remains for this owner.
  const removed = await db.get<{ id: string; name: string; documents_unassigned: boolean }>(
    `WITH removed AS (
       DELETE FROM workspaces WHERE id = $1 AND owner_id = $2 RETURNING id, name
     ), unassigned AS (
       UPDATE documents SET workspace = ''
       WHERE owner_id = $2 AND workspace IN (SELECT name FROM removed)
         AND NOT EXISTS (
           SELECT 1 FROM workspaces w WHERE w.owner_id = $2 AND w.name = documents.workspace AND w.id <> $1
         )
       RETURNING id
     )
     SELECT id, name, NOT EXISTS (
       SELECT 1 FROM workspaces w WHERE w.owner_id = $2 AND w.name = removed.name AND w.id <> $1
     ) AS documents_unassigned FROM removed`,
    [params[0], user!.id]
  );
  if (!removed) throw notFound("Workspace not found");
  return { id: removed.id, name: removed.name, documentsUnassigned: removed.documents_unassigned };
});

// --- documents ---
route("GET", "/api/docs", true, async ({ user, url }) => {
  const trash = url.searchParams.get("trash") === "1";
  const rows = trash
    ? await db.query<DocRow>(
        `${DOC_SELECT} WHERE d.owner_id = $1 AND d.deleted_at IS NOT NULL ORDER BY d.deleted_at DESC`,
        [user!.id]
      )
    : await db.query<DocRow>(
        `${DOC_SELECT} WHERE (d.owner_id = $1 OR c.user_id IS NOT NULL) AND d.deleted_at IS NULL ORDER BY d.updated_at DESC`,
        [user!.id]
      );
  return { docs: rows.map(serializeDoc) };
});

route("POST", "/api/docs", true, async ({ user, body }) => {
  const u = user!;
  const id = body.id !== undefined ? String(body.id) : uid();
  if (!ID_RE.test(id)) throw bad("Invalid document id");
  if (body.id !== undefined && await db.get("SELECT id FROM erased_document_ids WHERE id = $1", [id])) {
    throw new HttpError(409, "This document was permanently deleted");
  }
  const existing = await db.get<{ owner_id: string }>(
    "SELECT owner_id FROM documents WHERE id = $1",
    [id]
  );
  if (existing) {
    if (existing.owner_id !== u.id) throw new HttpError(409, "Document id already in use");
    return { doc: serializeDoc(await getDocFor(id, u.id)) }; // idempotent (offline queue retries)
  }
  const category: Category = isCategory(body.category) ? body.category : "doc";
  const DEFAULTS = {
    doc: ["Untitled Document", "Draft"],
    note: ["Untitled Quick Note", "QuickNote"],
    code: ["Untitled Code Workspace", "Code"],
    slides: ["Untitled Presentation", "Slides"],
    sheet: ["Untitled Spreadsheet", "Sheet"],
  } as const;
  const title = String(body.title ?? "").trim().slice(0, 300) || DEFAULTS[category][0];
  await createDocument(u.id, {
    id,
    title,
    category,
    workspace: String(body.workspace ?? "").slice(0, 60),
    tags: [DEFAULTS[category][1]],
    clientInitialized: body.clientInitialized === true,
  });
  return { doc: serializeDoc(await getDocFor(id, u.id)) };
});

route("GET", "/api/docs/:id", true, async ({ user, params }) => ({
  doc: serializeDoc(await getDocFor(params[0], user!.id)),
}));

const commandRoute = { authority: true };
route("POST", "/api/docs/:id/authority/ticket", true, async ({ params, session }) => {
  const { generation } = await commandSocketAccess(params[0], session!);
  return { ticket: createCommandWsTicket(session!, params[0], generation) };
}, commandRoute);
route("GET", "/api/docs/:id/authority", true, ({ params, session }) => commandCheckpoint(params[0], session!), commandRoute);
route("PATCH", "/api/docs/:id/authority/metadata", true,
  ({ params, session, body }) => updateCommandMetadata(params[0], session!, body), commandRoute);
route("POST", "/api/docs/:id/authority/writers", true,
  ({ params, session, body }) => registerCommandWriter(params[0], session!, body), commandRoute);
route("POST", "/api/docs/:id/authority/commands", true,
  async ({ params, session, body }) => (await submitCommand(params[0], session!, body)).reply, commandRoute);
route("POST", "/api/docs/:id/authority/acknowledge", true,
  ({ params, session, body }) => acknowledgeCommandWriter(params[0], session!, body), commandRoute);
route("POST", "/api/docs/:id/authority/seal", true,
  ({ params, session, body }) => sealCommandGeneration(params[0], session!, body), commandRoute);
route("GET", "/api/docs/:id/authority/history", true,
  ({ params, session, url }) => commandHistory(params[0], session!, Number(url.searchParams.get("offset") ?? 0)), commandRoute);
route("GET", "/api/docs/:id/authority/history/:generation", true,
  ({ params, session }) => readCommandArchive(params[0], params[1], session!), commandRoute);
route("POST", "/api/docs/:id/authority/history/:generation/restore", true,
  ({ params, session, body }) => restoreCommandArchive(params[0], params[1], session!, body), commandRoute);
route("POST", "/api/docs/:id/authority/snapshots", true, async ({ params, session, body }) => ({
  id: await captureCommandSnapshot(params[0], session!, String(body.name ?? "").trim().slice(0, 80) || "Saved version"),
}), commandRoute);
route("POST", "/api/docs/:id/authority/snapshots/:sid/restore", true,
  ({ params, session, body }) => restoreCommandSnapshot(params[0], params[1], session!, body), commandRoute);
route("POST", "/api/docs/:id/authority/migrate", true,
  ({ params, session, body }) => migrateLegacyDocument(params[0], session!, body, withLegacyMigrationFence), commandRoute);
route("GET", "/api/docs/:id/authority/migration", true,
  ({ params, session }) => originalLegacyCheckpoint(params[0], session!), commandRoute);

function requireLegacyFormat(document: { content_format: string }) {
  if (document.content_format !== LEGACY_DOCUMENT_FORMAT) {
    throw new HttpError(409, "This document uses experimental command admission");
  }
}

route("PATCH", "/api/docs/:id", true, async ({ user, params, body }) => {
  const u = user!;
  const id = params[0];
  const doc = await getDocFor(id, u.id);
  if (body.category !== undefined) requireLegacyFormat(doc);
  if (body.starred !== undefined) {
    if (body.starred)
      await db.run(
        "INSERT INTO favorites (user_id, doc_id, created_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [u.id, id, now()]
      );
    else
      await db.run("DELETE FROM favorites WHERE user_id = $1 AND doc_id = $2", [u.id, id]);
  }
  if (body.workspace !== undefined || body.category !== undefined) {
    if (doc.role !== "owner") throw forbidden("Only the owner can move a document");
    const updated = await db.run(
      `UPDATE documents SET workspace = $1, category = CASE WHEN $4 THEN $2 ELSE category END
       WHERE id = $3 AND (NOT $4 OR content_format = $5)`,
      [
        body.workspace !== undefined ? String(body.workspace).slice(0, 60) : doc.workspace,
        // code workspaces and presentations keep their kind; docs and notes can swap
        isRich(doc.category) && (body.category === "note" || body.category === "doc")
          ? body.category
          : doc.category,
        id,
        body.category !== undefined,
        LEGACY_DOCUMENT_FORMAT,
      ]
    );
    if (!updated) throw new HttpError(409, "The document format changed");
  }
  return { doc: serializeDoc(await getDocFor(id, u.id)) };
});

// soft delete -> trash
route("DELETE", "/api/docs/:id", true, async ({ user, session, params }) => {
  const id = params[0];
  if ((await roleFor(id, user!.id)) !== "owner") throw forbidden("Only the owner can delete a document");
  const doc = await getDocFor(id, user!.id);
  if (doc.content_format === LEGACY_DOCUMENT_FORMAT) {
    const changed = await db.run("UPDATE documents SET deleted_at = $1 WHERE id = $2 AND content_format = $3", [now(), id, LEGACY_DOCUMENT_FORMAT]);
    if (!changed) throw new HttpError(409, "The document changed. Review its current format and retry.");
  } else await trashCommandDocument(id, session!);
  kickUser(id);
  publishCommandEvent({ kind: "access", docId: id });
  return { ok: true };
});

route("POST", "/api/docs/:id/restore", true, async ({ user, session, params }) => {
  const id = params[0];
  if ((await roleFor(id, user!.id)) !== "owner") throw forbidden("Only the owner can restore a document");
  const doc = await getDocFor(id, user!.id);
  if (doc.content_format === LEGACY_DOCUMENT_FORMAT) {
    const changed = await db.run("UPDATE documents SET deleted_at = NULL WHERE id = $1 AND content_format = $2", [id, LEGACY_DOCUMENT_FORMAT]);
    if (!changed) throw new HttpError(409, "The document changed. Review its current format and retry.");
  } else await restoreTrashedDocument(id, session!);
  return { doc: serializeDoc(await getDocFor(id, user!.id)) };
});

route("DELETE", "/api/docs/:id/permanent", true, async ({ user, session, params }) => {
  const id = params[0];
  if ((await roleFor(id, user!.id)) !== "owner") throw forbidden("Only the owner can delete a document");
  const row = await db.get<{ deleted_at: number | null; content_format: string }>(
    "SELECT deleted_at, content_format FROM documents WHERE id = $1",
    [id]
  );
  if (!row?.deleted_at) throw bad("Move the document to Trash first");
  kickUser(id);
  if (row.content_format === LEGACY_DOCUMENT_FORMAT) {
    const changed = await db.run("DELETE FROM documents WHERE id = $1 AND content_format = $2", [id, LEGACY_DOCUMENT_FORMAT]);
    if (!changed) throw new HttpError(409, "The document changed. Review its current format and retry.");
  } else await permanentlyDeleteDocument(id, session!);
  return { ok: true };
});

// --- collaborators (ER: collaborates_on) ---
route("GET", "/api/docs/:id/collaborators", true, async ({ user, params }) => {
  const id = params[0];
  await getDocFor(id, user!.id);
  const owner = await db.get<{ userId: string; name: string; email: string; avatar: string | null }>(
    "SELECT u.id AS \"userId\", u.name, u.email, u.avatar FROM documents d JOIN users u ON u.id = d.owner_id WHERE d.id = $1",
    [id]
  );
  const others = await db.query<{ userId: string; name: string; email: string; avatar: string | null; role: string }>(
    `SELECT u.id AS "userId", u.name, u.email, u.avatar, c.role
       FROM document_collaborators c
       JOIN users u ON u.id = c.user_id
      WHERE c.doc_id = $1
      ORDER BY c.created_at`,
    [id]
  );
  return { collaborators: [{ ...owner, role: "owner" }, ...others] };
});

route("POST", "/api/docs/:id/collaborators", true, async ({ user, params, body }) => {
  const id = params[0];
  if ((await roleFor(id, user!.id)) !== "owner") throw forbidden("Only the owner can share this document");
  const email = String(body.email ?? "").trim().toLowerCase();
  const role = body.role === "viewer" ? "viewer" : "editor";
  const target = await db.get<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE email = $1",
    [email]
  );
  if (!target) throw notFound("No Coherence account uses that email yet - ask them to sign up first");
  if (target.id === user!.id) throw bad("You already own this document");
  const share = `INSERT INTO document_collaborators (doc_id, user_id, role, created_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (doc_id, user_id) DO UPDATE SET role = EXCLUDED.role`;
  // An anchored document keeps its format during a gated rollback. Retire its
  // old write leases on permission changes even while command serving is off.
  if (role === "viewer") {
    await db.transaction(async query => {
      const [document] = await query<{ content_format: string; owner_id: string }>(
        "SELECT content_format, owner_id FROM documents WHERE id = $1 FOR UPDATE", [id]);
      if (document?.owner_id !== user!.id) throw forbidden("Only the owner can share this document");
      await query(share, [id, target.id, role, now()]);
      if (document.content_format === COMMAND_DOCUMENT_FORMAT) {
        await query("DELETE FROM document_command_writers WHERE doc_id = $1 AND user_id = $2", [id, target.id]);
      }
    });
  } else await db.run(share, [id, target.id, role, now()]);
  updateRole(id, target.id, role);
  publishCommandEvent({ kind: "access", docId: id, userId: target.id });
  await logActivity(id, user!.id, `${target.name} invited as ${role}`);
  return { ok: true };
});

route("DELETE", "/api/docs/:id/collaborators/:userId", true, async ({ user, params }) => {
  const [id, targetId] = params;
  if ((await roleFor(id, user!.id)) !== "owner") throw forbidden("Only the owner can manage collaborators");
  const remove = "DELETE FROM document_collaborators WHERE doc_id = $1 AND user_id = $2";
  await db.transaction(async query => {
    const [document] = await query<{ content_format: string; owner_id: string }>(
      "SELECT content_format, owner_id FROM documents WHERE id = $1 FOR UPDATE", [id]);
    if (document?.owner_id !== user!.id) throw forbidden("Only the owner can manage collaborators");
    await query(remove, [id, targetId]);
    if (document.content_format === COMMAND_DOCUMENT_FORMAT) {
      await query("DELETE FROM document_command_writers WHERE doc_id = $1 AND user_id = $2", [id, targetId]);
    }
  });
  kickUser(id, targetId);
  publishCommandEvent({ kind: "access", docId: id, userId: targetId });
  return { ok: true };
});

// --- version history (manual snapshots) ---
route("GET", "/api/docs/:id/snapshots", true, async ({ user, params }) => {
  const id = params[0];
  await getDocFor(id, user!.id);
  return {
    snapshots: await db.query(
      `SELECT s.id, s.name, s.created_at AS "createdAt", u.name AS "createdBy", length(s.text) AS size,
              COALESCE(s.content_format, CASE WHEN s.document_state IS NULL THEN 'legacy-markdown' ELSE 'legacy-yjs' END) AS format
         FROM snapshots s
         JOIN users u ON u.id = s.created_by
        WHERE s.doc_id = $1
        ORDER BY s.created_at DESC`,
      [id]
    ),
  };
});

route("GET", "/api/docs/:id/snapshots/:sid", true,
  ({ params, session }) => historySnapshot(params[0], params[1], session!), commandRoute);

async function createSnapshot(docId: string, userId: string, name: string) {
  const { text, title, state } = await liveState(docId);
  const sid = uid();
  await db.run(
    `INSERT INTO snapshots
       (id, doc_id, name, title, text, document_state, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [sid, docId, name, title, text, Buffer.from(state), userId, now()]
  );
  return sid;
}

route("POST", "/api/docs/:id/snapshots", true, async ({ user, session, params, body }) => {
  const id = params[0];
  if ((await roleFor(id, user!.id)) !== "owner") throw forbidden("Only the owner can save versions");
  const name = String(body.name ?? "").trim().slice(0, 80) || `Saved version ${new Date().toLocaleString("en-GB")}`;
  const doc = await getDocFor(id, user!.id);
  if (doc.content_format === COMMAND_DOCUMENT_FORMAT && experimentalMigrationEnabled) {
    return { ok: true, id: await captureCommandSnapshot(id, session!, name) };
  }
  requireLegacyFormat(doc);
  await createSnapshot(id, user!.id, name);
  await logActivity(id, user!.id, `${user!.name} created snapshot "${name}"`);
  return { ok: true };
});

route("POST", "/api/docs/:id/snapshots/:sid/restore", true, async ({ user, session, params, body }) => {
  const [id, sid] = params;
  if ((await roleFor(id, user!.id)) !== "owner") throw forbidden("Only the owner can restore versions");
  const doc = await getDocFor(id, user!.id);
  if (doc.content_format === COMMAND_DOCUMENT_FORMAT && experimentalMigrationEnabled) {
    return restoreCommandSnapshot(id, sid, session!, body);
  }
  requireLegacyFormat(doc);
  const snap = await db.get<{
    name: string;
    title: string;
    text: string;
    document_state: Uint8Array | null;
    content_format: string | null;
  }>(
    "SELECT name, title, text, document_state, content_format FROM snapshots WHERE id = $1 AND doc_id = $2",
    [sid, id]
  );
  if (!snap) throw notFound("Saved version not found");
  if (snap.content_format === COMMAND_DOCUMENT_FORMAT) throw new HttpError(409, "Snapshot format is incompatible");
  await createSnapshot(id, user!.id, `Backup before restoring "${snap.name}"`);
  await applySnapshot(id, snap);
  await logActivity(id, user!.id, `${user!.name} restored "${snap.name}"`);
  return { ok: true };
});

route("DELETE", "/api/docs/:id/snapshots/:sid", true, async ({ user, params }) => {
  const [id, sid] = params;
  if ((await roleFor(id, user!.id)) !== "owner") throw forbidden("Only the owner can delete saved versions");
  const snap = await db.get<{ name: string }>(
    "DELETE FROM snapshots WHERE id = $1 AND doc_id = $2 RETURNING name",
    [sid, id]
  );
  if (!snap) throw notFound("Saved version not found");
  await logActivity(id, user!.id, `${user!.name} deleted saved version "${snap.name}"`);
  return { ok: true };
});

// --- media (images, video, audio, pdf, any file) ---
const MAX_MEDIA_BYTES = LIMITS.media;
const MAX_DOC_MEDIA_BYTES = LIMITS.doc;
/** Bytes of upload memory (see upload.ts for the model) that may be reserved at the same moment. */
const uploadBudget = new ByteBudget(LIMITS.inflight);
/** Test hook: bytes of upload memory currently reserved. */
export const uploadBudgetInUseForTesting = () => uploadBudget.inUse;
/** Types a browser may show inline; everything else is always sent as a download. */
const INLINE_MIME = /^(image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon|svg\+xml)|video\/(mp4|webm|ogg|quicktime)|audio\/(mpeg|mp3|wav|x-wav|ogg|webm|aac|mp4|flac|x-m4a)|application\/pdf|text\/plain)$/i;

route(
  "POST",
  "/api/docs/:id/media",
  true,
  async ({ req, user, session, params }) => {
    const id = params[0];
    const role = await roleFor(id, user!.id);
    if (!role) throw notFound("Document not found");
    if (role === "viewer") throw forbidden("Viewers can't add files");
    const limitMb = MAX_MEDIA_BYTES / 1024 / 1024;
    const tooBig = () => new HttpError(413, `Files can be up to ${limitMb} MB`);
    const quotaMsg = `This document's files are limited to ${MAX_DOC_MEDIA_BYTES / 1024 / 1024} MB in total`;
    const declared = Number(req.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_MEDIA_BYTES) throw tooBig();

    // Cheap early refusal when the document is already full (the real check is atomic, below).
    const assetTarget = await db.get<{ media_bytes: number; content_format: string; deleted_at: number | null }>(
      "SELECT media_bytes, content_format, deleted_at FROM documents WHERE id = $1", [id]);
    if (!assetTarget) throw notFound("Document not found");
    const commandMedia = assetTarget.content_format !== LEGACY_DOCUMENT_FORMAT;
    if (commandMedia && (assetTarget.deleted_at !== null || !experimentalAuthorityEnabled)) throw notFound("Document not found");
    if (assetTarget.media_bytes >= MAX_DOC_MEDIA_BYTES) throw new HttpError(413, quotaMsg);

    // Reserve the memory this upload can occupy, and hold it until EVERYTHING memory-heavy is done:
    // reading the body, combining chunks, validating, and the database write. The finally block
    // releases it on every path, including thrown errors.
    const release = uploadBudget.tryReserve(reservationBytes(declared, MAX_MEDIA_BYTES));
    if (!release) throw new HttpError(503, "The server is busy receiving other uploads. Please retry shortly.");
    try {
      let bytes: Uint8Array;
      try {
        // Streamed read: stops the moment MAX_MEDIA_BYTES is crossed, whatever Content-Length said.
        bytes = await readBodyBytes(req, MAX_MEDIA_BYTES);
      } catch (e) {
        if (e instanceof BodyTooLargeError) throw tooBig();
        throw e;
      }
      if (!bytes.length) throw bad("Empty file");

      let name = "file";
      try {
        name = decodeURIComponent(req.headers.get("x-file-name") ?? "file");
      } catch {
        /* keep default */
      }
      name = name.replace(/[\u0000-\u001f\\/]/g, "_").slice(0, 200) || "file";
      const mime = (req.headers.get("content-type") ?? "application/octet-stream").split(";")[0].trim().toLowerCase().slice(0, 100);
      if (!matchesDeclaredType(mime, bytes)) throw new HttpError(415, "The file's contents don't match its type");

      const mid = uid();
      // ONE atomic statement reserves quota and stores the file:
      //  - the UPDATE takes the document row's lock, so uploads for the same document are serialised by
      //    the DATABASE (across processes and server instances) and each re-checks the committed counter;
      //  - the INSERT only runs if the reservation succeeded;
      //  - if anything fails the whole statement rolls back, so a failed upload never keeps quota.
      const sql = `WITH reserved AS (
           UPDATE documents SET media_bytes = media_bytes + $5::bigint
            WHERE id = $2::text AND media_bytes + $5::bigint <= $9::bigint AND content_format = $10
        RETURNING id)
         INSERT INTO media (id, doc_id, name, mime, size, data, created_by, created_at)
         SELECT $1::text, reserved.id, $3::text, $4::text, $5::int, $6::bytea, $7::text, $8::bigint FROM reserved
         RETURNING id`;
      // No extra Buffer copy. The database receives a view of the same bytes.
      const args = [mid, id, name, mime, bytes.length, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        user!.id, now(), MAX_DOC_MEDIA_BYTES, assetTarget.content_format];
      const inserted = commandMedia
        ? await writeCommandMedia(id, session!, async query => (await query(sql, args)).length)
        : await db.run(sql, args);
      if (!inserted) throw new HttpError(413, quotaMsg);
      return { media: { id: mid, name, mime, size: bytes.length, url: `/api/media/${mid}` } };
    } finally {
      release();
    }
  },
  { raw: true }
);

route(
  "GET",
  "/api/media/:id",
  true,
  async ({ req, user, params }) => {
    const row = await db.get<{
      doc_id: string;
      name: string;
      mime: string;
      size: number;
      data: Uint8Array;
    }>(
      `SELECT m.doc_id, m.name, m.mime, m.size, m.data
         FROM media m
         JOIN documents d ON d.id = m.doc_id
        WHERE m.id = $1 AND d.deleted_at IS NULL
          AND (d.owner_id = $2 OR EXISTS (
            SELECT 1 FROM document_collaborators c WHERE c.doc_id = d.id AND c.user_id = $2
          ))`,
      [params[0], user!.id]
    );
    // The SQL scope keeps unauthorized blobs out of the process. Recheck
    // membership after the potentially large transfer before serving bytes.
    if (!row || !(await roleFor(row.doc_id, user!.id))) throw notFound("File not found");

    const inline = new URL(req.url).searchParams.get("download") !== "1" && INLINE_MIME.test(row.mime);
    const headers: Record<string, string> = {
      "Content-Type": inline ? row.mime : "application/octet-stream",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      "Accept-Ranges": "bytes",
      ETag: `"${params[0]}"`,
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, Content-Disposition",
    };
    // an SVG opened directly must never run scripts with our origin's privileges.
    // (PDFs are skipped: browsers draw them in their own sandboxed viewer, which a CSP sandbox would break)
    if (row.mime !== "application/pdf")
      headers["Content-Security-Policy"] = "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; media-src data:";
    if (req.headers.get("if-none-match") === headers.ETag) return new Response(null, { status: 304, headers });

    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : row.size - Number(range[2]);
      let end = range[1] && range[2] ? Number(range[2]) : row.size - 1;
      start = Math.max(0, start);
      end = Math.min(row.size - 1, end);
      if (start > end || start >= row.size)
        return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${row.size}` } });
      return new Response(row.data.subarray(start, end + 1), {
        status: 206,
        headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${row.size}`, "Content-Length": String(end - start + 1) },
      });
    }
    return new Response(row.data, { headers: { ...headers, "Content-Length": String(row.size) } });
  }
);

route("GET", "/api/docs/:id/media", true, async ({ user, params }) => {
  await getDocFor(params[0], user!.id);
  return {
    media: await db.query(
      `SELECT id, name, mime, size, created_at AS "createdAt"
         FROM media WHERE doc_id = $1 ORDER BY created_at DESC`,
      [params[0]]
    ),
  };
});

// --- activity (ER: performs / logs) ---
route("GET", "/api/docs/:id/activity", true, async ({ user, params, url }) => {
  await getDocFor(params[0], user!.id);
  const before = url.searchParams.get("before");
  const limit = Number(url.searchParams.get("limit") ?? 50);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw bad("Activity limit must be between 1 and 100");
  if (before && (!/^\d+$/.test(before) || !Number.isSafeInteger(Number(before)) || Number(before) < 1)) throw bad("Invalid activity cursor");
  const dayStart = timelineDayStart(now());
  await retainActivityDay(params[0], dayStart);
  const cursor = before ? await db.get<{ id: number; created_at: number }>("SELECT id, created_at FROM activity WHERE doc_id = $1 AND id = $2", [params[0], Number(before)]) : null;
  if (before && !cursor) throw notFound("Activity not found");
  const rows = await db.query(
    `SELECT id, action AS text, created_at AS at
       FROM activity WHERE doc_id = $1
        AND ($2::bigint IS NULL OR (created_at, id) < ($2, $3))
      ORDER BY created_at DESC, id DESC LIMIT $4`,
    [params[0], cursor?.created_at ?? null, cursor?.id ?? 0, limit + 1]
  );
  return { activity: rows.slice(0, limit), hasMore: rows.length > limit, dayStart };
});

// --- chat (persisted in PostgreSQL) ---
interface ChatRow {
  id: string;
  doc_id: string;
  user_id: string;
  user_name?: string;
  text: string;
  created_at: number;
  edited_at: number | null;
  deleted_at: number | null;
  mentions: string[];
}

const serializeChatMessage = (r: ChatRow) => ({
  id: r.id,
  docId: r.doc_id,
  userId: r.user_id,
  userName: r.user_name ?? "",
  text: r.deleted_at ? "" : r.text,
  createdAt: r.created_at,
  editedAt: r.edited_at ?? undefined,
  deletedAt: r.deleted_at ?? undefined,
  mentions: r.deleted_at ? [] : r.mentions ?? [],
});

const chatRateLimits = new Map<string, number[]>();
function checkChatRateLimit(userId: string) {
  const t = now();
  const cutoff = t - 10_000;
  const timestamps = (chatRateLimits.get(userId) ?? []).filter((time) => time > cutoff);
  if (timestamps.length >= 20) {
    throw new HttpError(429, "Too many messages. Please slow down and try again.");
  }
  timestamps.push(t);
  chatRateLimits.set(userId, timestamps);

  // Periodically prune idle rate-limit tracking to ensure bounded memory
  if (chatRateLimits.size > 200) {
    for (const [id, list] of chatRateLimits.entries()) {
      if (list.length === 0 || list[list.length - 1] < cutoff) {
        chatRateLimits.delete(id);
      }
    }
  }
}

const CHAT_SELECT = `
  SELECT m.id, m.doc_id, m.user_id, u.name AS user_name, m.text,
         m.created_at, m.edited_at, m.deleted_at, m.mentions
    FROM chat_messages m
    JOIN users u ON u.id = m.user_id
`;

async function unreadChatCount(docId: string, userId: string): Promise<number> {
  const row = await db.get<{ n: number }>(
    `SELECT COUNT(*)::int AS n
       FROM chat_messages m
      WHERE m.doc_id = $1
        AND m.user_id <> $2
        AND m.deleted_at IS NULL
        AND m.created_at > COALESCE(
              (SELECT last_read_at FROM chat_reads WHERE doc_id = $1 AND user_id = $2), 0)`,
    [docId, userId]
  );
  return row?.n ?? 0;
}

route("GET", "/api/docs/:id/chat", true, async ({ user, params, url }) => {
  const docId = params[0];
  const doc = await getDocFor(docId, user!.id);
  if (doc.deleted_at) throw notFound("Document not found");

  const limitParam = Number(url.searchParams.get("limit") || 50);
  const limit = Math.max(1, Math.min(100, Number.isNaN(limitParam) ? 50 : limitParam));
  const before = url.searchParams.get("before");
  const after = url.searchParams.get("after");

  let rows: ChatRow[] = [];
  let hasMore = false;

  if (before) {
    const ref = await db.get<{ created_at: number; id: string }>(
      "SELECT created_at, id FROM chat_messages WHERE id = $1 AND doc_id = $2",
      [before, docId]
    );
    const ts = ref?.created_at ?? (/^\d+$/.test(before) ? Number(before) : null);
    if (ts !== null) {
      const page = ref
        ? await db.query<ChatRow>(
            `${CHAT_SELECT} WHERE m.doc_id = $1 AND (m.created_at < $2 OR (m.created_at = $2 AND m.id < $3))
             ORDER BY m.created_at DESC, m.id DESC LIMIT $4`,
            [docId, ts, ref.id, limit + 1]
          )
        : await db.query<ChatRow>(
            `${CHAT_SELECT} WHERE m.doc_id = $1 AND m.created_at < $2
             ORDER BY m.created_at DESC, m.id DESC LIMIT $3`,
            [docId, ts, limit + 1]
          );
      hasMore = page.length > limit;
      rows = page.slice(0, limit).reverse();
    }
  } else if (after) {
    const ref = await db.get<{ created_at: number; id: string }>(
      "SELECT created_at, id FROM chat_messages WHERE id = $1 AND doc_id = $2",
      [after, docId]
    );
    const ts = ref?.created_at ?? (/^\d+$/.test(after) ? Number(after) : null);
    if (ts !== null) {
      const page = ref
        ? await db.query<ChatRow>(
            `${CHAT_SELECT} WHERE m.doc_id = $1 AND (m.created_at > $2 OR (m.created_at = $2 AND m.id > $3))
             ORDER BY m.created_at ASC, m.id ASC LIMIT $4`,
            [docId, ts, ref.id, limit + 1]
          )
        : await db.query<ChatRow>(
            `${CHAT_SELECT} WHERE m.doc_id = $1 AND m.created_at > $2
             ORDER BY m.created_at ASC, m.id ASC LIMIT $3`,
            [docId, ts, limit + 1]
          );
      hasMore = page.length > limit;
      rows = page.slice(0, limit);
    }
  } else {
    const page = await db.query<ChatRow>(
      `${CHAT_SELECT} WHERE m.doc_id = $1
       ORDER BY m.created_at DESC, m.id DESC LIMIT $2`,
      [docId, limit + 1]
    );
    hasMore = page.length > limit;
    rows = page.slice(0, limit).reverse();
  }

  return {
    messages: rows.map(serializeChatMessage),
    hasMore,
    unreadCount: await unreadChatCount(docId, user!.id),
  };
});

route("POST", "/api/docs/:id/chat", true, async ({ user, session, params, body }) => {
  const docId = params[0];
  const doc = await getDocFor(docId, user!.id);
  if (doc.deleted_at) throw notFound("Document not found");

  const clientId = body?.id !== undefined ? String(body.id).trim() : undefined;
  if (clientId) {
    const existing = await db.get<ChatRow>(
      `${CHAT_SELECT} WHERE m.id = $1 AND m.doc_id = $2`,
      [clientId, docId]
    );
    if (existing) {
      if (existing.user_id !== user!.id) throw forbidden("This message ID belongs to another member");
      return { message: serializeChatMessage(existing) };
    }
  }

  checkChatRateLimit(user!.id);

  if (typeof body?.text !== "string") throw bad("Message text is required");
  const text = body.text.trim();
  if (text.length < 1 || text.length > 2000) {
    throw bad("Message must be between 1 and 2000 characters");
  }

  const id = clientId || uid();
  const t = now();
  const mentions = await chatMentionIds(docId, text, user!.id);
  await requireFreshSession(session);
  await db.run(
    `WITH changed_messages AS (
      INSERT INTO chat_messages (id, doc_id, user_id, text, created_at, mentions)
      VALUES ($1, $2, $3, $4, $5, $6::jsonb) ON CONFLICT (id) DO NOTHING RETURNING *
    ) ${chatNotificationInsert("$5")}`,
    [id, docId, user!.id, text, t, JSON.stringify(mentions)]
  );
  const message = await db.get<ChatRow>(`${CHAT_SELECT} WHERE m.id = $1 AND m.doc_id = $2`, [id, docId]);
  if (!message) throw new HttpError(409, "Message ID already exists");
  if (message.user_id !== user!.id) throw forbidden("This message ID belongs to another member");
  await db.run(
    `INSERT INTO chat_reads (doc_id, user_id, last_read_at) VALUES ($1, $2, $3)
     ON CONFLICT (doc_id, user_id) DO UPDATE SET last_read_at = EXCLUDED.last_read_at`,
    [docId, user!.id, t]
  );

  broadcastChat(docId, { type: "message", message: serializeChatMessage(message) });
  return { message: serializeChatMessage(message) };
});

route("POST", "/api/docs/:id/chat/read", true, async ({ user, params }) => {
  const docId = params[0];
  const doc = await getDocFor(docId, user!.id);
  if (doc.deleted_at) throw notFound("Document not found");
  await db.run(
    `INSERT INTO chat_reads (doc_id, user_id, last_read_at) VALUES ($1, $2, $3)
     ON CONFLICT (doc_id, user_id) DO UPDATE SET last_read_at = EXCLUDED.last_read_at`,
    [docId, user!.id, now()]
  );
  return { success: true, unreadCount: 0 };
});

route("GET", "/api/docs/:id/chat/unread", true, async ({ user, params }) => {
  const docId = params[0];
  const doc = await getDocFor(docId, user!.id);
  if (doc.deleted_at) throw notFound("Document not found");
  return { unreadCount: await unreadChatCount(docId, user!.id) };
});

route("PATCH", "/api/docs/:id/chat/:mid", true, async ({ user, session, params, body }) => {
  const docId = params[0];
  const mid = params[1];
  const doc = await getDocFor(docId, user!.id);
  if (doc.deleted_at) throw notFound("Document not found");

  const message = await db.get<ChatRow>(
    `${CHAT_SELECT} WHERE m.id = $1 AND m.doc_id = $2`,
    [mid, docId]
  );
  if (!message) throw notFound("Message not found");
  if (message.deleted_at) throw bad("Cannot edit a deleted message");
  if (message.user_id !== user!.id) throw forbidden("Only the author can edit this message");

  if (typeof body?.text !== "string") throw bad("Message text is required");
  const text = body.text.trim();
  if (text.length < 1 || text.length > 2000) {
    throw bad("Message must be between 1 and 2000 characters");
  }

  const t = now();
  checkChatRateLimit(user!.id);
  const mentions = await chatMentionIds(docId, text, user!.id);
  await requireFreshSession(session);
  await db.run(`WITH changed_messages AS (
    UPDATE chat_messages SET text = $1, edited_at = $2, mentions = $4::jsonb WHERE id = $3 AND deleted_at IS NULL RETURNING *
  ) ${chatNotificationInsert("$2")}`, [text, t, mid, JSON.stringify(mentions)]);
  const updated = await db.get<ChatRow>(`${CHAT_SELECT} WHERE m.id = $1 AND m.doc_id = $2`, [mid, docId]);
  if (!updated || updated.deleted_at) throw bad("Cannot edit a deleted message");
  broadcastChat(docId, { type: "edit", message: serializeChatMessage(updated) });
  return { message: serializeChatMessage(updated) };
});

route("DELETE", "/api/docs/:id/chat/:mid", true, async ({ user, session, params }) => {
  const docId = params[0];
  const mid = params[1];
  const doc = await getDocFor(docId, user!.id);
  if (doc.deleted_at) throw notFound("Document not found");

  const message = await db.get<ChatRow>(
    `${CHAT_SELECT} WHERE m.id = $1 AND m.doc_id = $2`,
    [mid, docId]
  );
  if (!message) throw notFound("Message not found");
  if (message.deleted_at) return { success: true, messageId: mid };

  const canDelete = message.user_id === user!.id || doc.role === "owner";
  if (!canDelete) throw forbidden("You do not have permission to delete this message");

  const t = now();
  await requireFreshSession(session);
  await db.run("UPDATE chat_messages SET deleted_at = $1 WHERE id = $2", [t, mid]);
  broadcastChat(docId, { type: "delete", messageId: mid, docId, deletedAt: t });
  return { success: true, messageId: mid };
});

route("GET", "/api/docs/:id/chat/members", true, async ({ user, params }) => {
  const doc = await getDocFor(params[0], user!.id);
  if (doc.deleted_at) throw notFound("Document not found");
  return { members: await chatMembers(params[0]) };
});
route("GET", "/api/docs/:id/chat/messages/:mid", true, async ({ user, params }) => {
  const doc = await getDocFor(params[0], user!.id);
  if (doc.deleted_at) throw notFound("Document not found");
  const message = await db.get<ChatRow>(`${CHAT_SELECT} WHERE m.id = $1 AND m.doc_id = $2 AND m.deleted_at IS NULL`, [params[1], params[0]]);
  if (!message) throw notFound("Message not found");
  return { message: serializeChatMessage(message) };
});
route("GET", "/api/notifications", true, async ({ user, url }) => {
  const before = url.searchParams.get("before");
  const cursor = before ? await db.get<{ created_at: number; id: string }>("SELECT created_at, id FROM chat_mention_notifications WHERE id = $1 AND user_id = $2", [before, user!.id]) : null;
  if (before && !cursor) throw notFound("Notification not found");
  const rows = await db.query(`SELECT n.id, n.doc_id AS "docId", n.message_id AS "messageId", n.created_at AS "createdAt", n.read_at AS "readAt",
    u.name AS "actorName", d.title AS "docTitle", m.text AS body FROM chat_mention_notifications n JOIN documents d ON d.id = n.doc_id
    JOIN users u ON u.id = n.actor_id JOIN chat_messages m ON m.id = n.message_id
    WHERE ${visibleChatMention} AND ($2::bigint IS NULL OR (n.created_at, n.id) < ($2, $3)) ORDER BY n.created_at DESC, n.id DESC LIMIT 51`, [user!.id, cursor?.created_at ?? null, cursor?.id ?? ""]);
  const count = await db.get<{ count: number }>(`SELECT COUNT(*)::int AS count FROM chat_mention_notifications n JOIN documents d ON d.id = n.doc_id
    JOIN chat_messages m ON m.id = n.message_id WHERE ${visibleChatMention} AND n.read_at IS NULL`, [user!.id]);
  return { notifications: rows.slice(0, 50), hasMore: rows.length > 50, unreadCount: count?.count ?? 0 };
});
route("POST", "/api/notifications/read", true, async ({ user, body }) => {
  if (body.id !== undefined && typeof body.id !== "string") throw bad("Invalid notification");
  await db.run("UPDATE chat_mention_notifications SET read_at = COALESCE(read_at, $1) WHERE user_id = $2 AND ($3::text IS NULL OR id = $3)", [now(), user!.id, body.id ?? null]);
  return { ok: true };
});

// ---------- entry ----------
async function requireFreshSession(session: Session | null) {
  if (!session || !sessionFresh(session) || !verifyTokenVersion(await getUser(session.userId), session.tokenVersion) || !sessionFresh(session)) {
    throw new HttpError(401, "Please sign in again");
  }
}

export async function handleApi(req: Request, url: URL, peerIp?: string | null): Promise<Response> {
  const cors = corsHeaders(req);
  const sec = { ...securityHeaders(), "Cache-Control": "private, no-store" };
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...cors, ...sec } });
  }

  const ip = clientIpFor(req, peerIp);
  const epoch = deletionEpoch;

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json", ...cors, ...sec },
    });

  try {
    if (authorityPreview && /^\/api\/auth\/(google|github)(\/callback)?$/.test(url.pathname)) {
      return json({ error: "Not found" }, 404);
    }
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.re);
      if (!m) continue;
      if (r.opts.authority && !experimentalAuthorityEnabled) return json({ error: "Not found" }, 404);

      let user: UserRow | null = null;
      let session: ApiSession | null = null;
      if (r.auth) {
        const header = req.headers.get("authorization") ?? "";
        const bearer = header.startsWith("Bearer ") ? header.slice(7) : null;
        let tokenToVerify = bearer;
        if (!tokenToVerify) {
          const cookies = parseCookies(req.headers.get("cookie"));
          tokenToVerify = cookies["coherence_token"] || null;
        }
        const tokenPayload = verifyToken(tokenToVerify);
        user = tokenPayload.userId ? await getUser(tokenPayload.userId) : null;
        if (!user || !verifyTokenVersion(user, tokenPayload.tokenVersion) || tokenPayload.expiresAt === null || !sessionFresh({ expiresAt: tokenPayload.expiresAt })) {
          throw new HttpError(401, "Please sign in again");
        }
        // Hash the signed input so alternate encodings of the signature cannot change the binding.
        const credentialBinding = createHash("sha256").update(tokenToVerify!.split(".", 2).join(".")).digest("hex");
        session = { userId: user.id, tokenVersion: tokenPayload.tokenVersion!, expiresAt: tokenPayload.expiresAt, credentialBinding };
      }

      // --- Origin/Referer CSRF protection for state-changing methods ---
      // Only applies to cookie-authenticated requests (no Bearer header).
      if (r.auth && user && req.method !== "GET" && req.method !== "OPTIONS" && req.method !== "HEAD") {
        if (!req.headers.get("authorization")?.startsWith("Bearer ")) {
          validateOrigin(req, req.method, true);
        }
      }

      // --- Rate limiting for sensitive unauthenticated/authenticated routes ---
      const path = url.pathname;
      if (r.opts.authority && (!checkRateLimit("authority:user", session!.userId, 240).allowed ||
          !checkRateLimit("authority:ip", ip, 600).allowed)) {
        throw new HttpError(429, "Too many command authority requests");
      }
      if (path === DELETE_ACCOUNT || path === DELETE_ACCOUNT_CHALLENGE) {
        if (req.headers.get("origin") !== ORIGIN) throw new HttpError(403, "Cross-origin request not allowed");
        if (!checkRateLimit(path + ":user", session!.userId, 5).allowed ||
            !checkRateLimit(path + ":ip", ip, 15).allowed) {
          throw new HttpError(429, "Too many deletion attempts. Try again shortly.");
        }
      }
      if (
        path.startsWith("/api/auth/signup") ||
        path.startsWith("/api/auth/login") ||
        path.startsWith("/api/auth/google") ||
        path.startsWith("/api/auth/github")
      ) {
        const rl = checkRateLimit("auth", ip, AUTH_RATE_LIMIT_MAX);
        if (!rl.allowed) {
          return json({ error: "Too many requests. Please slow down." }, 429);
        }
      }
      if (path === "/api/docs" && req.method === "POST") {
        const rl = checkRateLimit("doc-create", ip, DOC_CREATE_RATE_LIMIT_MAX);
        if (!rl.allowed) {
          return json({ error: "Too many document creations. Please slow down." }, 429);
        }
      }
      if ((path.startsWith("/api/docs/") && path.endsWith("/media") && req.method === "POST") || (path === "/api/me/avatar" && req.method === "PUT")) {
        const rl = checkRateLimit("upload", ip, UPLOAD_RATE_LIMIT_MAX);
        if (!rl.allowed) {
          return json({ error: "Too many uploads. Please slow down." }, 429);
        }
      }

      let body: any = {};
      if (req.method !== "GET" && req.method !== "DELETE" && !r.opts.raw) {
        const text = await readBodyWithLimit(req, r.opts.authority ? Math.min(MAX_JSON_BODY_BYTES, AUTHORITY_REQUEST_BYTES) : undefined);
        if (text) {
          try {
            body = JSON.parse(text);
          } catch {
            throw bad("Invalid JSON");
          }
        }
      }
      // Body reads can wait on the network. The operation is accepted only while fresh.
      if (session && (!sessionFresh(session) || !verifyTokenVersion(await getUser(session.userId), session.tokenVersion) || !sessionFresh(session))) {
        throw new HttpError(401, "Please sign in again");
      }
      const invoke = () => r.fn({ req, url, params: m.slice(1).map(decodeURIComponent), user, session, body });
      const mutates = req.method !== "GET" || path.endsWith("/callback");
      const result = await (mutates && path !== DELETE_ACCOUNT ? runMutation(epoch, invoke) : invoke());
      if (result instanceof Response) {
        for (const [k, v] of Object.entries({ ...cors, ...sec })) result.headers.set(k, v);
        return result;
      }
      return json(result);
    }
    return json({ error: "Not found" }, 404);
  } catch (err) {
    if (err instanceof CommandAuthorityError) {
      const response = json({ error: err.message, code: err.code, retryAfterMs: err.retryAfterMs }, err.status);
      if (err.retryAfterMs) response.headers.set("Retry-After", String(Math.ceil(err.retryAfterMs / 1000)));
      return response;
    }
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error("[api]", err);
    return json({ error: "Something went wrong" }, 500);
  }
}
