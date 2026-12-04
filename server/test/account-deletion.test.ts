import { beforeEach, expect, test } from "bun:test";

// Opt in only to an explicitly named disposable database.
const connection = process.env.ACCOUNT_DELETION_TEST_DATABASE;
if (connection) {
  const url = new URL(connection);
  if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || !/^\/coherence_deletion_[a-z0-9_]+$/.test(url.pathname)) {
    throw new Error("Account deletion tests require a disposable loopback database");
  }
  process.env.TEST_DATABASE_URL = connection;
}
const { db } = await import("../src/db");
const { handleApi, ORIGIN, resetRateLimitsForTesting } = await import("../src/api");
const { createToken, rotateTokenVersion } = await import("../src/auth");
const password = "synthetic-pass-321";
const endpoint = "/api/me/delete-account";
const challengeEndpoint = endpoint + "/challenge";

beforeEach(resetRateLimitsForTesting);

function call(path: string, method: string, body?: object, cookie?: string, origin = ORIGIN) {
  const url = new URL(path, ORIGIN);
  return handleApi(new Request(url.href, { method, headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie ?? "" },
    ...(body && { body: JSON.stringify(body) }) }), url, "127.0.0.1");
}

async function signup(name: string) {
  const email = name + "@example.test";
  const response = await call("/api/auth/signup", "POST", { name, email, password });
  expect(response.status).toBe(200);
  const { user } = await response.json() as { user: { id: string } };
  return { id: user.id, email, cookie: response.headers.get("set-cookie")!.split(";")[0] };
}

async function createDoc(cookie: string) {
  const response = await call("/api/docs", "POST", { title: "Synthetic document" }, cookie);
  expect(response.status).toBe(200);
  return (await response.json() as { doc: { id: string } }).doc.id;
}

async function deletionBody(account: { email: string; cookie: string }) {
  const response = await call(challengeEndpoint, "POST", { email: account.email }, account.cookie);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const { challenge } = await response.json() as { challenge: string };
  expect(challenge).toMatch(/^[a-zA-Z0-9_-]{43}$/);
  return { email: account.email, confirmation: "DELETE", challenge };
}

test("requires a signed session, exact origin and confirmation; rate limits both endpoints", async () => {
  const account = await signup("invalid-attempts");
  for (const path of [challengeEndpoint, endpoint]) {
    expect((await call(path, "POST", {})).status).toBe(401);
    expect((await call(path, "POST", {}, account.cookie, "https://foreign.example")).status).toBe(403);
    expect((await call(path, "POST", {}, account.cookie, "")).status).toBe(403);
  }
  expect((await call(challengeEndpoint, "POST", { email: "someone-else@example.test" }, account.cookie)).status).toBe(400);
  const body = await deletionBody(account);
  expect((await call(endpoint, "POST", { ...body, confirmation: "delete" }, account.cookie)).status).toBe(400);
  expect((await call(endpoint, "POST", { ...body, email: "someone-else@example.test" }, account.cookie)).status).toBe(400);
  for (let i = 0; i < 3; i++) {
    expect((await call(endpoint, "POST", { ...body, challenge: "invalid" }, account.cookie)).status).toBe(409);
    await deletionBody(account);
  }
  expect((await call(endpoint, "POST", body, account.cookie)).status).toBe(429);
  expect((await call(challengeEndpoint, "POST", { email: account.email }, account.cookie)).status).toBe(429);
  expect(await db.get("SELECT id FROM users WHERE id = $1", [account.id])).not.toBeNull();
});

test("deletes owned data, revokes the session and retires document ids while preserving collaborators' content", async () => {
  const account = await signup("erase-owner");
  const other = await signup("retained-owner");
  const owned = await createDoc(account.cookie);
  const shared = await createDoc(other.cookie);
  await db.run("INSERT INTO document_collaborators (doc_id,user_id,role,created_at) VALUES ($1,$2,'editor',0),($3,$4,'editor',0)",
    [shared, account.id, owned, other.id]);
  await db.run("INSERT INTO media (id,doc_id,name,mime,size,data,created_by,created_at) VALUES ('media-a',$1,'test','image/png',1,$2,$3,0)",
    [owned, Buffer.from([1]), other.id]);
  await db.run("INSERT INTO media (id,doc_id,name,mime,size,data,created_by,created_at) VALUES ('media-b',$1,'test','image/png',1,$2,$3,0)",
    [shared, Buffer.from([2]), account.id]);
  await db.run("UPDATE documents SET media_bytes = 1 WHERE id = $1", [shared]);
  await db.run("INSERT INTO snapshots (id,doc_id,name,title,text,created_by,created_at) VALUES ('snapshot-a',$1,'test','test','test',$2,0)", [shared, account.id]);
  await db.run("INSERT INTO chat_messages (id,doc_id,user_id,text,created_at,mentions) VALUES ('keep',$1,$2,'Keep this',0,$3::jsonb),('remove',$1,$4,'Remove this',0,'[]')",
    [shared, other.id, JSON.stringify([account.id]), account.id]);
  await db.run("INSERT INTO activity (doc_id,user_id,action,created_at) VALUES ($1,$2,'erase-owner edited',0)", [shared, account.id]);
  const login = await call("/api/auth/login", "POST", { email: account.email, password });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const body = await deletionBody({ ...account, cookie });
  const response = await call(endpoint, "POST", { ...body, userId: other.id }, cookie);
  expect(response.status).toBe(200);
  expect(response.headers.getSetCookie()).toHaveLength(2);
  expect(await db.get("SELECT id FROM users WHERE id = $1", [account.id])).toBeNull();
  expect(await db.get("SELECT id FROM documents WHERE id = $1", [owned])).toBeNull();
  expect(await db.get("SELECT id FROM media WHERE id = 'media-a'")).toBeNull();
  expect(await db.get("SELECT id FROM media WHERE id = 'media-b'")).toBeNull();
  expect(await db.get<{ media_bytes: number }>("SELECT media_bytes FROM documents WHERE id = $1", [shared])).toEqual({ media_bytes: 0 });
  expect(await db.get("SELECT id FROM snapshots WHERE id = 'snapshot-a'")).toBeNull();
  expect(await db.get("SELECT doc_id FROM document_collaborators WHERE user_id = $1", [account.id])).toBeNull();
  expect(await db.get("SELECT id FROM activity WHERE action = 'erase-owner edited'")).toBeNull();
  expect(await db.get<{ text: string; mentions: string[] }>("SELECT text, mentions FROM chat_messages WHERE id = 'keep'")).toEqual({ text: "Keep this", mentions: [] });
  expect(await db.get("SELECT id FROM chat_messages WHERE id = 'remove'")).toBeNull();
  expect((await call("/api/docs/" + shared, "GET", undefined, other.cookie)).status).toBe(200);
  expect((await call("/api/me", "GET", undefined, account.cookie)).status).toBe(401);
  expect((await call(endpoint, "POST", body, cookie)).status).toBe(401);
  expect((await call("/api/auth/login", "POST", { email: account.email, password })).status).toBe(401);
  expect((await call("/api/docs", "POST", { id: owned }, other.cookie)).status).toBe(409);
});

test("rolls back cleanup when the final user delete fails", async () => {
  const account = await signup("rollback");
  const id = await createDoc(account.cookie);
  await db.exec(`CREATE FUNCTION failure_for_deletion_test() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'account deletion rollback test'; END; $$;
    CREATE TRIGGER reject_deletion_test BEFORE DELETE ON users FOR EACH ROW
    WHEN (OLD.email = 'rollback@example.test') EXECUTE FUNCTION failure_for_deletion_test();`);
  try {
    const body = await deletionBody(account);
    const attempts = await Promise.all([
      call(endpoint, "POST", body, account.cookie),
      call(endpoint, "POST", body, account.cookie),
    ]);
    expect(attempts.map(r => r.status).sort()).toEqual([409, 500]);
    expect((await call(endpoint, "POST", body, account.cookie)).status).toBe(409);
    expect(await db.get("SELECT id FROM documents WHERE id = $1", [id])).not.toBeNull();
    expect(await db.get("SELECT id FROM erased_document_ids WHERE id = $1", [id])).toBeNull();
    expect(await db.get("SELECT id FROM activity WHERE doc_id = $1", [id])).not.toBeNull();
    expect((await call("/api/me", "GET", undefined, account.cookie)).status).toBe(200);
  } finally { await db.exec("DROP TRIGGER reject_deletion_test ON users; DROP FUNCTION failure_for_deletion_test()"); }
  const fresh = await deletionBody(account);
  expect((await call(endpoint, "POST", fresh, account.cookie)).status).toBe(200);
  expect(await db.get("SELECT id FROM documents WHERE id = $1", [id])).toBeNull();
});

test("a challenge is bound to its account and individual session and can be replaced", async () => {
  const account = await signup("bound-owner");
  const other = await signup("bound-other");
  account.cookie = "coherence_token=" + createToken(account.id, 0);
  const anotherSession = "coherence_token=" + createToken(account.id, 0);
  expect(anotherSession).not.toBe(account.cookie);
  const first = await deletionBody(account);
  expect((await call(endpoint, "POST", first, anotherSession)).status).toBe(409);
  expect((await call(endpoint, "POST", { ...first, email: other.email }, other.cookie)).status).toBe(409);
  const current = await deletionBody(account);
  expect((await call(endpoint, "POST", first, account.cookie)).status).toBe(409);
  expect((await call(endpoint, "POST", current, account.cookie)).status).toBe(200);
  expect(await db.get("SELECT id FROM users WHERE id = $1", [other.id])).not.toBeNull();
});

test("an expired challenge is rejected while its session remains valid", async () => {
  const account = await signup("expired-challenge");
  const body = await deletionBody(account);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 2 * 60_000;
    expect((await call(endpoint, "POST", body, account.cookie)).status).toBe(409);
    expect((await call("/api/me", "GET", undefined, account.cookie)).status).toBe(200);
  } finally { Date.now = realNow; }
});

test("expired and revoked sessions cannot issue or use challenges", async () => {
  const account = await signup("expired-and-revoked");
  const expiring = { ...account, cookie: "coherence_token=" + createToken(account.id, 0, 5) };
  const body = await deletionBody(expiring);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 5_000;
    expect((await call(endpoint, "POST", body, expiring.cookie)).status).toBe(401);
    expect((await call(challengeEndpoint, "POST", body, expiring.cookie)).status).toBe(401);
  } finally { Date.now = realNow; }
  const pending = await deletionBody(account);
  await rotateTokenVersion(account.id);
  expect((await call(endpoint, "POST", pending, account.cookie)).status).toBe(401);
  expect((await call(challengeEndpoint, "POST", pending, account.cookie)).status).toBe(401);
  expect(await db.get("SELECT id FROM users WHERE id = $1", [account.id])).not.toBeNull();
});
