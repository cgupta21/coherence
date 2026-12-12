import { afterAll, beforeAll, describe, expect, test } from "bun:test";

/**
 * End-to-end OAuth callback tests: the real server runs against a mock Google/GitHub
 * (provider URLs are only overridable when NODE_ENV=test).
 */
const PORT = 4560;
const MOCK_PORT = 4561;
const PROXY_PORT = 4562;
const BACKEND = `http://localhost:${PORT}`;
const MOCK = `http://localhost:${MOCK_PORT}`;
const CLIENT = `http://127.0.0.1:${PROXY_PORT}`;
const BASE = CLIENT;

type Scenario = {
  google?: Record<string, unknown>;
  invalidTokenJson?: boolean;
  github?: { user?: Record<string, unknown>; emails?: unknown; emailsStatus?: number; tokenFails?: boolean; userStatus?: number };
};
const scenarios = new Map<string, Scenario>();
let seq = 0;
const scenario = (s: Scenario) => {
  const id = `sc${++seq}`;
  scenarios.set(id, s);
  return id;
};

let proc: ReturnType<typeof Bun.spawn>;
let mock: ReturnType<typeof Bun.serve>;
let proxy: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: PROXY_PORT,
    fetch(req) {
      const { pathname, search } = new URL(req.url);
      const headers = new Headers(req.headers);
      headers.delete("host");
      return fetch(BACKEND + pathname + search, { method: req.method, body: req.body, headers, redirect: "manual" });
    },
  });
  mock = Bun.serve({
    port: MOCK_PORT,
    async fetch(req) {
      const url = new URL(req.url);
      const json = (o: unknown, status = 200) => Response.json(o, { status });
      if (url.pathname === "/google/token" || url.pathname === "/github/token") {
        const provider = url.pathname.split("/")[1];
        const form = new URLSearchParams(await req.text());
        if (form.get("redirect_uri") !== CLIENT + "/api/auth/" + provider + "/callback") {
          return json({ error: "redirect_uri_mismatch" }, 400);
        }
        const code = form.get("code")!;
        const fixture = scenarios.get(code);
        if (fixture?.invalidTokenJson) return new Response("<html>provider unavailable</html>");
        if (provider === "github" && fixture?.github?.tokenFails) return json({ error: "bad_verification_code" });
        return json({ access_token: (provider === "google" ? "g:" : "h:") + code });
      }
      const tok = (req.headers.get("authorization") ?? "").replace("Bearer ", "");
      const [kind, id] = [tok.slice(0, 1), tok.slice(2)];
      const sc = scenarios.get(id);
      if (!sc) return json({ error: "unknown" }, 401);
      if (url.pathname === "/google/userinfo" && kind === "g") return json(sc.google ?? {});
      if (url.pathname === "/github/user" && kind === "h") return json(sc.github?.user ?? {}, sc.github?.userStatus ?? 200);
      if (url.pathname === "/github/user/emails" && kind === "h") return json(sc.github?.emails ?? [], sc.github?.emailsStatus ?? 200);
      return json({ error: "nope" }, 404);
    },
  });
  proc = Bun.spawn([process.execPath, "--no-env-file", "src/index.ts"], {
    cwd: import.meta.dir + "/..",
    env: {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: "",
      TEST_DATABASE_URL: "",
      PG_SESSION_URL: "",
      PGLITE_DATA_DIR: "memory://",
      PORT: String(PORT),
      CLIENT_ORIGIN: CLIENT,
      GOOGLE_CLIENT_ID: "gid",
      GOOGLE_CLIENT_SECRET: "gsecret",
      GOOGLE_CALLBACK_URL: "",
      GOOGLE_TOKEN_URL: `${MOCK}/google/token`,
      GOOGLE_USERINFO_URL: `${MOCK}/google/userinfo`,
      GITHUB_CLIENT_ID: "hid",
      GITHUB_CLIENT_SECRET: "hsecret",
      GITHUB_CALLBACK_URL: " " + CLIENT + "/api/auth/github/callback ",
      GITHUB_TOKEN_URL: `${MOCK}/github/token`,
      GITHUB_API_URL: `${MOCK}/github`,
    },
    stdout: "ignore",
    stderr: "inherit",
  });
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${BACKEND}/health`)).ok) return;
    } catch {}
    await Bun.sleep(100);
  }
  throw new Error("server did not start");
});
afterAll(() => {
  proc?.kill();
  mock?.stop(true);
  proxy?.stop(true);
});

/** Begin the flow like a browser: returns the signed state and the state cookie. */
async function begin(provider: "google" | "github") {
  const res = await fetch(`${BASE}/api/auth/${provider}`, { redirect: "manual" });
  expect(res.status).toBe(302);
  const authorization = new URL(res.headers.get("location")!);
  expect(authorization.searchParams.get("redirect_uri")).toBe(CLIENT + "/api/auth/" + provider + "/callback");
  expect(authorization.searchParams.get("scope")).toBe(provider === "google" ? "openid email profile" : "user:email");
  const state = authorization.searchParams.get("state")!;
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith("coherence_oauth_state="))!.split(";")[0];
  return { state, cookie };
}

async function callback(provider: "google" | "github", code: string, state: string, cookie?: string) {
  const res = await fetch(`${BASE}/api/auth/${provider}/callback?code=${code}&state=${encodeURIComponent(state)}`, {
    redirect: "manual",
    headers: cookie ? { Cookie: cookie } : {},
  });
  const location = res.headers.get("location") ?? "";
  const session = res.headers.getSetCookie().find((c) => c.startsWith("coherence_token=") && !/Max-Age=0/.test(c));
  return {
    status: res.status,
    location,
    ok: location.startsWith(`${CLIENT}/app`) && !!session,
    error: new URL(location).searchParams.get("error"),
    sessionCookie: session?.split(";")[0],
  };
}

const flow = async (provider: "google" | "github", sc: Scenario) => {
  const code = scenario(sc);
  const { state, cookie } = await begin(provider);
  return callback(provider, code, state, cookie);
};
const me = async (sessionCookie: string) =>
  (await (await fetch(`${BASE}/api/me`, { headers: { Cookie: sessionCookie } })).json()) as any;
const signupLocal = async (email: string) =>
  fetch(`${BASE}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Local", email, password: "password123" }),
  });
const loginLocal = async (email: string, password = "password123") =>
  fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
const loginUserId = async (response: Response) => (await response.json() as { user: { id: string } }).user.id;
let ghSeq = 7000;
const ghid = () => ++ghSeq;
const uniq = () => `${Date.now()}${Math.floor(Math.random() * 1e6)}`;

describe("Session-only account deletion", () => {
  for (const provider of ["google", "github"] as const) {
    test(`${provider}: its normal OAuth session can delete without a provider callback or password`, async () => {
      const email = `delete-${provider}-${uniq()}@example.test`;
      const identity: Scenario = provider === "google"
        ? { google: { sub: uniq(), email, email_verified: true, name: "Google deletion test" } }
        : { github: { user: { id: ghid(), login: "deletion-test" }, emails: [{ email, primary: true, verified: true }] } };
      const signIn = await flow(provider, identity);
      expect(signIn.ok).toBe(true);
      const { user } = await me(signIn.sessionCookie!);
      expect(user.provider).toBe(provider);
      const headers = { Origin: CLIENT, Cookie: signIn.sessionCookie!, "Content-Type": "application/json" };
      const endpoint = BASE + "/api/me/delete-account";
      const issued = await fetch(endpoint + "/challenge", { method: "POST", headers, body: JSON.stringify({ email }) });
      expect(issued.status).toBe(200);
      const { challenge } = await issued.json() as { challenge: string };
      const deleted = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ email, confirmation: "DELETE", challenge }) });
      expect(deleted.status).toBe(200);
      expect((await fetch(BASE + "/api/me", { headers })).status).toBe(401);

      const newSignIn = await flow(provider, identity);
      expect(newSignIn.ok).toBe(true);
      const newAccount = await me(newSignIn.sessionCookie!);
      expect(newAccount.user.email).toBe(email);
      expect(newAccount.user.id).not.toBe(user.id);
    });
  }
});

describe("OAuth state cookie (both providers)", () => {
  for (const provider of ["google", "github"] as const) {
    const sc: Scenario =
      provider === "google"
        ? { google: { sub: "s", email: "x@y.dev", email_verified: true } }
        : { github: { user: { id: 1, login: "x" }, emails: [{ email: "x@y.dev", primary: true, verified: true }] } };

    test(`${provider}: missing cookie is rejected even with a valid signed state`, async () => {
      const code = scenario(sc);
      const { state } = await begin(provider);
      const r = await callback(provider, code, state, undefined);
      expect(r.ok).toBe(false);
      expect(r.error).toMatch(/state/i);
    });

    test(`${provider}: malformed provider response returns a safe login error without a session`, async () => {
      const r = await flow(provider, { invalidTokenJson: true });
      expect(r.status).toBe(302);
      expect(r.error).toMatch(/could not complete authorization/i);
      expect(r.sessionCookie).toBeUndefined();
    });

    test(`${provider}: a stray cancellation cannot clear a valid attempt`, async () => {
      const { state, cookie } = await begin(provider);
      const endpoint = BASE + "/api/auth/" + provider + "/callback";
      const unbound = await fetch(endpoint + "?error=unexpected", { redirect: "manual", headers: { Cookie: cookie } });
      expect(unbound.headers.getSetCookie()).toHaveLength(0);
      const cancelled = await fetch(endpoint + "?error=unexpected&state=" + encodeURIComponent(state), {
        redirect: "manual", headers: { Cookie: cookie },
      });
      expect(new URL(cancelled.headers.get("location")!).searchParams.get("error")).toMatch(/sign-in was not completed/);
      expect(cancelled.headers.getSetCookie()).toHaveLength(1);
      expect(cancelled.headers.get("set-cookie")).toContain("Max-Age=0");
      expect((await callback(provider, scenario(sc), state, cookie)).error).toMatch(/state/i);
    });

    test(`${provider}: mismatched cookie is rejected`, async () => {
      const code = scenario(sc);
      const a = await begin(provider);
      const b = await begin(provider);
      const r = await callback(provider, code, a.state, b.cookie);
      expect(r.ok).toBe(false);
    });

    test(`${provider}: a state can be used once (replay rejected)`, async () => {
      const code = scenario(
        provider === "google"
          ? { google: { sub: `s${uniq()}`, email: `${uniq()}@y.dev`, email_verified: true } }
          : { github: { user: { id: ghid(), login: "r" }, emails: [{ email: `${uniq()}@y.dev`, primary: true, verified: true }] } }
      );
      const { state, cookie } = await begin(provider);
      expect((await callback(provider, code, state, cookie)).ok).toBe(true);
      expect((await callback(provider, code, state, cookie)).ok).toBe(false);
    });

    test(`${provider}: forged state is rejected`, async () => {
      const code = scenario(sc);
      const r = await callback(provider, code, "forged.state", "coherence_oauth_state=forged.state");
      expect(r.ok).toBe(false);
    });
  }
});

describe("Google OAuth email verification", () => {
  test("verified email signs in and creates the account", async () => {
    const email = `gv-${uniq()}@y.dev`;
    const sub = `g${uniq()}`;
    const r = await flow("google", { google: { sub, email, email_verified: true, name: "Gina" } });
    expect(r.ok).toBe(true);
    const { user } = await me(r.sessionCookie!);
    expect(user.email).toBe(email);
    const returning = await flow("google", { google: { sub, email: `changed-${email}`, email_verified: true } });
    expect((await me(returning.sessionCookie!)).user.id).toBe(user.id);
  });

  test("unverified email is rejected, no session is issued", async () => {
    const r = await flow("google", { google: { sub: `g${uniq()}`, email: `gu-${uniq()}@y.dev`, email_verified: false } });
    expect(r.ok).toBe(false);
    expect(r.sessionCookie).toBeUndefined();
    expect(r.error).toMatch(/not verified/i);
  });

  test("missing email_verified claim is rejected", async () => {
    const r = await flow("google", { google: { sub: `g${uniq()}`, email: `gm-${uniq()}@y.dev` } });
    expect(r.ok).toBe(false);
    expect(r.sessionCookie).toBeUndefined();
  });

  test("missing email is rejected", async () => {
    const r = await flow("google", { google: { sub: `g${uniq()}`, email_verified: true } });
    expect(r.ok).toBe(false);
  });

  test("a verified Gmail address links to the same password account", async () => {
    const email = `gl-${uniq()}@gmail.com`;
    expect((await signupLocal(email)).status).toBe(200);
    const before = await loginLocal(email);
    expect(before.status).toBe(200);
    const r = await flow("google", { google: { sub: `g${uniq()}`, email, email_verified: true } });
    expect(r.ok).toBe(true);
    const after = await loginLocal(email);
    expect(after.status).toBe(200);
    const { user } = await me(r.sessionCookie!);
    expect(user.id).toBe(await loginUserId(before));
    expect(user.id).toBe(await loginUserId(after));
    expect(user.provider).toBe("local");
    expect((await loginLocal(email, "wrong-password")).status).toBe(401);
  });

  test("a third-party Google email alone cannot take over an existing password account", async () => {
    const email = `external-${uniq()}@y.dev`;
    expect((await signupLocal(email)).status).toBe(200);
    const r = await flow("google", { google: { sub: `g${uniq()}`, email, email_verified: true } });
    expect(r.error).toMatch(/cannot be linked automatically/);
    expect(r.sessionCookie).toBeUndefined();
    expect((await loginLocal(email)).status).toBe(200);
  });
});

describe("GitHub OAuth email handling", () => {
  test("multiple emails: the verified primary is used, never an unverified first entry", async () => {
    const r = await flow("github", {
      github: {
        user: { id: ghid(), login: "multi" },
        emails: [
          { email: `unverified-${uniq()}@y.dev`, primary: false, verified: false },
          { email: "chosen@y.dev", primary: true, verified: true },
        ],
      },
    });
    expect(r.ok).toBe(true);
    expect((await me(r.sessionCookie!)).user.email).toBe("chosen@y.dev");
  });

  test("no verified email: signs in with a noreply identity and does NOT link to a matching existing account", async () => {
    const victim = `victim-${uniq()}@y.dev`;
    expect((await signupLocal(victim)).status).toBe(200);
    const ghId = ghid();
    const r = await flow("github", {
      github: {
        // the profile claims the victim's address, but GitHub reports it unverified
        user: { id: ghId, login: "mallory", email: victim },
        emails: [{ email: victim, primary: true, verified: false }],
      },
    });
    expect(r.ok).toBe(true);
    const profile = (await me(r.sessionCookie!)).user;
    expect(profile.email).not.toBe(victim);
    expect(profile.email).toBe(`${ghId}+mallory@users.noreply.github.com`);
  });

  test("the profile's public email field alone is not trusted", async () => {
    const victim = `pub-${uniq()}@y.dev`;
    expect((await signupLocal(victim)).status).toBe(200);
    const r = await flow("github", { github: { user: { id: ghid(), login: "pub", email: victim }, emails: [] } });
    expect(r.ok).toBe(true);
    expect((await me(r.sessionCookie!)).user.email).not.toBe(victim);
  });

  test("email endpoint outage delays first sign-in, and a linked account stays accessible", async () => {
    const ghId = ghid();
    const email = `github-outage-${uniq()}@y.dev`;
    const user = { id: ghId, login: "flaky" };
    const unavailable = { github: { user, emailsStatus: 500 } };
    expect((await signupLocal(email)).status).toBe(200);
    const first = await flow("github", unavailable);
    expect(first.sessionCookie).toBeUndefined();
    expect(first.error).toMatch(/could not verify your github email/i);
    const linked = await flow("github", { github: { user, emails: [{ email, verified: true, primary: true }] } });
    expect(linked.ok).toBe(true);
    const password = await loginLocal(email);
    expect(password.status).toBe(200);
    const originalId = await loginUserId(password);
    expect((await me(linked.sessionCookie!)).user.id).toBe(originalId);
    const returning = await flow("github", unavailable);
    expect((await me(returning.sessionCookie!)).user.id).toBe(originalId);
  });

  test("token exchange failure and a failing /user call are rejected", async () => {
    const t = await flow("github", { github: { tokenFails: true } });
    expect(t.ok).toBe(false);
    const u = await flow("github", { github: { user: { message: "bad" }, userStatus: 500 } });
    expect(u.ok).toBe(false);
    const noId = await flow("github", { github: { user: { login: "noid" }, emails: [] } });
    expect(noId.ok).toBe(false);
  });

  test("a verified email links to an existing account", async () => {
    const email = `ghl-${uniq()}@y.dev`;
    expect((await signupLocal(email)).status).toBe(200);
    const r = await flow("github", {
      github: { user: { id: ghid(), login: "owner" }, emails: [{ email, primary: true, verified: true }] },
    });
    expect(r.ok).toBe(true);
    expect((await me(r.sessionCookie!)).user.email).toBe(email);
  });

  test("returning user is matched by the stable GitHub id even if the email changed", async () => {
    const ghId = ghid();
    const first = await flow("github", { github: { user: { id: ghId, login: "ret" }, emails: [{ email: `ret1-${uniq()}@y.dev`, primary: true, verified: true }] } });
    const second = await flow("github", { github: { user: { id: ghId, login: "ret-renamed" }, emails: [{ email: `ret2-${uniq()}@y.dev`, primary: true, verified: true }] } });
    expect(first.ok && second.ok).toBe(true);
    expect((await me(first.sessionCookie!)).user.id).toBe((await me(second.sessionCookie!)).user.id);
  });
});
