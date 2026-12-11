type Env = Record<string, string | undefined>;
type Scope = "preview" | "production";

function approvedOrigin(value: string, scope: Scope) {
  try { return new URL(value); }
  catch { throw new Error("[" + scope + "] Invalid approved origin"); }
}

/** Public build values. Credentials and the backend database scope stay on Render. */
function authorityBuild(env: Env, apiTarget: string, scope: Scope) {
  const refuse = (message: string): never => { throw new Error("[" + scope + "] " + message); };
  if (env.COHERENCE_AUTHORITY_PREVIEW && env.COHERENCE_AUTHORITY_PRODUCTION) {
    refuse("Choose exactly one authority deployment scope");
  }
  const value = scope === "production" ? env.COHERENCE_AUTHORITY_PRODUCTION : env.COHERENCE_AUTHORITY_PREVIEW;
  if (!value) return { approval: "", origin: "" };
  let config: unknown;
  try { config = JSON.parse(value); }
  catch { refuse("Invalid frontend approval configuration"); }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    refuse("Invalid frontend approval configuration");
  }
  const { approval, frontendOrigin, backendOrigin } = config as Record<string, unknown>;
  if (env.NODE_ENV !== "production" || typeof approval !== "string" || !/^[a-z0-9][a-z0-9-]{7,63}$/.test(approval) ||
      typeof frontendOrigin !== "string" || typeof backendOrigin !== "string") {
    return refuse("Production-mode build and approved origins required");
  }
  const front = approvedOrigin(frontendOrigin, scope), back = approvedOrigin(backendOrigin, scope);
  if (front.origin !== frontendOrigin || back.origin !== backendOrigin || frontendOrigin === backendOrigin ||
      apiTarget !== backendOrigin || env.API_PROXY_TARGET !== backendOrigin || env.NEXT_PUBLIC_API_URL ||
      env.NEXT_PUBLIC_WS_URL !== backendOrigin.replace(/^http/, "ws") + "/ws") {
    refuse("Expected exact frontend, API proxy and WebSocket origins");
  }
  const local = scope === "preview" && front.protocol === "http:" && back.protocol === "http:" &&
    front.hostname === "127.0.0.1" && back.hostname === "127.0.0.1" && front.port && back.port;
  if (local ? env.VERCEL || env.VERCEL_ENV
    : env.VERCEL_ENV !== scope || front.protocol !== "https:" || back.protocol !== "https:" ||
      front.port || back.port || !front.hostname.endsWith(".vercel.app") || !back.hostname.endsWith(".onrender.com")) {
    refuse("Expected the approved origins in the designated Vercel environment");
  }
  if (scope === "production" && (env.VERCEL !== "1" || env.VERCEL_PROJECT_PRODUCTION_URL !== front.host)) {
    refuse("The Vercel project production URL must match the approved frontend");
  }
  return { approval, origin: frontendOrigin };
}

export function authorityPreviewBuild(env: Env, apiTarget: string) {
  return authorityBuild(env, apiTarget, "preview");
}

export function authorityProductionBuild(env: Env, apiTarget: string) {
  return authorityBuild(env, apiTarget, "production");
}
