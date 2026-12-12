/** Pure helpers for the OAuth callbacks (kept separate so they can be unit-tested without network). */

export type IdentityResult =
  | { ok: true; id: string; email: string; emailVerified: boolean; allowEmailLink?: boolean; name: string; avatar: string | null }
  | { ok: false; reason: string };

/** Google userinfo: require a stable `sub`, an email, and an explicit email_verified === true. */
export function googleIdentity(p: {
  sub?: unknown;
  email?: unknown;
  email_verified?: unknown;
  hd?: unknown;
  name?: unknown;
  picture?: unknown;
}): IdentityResult {
  if (typeof p.sub !== "string" || !p.sub || typeof p.email !== "string" || !p.email.trim()) {
    return { ok: false, reason: "Incomplete profile data received from Google" };
  }
  // v3 userinfo returns a boolean; some responses use the string "true". Anything else (missing, false) fails.
  const verified = p.email_verified === true || p.email_verified === "true";
  if (!verified) return { ok: false, reason: "Your Google email address is not verified" };
  const email = p.email.trim().toLowerCase();
  return {
    ok: true,
    id: p.sub,
    email,
    emailVerified: true,
    allowEmailLink: email.endsWith("@gmail.com") || (typeof p.hd === "string" && Boolean(p.hd.trim())),
    name: (typeof p.name === "string" && p.name.trim()) || email.split("@")[0],
    avatar: typeof p.picture === "string" ? p.picture : null,
  };
}

/**
 * Choose an email from GitHub's /user/emails response.
 * Only an explicitly verified address is ever returned (primary first); never emails[0] by position.
 */
export function pickGithubEmail(emails: unknown): string | null {
  if (!Array.isArray(emails)) return null;
  const list = emails.filter(
    (e): e is { email: string; primary?: boolean; verified?: boolean } =>
      !!e && typeof e === "object" && typeof (e as any).email === "string" && (e as any).email.includes("@")
  );
  const pick = list.find((e) => e.primary === true && e.verified === true) ?? list.find((e) => e.verified === true);
  return pick ? pick.email.trim().toLowerCase() : null;
}

/**
 * GitHub identity. The stable numeric GitHub id is the identity; the email is only used for
 * display and, when verified, for linking. With no verified email we use a synthetic noreply
 * address built from the id, flagged unverified so it can never link to an existing account.
 */
export function githubIdentity(
  user: { id?: unknown; login?: unknown; name?: unknown; avatar_url?: unknown },
  verifiedEmail: string | null
): IdentityResult {
  const id = (typeof user.id === "number" && Number.isSafeInteger(user.id)) || typeof user.id === "string"
    ? String(user.id) : "";
  if (!/^[1-9][0-9]*$/.test(id)) {
    return { ok: false, reason: "Incomplete profile data received from GitHub" };
  }
  const login = typeof user.login === "string" && user.login ? user.login : "";
  return {
    ok: true,
    id,
    email: verifiedEmail ?? `${id}+${login || "user"}@users.noreply.github.com`.toLowerCase(),
    emailVerified: verifiedEmail !== null,
    name: (typeof user.name === "string" && user.name.trim()) || login || "GitHub User",
    avatar: typeof user.avatar_url === "string" ? user.avatar_url : null,
  };
}
