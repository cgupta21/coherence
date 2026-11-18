import { describe, expect, test } from "bun:test";
import { handleApi } from "../src/api";
import { createToken, type UserRow } from "../src/auth";
import { db, now, uid } from "../src/db";

const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]);
async function newUser() {
  const id = uid();
  await db.run("INSERT INTO users (id, name, email, created_at) VALUES ($1, $2, $3, $4)", [id, "Avatar user", `${id}@avatar-test.dev`, now()]);
  return { id, cookie: `coherence_token=${createToken(id, 0)}` };
}
async function request(path: string, cookie?: string, method = "GET", body?: RequestInit["body"], mime = "application/json", extra: Record<string, string> = {}) {
  const url = new URL(`http://localhost:4000${path}`);
  return handleApi(new Request(url.toString(), { method, body, headers: { "Content-Type": mime, Origin: "http://localhost:3000", ...(cookie ? { Cookie: cookie } : {}), ...extra } }), url);
}
async function profile(response: Response) {
  return ((await response.json()) as { user: UserRow }).user;
}

describe("Profile avatars", () => {
  test("personal details keep the original cookie and other devices signed in", async () => {
    const user = await newUser();
    const otherDevice = `coherence_token=${createToken(user.id, 0, 3600)}`;
    const details = { name: "Updated name", bio: "Working on Coherence", organization: "Team", location: "India" };
    const saved = await request("/api/me", user.cookie, "PATCH", JSON.stringify(details));
    expect(saved.status).toBe(200);
    for (const cookie of [user.cookie, otherDevice]) {
      const reloaded = await request("/api/me", cookie);
      expect(reloaded.status).toBe(200);
      expect(await profile(reloaded)).toMatchObject(details);
      expect((await request("/api/docs", cookie)).status).toBe(200);
    }
    expect(saved.headers.get("Set-Cookie")).toBeNull();
    // API clients also keep their original Bearer credential after a profile save.
    const bearer = { Authorization: `Bearer ${otherDevice.slice("coherence_token=".length)}` };
    expect((await request("/api/me", undefined, "PATCH", JSON.stringify({ bio: "Updated via API" }), "application/json", bearer)).status).toBe(200);
    expect((await request("/api/me", undefined, "GET", undefined, "application/json", bearer)).status).toBe(200);
    // Saving a profile must not disable intentional session revocation.
    expect((await request("/api/auth/logout", user.cookie, "POST")).status).toBe(200);
    expect((await request("/api/me", user.cookie)).status).toBe(401);
    expect((await request("/api/me", otherDevice)).status).toBe(401);
  });

  test("upload, replace, reload and reset preserve the session and remove obsolete bytes", async () => {
    const user = await newUser();
    const otherDevice = `coherence_token=${createToken(user.id, 0, 3600)}`;
    const sessionUnchanged = async (response: Response) => {
      expect(response.headers.get("Set-Cookie")).toBeNull();
      expect((await request("/api/me", user.cookie)).status).toBe(200);
      expect((await request("/api/me", otherDevice)).status).toBe(200);
    };
    let result = await request("/api/me/avatar", user.cookie, "PUT", png, "image/png");
    expect(result.status).toBe(200);
    await sessionUnchanged(result);
    const first = (await profile(result)).avatar!;
    expect(first).toStartWith(`/api/avatars/${user.id}?v=`);
    expect((await request("/api/me", user.cookie)).status).toBe(200);
    const image = await request(first, user.cookie);
    expect(image.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(png);
    expect((await request(first)).status).toBe(401);

    result = await request("/api/me", user.cookie, "PATCH", JSON.stringify({ bio: "New bio" }));
    expect(result.status).toBe(200);
    await sessionUnchanged(result);
    expect((await request(first, user.cookie)).status).toBe(200);

    result = await request("/api/me/avatar", user.cookie, "PUT", new Uint8Array([...png, 1]), "image/png");
    expect(result.status).toBe(200);
    await sessionUnchanged(result);
    const second = (await profile(result)).avatar!;
    expect(second).not.toBe(first);
    expect((await request(first, user.cookie)).status).toBe(404);
    expect((await request(second, user.cookie)).status).toBe(200);
    expect((await db.get("SELECT COUNT(*)::int AS count FROM user_avatars WHERE user_id = $1", [user.id])).count).toBe(1);

    result = await request("/api/me", user.cookie, "PATCH", JSON.stringify({ avatar: "/avatars/code-fox.svg" }));
    expect(result.status).toBe(200);
    await sessionUnchanged(result);
    expect((await profile(result)).avatar).toBe("/avatars/code-fox.svg");
    expect((await request(second, user.cookie)).status).toBe(404);
    expect(await db.get("SELECT user_id FROM user_avatars WHERE user_id = $1", [user.id])).toBeNull();
    result = await request("/api/me", user.cookie, "PATCH", JSON.stringify({ avatar: null }));
    expect(result.status).toBe(200);
    await sessionUnchanged(result);
    expect((await profile(await request("/api/me", user.cookie))).avatar).toBeNull();
  });

  test("rejects unsafe, oversized, empty and unauthenticated uploads without changing the profile", async () => {
    const user = await newUser();
    expect((await request("/api/me/avatar", undefined, "PUT", png, "image/png")).status).toBe(401);
    expect((await request("/api/me/avatar", user.cookie, "PUT", png, "image/png", { Origin: "https://evil.example" })).status).toBe(403);
    expect((await request("/api/me/avatar", user.cookie, "PUT", "<svg/>", "image/svg+xml")).status).toBe(415);
    expect((await request("/api/me/avatar", user.cookie, "PUT", "not an image", "image/png")).status).toBe(415);
    expect((await request("/api/me/avatar", user.cookie, "PUT", new Uint8Array(), "image/png")).status).toBe(400);
    expect((await request("/api/me/avatar", user.cookie, "PUT", new Uint8Array(2 * 1024 * 1024 + 1), "image/png")).status).toBe(413);
    expect((await request("/api/me", user.cookie, "PATCH", JSON.stringify({ avatar: "/avatars/missing.svg" }))).status).toBe(400);
    expect((await request("/api/me", user.cookie, "PATCH", JSON.stringify({ avatar: `/api/avatars/${uid()}` }))).status).toBe(400);
    expect((await profile(await request("/api/me", user.cookie))).avatar).toBeNull();
    expect(await db.get("SELECT user_id FROM user_avatars WHERE user_id = $1", [user.id])).toBeNull();
  });
});
