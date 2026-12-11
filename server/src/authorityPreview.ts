import { createHash, timingSafeEqual } from "node:crypto";
import { guardEnabled } from "./instanceLock";

type Env = Record<string, string | undefined>;
type Scope = "preview" | "production";
type AuthorityDeployment = {
  approval: string;
  local: boolean;
};
type AuthorityPreview = AuthorityDeployment & {
  signupDigest: Buffer;
};

const keyPattern = /^[a-f0-9]{64}$/;
const digest = (key: string) => createHash("sha256").update(key).digest();

export function previewSignupAuthorized(preview: AuthorityPreview, key: string | null) {
  return !!key && keyPattern.test(key) && timingSafeEqual(preview.signupDigest, digest(key));
}

function refused(reason: string): never {
  throw new Error("[authority] " + reason);
}

function origin(value: unknown) {
  if (typeof value !== "string") return refused("Both approved origins are required");
  let url: URL;
  try { url = new URL(value); }
  catch { return refused("Invalid approved origin"); }
  if (url.origin !== value) return refused("Use exact origins without paths, credentials or wildcards");
  return url;
}

function postgres(value: unknown, scope: Scope) {
  if (typeof value !== "string") return refused("Missing approved PostgreSQL address");
  let url: URL;
  try { url = new URL(value); }
  catch { return refused("Invalid approved PostgreSQL address"); }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || url.hash ||
      !/^[A-Za-z0-9_.-]+$/.test(url.username) || !/^\/[A-Za-z0-9_.-]+$/.test(url.pathname)) {
    return refused("Use an explicit PostgreSQL database and role");
  }
  if (scope === "preview" && (!/^coherence_preview_[a-z0-9_]+$/.test(url.username) ||
      !/^\/coherence_preview_[a-z0-9_]+$/.test(url.pathname))) {
    return refused("Use the dedicated preview PostgreSQL database and role");
  }
  return url;
}

/** With an explicit approval, validate the complete scope before DB or compiler startup. */
function readAuthorityDeployment(env: Env, scope: Scope): AuthorityDeployment | null {
  if (env.COHERENCE_AUTHORITY_PREVIEW && env.COHERENCE_AUTHORITY_PRODUCTION) {
    return refused("Choose exactly one authority deployment scope");
  }
  const value = scope === "production" ? env.COHERENCE_AUTHORITY_PRODUCTION : env.COHERENCE_AUTHORITY_PREVIEW;
  if (!value) return null;
  if (env.NODE_ENV !== "production" || env.BUN_TEST === "1") return refused("Approved deployments require production mode");
  if (!guardEnabled(env)) return refused("Approved deployments require exclusive database ownership");

  let config: unknown;
  try { config = JSON.parse(value); }
  catch { return refused("Invalid approval configuration"); }
  if (!config || typeof config !== "object" || Array.isArray(config)) return refused("Invalid approval configuration");
  const { approval, frontendOrigin, backendOrigin, serviceId, database } = config as Record<string, unknown>;
  if (typeof approval !== "string" || !/^[a-z0-9][a-z0-9-]{7,63}$/.test(approval)) {
    return refused("An operator approval reference is required");
  }
  const frontend = origin(frontendOrigin), backend = origin(backendOrigin);
  if (frontend.origin === backend.origin || env.CLIENT_ORIGIN !== frontend.origin ||
      (env.APP_URL && env.APP_URL !== frontend.origin)) {
    return refused("Configured origins differ from the approval");
  }
  const local = scope === "preview" && frontend.protocol === "http:" && backend.protocol === "http:" &&
    frontend.hostname === "127.0.0.1" && backend.hostname === "127.0.0.1";
  if (local) {
    if (serviceId !== undefined || env.RENDER || env.RENDER_SERVICE_ID || env.RENDER_EXTERNAL_URL ||
        !frontend.port || !backend.port || backend.port !== env.PORT) {
      return refused("Local preview requires explicit loopback ports and no Render identity");
    }
  } else if (frontend.protocol !== "https:" || backend.protocol !== "https:" || frontend.port || backend.port ||
      !frontend.hostname.endsWith(".vercel.app") || !backend.hostname.endsWith(".onrender.com") ||
      typeof serviceId !== "string" || !/^srv-[a-z0-9]+$/.test(serviceId) ||
      env.RENDER !== "true" || env.RENDER_SERVICE_ID !== serviceId || env.RENDER_EXTERNAL_URL !== backend.origin) {
    return refused("Use the approved Render service and Vercel HTTPS origin");
  }

  const approved = postgres(database, scope);
  if (approved.password || approved.search) return refused("The approved database address must contain no secrets or options");
  if (local ? approved.hostname !== "127.0.0.1" || !approved.port
    : !approved.hostname.endsWith(".neon.tech") || approved.hostname.includes("-pooler.") ||
       (approved.port && approved.port !== "5432") || env.PGSSL !== "true" || env.PGSSL_STRICT !== "true" ||
       env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    return refused("Use a direct certificate-verified Neon endpoint for hosted ownership");
  }
  // Both pools must reach the same database. In particular a different
  // PG_SESSION_URL must never hold a lock on behalf of this database.
  const pooledHost = approved.hostname.replace(".", "-pooler.");
  const connections = [env.DATABASE_URL, env.PG_SESSION_URL || env.DATABASE_URL];
  for (const [index, connection] of connections.entries()) {
    const url = postgres(connection, scope);
    const hostMatches = url.hostname === approved.hostname ||
      (scope === "production" && index === 0 && url.hostname === pooledHost);
    if (!hostMatches || (url.port || "5432") !== (approved.port || "5432") ||
        url.pathname !== approved.pathname || url.username !== approved.username ||
        (!local && !url.password) || (url.search && (local || url.search !== "?sslmode=verify-full"))) {
      return refused("Database and session connections must match the approved endpoint, database and role");
    }
  }
  return { approval, local };
}

export function readAuthorityPreview(env: Env): AuthorityPreview | null {
  const approved = readAuthorityDeployment(env, "preview");
  if (!approved) return null;
  const signupKey = env.COHERENCE_PREVIEW_SIGNUP_KEY;
  if (!signupKey || !keyPattern.test(signupKey)) return refused("An operator-only signup key is required");
  return { ...approved, signupDigest: digest(signupKey) };
}

export function readAuthorityActivation(env: Env) {
  const preview = readAuthorityPreview(env);
  const production = readAuthorityDeployment(env, "production");
  if (production) {
    const enabled = env.COHERENCE_PRODUCTION_AUTHORITY_ENABLED === "1";
    return { preview, production, enabled, migration: enabled && env.COHERENCE_PRODUCTION_MIGRATION_ENABLED === "1" };
  }
  if (preview) {
    const enabled = env.COHERENCE_PREVIEW_ENABLED === "1";
    return { preview, production, enabled, migration: enabled && env.COHERENCE_PREVIEW_MIGRATION === "1" };
  }
  const enabled = (env.NODE_ENV === "development" || env.NODE_ENV === "test") &&
    env.COHERENCE_EXPERIMENTAL_AUTHORITY === "1";
  return { preview, production, enabled, migration: enabled && env.COHERENCE_EXPERIMENTAL_MIGRATION === "1" };
}

export const {
  preview: authorityPreview,
  production: authorityProduction,
  enabled: experimentalAuthorityEnabled,
  migration: experimentalMigrationEnabled,
} = readAuthorityActivation(process.env);
