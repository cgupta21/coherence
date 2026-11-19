import { describe, test, expect } from "bun:test";
import { handleApi } from "../src/api";
import { createToken } from "../src/auth";
import { db, uid, now } from "../src/db";

async function member(name: string) {
  const id = uid(), email = `${name.toLowerCase()}_${id.replace(/-/g, "").slice(0, 6)}@discussion.test`;
  await db.run("INSERT INTO users (id, name, email, created_at) VALUES ($1,$2,$3,$4)", [id, name, email, now()]);
  return { id, token: createToken(id, 0), username: email.split("@")[0] };
}
async function request(path: string, token: string, method = "GET", body?: unknown) {
  const url = new URL(`http://localhost:4000${path}`);
  const result = await handleApi(new Request(url.toString(), { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), url);
  type Thread = { quote: string; anchor: unknown; resolvedBy: string; resolvedAt: number | null; messages: { mentions: string[] }[] };
  type Response = { thread: Thread; threads: Thread[]; members: { userId: string; username: string }[]; unreadCount: number; notifications: { id: string }[] };
  return { status: result.status, data: await result.json() as Response };
}

describe("Selected-text discussions and mention inbox", () => {
  test("members comment, reply, resolve and reopen; mentions persist once, and private reads stay isolated", async () => {
    const owner = await member("Owner"), viewer = await member("Viewer"), outsider = await member("Outsider");
    const docId = uid();
    await db.run("INSERT INTO documents (id, owner_id, title, created_at, updated_at) VALUES ($1,$2,'Discuss this',$3,$3)", [docId, owner.id, now()]);
    await db.run("INSERT INTO document_collaborators (doc_id,user_id,role,created_at) VALUES ($1,$2,'viewer',$3)", [docId, viewer.id, now()]);
    const path = `/api/docs/${docId}/discussions`, id = uid();
    const anchor = { kind: "rich", start: { tname: "default", assoc: -1 }, end: { tname: "default", assoc: 1 } };
    const body = { id, body: `Please review @${viewer.username}. @${viewer.username} @${owner.username} @unknown`, anchor, quote: "selected words" };
    expect((await request(path, outsider.token)).status).toBe(404);
    expect((await request(path, outsider.token, "POST", body)).status).toBe(404);
    expect((await request(path, owner.token, "POST", { body: " " })).status).toBe(400);
    expect((await request(path, owner.token, "POST", { ...body, anchor: { kind: "bad" } })).status).toBe(400);
    const created = await request(path, owner.token, "POST", body);
    expect(created.status).toBe(200);
    expect(created.data.thread.quote).toBe("selected words");
    expect(created.data.thread.anchor).toEqual(anchor);
    expect(created.data.thread.messages[0].mentions).toEqual([viewer.id]);
    expect((await request(path, owner.token, "POST", body)).status).toBe(200);
    const inbox = await request("/api/notifications", viewer.token);
    expect(inbox.data.unreadCount).toBe(1);
    expect(inbox.data.notifications[0]).toMatchObject({ docId, threadId: id, actorName: "Owner", docTitle: "Discuss this" });
    expect((await request("/api/notifications", owner.token)).data.unreadCount).toBe(0);
    expect((await request("/api/notifications/read", outsider.token, "POST", { id: inbox.data.notifications[0].id })).status).toBe(200);
    expect((await request("/api/notifications", viewer.token)).data.unreadCount).toBe(1);
    await request("/api/notifications/read", viewer.token, "POST", { id: inbox.data.notifications[0].id });
    expect((await request("/api/notifications", viewer.token)).data.unreadCount).toBe(0);
    const replyId = uid();
    const reply = await request(`${path}/${id}/replies`, viewer.token, "POST", { id: replyId, body: `Looks good @${owner.username}` });
    expect(reply.status).toBe(200); expect(reply.data.thread.messages).toHaveLength(2);
    expect((await request(`${path}/${id}/replies`, viewer.token, "POST", { id: replyId, body: "retry" })).status).toBe(200);
    expect((await request("/api/notifications", owner.token)).data.unreadCount).toBe(1);
    expect((await request(`${path}/${id}`, viewer.token, "PATCH", { resolved: true })).data.thread.resolvedBy).toBe(viewer.id);
    expect((await request(`${path}/${id}/replies`, owner.token, "POST", { body: "another" })).status).toBe(409);
    expect((await request(`${path}/${id}`, owner.token, "PATCH", { resolved: false })).data.thread.resolvedAt).toBeNull();
    const listing = await request(path, viewer.token);
    expect(listing.data.threads[0].messages).toHaveLength(2);
    expect(listing.data.members.find((m: { userId: string }) => m.userId === viewer.id)?.username).toBe(viewer.username);
    await db.run("DELETE FROM document_collaborators WHERE doc_id = $1 AND user_id = $2", [docId, viewer.id]);
    expect((await request(path, viewer.token)).status).toBe(404);
    expect((await request("/api/notifications", viewer.token)).data.notifications).toHaveLength(0);
    await db.run("UPDATE documents SET deleted_at = $1 WHERE id = $2", [now(), docId]);
    expect((await request(path, owner.token)).status).toBe(404);
    expect((await request("/api/notifications", owner.token)).data.notifications).toHaveLength(0);
    await db.run("DELETE FROM documents WHERE id = $1", [docId]);
    expect(await db.get("SELECT id FROM discussion_messages WHERE id = $1", [id])).toBeNull();
    expect(await db.get("SELECT id FROM mention_notifications WHERE doc_id = $1", [docId])).toBeNull();
  });
});
