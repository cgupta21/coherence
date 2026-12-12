import { describe, expect, test } from "bun:test";
import {
  clearOAuthStateCookie,
  clearSessionCookie,
  createOAuthState,
  createOAuthStateCookie,
  createSessionCookie,
  findOrCreateOAuthUser,
  parseCookies,
  verifyOAuthState,
} from "../src/auth";
import { db } from "../src/db";

describe("OAuth state, session cookies & unified account linking", () => {
  test("HMAC signed OAuth state validates correctly and expires after TTL", () => {
    const state = createOAuthState("google");
    const verified = verifyOAuthState(state, "google");
    expect(verified.valid).toBe(true);

    // Expired state (> 600s TTL)
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 601 * 1000;
      expect(verifyOAuthState(state, "google").valid).toBe(false);
    } finally {
      Date.now = realNow;
    }

    // Mismatched provider
    const wrongProvider = verifyOAuthState(state, "github");
    expect(wrongProvider.valid).toBe(false);

    // Tampered state
    const tampered = state.slice(0, -4) + "XXXX";
    expect(verifyOAuthState(tampered, "google").valid).toBe(false);

    // Garbage state
    expect(verifyOAuthState("invalid.state.extra", "google").valid).toBe(false);
    expect(verifyOAuthState(null, "google").valid).toBe(false);
  });

  test("Session and OAuth cookie formatting and parsing", () => {
    const sessionCookie = createSessionCookie("test-token-123");
    expect(sessionCookie).toContain("coherence_token=test-token-123");
    expect(sessionCookie).toContain("HttpOnly");
    expect(sessionCookie).toContain("SameSite=Lax");

    const clearSession = clearSessionCookie();
    expect(clearSession).toContain("Max-Age=0");

    const oauthCookie = createOAuthStateCookie("state-abc");
    expect(oauthCookie).toContain("coherence_oauth_state=state-abc");
    expect(oauthCookie).toContain("Max-Age=600");

    const clearOAuth = clearOAuthStateCookie();
    expect(clearOAuth).toContain("Max-Age=0");

    const parsed = parseCookies("coherence_token=abc123xyz; other=value; empty=");
    expect(parsed.coherence_token).toBe("abc123xyz");
    expect(parsed.other).toBe("value");
    expect(parsed.empty).toBe("");
  });

  test("findOrCreateOAuthUser links accounts by email across Google and GitHub", async () => {
    const testEmail = `alex-${Date.now()}@test.dev`;
    let seeded = false;
    const dummySeed = () => {
      seeded = true;
    };

    const googleUser = await findOrCreateOAuthUser(
      "google",
      { id: `goog-${Date.now()}`, email: testEmail, emailVerified: true, name: "Alex Google" },
      dummySeed
    );
    expect(googleUser).toBeDefined();
    expect(googleUser.email).toBe(testEmail);
    expect(seeded).toBe(true);

    // Subsequent login with same Google ID returns same user
    const googleRepeat = await findOrCreateOAuthUser(
      "google",
      { id: googleUser.id, email: testEmail, emailVerified: true, name: "Alex Google" },
      dummySeed
    );
    expect(googleRepeat.id).toBe(googleUser.id);

    // Now Alex logs in with GitHub using the SAME email -> accounts link
    let githubSeeded = false;
    const githubUser = await findOrCreateOAuthUser(
      "github",
      { id: `gh-${Date.now()}`, email: testEmail, emailVerified: true, name: "Alex GitHub" },
      () => {
        githubSeeded = true;
      }
    );
    expect(githubUser.id).toBe(googleUser.id);
    expect(githubSeeded).toBe(false); // Does not re-seed existing account

    // Both provider IDs resolve to the same user
    const rowG = await db.get<any>(
      "SELECT user_id FROM oauth_accounts WHERE provider = 'google' AND email = $1",
      [testEmail]
    );
    const rowGH = await db.get<any>(
      "SELECT user_id FROM oauth_accounts WHERE provider = 'github' AND email = $1",
      [testEmail]
    );
    expect(rowG.user_id).toBe(googleUser.id);
    expect(rowGH.user_id).toBe(googleUser.id);
  });

  test("concurrent first callbacks resolve to the same binding and seed once", async () => {
    const id = "race-" + crypto.randomUUID();
    const first = { id, email: id + "@example.test", emailVerified: true, name: "First" };
    const other = { ...first, email: "other-" + first.email, name: "Other" };
    let seeded = 0;
    const seed = () => { seeded++; };
    const [a, b] = await Promise.all([
      findOrCreateOAuthUser("google", first, seed),
      findOrCreateOAuthUser("google", other, seed),
    ]);
    expect(a.id).toBe(b.id);
    expect(seeded).toBe(1);
    expect(await db.query("SELECT id FROM users WHERE email IN ($1, $2)", [first.email, other.email])).toHaveLength(1);
  });

  test("failed new-account seeding rolls back the user and OAuth binding", async () => {
    const id = "rollback-" + crypto.randomUUID();
    const profile = { id, email: id + "@example.test", emailVerified: true, name: "Retry" };
    await expect(findOrCreateOAuthUser("google", profile, () => { throw new Error("Seed failed"); })).rejects.toThrow("Seed failed");
    expect(await db.get("SELECT id FROM users WHERE email = $1", [profile.email])).toBeNull();
    expect(await db.get("SELECT id FROM oauth_accounts WHERE provider_user_id = $1", [id])).toBeNull();
    expect((await findOrCreateOAuthUser("google", profile, () => {})).email).toBe(profile.email);
  });
});

describe("Auth and session routes", () => {
  test("Logout clears session cookie", async () => {
    const { handleApi } = await import("../src/api");
    const logoutUrl = new URL("http://localhost:4000/api/auth/logout");
    const logoutRes = await handleApi(new Request(logoutUrl.toString(), { method: "POST" }), logoutUrl);
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("Set-Cookie")).toContain("Max-Age=0");
  });

  test("OAuth routes handle configuration, state generation, and CSRF validation", async () => {
    const { handleApi } = await import("../src/api");

    const originalEnv = {
      GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
      GOOGLE_CALLBACK_URL: process.env.GOOGLE_CALLBACK_URL,
      GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID,
      GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET,
      GITHUB_CALLBACK_URL: process.env.GITHUB_CALLBACK_URL,
    };

    const restoreEnv = () => {
      for (const [key, val] of Object.entries(originalEnv)) {
        if (val !== undefined) {
          process.env[key] = val;
        } else {
          delete process.env[key];
        }
      }
    };

    try {
      // 1. Unconfigured Google OAuth returns 503
      const googleUrl = new URL("http://localhost:4000/api/auth/google");
      delete process.env.GOOGLE_CLIENT_ID;
      delete process.env.GOOGLE_CLIENT_SECRET;
      const unconfiguredG = await handleApi(new Request(googleUrl.toString()), googleUrl);
      expect(unconfiguredG.status).toBe(503);

      // 2. Configured Google OAuth initiates redirect with state cookie
      process.env.GOOGLE_CLIENT_ID = "test-google-id";
      process.env.GOOGLE_CLIENT_SECRET = "test-google-secret";
      delete process.env.GOOGLE_CALLBACK_URL;
      const gRes = await handleApi(new Request(googleUrl.toString()), googleUrl);
      expect(gRes.status).toBe(302);
      expect(gRes.headers.get("Location")).toContain("accounts.google.com");
      expect(gRes.headers.get("Set-Cookie")).toContain("coherence_oauth_state=");

      // 3. Google OAuth callback CSRF failure
      const badCbG = new URL("http://localhost:4000/api/auth/google/callback?code=abc&state=tampered");
      const badGRes = await handleApi(new Request(badCbG.toString()), badCbG);
      expect(badGRes.status).toBe(302);
      expect(new URL(badGRes.headers.get("Location")!).searchParams.get("error")).toMatch(/invalid or expired OAuth state/i);
      expect(badGRes.headers.get("Set-Cookie")).toBeNull();

      // 4. Unconfigured GitHub OAuth returns 503
      const ghUrl = new URL("http://localhost:4000/api/auth/github");
      delete process.env.GITHUB_CLIENT_ID;
      delete process.env.GITHUB_CLIENT_SECRET;
      const unconfiguredGH = await handleApi(new Request(ghUrl.toString()), ghUrl);
      expect(unconfiguredGH.status).toBe(503);

      // 5. Configured GitHub OAuth initiates redirect with state cookie
      process.env.GITHUB_CLIENT_ID = "test-gh-id";
      process.env.GITHUB_CLIENT_SECRET = "test-gh-secret";
      process.env.GITHUB_CALLBACK_URL = "https://frontend.example.test/api/auth/google/callback";
      expect((await handleApi(new Request(ghUrl.toString()), ghUrl)).status).toBe(503);
      process.env.GITHUB_CALLBACK_URL = "https://frontend.example.test/api/auth/github/callback";
      const ghRes = await handleApi(new Request(ghUrl.toString()), ghUrl);
      expect(ghRes.status).toBe(302);
      expect(ghRes.headers.get("Location")).toContain("github.com/login/oauth/authorize");
      expect(ghRes.headers.get("Set-Cookie")).toContain("coherence_oauth_state=");
      const authorize = new URL(ghRes.headers.get("Location")!);
      expect(authorize.searchParams.get("redirect_uri")).toBe(process.env.GITHUB_CALLBACK_URL);

      // 6. GitHub OAuth callback with user cancellation
      const cancelGH = new URL("http://localhost:4000/api/auth/github/callback?error=access_denied");
      cancelGH.searchParams.set("state", authorize.searchParams.get("state")!);
      const cookie = ghRes.headers.get("Set-Cookie")!.split(";")[0];
      const cancelRes = await handleApi(new Request(cancelGH.toString(), { headers: { Cookie: cookie } }), cancelGH);
      expect(cancelRes.status).toBe(302);
      expect(new URL(cancelRes.headers.get("Location")!).searchParams.get("error")).toBe("GitHub sign-in was not completed.");
      expect(cancelRes.headers.get("Set-Cookie")).toContain("Max-Age=0");
    } finally {
      restoreEnv();
    }
  });
});

import { consumeOAuthState, OAuthLinkError } from "../src/auth";
import { githubIdentity, googleIdentity, pickGithubEmail } from "../src/oauth";

describe("OAuth state consumption (cookie + signature + expiry + one-time)", () => {
  const cookieFor = (s: string) => `coherence_oauth_state=${s}`;

  test("accepts a matching cookie once, then rejects replay", () => {
    const state = createOAuthState("google");
    expect(consumeOAuthState(cookieFor(state), state, "google")).toBe(true);
    expect(consumeOAuthState(cookieFor(state), state, "google")).toBe(false);
  });

  test("rejects a missing cookie, a mismatched cookie, a missing state and the wrong provider", () => {
    const state = createOAuthState("github");
    expect(consumeOAuthState(null, state, "github")).toBe(false);
    expect(consumeOAuthState("other=1", state, "github")).toBe(false);
    expect(consumeOAuthState(cookieFor(createOAuthState("github")), state, "github")).toBe(false);
    expect(consumeOAuthState(cookieFor(state), null, "github")).toBe(false);
    expect(consumeOAuthState(cookieFor(state), state, "google")).toBe(false);
    // a failed attempt must not burn the state: the legitimate callback still works
    expect(consumeOAuthState(cookieFor(state), state, "github")).toBe(true);
  });

  test("rejects forged and tampered states even when the cookie matches", () => {
    const state = createOAuthState("google");
    const [p, sig] = state.split(".");
    const forged = `${p}.${sig.slice(0, -2)}xx`;
    expect(consumeOAuthState(cookieFor(forged), forged, "google")).toBe(false);
    expect(consumeOAuthState(cookieFor("garbage"), "garbage", "google")).toBe(false);
  });
});

describe("OAuth identity helpers", () => {
  test("google: requires verified email (true or \"true\"); false/missing/incomplete are rejected", () => {
    const base = { sub: "123", email: "Ann@Example.com", name: "Ann" };
    const ok = googleIdentity({ ...base, email_verified: true });
    expect(ok.ok && ok.email).toBe("ann@example.com");
    expect(googleIdentity({ ...base, email_verified: "true" }).ok).toBe(true);
    expect(googleIdentity({ ...base, email_verified: false }).ok).toBe(false);
    expect(googleIdentity({ ...base, email_verified: "false" }).ok).toBe(false);
    expect(googleIdentity({ ...base }).ok).toBe(false); // claim missing
    expect(googleIdentity({ sub: "1", email_verified: true }).ok).toBe(false); // no email
    expect(googleIdentity({ email: "a@b.c", email_verified: true }).ok).toBe(false); // no sub
  });

  test("github: only verified emails are ever picked, never emails[0] by position", () => {
    expect(pickGithubEmail([{ email: "a@x.com", primary: true, verified: false }])).toBeNull();
    expect(pickGithubEmail([])).toBeNull();
    expect(pickGithubEmail("nope")).toBeNull();
    expect(
      pickGithubEmail([
        { email: "first@x.com", primary: false, verified: false },
        { email: "second@x.com", primary: false, verified: true },
        { email: "main@x.com", primary: true, verified: true },
      ])
    ).toBe("main@x.com"); // verified primary wins
    expect(
      pickGithubEmail([
        { email: "first@x.com", primary: true, verified: false },
        { email: "second@x.com", primary: false, verified: true },
      ])
    ).toBe("second@x.com"); // falls back to a verified one, not the unverified first
  });

  test("github: identity is the stable id; no verified email -> unverified noreply identity", () => {
    const withEmail = githubIdentity({ id: 42, login: "ann" }, "ann@x.com");
    expect(withEmail.ok && withEmail.emailVerified).toBe(true);
    const without = githubIdentity({ id: 42, login: "Ann" }, null);
    expect(without.ok && without.emailVerified).toBe(false);
    expect(without.ok && without.email).toBe("42+ann@users.noreply.github.com");
    expect(githubIdentity({ login: "x" }, "a@b.c").ok).toBe(false);
  });
});

describe("account linking policy", () => {
  test("an unverified email never links to an existing account; a verified one does", async () => {
    const email = `link-${Date.now()}@test.dev`;
    const first = await findOrCreateOAuthUser("google", { id: `g-${Date.now()}`, email, emailVerified: true, name: "Owner" }, () => {});
    await expect(
      findOrCreateOAuthUser("github", { id: `gh-bad-${Date.now()}`, email, emailVerified: false, name: "Mallory" }, () => {})
    ).rejects.toBeInstanceOf(OAuthLinkError);
    const linked = await findOrCreateOAuthUser("github", { id: `gh-ok-${Date.now()}`, email, emailVerified: true, name: "Owner" }, () => {});
    expect(linked.id).toBe(first.id);
  });

  test("a returning provider identity signs in by provider id even if its email is now unverified", async () => {
    const id = `gh-ret-${Date.now()}`;
    const email = `ret-${Date.now()}@test.dev`;
    const u1 = await findOrCreateOAuthUser("github", { id, email, emailVerified: true, name: "R" }, () => {});
    const u2 = await findOrCreateOAuthUser("github", { id, email: `${id}@users.noreply.github.com`, emailVerified: false, name: "R" }, () => {});
    expect(u2.id).toBe(u1.id);
  });
});
